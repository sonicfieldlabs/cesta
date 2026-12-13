// Tauri commands cross an owned IPC boundary, so their deserialized arguments intentionally use
// owned values even when the command only reads them.
#![allow(clippy::needless_pass_by_value)]

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use cesta_desktop_native::{
    ATTACHMENT_MAX_BYTES, CestaLibrary, CestaNativeError, EditRenderProgress, EditRenderResult,
    IngestJobRecord, IngestOptions, IngestProgress, IngestRequest, IngestResult, LibraryStatus,
    MEDIA_MAX_BYTES, ObjectUpload, SpatialQuery, ToolPaths,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};

fn assert_library_scope(library: &CestaLibrary, expected: &str) -> Result<(), CommandError> {
    if library.manifest().library_id != expected {
        return Err(CommandError {
            code: "library_changed".into(),
            message: "The active Library changed before this Item operation.".into(),
        });
    }
    Ok(())
}

const ACTIVE_LIBRARY_FILE: &str = "active-library.json";

#[derive(Default)]
pub struct ActiveLibraryState(Mutex<Option<CestaLibrary>>);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandError {
    code: String,
    message: String,
}

impl fmt::Display for CommandError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for CommandError {}

impl From<CestaNativeError> for CommandError {
    fn from(error: CestaNativeError) -> Self {
        Self {
            code: error.code().into(),
            message: error.to_string(),
        }
    }
}

impl From<std::io::Error> for CommandError {
    fn from(error: std::io::Error) -> Self {
        Self {
            code: "io_error".into(),
            message: error.to_string(),
        }
    }
}

