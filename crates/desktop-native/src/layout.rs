use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};

use rusqlite::Connection;
use serde_json::Value;

use crate::db;
use crate::error::{CestaNativeError, Result};
use crate::types::{
    IngestJobRecord, LIBRARY_FORMAT_VERSION, LibraryManifest, LibraryStatus, SpatialQuery,
};
use crate::{new_stable_id, now_iso};

const LIBRARY_MANIFEST_NAME: &str = "library.json";
static OWNERS: OnceLock<Mutex<HashMap<PathBuf, Weak<File>>>> = OnceLock::new();

fn ownership(root: &Path, owners: &mut HashMap<PathBuf, Weak<File>>) -> Result<(Arc<File>, bool)> {
    if let Some(owner) = owners.get(root).and_then(Weak::upgrade) {
        return Ok((owner, false));
    }
    let path = root.join(".cesta-owner.lock");
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&path)
        .map_err(|error| CestaNativeError::io(&path, error))?;
    file.try_lock().map_err(|error| {
        CestaNativeError::InvalidLibraryManifest(format!(
            "Library is in use by another process or cannot be locked: {error}"
        ))
    })?;
    let owner = Arc::new(file);
    owners.insert(root.to_path_buf(), Arc::downgrade(&owner));
    Ok((owner, true))
}

#[derive(Debug, Clone)]
pub struct CestaLibrary {
    root: PathBuf,
    database_path: PathBuf,
    manifest: LibraryManifest,
    ownership: Option<Arc<File>>,
    pooled_db: Arc<Mutex<Option<Connection>>>,
}

impl Drop for CestaLibrary {
    fn drop(&mut self) {
        let owner = self.ownership.take();
        // Arc drops its strong count before File's destructor closes the lock.
        // Close it under the same registry mutex used by Weak::upgrade/open, so
        // another thread cannot see an expired Weak while the OS lock is held.
        if std::thread::panicking() {
            drop(owner);
            return;
        }
        if let Ok(mut owners) = OWNERS.get_or_init(Mutex::default).lock() {
            if let Some(file) = owner.as_ref().filter(|file| Arc::strong_count(file) == 1) {
                // A media subprocess can inherit a descriptor during fork, before
                // close-on-exec runs. Explicit unlock releases our ownership even
                // while such a duplicate exists. Other Cesta handles still count.
                let _ = file.unlock();
            }
            drop(owner);
            if owners
                .get(&self.root)
                .is_some_and(|entry| entry.strong_count() == 0)
            {
                owners.remove(&self.root);
            }
        }
    }
}

impl CestaLibrary {
    /// Creates a portable library layout or opens the compatible layout already at `path`.
    ///
    /// # Errors
    ///
    /// Returns an error when the path cannot be created, its manifest is incompatible, or the
    /// `SQLite` database cannot be initialized and migrated.
    pub fn initialize(path: impl AsRef<Path>) -> Result<Self> {
        let requested = path.as_ref();
        if requested.exists() && !requested.is_dir() {
            return Err(CestaNativeError::InvalidLibraryPath(
                requested.to_path_buf(),
            ));
        }
        fs::create_dir_all(requested).map_err(|source| CestaNativeError::io(requested, source))?;
        let root = requested
            .canonicalize()
            .map_err(|source| CestaNativeError::io(requested, source))?;
        let mut owners = OWNERS.get_or_init(Mutex::default).lock().map_err(|_| {
            CestaNativeError::InvalidLibraryManifest("Library ownership lock failed".into())
        })?;
        let (owner, recover) = ownership(&root, &mut owners)?;

        for relative in [
            "objects/sha256",
            "sidecars/projects",
            "sidecars/activities",
            "sidecars/items",
            "derivatives",
            "jobs",
            "logs",
            "backups",
        ] {
            let directory = root.join(relative);
            fs::create_dir_all(&directory)
                .map_err(|source| CestaNativeError::io(&directory, source))?;
        }

        let manifest_path = root.join(LIBRARY_MANIFEST_NAME);
        let manifest = if manifest_path.exists() {
            read_manifest(&manifest_path)?
        } else {
            let timestamp = now_iso();
            let manifest = LibraryManifest {
                format_version: LIBRARY_FORMAT_VERSION.to_owned(),
                library_id: new_stable_id(),
                created_at: timestamp.clone(),
                updated_at: timestamp,
            };
            write_json_atomic(&manifest_path, &serde_json::to_value(&manifest)?)?;
            manifest
        };

        if manifest.format_version != LIBRARY_FORMAT_VERSION {
            return Err(CestaNativeError::InvalidLibraryManifest(format!(
                "expected format {LIBRARY_FORMAT_VERSION}, received {}",
                manifest.format_version
            )));
        }

        let library = Self {
            database_path: root.join("cesta.sqlite"),
            root,
            manifest,
            ownership: Some(owner),
            pooled_db: Arc::new(Mutex::new(None)),
        };
        let initialized = library.prepare(recover);
        drop(owners);
        initialized?;
        Ok(library)
    }

