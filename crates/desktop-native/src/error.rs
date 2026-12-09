use std::path::PathBuf;

#[derive(Debug, thiserror::Error)]
pub enum CestaNativeError {
    #[error("library path is not a directory: {0}")]
    InvalidLibraryPath(PathBuf),
    #[error("source audio does not exist or is not a file: {0}")]
    InvalidSourcePath(PathBuf),
    #[error("unsupported or unsafe source extension: {0}")]
    UnsupportedExtension(String),
    #[error("library manifest is invalid: {0}")]
    InvalidLibraryManifest(String),
    #[error("sidecar is invalid: {0}")]
    InvalidSidecar(String),
    #[error("revision conflict for {id}: expected {expected}, current {actual}")]
    RevisionConflict {
        id: String,
        expected: i64,
        actual: i64,
    },
    #[error("required media tool `{tool}` is unavailable")]
    ToolUnavailable { tool: String },
    #[error("media tool `{tool}` failed: {message}")]
    ToolFailed { tool: String, message: String },
    #[error("the upload is larger than the {limit}-byte limit")]
    TooLarge { limit: u64 },
    #[error("checksum verification failed for {path}")]
    ChecksumMismatch { path: PathBuf },
    #[error("I/O error at {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("SQLite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),
}

impl CestaNativeError {
    pub fn io(path: impl Into<PathBuf>, source: std::io::Error) -> Self {
        Self::Io {
            path: path.into(),
            source,
        }
    }

    #[must_use]
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidLibraryPath(_) => "invalid_library_path",
            Self::InvalidSourcePath(_) => "invalid_source_path",
            Self::UnsupportedExtension(_) => "unsupported_extension",
            Self::InvalidLibraryManifest(_) => "invalid_library_manifest",
            Self::InvalidSidecar(_) => "invalid_sidecar",
            Self::RevisionConflict { .. } => "revision_conflict",
            Self::ToolUnavailable { .. } => "tool_unavailable",
            Self::ToolFailed { .. } => "tool_failed",
            Self::TooLarge { .. } => "too_large",
            Self::ChecksumMismatch { .. } => "checksum_mismatch",
            Self::Io { .. } => "io_error",
            Self::Sqlite(_) => "sqlite_error",
            Self::Json(_) => "json_error",
        }
    }
}

pub type Result<T> = std::result::Result<T, CestaNativeError>;