impl From<tauri::Error> for CommandError {
    fn from(error: tauri::Error) -> Self {
        Self {
            code: "tauri_error".into(),
            message: error.to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActiveLibrarySelection {
    path: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCandidate {
    #[serde(skip_serializing_if = "Option::is_none")]
    sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    library_id: Option<String>,
    path: PathBuf,
    name: String,
    size_bytes: u64,
}

const AUDIO_EXTENSIONS: &[&str] = &[
    "wav", "bwf", "rf64", "aif", "aiff", "flac", "mp3", "m4a", "aac", "ogg", "opus", "webm", "mp4",
];
const MAX_BATCH_FILES: usize = 500;
const MAX_BATCH_DEPTH: usize = 12;

#[tauri::command]
pub fn initialize_library(app: AppHandle, path: PathBuf) -> Result<LibraryStatus, CommandError> {
    let state = app.state::<ActiveLibraryState>();
    let mut cached = state.0.lock().map_err(|_| CommandError {
        code: "library_state_lock".into(),
        message: "Active Library state lock was poisoned.".into(),
    })?;
    // Release any previously held library handle before opening/switching,
    // while keeping it if the same directory is re-selected.
    let requested_canonical = path.canonicalize().ok();
    if cached
        .as_ref()
        .is_some_and(|existing| requested_canonical.as_deref() != Some(existing.root()))
    {
        *cached = None;
    }
    let library = CestaLibrary::initialize(&path)?;
    remember_library(&app, library.root())?;
    allow_library_media(&app, library.root())?;
    let status = library.status()?;
    *cached = Some(library);
    Ok(status)
}

#[tauri::command]
pub fn get_active_library(app: AppHandle) -> Result<Option<LibraryStatus>, CommandError> {
    let Some(library) = active_library(&app)? else {
        return Ok(None);
    };
    allow_library_media(&app, library.root())?;
    Ok(Some(library.status()?))
}

#[tauri::command]
pub fn get_import_candidate(path: PathBuf) -> Result<ImportCandidate, CommandError> {
    if !path.is_file() {
        return Err(CommandError {
            code: "invalid_source_path".into(),
            message: format!("Selected source is not a file: {}", path.display()),
        });
    }
    let metadata = fs::metadata(&path)?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("recording")
        .to_owned();
    Ok(ImportCandidate {
        path,
        name,
        sha256: None,
        library_id: None,
        size_bytes: metadata.len(),
    })
}

#[tauri::command]
pub async fn list_import_candidates(path: PathBuf) -> Result<Vec<ImportCandidate>, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        if !path.is_dir() {
            return Err(CommandError {
                code: "invalid_source_path".into(),
                message: format!("Selected source is not a folder: {}", path.display()),
            });
        }
        let root = path.canonicalize()?;
        let mut candidates = Vec::new();
        collect_import_candidates(&root, 0, &mut candidates)?;
        candidates.sort_by(|left, right| left.path.cmp(&right.path));
        Ok(candidates)
    })
    .await
    .map_err(|error| CommandError {
        code: "native_task_failed".into(),
        message: error.to_string(),
    })?
}

#[tauri::command]
pub async fn inventory_objects(
    app: AppHandle,
    expected_library_id: String,
) -> Result<Vec<cesta_desktop_native::StoredObject>, CommandError> {
    let library = required_library(&app)?;
    assert_library_scope(&library, &expected_library_id)?;
    let objects = tauri::async_runtime::spawn_blocking(move || library.inventory_objects())
        .await
        .map_err(|error| CommandError {
            code: "native_task_failed".into(),
            message: error.to_string(),
        })??;
    Ok(objects)
}

#[tauri::command]
pub async fn list_item_sidecars(
    app: AppHandle,
    expected_library_id: String,
) -> Result<Vec<Value>, CommandError> {
    let library = required_library(&app)?;
    assert_library_scope(&library, &expected_library_id)?;
    tauri::async_runtime::spawn_blocking(move || Ok(library.list_item_sidecars()?))
        .await
        .map_err(|error| CommandError {
            code: "native_task_failed".into(),
            message: error.to_string(),
        })?
}

#[tauri::command]
pub fn read_local_state(
    app: AppHandle,
    expected_library_id: Option<String>,
) -> Result<Option<Value>, CommandError> {
    let Some(library) = active_library(&app)? else {
        if expected_library_id.is_some() {
            return Err(CommandError {
                code: "library_changed".into(),
                message: "The active Library changed before this local archive read.".into(),
            });
        }
        return Ok(None);
    };
    if expected_library_id.is_some_and(|expected| expected != library.manifest().library_id) {
        return Err(CommandError {
            code: "library_changed".into(),
            message: "The active Library changed before this local archive read.".into(),
        });
    }
    Ok(library.read_local_state()?)
}

#[tauri::command]
pub fn save_local_state(
    app: AppHandle,
    value: Value,
    expected_revision: i64,
    expected_library_id: String,
) -> Result<Value, CommandError> {
    let library = required_library(&app)?;
    if library.manifest().library_id != expected_library_id {
        return Err(CommandError {
            code: "library_changed".into(),
            message: "The active Library changed before this local archive save.".into(),
        });
    }
    Ok(library.save_local_state(&value, expected_revision)?)
}

#[tauri::command]
pub fn commit_project_bundle(
    app: AppHandle,
    sidecars: Vec<Value>,
    value: Value,
    expected_revision: i64,
    expected_library_id: String,
) -> Result<Value, CommandError> {
    let library = required_library(&app)?;
    if library.manifest().library_id != expected_library_id {
        return Err(CommandError {
            code: "library_changed".into(),
            message: "The active Library changed before this Project import.".into(),
        });
    }
    Ok(library.commit_project_bundle(&sidecars, &value, expected_revision)?)
}

#[tauri::command]
pub fn list_ingest_jobs(app: AppHandle) -> Result<Vec<IngestJobRecord>, CommandError> {
    let Some(library) = active_library(&app)? else {
        return Ok(Vec::new());
    };
    Ok(library.list_ingest_jobs()?)
}

#[tauri::command]
pub async fn query_spatial_item_sidecars(
    app: AppHandle,
    query: SpatialQuery,
    expected_library_id: String,
) -> Result<Vec<Value>, CommandError> {
    let library = required_library(&app)?;
    assert_library_scope(&library, &expected_library_id)?;
    tauri::async_runtime::spawn_blocking(move || Ok(library.query_spatial_item_sidecars(&query)?))
        .await
        .map_err(|error| CommandError {
            code: "native_task_failed".into(),
            message: error.to_string(),
        })?
}

#[tauri::command]
pub fn save_item_sidecar(
    app: AppHandle,
    sidecar: Value,
    expected_revision: Option<i64>,
    expected_library_id: String,
) -> Result<Value, CommandError> {
    let library = required_library(&app)?;
    assert_library_scope(&library, &expected_library_id)?;
    Ok(library.save_item_sidecar(&sidecar, expected_revision)?)
}

#[tauri::command]
pub async fn render_edit_recipe(
    app: AppHandle,
    item_sidecar: Value,
    recipe_id: String,
    expected_revision: i64,
    on_progress: Channel<EditRenderProgress>,
) -> Result<EditRenderResult, CommandError> {
    let library = required_library(&app)?;
    let root = library.root().to_path_buf();
    let result = tauri::async_runtime::spawn_blocking(move || {
        library.render_edit_recipe(
            &item_sidecar,
            &recipe_id,
            expected_revision,
            &ToolPaths::default(),
            &|progress| {
                let _ = on_progress.send(progress);
            },
        )
    })
    .await
    .map_err(|error| CommandError {
        code: "native_task_failed".into(),
        message: error.to_string(),
    })??;
    allow_library_media(&app, &root)?;
    Ok(result)
}

#[tauri::command]
pub async fn import_audio(
    app: AppHandle,
    request: IngestRequest,
    on_progress: Channel<IngestProgress>,
) -> Result<IngestResult, CommandError> {
    let library = required_library(&app)?;
    let root = library.root().to_path_buf();
    let result = tauri::async_runtime::spawn_blocking(move || {
        library.ingest_audio_with_options(&request, &IngestOptions::default(), &|progress| {
            let _ = on_progress.send(progress);
        })
    })
    .await
    .map_err(|error| CommandError {
        code: "native_task_failed".into(),
        message: error.to_string(),
    })??;
    allow_library_media(&app, &root)?;
    Ok(result)
}

#[tauri::command]
pub async fn retry_ingest_job(
    app: AppHandle,
    job_id: String,
    on_progress: Channel<IngestProgress>,
) -> Result<IngestResult, CommandError> {
    let library = required_library(&app)?;
    let root = library.root().to_path_buf();
    let result = tauri::async_runtime::spawn_blocking(move || {
        library.retry_ingest_job_with_options(&job_id, &IngestOptions::default(), &|progress| {
            let _ = on_progress.send(progress);
        })
    })
    .await
    .map_err(|error| CommandError {
        code: "native_task_failed".into(),
        message: error.to_string(),
    })??;
    allow_library_media(&app, &root)?;
    Ok(result)
}

const ATTACHMENT_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "webp", "gif", "avif", "heic", "heif", "svg", "pdf", "txt", "md", "json",
    "csv", "mp4", "webm", "mov",
];
/// Longest stored original filename, in characters.
const MAX_FILENAME_CHARS: usize = 200;
const UPLOAD_ID_HEADER: &str = "x-cesta-upload-id";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAttachment {
    pub storage_uri: String,
    pub sha256: String,
    pub file_size_bytes: u64,
    pub original_filename: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedBundleObject {
    pub storage_uri: String,
    pub sha256: String,
    pub file_size_bytes: u64,
}

/// What an upload becomes when it finishes.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum UploadPurpose {
    /// A recorder take, staged under `staging/recordings/` for the regular `import_audio`
    /// pipeline (copy, hash, metadata, previews).
    Recording { filename: String },
    /// A photo, sketch, document or video kept in `objects/sha256/`.
    Attachment { filename: String },
    /// A file from a Project bundle, kept in `objects/sha256/` only when its bytes match the
    /// checksum the bundle recorded.
    BundleObject { extension: String, sha256: String },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BeginUploadRequest {
    purpose: UploadPurpose,
    size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum FinishedUpload {
    Recording(ImportCandidate),
    Attachment(SavedAttachment),
    BundleObject(SavedBundleObject),
}

struct PendingUpload {
    library_id: String,
    declared_bytes: u64,
    purpose: UploadPurpose,
    upload: ObjectUpload,
}

#[derive(Default)]
pub struct UploadState(Mutex<HashMap<String, PendingUpload>>);

impl UploadState {
    fn lock(
        &self,
    ) -> Result<std::sync::MutexGuard<'_, HashMap<String, PendingUpload>>, CommandError> {
        self.0.lock().map_err(|_| CommandError {
            code: "upload_state_lock".into(),
            message: "Upload state lock was poisoned.".into(),
        })
    }
}

/// Starts a chunked upload from the webview. Large takes and attachments then arrive through
/// `append_upload` in raw chunks, so neither side holds a whole-file copy in memory.
#[tauri::command]
pub fn begin_upload(app: AppHandle, request: BeginUploadRequest) -> Result<String, CommandError> {
    let library = required_library(&app)?;
    let (purpose, limit) = validated_purpose(request.purpose)?;
    if request.size_bytes == 0 {
        return Err(CommandError {
            code: "empty_upload".into(),
            message: "The file contains no data.".into(),
        });
    }
    if request.size_bytes > limit {
        return Err(too_large(limit));
    }
    let upload = library.begin_upload(request.size_bytes)?;
    let id = uuid_v7();
    app.state::<UploadState>().lock()?.insert(
        id.clone(),
        PendingUpload {
            library_id: library.manifest().library_id.clone(),
            declared_bytes: request.size_bytes,
            purpose,
            upload,
        },
    );
    Ok(id)
}

/// Appends one raw chunk; the upload id travels in the `x-cesta-upload-id` header. A chunk past
/// the declared size aborts the upload.
#[tauri::command]
pub fn append_upload(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<u64, CommandError> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(CommandError {
            code: "invalid_upload_payload".into(),
            message: "Upload chunks must be sent as a raw binary payload.".into(),
        });
    };
    let id = request
        .headers()
        .get(UPLOAD_ID_HEADER)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(unknown_upload)?
        .to_owned();
    let state = app.state::<UploadState>();
    let mut uploads = state.lock()?;
    let pending = uploads.get_mut(&id).ok_or_else(unknown_upload)?;
    match pending.upload.write(bytes) {
        Ok(written) => Ok(written),
        Err(error) => {
            if let Some(pending) = uploads.remove(&id) {
                pending.upload.abort();
            }
            Err(error.into())
        }
    }
}

