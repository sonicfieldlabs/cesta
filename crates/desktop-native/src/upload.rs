//! Streaming writes from the webview into the Library.
//!
//! Large takes and attachments arrive in chunks, so neither side holds a whole-file copy. Bytes go
//! to a private `.part` file under `staging/uploads/` while their SHA-256 is computed, and only a
//! completed, size-checked upload is moved into place.

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::error::{CestaNativeError, Result};
use crate::layout::{CestaLibrary, sync_directory};

/// Largest attachment (photo, sketch, document or short video) the desktop accepts.
pub const ATTACHMENT_MAX_BYTES: u64 = 256 * 1024 * 1024;
/// Largest recording or bundle object accepted from the webview (a long multichannel take).
pub const MEDIA_MAX_BYTES: u64 = 8 * 1024 * 1024 * 1024;

const UPLOAD_DIRECTORY: &str = "staging/uploads";

/// An upload in progress. Dropping it without [`ObjectUpload::finish`] leaves the `.part` file,
/// which [`ObjectUpload::abort`] removes.
#[derive(Debug)]
pub struct ObjectUpload {
    temporary: PathBuf,
    file: File,
    hasher: Sha256,
    written: u64,
    limit: u64,
}

/// A completed upload: synced to disk, with its digest and size.
#[derive(Debug)]
pub struct CompletedUpload {
    temporary: PathBuf,
    sha256: String,
    size_bytes: u64,
}

/// An object stored in `objects/sha256/`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredObject {
    pub storage_uri: String,
    pub sha256: String,
    pub size_bytes: u64,
}

impl CestaLibrary {
    /// Recompute checksums for managed objects, including files without a sidecar.
    /// Only visit the two fixed hash directory levels. Never follow symbolic links.
    ///
    /// # Errors
    ///
    /// Returns an error if the object store cannot be read completely.
    pub fn inventory_objects(&self) -> Result<Vec<StoredObject>> {
        let root = self.root().join("objects/sha256");
        for dir in [self.root().join("objects"), root.clone()] {
            if !fs::symlink_metadata(&dir)
                .map_err(|err| CestaNativeError::io(&dir, err))?
                .is_dir()
            {
                return Err(CestaNativeError::InvalidLibraryPath(dir));
            }
        }
        let mut pending = vec![(root, 0)];
        let mut objects = Vec::new();
        while let Some((directory, depth)) = pending.pop() {
            let entries =
                fs::read_dir(&directory).map_err(|err| CestaNativeError::io(&directory, err))?;
            for entry in entries {
                let entry = entry.map_err(|err| CestaNativeError::io(&directory, err))?;
                let path = entry.path();
                let kind = entry
                    .file_type()
                    .map_err(|err| CestaNativeError::io(&path, err))?;
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if depth < 2 {
                    if kind.is_dir()
                        && name.len() == 2
                        && name.bytes().all(|ch| ch.is_ascii_hexdigit())
                    {
                        pending.push((path, depth + 1));
                    }
                    continue;
                }
                let Some((digest, extension)) = name.split_once('.') else {
                    continue;
                };
                if !kind.is_file()
                    || digest.len() != 64
                    || !digest.bytes().all(|ch| ch.is_ascii_hexdigit())
                    || !(1..=16).contains(&extension.len())
                    || !extension.bytes().all(|ch| ch.is_ascii_alphanumeric())
                {
                    continue;
                }
                objects.push(StoredObject {
                    storage_uri: self.relative_uri(&path)?,
                    sha256: crate::media::sha256_file(&path)?,
                    size_bytes: entry
                        .metadata()
                        .map_err(|err| CestaNativeError::io(&path, err))?
                        .len(),
                });
            }
        }
        objects.sort_by(|a, b| a.storage_uri.cmp(&b.storage_uri));
        Ok(objects)
    }

    /// Starts an upload of at most `limit` bytes.
    ///
    /// # Errors
    ///
    /// Returns an error when the staging file cannot be created.
    pub fn begin_upload(&self, limit: u64) -> Result<ObjectUpload> {
        let directory = self.root().join(UPLOAD_DIRECTORY);
        fs::create_dir_all(&directory)
            .map_err(|source| CestaNativeError::io(&directory, source))?;
        let temporary = directory.join(format!(".{}.part", uuid::Uuid::now_v7()));
        let file = File::options()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .map_err(|source| CestaNativeError::io(&temporary, source))?;
        Ok(ObjectUpload {
            temporary,
            file,
            hasher: Sha256::new(),
            written: 0,
            limit,
        })
    }

