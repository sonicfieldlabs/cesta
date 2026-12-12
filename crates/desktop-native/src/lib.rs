#![recursion_limit = "512"]

mod db;
mod editor;
mod error;
mod ingest;
mod layout;
mod license;
mod media;
mod types;
mod upload;

pub use error::{CestaNativeError, Result};
pub use ingest::{IngestOptions, ProgressCallback};
pub use layout::CestaLibrary;
pub use license::{DEFAULT_LICENSE, LICENSE_IDS, normalize_license, normalize_rights_license};
pub use types::{
    ArtifactRecord, EditRenderProgress, EditRenderResult, EditRenderStage, IngestJobRecord,
    IngestProgress, IngestRequest, IngestResult, IngestStage, IngestTarget, LibraryManifest,
    LibraryStatus, SpatialBounds, SpatialGeometryScope, SpatialQuery, ToolPaths,
};
pub use upload::{
    ATTACHMENT_MAX_BYTES, CompletedUpload, MEDIA_MAX_BYTES, ObjectUpload, StoredObject,
};

#[must_use]
pub fn new_stable_id() -> String {
    format!("urn:uuid:{}", uuid::Uuid::now_v7())
}

#[must_use]
pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