/// Completes an upload and places it according to its purpose.
#[tauri::command]
pub fn finish_upload(app: AppHandle, upload_id: String) -> Result<FinishedUpload, CommandError> {
    let pending = app
        .state::<UploadState>()
        .lock()?
        .remove(&upload_id)
        .ok_or_else(unknown_upload)?;
    let library = required_library(&app)?;
    if let Err(error) = assert_library_scope(&library, &pending.library_id) {
        pending.upload.abort();
        return Err(error);
    }
    if pending.upload.written() != pending.declared_bytes {
        pending.upload.abort();
        return Err(CommandError {
            code: "incomplete_upload".into(),
            message: "The file arrived incomplete; nothing was saved.".into(),
        });
    }
    let completed = pending.upload.finish()?;
    let finished = match pending.purpose {
        UploadPurpose::Recording { filename } => {
            let staging = library.root().join("staging").join("recordings");
            fs::create_dir_all(&staging)?;
            let path = unique_staging_path(&staging, &filename);
            let size_bytes = completed.size_bytes();
            let sha256 = Some(completed.sha256().to_owned());
            completed.move_to(&path)?;
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("recording")
                .to_owned();
            FinishedUpload::Recording(ImportCandidate {
                sha256,
                library_id: Some(library.manifest().library_id.clone()),
                path,
                name,
                size_bytes,
            })
        }
        UploadPurpose::Attachment { filename } => {
            let extension = lower_extension(&filename);
            let stored = library.store_uploaded_object(completed, &extension, None)?;
            allow_library_media(&app, library.root())?;
            FinishedUpload::Attachment(SavedAttachment {
                storage_uri: stored.storage_uri,
                sha256: stored.sha256,
                file_size_bytes: stored.size_bytes,
                original_filename: filename,
            })
        }
        UploadPurpose::BundleObject { extension, sha256 } => {
            let stored = library.store_uploaded_object(completed, &extension, Some(&sha256))?;
            allow_library_media(&app, library.root())?;
            FinishedUpload::BundleObject(SavedBundleObject {
                storage_uri: stored.storage_uri,
                sha256: stored.sha256,
                file_size_bytes: stored.size_bytes,
            })
        }
    };
    Ok(finished)
}