    /// Moves a completed upload into the content-addressed object store. When `expected_sha256`
    /// is given (a bundle object with a recorded checksum), a mismatch removes the upload and
    /// fails.
    ///
    /// # Errors
    ///
    /// Returns an error for an invalid extension, a checksum mismatch, or a failed move.
    pub fn store_uploaded_object(
        &self,
        upload: CompletedUpload,
        extension: &str,
        expected_sha256: Option<&str>,
    ) -> Result<StoredObject> {
        let extension = match object_extension(extension) {
            Ok(extension) => extension,
            Err(error) => {
                upload.discard();
                return Err(error);
            }
        };
        if let Some(expected) = expected_sha256
            && !expected.eq_ignore_ascii_case(&upload.sha256)
        {
            let path = upload.temporary.clone();
            upload.discard();
            return Err(CestaNativeError::ChecksumMismatch { path });
        }
        let target = self.object_path(&upload.sha256, &extension);
        let parent = target.parent().ok_or_else(|| {
            CestaNativeError::InvalidSidecar(format!("path has no parent: {}", target.display()))
        })?;
        fs::create_dir_all(parent).map_err(|source| CestaNativeError::io(parent, source))?;
        let stored = StoredObject {
            storage_uri: self.relative_uri(&target)?,
            sha256: upload.sha256.clone(),
            size_bytes: upload.size_bytes,
        };
        if target.exists() {
            // Same digest, same bytes: the stored object stays as it is.
            upload.discard();
        } else {
            fs::rename(&upload.temporary, &target)
                .map_err(|source| CestaNativeError::io(&target, source))?;
            sync_directory(parent)?;
        }
        Ok(stored)
    }
}

impl ObjectUpload {
    /// Appends a chunk.
    ///
    /// # Errors
    ///
    /// Returns [`CestaNativeError::TooLarge`] when the chunk would pass the limit, or an I/O error.
    pub fn write(&mut self, chunk: &[u8]) -> Result<u64> {
        let length = u64::try_from(chunk.len()).unwrap_or(u64::MAX);
        let next = self.written.saturating_add(length);
        if next > self.limit {
            return Err(CestaNativeError::TooLarge { limit: self.limit });
        }
        self.file
            .write_all(chunk)
            .map_err(|source| CestaNativeError::io(&self.temporary, source))?;
        self.hasher.update(chunk);
        self.written = next;
        Ok(self.written)
    }

    #[must_use]
    pub fn written(&self) -> u64 {
        self.written
    }

    /// Syncs the file and returns it with its digest.
    ///
    /// # Errors
    ///
    /// Returns an error for an empty upload or a failed sync; the `.part` file is removed.
    pub fn finish(self) -> Result<CompletedUpload> {
        let Self {
            temporary,
            file,
            hasher,
            written,
            ..
        } = self;
        if written == 0 {
            drop(file);
            let _ = fs::remove_file(&temporary);
            return Err(CestaNativeError::InvalidSidecar(
                "the upload contains no data".into(),
            ));
        }
        if let Err(source) = file.sync_all() {
            drop(file);
            let _ = fs::remove_file(&temporary);
            return Err(CestaNativeError::io(&temporary, source));
        }
        drop(file);
        let digest = hasher.finalize();
        let sha256 = digest
            .iter()
            .fold(String::with_capacity(64), |mut acc, byte| {
                use std::fmt::Write as _;
                let _ = write!(&mut acc, "{byte:02x}");
                acc
            });
        Ok(CompletedUpload {
            temporary,
            sha256,
            size_bytes: written,
        })
    }

    /// Removes the partial file.
    pub fn abort(self) {
        drop(self.file);
        let _ = fs::remove_file(&self.temporary);
    }
}

impl CompletedUpload {
    #[must_use]
    pub fn sha256(&self) -> &str {
        &self.sha256
    }

    #[must_use]
    pub fn size_bytes(&self) -> u64 {
        self.size_bytes
    }

    /// Moves the completed file to `target` (for example a staged recording awaiting import).
    ///
    /// # Errors
    ///
    /// Returns an error when the move fails; the upload is then removed.
    pub fn move_to(self, target: &Path) -> Result<()> {
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|source| CestaNativeError::io(parent, source))?;
        }
        if let Err(source) = fs::rename(&self.temporary, target) {
            self.discard();
            return Err(CestaNativeError::io(target, source));
        }
        if let Some(parent) = target.parent() {
            sync_directory(parent)?;
        }
        Ok(())
    }

    fn discard(self) {
        let _ = fs::remove_file(&self.temporary);
    }
}

/// Removes `.part` files an interrupted process left in `staging/uploads/`. Called only by a new
/// exclusive owner of the Library, when no upload of this process can be in progress.
pub(crate) fn sweep_interrupted_uploads(root: &Path) -> Result<()> {
    let directory = root.join(UPLOAD_DIRECTORY);
    if !directory.is_dir() {
        return Ok(());
    }
    for entry in
        fs::read_dir(&directory).map_err(|source| CestaNativeError::io(&directory, source))?
    {
        let path = entry
            .map_err(|source| CestaNativeError::io(&directory, source))?
            .path();
        if path.extension().and_then(|extension| extension.to_str()) == Some("part") {
            fs::remove_file(&path).map_err(|source| CestaNativeError::io(&path, source))?;
        }
    }
    Ok(())
}