    /// Opens an existing portable library and applies any pending compatible migrations.
    ///
    /// # Errors
    ///
    /// Returns an error when the directory or manifest is missing or invalid, or when the `SQLite`
    /// database cannot be opened and migrated.
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let requested = path.as_ref();
        if !requested.is_dir() {
            return Err(CestaNativeError::InvalidLibraryPath(
                requested.to_path_buf(),
            ));
        }
        let root = requested
            .canonicalize()
            .map_err(|source| CestaNativeError::io(requested, source))?;
        let mut owners = OWNERS.get_or_init(Mutex::default).lock().map_err(|_| {
            CestaNativeError::InvalidLibraryManifest("Library ownership lock failed".into())
        })?;
        let (owner, recover) = ownership(&root, &mut owners)?;
        let manifest = read_manifest(&root.join(LIBRARY_MANIFEST_NAME))?;
        if manifest.format_version != LIBRARY_FORMAT_VERSION {
            return Err(CestaNativeError::InvalidLibraryManifest(format!(
                "expected format {LIBRARY_FORMAT_VERSION}, received {}",
                manifest.format_version
            )));
        }
        let library = Self {
            database_path: root.join("cesta.sqlite"),
            root,
            manifest,
            ownership: Some(owner),
            pooled_db: Arc::new(Mutex::new(None)),
        };
        let initialized = library.prepare(recover);
        drop(owners);
        initialized?;
        Ok(library)
    }

    fn prepare(&self, recover: bool) -> Result<()> {
        let mut connection = self.connection()?;
        db::migrate(&mut connection)?;
        db::migrate_local_state(self, &mut connection)?;
        if recover {
            db::reconcile_item_sidecars(self, &connection)?;
            db::reconcile_local_state(self, &connection)?;
            self.recover_interrupted_jobs(&connection)?;
            crate::upload::sweep_interrupted_uploads(&self.root)?;
        }
        Ok(())
    }

    /// A killed process leaves jobs `running` and staged `*.partial` copies
    /// behind. Only a new exclusive owner may recover them; another live
    /// handle shares ownership and must leave active jobs untouched.
    fn recover_interrupted_jobs(&self, connection: &Connection) -> Result<()> {
        db::fail_interrupted_jobs(connection, &now_iso())?;
        let jobs_directory = self.root.join("jobs");
        if !jobs_directory.is_dir() {
            return Ok(());
        }
        for entry in fs::read_dir(&jobs_directory)
            .map_err(|source| CestaNativeError::io(&jobs_directory, source))?
        {
            let path = entry
                .map_err(|source| CestaNativeError::io(&jobs_directory, source))?
                .path();
            if path.extension().and_then(|extension| extension.to_str()) == Some("partial") {
                fs::remove_file(&path).map_err(|source| CestaNativeError::io(&path, source))?;
            }
        }
        Ok(())
    }

    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    #[must_use]
    pub fn database_path(&self) -> &Path {
        &self.database_path
    }

    #[must_use]
    pub fn manifest(&self) -> &LibraryManifest {
        &self.manifest
    }

    /// Reports the library identity and current persisted item and job counts.
    ///
    /// # Errors
    ///
    /// Returns an error when `SQLite` cannot be queried.
    pub fn status(&self) -> Result<LibraryStatus> {
        self.with_connection(|connection| {
            Ok(LibraryStatus {
                path: self.root.clone(),
                manifest: self.manifest.clone(),
                item_count: db::item_count(connection)?,
                pending_job_count: db::pending_job_count(connection)?,
            })
        })
    }

    /// Reads every item sidecar currently indexed by the library.
    ///
    /// # Errors
    ///
    /// Returns an error when `SQLite` cannot be queried or stored JSON is invalid.
    pub fn list_item_sidecars(&self) -> Result<Vec<Value>> {
        self.with_connection(|connection| db::list_item_sidecars(connection))
    }

    /// Lists durable local processing jobs, including failed jobs eligible for retry.
    ///
    /// # Errors
    ///
    /// Returns an error when `SQLite` cannot be queried or stored job JSON is invalid.
    pub fn list_ingest_jobs(&self) -> Result<Vec<IngestJobRecord>> {
        self.with_connection(|connection| db::list_ingest_jobs(connection))
    }

    /// Reads item sidecars intersecting a viewport through the exact or public R-Tree index.
    ///
    /// # Errors
    ///
    /// Returns an error when bounds or filters are invalid, or when `SQLite` cannot execute the
    /// indexed query.
    pub fn query_spatial_item_sidecars(&self, query: &SpatialQuery) -> Result<Vec<Value>> {
        self.with_connection(|connection| db::query_spatial_item_sidecars(connection, query))
    }

    /// Persists an item sidecar using optimistic revision checking.
    ///
    /// # Errors
    ///
    /// Returns an error when the sidecar is invalid, its expected revision conflicts, or either
    /// `SQLite` or the atomic sidecar write fails.
    pub fn save_item_sidecar(
        &self,
        sidecar: &Value,
        expected_revision: Option<i64>,
    ) -> Result<Value> {
        // Licence spellings are written as identifiers on this save (normalise on save, never in
        // bulk); custom licences are kept as given.
        let mut sidecar = sidecar.clone();
        if let Some(rights) = sidecar.get_mut("rights") {
            crate::license::normalize_rights_license(rights, false);
        }
        db::persist_sidecar(self, &sidecar, expected_revision)
    }

    /// Reads revisioned, library-scoped projects and workstation metadata.
    ///
    /// # Errors
    ///
    /// Returns an error if the stored document cannot be read or parsed.
    pub fn read_local_state(&self) -> Result<Option<Value>> {
        self.with_connection(|connection| db::read_local_state(connection))
    }

    /// Atomically compares and replaces the local archive document.
    ///
    /// # Errors
    ///
    /// Returns an error on a stale revision, malformed payload, or failed atomic write.
    pub fn save_local_state(&self, value: &Value, expected_revision: i64) -> Result<Value> {
        db::commit_archive(self, &[], value, expected_revision)
    }

    /// Imports new Item sidecars and archive metadata in one `SQLite` transaction.
    ///
    /// # Errors
    ///
    /// Returns an error on an Item conflict, invalid sidecar, stale archive revision,
    /// or failed sidecar write. `SQLite` remains authoritative after an interrupted write.
    pub fn commit_project_bundle(
        &self,
        sidecars: &[Value],
        value: &Value,
        expected_revision: i64,
    ) -> Result<Value> {
        let sidecars: Vec<Value> = sidecars
            .iter()
            .map(|sidecar| {
                let mut sidecar = sidecar.clone();
                if let Some(rights) = sidecar.get_mut("rights") {
                    crate::license::normalize_rights_license(rights, false);
                }
                sidecar
            })
            .collect();
        db::commit_archive(self, &sidecars, value, expected_revision)
    }

    /// Resolves a library-relative URI without allowing traversal outside the library root.
    ///
    /// # Errors
    ///
    /// Returns an error when `relative` is absolute or contains an unsafe path component.
    pub fn resolve_relative(&self, relative: &str) -> Result<PathBuf> {
        let relative_path = Path::new(relative);
        if relative_path.is_absolute()
            || relative_path.components().any(|component| {
                matches!(
                    component,
                    Component::ParentDir | Component::RootDir | Component::Prefix(_)
                )
            })
        {
            return Err(CestaNativeError::InvalidSidecar(format!(
                "unsafe relative path: {relative}"
            )));
        }
        Ok(self.root.join(relative_path))
    }

    pub(crate) fn with_connection<T>(
        &self,
        operation: impl FnOnce(&mut Connection) -> Result<T>,
    ) -> Result<T> {
        let mut guard = self.pooled_db.lock().map_err(|_| {
            CestaNativeError::InvalidLibraryManifest(
                "Library SQLite pool lock was poisoned.".into(),
            )
        })?;
        if guard.is_none() {
            *guard = Some(db::open_connection(&self.database_path)?);
        }
        let connection = guard.as_mut().expect("pooled connection initialized");
        operation(connection)
    }

    pub(crate) fn connection(&self) -> Result<Connection> {
        db::open_connection(&self.database_path)
    }

    pub(crate) fn object_path(&self, sha256: &str, extension: &str) -> PathBuf {
        self.root
            .join("objects/sha256")
            .join(&sha256[0..2])
            .join(&sha256[2..4])
            .join(format!("{sha256}.{extension}"))
    }

    pub(crate) fn job_partial_path(&self, job_id: &str) -> PathBuf {
        self.root
            .join("jobs")
            .join(format!("{}.partial", id_path_component(job_id)))
    }

    pub(crate) fn item_sidecar_path(&self, item_id: &str) -> PathBuf {
        self.root
            .join("sidecars/items")
            .join(format!("{}.json", id_path_component(item_id)))
    }

    pub(crate) fn derivative_directory(&self, asset_id: &str) -> PathBuf {
        self.root
            .join("derivatives")
            .join(id_path_component(asset_id))
    }

    pub(crate) fn relative_uri(&self, path: &Path) -> Result<String> {
        let relative = path.strip_prefix(&self.root).map_err(|_| {
            CestaNativeError::InvalidSidecar(format!(
                "path is outside the active library: {}",
                path.display()
            ))
        })?;
        Ok(relative
            .components()
            .map(|part| part.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/"))
    }
}

pub(crate) fn write_json_atomic(path: &Path, value: &Value) -> Result<()> {
    let parent = path.parent().ok_or_else(|| {
        CestaNativeError::InvalidSidecar(format!("path has no parent: {}", path.display()))
    })?;
    fs::create_dir_all(parent).map_err(|source| CestaNativeError::io(parent, source))?;
    let temporary = parent.join(format!(
        ".{}.{}.tmp",
        path.file_name().unwrap_or_default().to_string_lossy(),
        uuid::Uuid::now_v7()
    ));
    let mut file =
        fs::File::create(&temporary).map_err(|source| CestaNativeError::io(&temporary, source))?;
    let mut bytes = serde_json::to_vec_pretty(value)?;
    bytes.push(b'\n');
    file.write_all(&bytes)
        .map_err(|source| CestaNativeError::io(&temporary, source))?;
    file.sync_all()
        .map_err(|source| CestaNativeError::io(&temporary, source))?;
    fs::rename(&temporary, path).map_err(|source| CestaNativeError::io(path, source))?;
    sync_directory(parent)?;
    Ok(())
}

pub(crate) fn sync_directory(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        let directory =
            fs::File::open(path).map_err(|source| CestaNativeError::io(path, source))?;
        directory
            .sync_all()
            .map_err(|source| CestaNativeError::io(path, source))?;
    }
    Ok(())
}