/// Drops an upload and its partial file (cancelled by the user or failed in the webview).
#[tauri::command]
pub fn abort_upload(app: AppHandle, upload_id: String) -> Result<(), CommandError> {
    if let Some(pending) = app.state::<UploadState>().lock()?.remove(&upload_id) {
        pending.upload.abort();
    }
    Ok(())
}

fn validated_purpose(purpose: UploadPurpose) -> Result<(UploadPurpose, u64), CommandError> {
    match purpose {
        UploadPurpose::Recording { filename } => Ok((
            UploadPurpose::Recording {
                filename: sanitize_recording_filename(&filename)?,
            },
            MEDIA_MAX_BYTES,
        )),
        UploadPurpose::Attachment { filename } => Ok((
            UploadPurpose::Attachment {
                filename: sanitize_attachment_filename(&filename)?,
            },
            ATTACHMENT_MAX_BYTES,
        )),
        UploadPurpose::BundleObject { extension, sha256 } => {
            if sha256.len() != 64
                || !sha256
                    .chars()
                    .all(|character| character.is_ascii_hexdigit())
            {
                return Err(CommandError {
                    code: "invalid_checksum".into(),
                    message: "A bundle object needs its recorded SHA-256 checksum.".into(),
                });
            }
            Ok((
                UploadPurpose::BundleObject {
                    extension,
                    sha256: sha256.to_ascii_lowercase(),
                },
                MEDIA_MAX_BYTES,
            ))
        }
    }
}

