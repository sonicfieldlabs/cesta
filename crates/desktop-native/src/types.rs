use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const LIBRARY_FORMAT_VERSION: &str = "0.1.0";
pub const INGEST_TOTAL_STEPS: u8 = 8;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SpatialGeometryScope {
    Exact,
    Public,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpatialBounds {
    pub west: f64,
    pub south: f64,
    pub east: f64,
    pub north: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpatialQuery {
    pub bounds: SpatialBounds,
    pub scope: SpatialGeometryScope,
    #[serde(default)]
    pub roles: Vec<String>,
    #[serde(default)]
    pub geometry_types: Vec<String>,
    pub text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryManifest {
    pub format_version: String,
    pub library_id: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryStatus {
    pub path: PathBuf,
    pub manifest: LibraryManifest,
    pub item_count: usize,
    pub pending_job_count: usize,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum IngestStage {
    Selected,
    Copying,
    Hashing,
    Inspecting,
    MetadataReady,
    GeneratingPreview,
    GeneratingVisuals,
    Ready,
    Failed,
}

impl IngestStage {
    #[must_use]
    pub const fn completed_steps(self) -> u8 {
        match self {
            Self::Selected => 1,
            Self::Copying => 2,
            Self::Hashing => 3,
            Self::Inspecting => 4,
            Self::MetadataReady => 5,
            Self::GeneratingPreview => 6,
            Self::GeneratingVisuals => 7,
            Self::Ready => 8,
            Self::Failed => 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IngestProgress {
    pub job_id: String,
    pub stage: IngestStage,
    pub completed_steps: u8,
    pub total_steps: u8,
    pub percent: f64,
    pub message: String,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolPaths {
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
    pub mediainfo: PathBuf,
}

impl Default for ToolPaths {
    fn default() -> Self {
        Self {
            ffmpeg: PathBuf::from("ffmpeg"),
            ffprobe: PathBuf::from("ffprobe"),
            mediainfo: PathBuf::from("mediainfo"),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestTarget {
    pub library_id: String,
    pub expected_revision: Option<i64>,
    pub asset_id: String,
    pub sidecar: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<IngestTarget>,
    pub source_path: PathBuf,
    pub workspace_id: String,
    pub project_id: String,
    pub activity_id: Option<String>,
    pub owner_user_id: String,
    pub created_by_user_id: String,
    #[serde(default)]
    pub recordist_actor_id: Option<String>,
    pub title: Option<String>,
    pub language: String,
    pub visibility: String,
    pub rights: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolReport {
    pub tool: String,
    pub status: String,
    pub version: Option<String>,
    pub data: Option<Value>,
    pub error_code: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactRecord {
    pub id: String,
    pub kind: String,
    pub relative_uri: String,
    pub absolute_path: PathBuf,
    pub mime_type: String,
    pub sha256: String,
    pub file_size_bytes: u64,
    pub tool_name: String,
    pub tool_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestJobRecord {
    pub id: String,
    pub state: String,
    pub stage: IngestStage,
    pub progress_percent: f64,
    pub attempt_count: u32,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub warnings: Vec<String>,
    pub tool_versions: BTreeMap<String, String>,
    pub output_artifact_ids: Vec<String>,
    pub created_at: String,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub source_name: Option<String>,
    pub retry_of_job_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestResult {
    pub item_id: String,
    pub asset_id: String,
    pub item_sidecar: Value,
    pub sidecar_path: PathBuf,
    pub original_path: PathBuf,
    pub original_sha256: String,
    pub artifacts: Vec<ArtifactRecord>,
    pub job: IngestJobRecord,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EditRenderStage {
    Queued,
    VerifyingSource,
    Analyzing,
    Rendering,
    Validating,
    Ready,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EditRenderProgress {
    pub recipe_id: String,
    pub stage: EditRenderStage,
    pub percent: f64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EditRenderResult {
    pub item_id: String,
    pub recipe_id: String,
    pub source_asset_id: String,
    pub asset_id: String,
    pub item_sidecar: Value,
    pub output_path: PathBuf,
    pub source_sha256: String,
    pub output_sha256: String,
    pub tool_versions: BTreeMap<String, String>,
}

#[derive(Debug, Clone)]
pub(crate) struct NormalizedAudioMetadata {
    pub container: Option<String>,
    pub codec: Option<String>,
    pub codec_long_name: Option<String>,
    pub duration_ms: Option<u64>,
    pub sample_rate_hz: Option<u32>,
    pub bit_depth: Option<u16>,
    pub channels: Option<u16>,
    pub channel_layout: Option<String>,
    pub format_long_name: Option<String>,
    pub format_tags: Value,
    pub stream_tags: Value,
}