fn object_extension(extension: &str) -> Result<String> {
    let clean = extension.trim_start_matches('.').to_ascii_lowercase();
    if clean.is_empty()
        || clean.len() > 16
        || !clean
            .chars()
            .all(|character| character.is_ascii_alphanumeric())
    {
        return Err(CestaNativeError::InvalidSidecar(format!(
            "invalid object file extension: {extension}"
        )));
    }
    Ok(clean)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library() -> (tempfile::TempDir, CestaLibrary) {
        let directory = tempfile::tempdir().expect("temporary directory");
        let library = CestaLibrary::initialize(directory.path()).expect("initialize");
        (directory, library)
    }

    #[test]
    fn chunks_are_hashed_and_stored_by_digest() {
        let (_directory, library) = library();
        let mut upload = library.begin_upload(1024).expect("begin");
        upload.write(b"hello ").expect("first chunk");
        upload.write(b"world").expect("second chunk");
        let completed = upload.finish().expect("finish");
        let stored = library
            .store_uploaded_object(completed, "PNG", None)
            .expect("store");
        assert_eq!(
            stored.sha256,
            "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9"
        );
        assert_eq!(stored.size_bytes, 11);
        assert!(stored.storage_uri.starts_with("objects/sha256/b9/4d/"));
        assert_eq!(
            Path::new(&stored.storage_uri)
                .extension()
                .and_then(|extension| extension.to_str()),
            Some("png")
        );
        let bytes = fs::read(library.root().join(&stored.storage_uri)).expect("read");
        assert_eq!(bytes, b"hello world");
        assert_eq!(
            fs::read_dir(library.root().join(UPLOAD_DIRECTORY))
                .expect("uploads")
                .count(),
            0
        );
    }

    #[test]
    fn an_upload_past_its_limit_fails_and_aborts_cleanly() {
        let (_directory, library) = library();
        let mut upload = library.begin_upload(8).expect("begin");
        upload.write(b"12345").expect("within limit");
        let error = upload.write(b"6789").expect_err("past limit");
        assert_eq!(error.code(), "too_large");
        assert_eq!(upload.written(), 5);
        upload.abort();
        assert_eq!(
            fs::read_dir(library.root().join(UPLOAD_DIRECTORY))
                .expect("uploads")
                .count(),
            0
        );
    }

    #[test]
    fn a_checksum_mismatch_is_refused_and_nothing_is_stored() {
        let (_directory, library) = library();
        let mut upload = library.begin_upload(1024).expect("begin");
        upload.write(b"bundle object").expect("chunk");
        let completed = upload.finish().expect("finish");
        let error = library
            .store_uploaded_object(completed, "wav", Some(&"0".repeat(64)))
            .expect_err("mismatch");
        assert_eq!(error.code(), "checksum_mismatch");
        let stored_objects = walk(&library.root().join("objects/sha256"));
        assert!(stored_objects.is_empty(), "{stored_objects:?}");
        assert_eq!(
            fs::read_dir(library.root().join(UPLOAD_DIRECTORY))
                .expect("uploads")
                .count(),
            0
        );
    }

    #[test]
    fn a_matching_checksum_is_accepted_in_any_case() {
        let (_directory, library) = library();
        let mut upload = library.begin_upload(1024).expect("begin");
        upload.write(b"hello world").expect("chunk");
        let completed = upload.finish().expect("finish");
        let stored = library
            .store_uploaded_object(
                completed,
                "wav",
                Some("B94D27B9934D3E08A52E52D7DA7DABFAC484EFE37A5380EE9088F7ACE2EFCDE9"),
            )
            .expect("store");
        assert_eq!(
            Path::new(&stored.storage_uri)
                .extension()
                .and_then(|extension| extension.to_str()),
            Some("wav")
        );
    }

    #[test]
    fn reopening_the_library_removes_interrupted_uploads() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let root = directory.path().join("Cesta Library");
        {
            let library = CestaLibrary::initialize(&root).expect("initialize");
            let mut upload = library.begin_upload(1024).expect("begin");
            upload.write(b"half a take").expect("chunk");
            // The process ends here without finish or abort.
            std::mem::forget(upload);
        }
        let leftover = fs::read_dir(root.join(UPLOAD_DIRECTORY))
            .expect("uploads")
            .count();
        assert_eq!(leftover, 1);
        let _reopened = CestaLibrary::open(&root).expect("open");
        assert_eq!(
            fs::read_dir(root.join(UPLOAD_DIRECTORY))
                .expect("uploads")
                .count(),
            0
        );
    }

    #[test]
    fn an_empty_upload_is_refused() {
        let (_directory, library) = library();
        let upload = library.begin_upload(1024).expect("begin");
        assert!(upload.finish().is_err());
    }

    fn walk(path: &Path) -> Vec<PathBuf> {
        let mut found = Vec::new();
        for entry in fs::read_dir(path).expect("read dir") {
            let entry = entry.expect("entry").path();
            if entry.is_dir() {
                found.extend(walk(&entry));
            } else {
                found.push(entry);
            }
        }
        found
    }
}