fn too_large(limit: u64) -> CommandError {
    CommandError {
        code: "too_large".into(),
        message: format!(
            "The file is larger than the {} MiB limit.",
            limit / (1024 * 1024)
        ),
    }
}

fn unknown_upload() -> CommandError {
    CommandError {
        code: "unknown_upload".into(),
        message: "This upload is not in progress.".into(),
    }
}

fn uuid_v7() -> String {
    cesta_desktop_native::new_stable_id()
        .trim_start_matches("urn:uuid:")
        .to_owned()
}

fn lower_extension(filename: &str) -> String {
    Path::new(filename)
        .extension()
        .and_then(|extension| extension.to_str())
        .map_or_else(String::new, str::to_ascii_lowercase)
}

/// Keeps the name a person gave the file, in any script: only the last path segment, without
/// control characters or characters reserved by common file systems, at most 200 characters.
fn clean_filename(requested: &str) -> String {
    let last = requested.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = last
        .chars()
        .filter(|character| !character.is_control())
        .map(|character| {
            if matches!(character, ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '-'
            } else {
                character
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_start_matches('.').trim();
    if trimmed.chars().count() <= MAX_FILENAME_CHARS {
        return trimmed.to_owned();
    }
    // Shorten the stem and keep the extension.
    let extension = lower_extension(trimmed);
    let keep = MAX_FILENAME_CHARS.saturating_sub(extension.chars().count() + 1);
    let stem: String = trimmed.chars().take(keep).collect();
    format!("{}.{extension}", stem.trim_end())
}

fn sanitize_attachment_filename(requested: &str) -> Result<String, CommandError> {
    let cleaned = clean_filename(requested);
    let extension = lower_extension(&cleaned);
    if Path::new(&cleaned)
        .file_stem()
        .is_none_or(std::ffi::OsStr::is_empty)
        || !ATTACHMENT_EXTENSIONS.contains(&extension.as_str())
    {
        return Err(CommandError {
            code: "invalid_attachment_filename".into(),
            message: format!("Attachment filename is not an accepted file type: {requested}"),
        });
    }
    Ok(cleaned)
}

fn sanitize_recording_filename(requested: &str) -> Result<String, CommandError> {
    let cleaned = clean_filename(requested);
    let extension = lower_extension(&cleaned);
    if Path::new(&cleaned)
        .file_stem()
        .is_none_or(std::ffi::OsStr::is_empty)
        || !AUDIO_EXTENSIONS.contains(&extension.as_str())
    {
        return Err(CommandError {
            code: "invalid_recording_filename".into(),
            message: format!("Recording filename is not an accepted audio name: {requested}"),
        });
    }
    Ok(cleaned)
}

fn unique_staging_path(staging: &Path, filename: &str) -> PathBuf {
    let candidate = staging.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let stem = Path::new(filename)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("recording");
    let extension = Path::new(filename)
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("webm");
    let mut counter = 1_u32;
    loop {
        let next = staging.join(format!("{stem}-{counter}.{extension}"));
        if !next.exists() {
            return next;
        }
        counter += 1;
    }
}

fn collect_import_candidates(
    directory: &Path,
    depth: usize,
    candidates: &mut Vec<ImportCandidate>,
) -> Result<(), CommandError> {
    if depth > MAX_BATCH_DEPTH || candidates.len() >= MAX_BATCH_FILES {
        return Ok(());
    }
    let mut entries = fs::read_dir(directory)?.collect::<Result<Vec<_>, _>>()?;
    entries.sort_by_key(std::fs::DirEntry::path);
    for entry in entries {
        if candidates.len() >= MAX_BATCH_FILES {
            break;
        }
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            collect_import_candidates(&path, depth + 1, candidates)?;
            continue;
        }
        if !file_type.is_file() || !has_audio_extension(&path) {
            continue;
        }
        let metadata = entry.metadata()?;
        candidates.push(ImportCandidate {
            name: path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("recording")
                .to_owned(),
            path,
            sha256: None,
            library_id: None,
            size_bytes: metadata.len(),
        });
    }
    Ok(())
}

fn has_audio_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase)
        .is_some_and(|extension| AUDIO_EXTENSIONS.contains(&extension.as_str()))
}