fn read_manifest(path: &Path) -> Result<LibraryManifest> {
    let bytes = fs::read(path).map_err(|source| CestaNativeError::io(path, source))?;
    serde_json::from_slice(&bytes)
        .map_err(|error| CestaNativeError::InvalidLibraryManifest(error.to_string()))
}

pub(crate) fn id_path_component(id: &str) -> String {
    id.strip_prefix("urn:uuid:")
        .unwrap_or(id)
        .chars()
        .filter(|character| character.is_ascii_alphanumeric() || *character == '-')
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn last_library_handle_releases_an_inherited_descriptor_lock() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let library = CestaLibrary::initialize(temporary.path()).expect("initialize");
        // A forked media child can temporarily retain a duplicate descriptor even
        // though it does not own a CestaLibrary handle.
        let inherited = library
            .ownership
            .as_ref()
            .expect("owner")
            .try_clone()
            .expect("duplicate descriptor");
        let clone = library.clone();
        drop(library);
        assert!(
            File::open(temporary.path().join(".cesta-owner.lock"))
                .expect("lock file")
                .try_lock()
                .is_err()
        );
        drop(clone);
        let reopened =
            CestaLibrary::open(temporary.path()).expect("last library handle releases ownership");
        drop(inherited);
        drop(reopened);
    }

    #[test]
    fn initializes_the_portable_library_layout_idempotently() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let root = temporary.path().join("Cesta Library");
        let first = CestaLibrary::initialize(&root).expect("initialize library");
        let second = CestaLibrary::initialize(&root).expect("reopen initialized library");

        assert_eq!(first.manifest().library_id, second.manifest().library_id);
        assert!(root.join("cesta.sqlite").is_file());
        assert!(root.join("objects/sha256").is_dir());
        assert!(root.join("sidecars/items").is_dir());
        assert!(root.join("derivatives").is_dir());
    }

    #[test]
    fn rejects_parent_traversal_for_portable_uris() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let library = CestaLibrary::initialize(temporary.path()).expect("initialize library");
        assert!(library.resolve_relative("../private.txt").is_err());
    }

    #[test]
    fn inventory_reports_unlinked_and_changed_objects_without_writing() {
        let temp = tempfile::tempdir().expect("temp");
        let library = CestaLibrary::initialize(temp.path()).expect("open");
        let mut upload = library.begin_upload(1024).expect("begin");
        upload.write(b"unlinked").expect("write");
        let orphan = library
            .store_uploaded_object(upload.finish().expect("stage"), "png", None)
            .expect("object");
        let path = library.resolve_relative(&orphan.storage_uri).expect("file");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&path, path.with_extension("txt")).expect("symbolic link");
        assert_eq!(
            library.inventory_objects().expect("scan"),
            vec![orphan.clone()]
        );
        std::fs::write(&path, b"changed").expect("simulate damage");
        let scan = library.inventory_objects().expect("verify");
        assert_eq!(scan.len(), 1);
        assert_ne!(scan[0].sha256, orphan.sha256);
        assert_eq!(scan[0].size_bytes, 7);
        assert_eq!(std::fs::read(path).expect("unchanged"), b"changed");
    }

    #[test]
    fn stores_content_addressed_attachments_idempotently_and_rejects_bad_extensions() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let library = CestaLibrary::initialize(temporary.path()).expect("initialize library");
        let payload = b"cesta-field-sketch-bytes";
        let store = |extension: &str| {
            let mut upload = library.begin_upload(1024).expect("begin");
            upload.write(payload).expect("write");
            library.store_uploaded_object(upload.finish().expect("finish"), extension, None)
        };
        let one = store("PNG").expect("store attachment");
        let two = store(".png").expect("idempotent second store");

        assert_eq!(one, two);
        assert_eq!(one.sha256.len(), 64);
        assert!(one.storage_uri.starts_with("objects/sha256/"));
        assert!(
            library
                .resolve_relative(&one.storage_uri)
                .expect("path")
                .is_file()
        );
        assert!(store("../exe").is_err());
    }
}