pub fn active_library(app: &AppHandle) -> Result<Option<CestaLibrary>, CommandError> {
    let state = app.state::<ActiveLibraryState>();
    let mut cached = state.0.lock().map_err(|_| CommandError {
        code: "library_state_lock".into(),
        message: "Active Library state lock was poisoned.".into(),
    })?;
    if let Some(library) = cached.as_ref() {
        return Ok(Some(library.clone()));
    }
    let selection_path = active_library_selection_path(app)?;
    if !selection_path.exists() {
        return Ok(None);
    }
    let selection: ActiveLibrarySelection = serde_json::from_slice(&fs::read(&selection_path)?)
        .map_err(|error| CommandError {
            code: "invalid_library_selection".into(),
            message: error.to_string(),
        })?;
    let library = CestaLibrary::open(selection.path)?;
    *cached = Some(library.clone());
    Ok(Some(library))
}

/// Grants the webview read access to the media it shows: derivatives (previews, waveforms, edit
/// renders) and the content-addressed object store. Sidecars, the database, staging and uploads
/// stay outside the asset scope. Which file a record may show is checked again in the webview
/// (`libraryAudioUri`, `libraryAttachmentUri`): its own checksum or its own Asset's folder.
///
/// Note: Tauri v2's `fs::Scope::forbid_directory` permanently overrides `allow_directory` for the
/// lifetime of the process, so we do not call `forbid_directory` on library switch (which would
/// break switching back to a previously opened Library). Instead we verify canonical containment
/// of `derivatives` and `objects/sha256` inside `root` (preventing symlink escapes) and deduplicate
/// repeated grants per root.
pub fn allow_library_media(app: &AppHandle, root: &Path) -> Result<(), CommandError> {
    static GRANTED_ROOTS: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    let canonical_root = root.canonicalize()?;
    let mut granted = GRANTED_ROOTS
        .get_or_init(|| Mutex::new(HashSet::new()))
        .lock()
        .map_err(|_| CommandError {
            code: "asset_scope_lock".into(),
            message: "Asset protocol scope lock was poisoned.".into(),
        })?;
    if granted.contains(&canonical_root) {
        return Ok(());
    }
    let derivatives = canonical_root.join("derivatives");
    let objects = canonical_root.join("objects").join("sha256");
    for subdir in [&derivatives, &objects] {
        if subdir.exists() {
            let resolved = subdir.canonicalize()?;
            if !resolved.starts_with(&canonical_root) {
                return Err(CommandError {
                    code: "invalid_library_scope".into(),
                    message: "Library media directory resolves outside the Library root.".into(),
                });
            }
        }
    }
    let scope = app.asset_protocol_scope();
    scope.allow_directory(&derivatives, true)?;
    scope.allow_directory(&objects, true)?;
    granted.insert(canonical_root);
    Ok(())
}

fn required_library(app: &AppHandle) -> Result<CestaLibrary, CommandError> {
    active_library(app)?.ok_or_else(|| CommandError {
        code: "library_not_selected".into(),
        message: "Choose or create a Cesta Library folder before importing audio.".into(),
    })
}

fn remember_library(app: &AppHandle, root: &Path) -> Result<(), CommandError> {
    let path = active_library_selection_path(app)?;
    let parent = path.parent().ok_or_else(|| CommandError {
        code: "invalid_config_path".into(),
        message: "Cesta app configuration path has no parent.".into(),
    })?;
    fs::create_dir_all(parent)?;
    let selection = ActiveLibrarySelection {
        path: root.to_path_buf(),
    };
    let temporary = parent.join(format!(".{ACTIVE_LIBRARY_FILE}.tmp"));
    fs::write(
        &temporary,
        serde_json::to_vec_pretty(&selection).map_err(|error| CommandError {
            code: "json_error".into(),
            message: error.to_string(),
        })?,
    )?;
    fs::rename(temporary, path)?;
    Ok(())
}

fn active_library_selection_path(app: &AppHandle) -> Result<PathBuf, CommandError> {
    Ok(app.path().app_config_dir()?.join(ACTIVE_LIBRARY_FILE))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attachment_names_keep_any_script() {
        assert_eq!(
            sanitize_attachment_filename("Páramo de Chingaza — cuaderno.pdf").expect("name"),
            "Páramo de Chingaza — cuaderno.pdf"
        );
        assert_eq!(
            sanitize_attachment_filename("フィールド.HEIC").expect("name"),
            "フィールド.HEIC"
        );
        assert_eq!(
            sanitize_attachment_filename("../../etc/notes:1.txt").expect("name"),
            "notes-1.txt"
        );
        assert_eq!(
            sanitize_attachment_filename("C:\\Users\\a\\photo.heif").expect("name"),
            "photo.heif"
        );
    }

    #[test]
    fn attachment_names_need_an_accepted_type_and_a_stem() {
        assert!(sanitize_attachment_filename("program.exe").is_err());
        assert!(sanitize_attachment_filename(".png").is_err());
        assert!(
            sanitize_attachment_filename("bell\u{0007}.png").is_ok_and(|name| name == "bell.png")
        );
    }

    #[test]
    fn long_names_are_shortened_with_their_extension() {
        let name = format!("{}.jpeg", "ñ".repeat(400));
        let cleaned = sanitize_attachment_filename(&name).expect("name");
        assert_eq!(cleaned.chars().count(), MAX_FILENAME_CHARS);
        assert!(
            Path::new(&cleaned)
                .extension()
                .is_some_and(|extension| extension == "jpeg")
        );
    }

    #[test]
    fn recording_names_keep_accents_and_need_audio() {
        assert_eq!(
            sanitize_recording_filename("toma nocturna — río.wav").expect("name"),
            "toma nocturna — río.wav"
        );
        assert!(sanitize_recording_filename("take.png").is_err());
    }

    #[test]
    fn upload_limits_follow_the_purpose() {
        let (_, limit) = validated_purpose(UploadPurpose::Attachment {
            filename: "a.png".into(),
        })
        .expect("attachment");
        assert_eq!(limit, ATTACHMENT_MAX_BYTES);
        let (_, limit) = validated_purpose(UploadPurpose::Recording {
            filename: "a.wav".into(),
        })
        .expect("recording");
        assert_eq!(limit, MEDIA_MAX_BYTES);
        assert!(
            validated_purpose(UploadPurpose::BundleObject {
                extension: "wav".into(),
                sha256: "abc".into(),
            })
            .is_err()
        );
    }
}
