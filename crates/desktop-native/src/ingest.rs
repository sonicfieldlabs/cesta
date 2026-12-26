use std::fs;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::db;
use crate::error::{CestaNativeError, Result};
use crate::layout::{CestaLibrary, sync_directory, write_json_atomic};
use crate::media;
use crate::types::{
    ArtifactRecord, INGEST_TOTAL_STEPS, IngestProgress, IngestRequest, IngestResult, IngestStage,
    NormalizedAudioMetadata, ToolPaths,
};
use crate::{new_stable_id, now_iso};

pub type ProgressCallback<'a> = dyn Fn(IngestProgress) + Send + Sync + 'a;

#[derive(Debug, Clone, Default)]
pub struct IngestOptions {
    pub tools: ToolPaths,
}

impl CestaLibrary {
    /// Imports one audio file with the configured system media tools.
    ///
    /// # Errors
    ///
    /// Returns an error when the request is invalid, preservation or inspection fails, a required
    /// tool is unavailable, or the library cannot persist the resulting records.
    pub fn ingest_audio(&self, request: &IngestRequest) -> Result<IngestResult> {
        self.ingest_audio_with_options(request, &IngestOptions::default(), &|_| {})
    }

    /// Imports one audio file using explicit tool paths and reports durable stage progress.
    ///
    /// # Errors
    ///
    /// Returns an error when the request is invalid, preservation or inspection fails, a required
    /// tool is unavailable, or the library cannot persist the resulting records.
    pub fn ingest_audio_with_options(
        &self,
        request: &IngestRequest,
        options: &IngestOptions,
        progress: &ProgressCallback<'_>,
    ) -> Result<IngestResult> {
        self.ingest_audio_attempt(request, options, progress, None)
    }

    /// Retries a durable failed ingestion job using its preserved request.
    ///
    /// # Errors
    ///
    /// Returns an error when the job is not failed or retryable, its source is no longer
    /// available, or the new ingestion attempt fails.
    pub fn retry_ingest_job_with_options(
        &self,
        job_id: &str,
        options: &IngestOptions,
        progress: &ProgressCallback<'_>,
    ) -> Result<IngestResult> {
        let request = db::retryable_ingest_request(&self.connection()?, job_id)?;
        self.ingest_audio_attempt(&request, options, progress, Some(job_id))
    }

    fn ingest_audio_attempt(
        &self,
        request: &IngestRequest,
        options: &IngestOptions,
        progress: &ProgressCallback<'_>,
        retry_of_job_id: Option<&str>,
    ) -> Result<IngestResult> {
        let source = validate_source(&request.source_path)?;
        validate_request(request)?;
        // The folder/file drawer cannot authorize grants. Apply the same floor to
        // retries of older requests before recording a new attempt. Attaching
        // audio to an authored sidecar preserves that Item's own rights.
        let sanitized;
        let request = if request.target.is_none() {
            sanitized = IngestRequest {
                rights: ingest_rights(&request.rights),
                ..request.clone()
            };
            &sanitized
        } else {
            request
        };
        let job_id = new_stable_id();
        let (item_id, asset_id) = if let Some(target) = &request.target {
            let id = target.sidecar["id"].as_str().unwrap_or_default();
            if target.library_id != self.manifest().library_id
                || [id, &target.asset_id]
                    .iter()
                    .any(|id| !id.starts_with("urn:uuid:") || uuid::Uuid::parse_str(id).is_err())
                || target.sidecar["project_id"] != request.project_id
                || target.sidecar["workspace_id"] != request.workspace_id
                || target.sidecar["owner_user_id"] != request.owner_user_id
            {
                return Err(CestaNativeError::InvalidSidecar(
                    "Ingest target does not match the Library or Item".into(),
                ));
            }
            db::check_ingest_target(&self.connection()?, target)?;
            (id.to_owned(), target.asset_id.clone())
        } else {
            (new_stable_id(), new_stable_id())
        };
        let created_at = now_iso();
        let resources = vec![item_id.clone(), asset_id.clone()];
        db::insert_ingest_job(
            &self.connection()?,
            &job_id,
            &resources,
            &created_at,
            INGEST_TOTAL_STEPS,
            request,
            retry_of_job_id,
        )?;

        let mut stage = IngestStage::Selected;
        let mut warnings = Vec::new();
        emit_progress(
            self,
            progress,
            &job_id,
            stage,
            2.0,
            "Audio selected for local import.",
            &warnings,
        )?;

        let result = run_ingest(
            self,
            request,
            options,
            progress,
            &job_id,
            &item_id,
            &asset_id,
            &created_at,
            &source,
            &mut stage,
            &mut warnings,
        );

        match result {
            Ok(result) => Ok(result),
            Err(error) => {
                let completed_at = now_iso();
                let _ = db::fail_ingest_job(
                    &self.connection()?,
                    &job_id,
                    stage,
                    error.code(),
                    &error.to_string(),
                    &warnings,
                    &completed_at,
                );
                progress(IngestProgress {
                    job_id,
                    stage: IngestStage::Failed,
                    completed_steps: stage.completed_steps(),
                    total_steps: INGEST_TOTAL_STEPS,
                    percent: 0.0,
                    message: error.to_string(),
                    warnings,
                });
                Err(error)
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
#[allow(clippy::too_many_lines)]
fn run_ingest(
    library: &CestaLibrary,
    request: &IngestRequest,
    options: &IngestOptions,
    progress: &ProgressCallback<'_>,
    job_id: &str,
    item_id: &str,
    asset_id: &str,
    created_at: &str,
    source: &Path,
    stage: &mut IngestStage,
    warnings: &mut Vec<String>,
) -> Result<IngestResult> {
    // Reject unsupported extensions before any bytes are copied so a large
    // rejected source never occupies staging space.
    let extension = safe_extension(source)?;
    *stage = IngestStage::Copying;
    emit_progress(
        library,
        progress,
        job_id,
        *stage,
        8.0,
        "Copying the original without modification.",
        warnings,
    )?;
    let partial = library.job_partial_path(job_id);
    // Every error path between the copy and the rename into the
    // content-addressed store must discard the staged partial; after a
    // successful promotion the file is gone and this drop is a no-op.
    let _partial_guard = PartialFileGuard(&partial);
    let original_size = source
        .metadata()
        .map_err(|source_error| CestaNativeError::io(source, source_error))?
        .len();
    let source_sha256 = copy_and_hash(source, &partial, original_size, |ratio| {
        progress(IngestProgress {
            job_id: job_id.to_owned(),
            stage: IngestStage::Copying,
            completed_steps: IngestStage::Copying.completed_steps(),
            total_steps: INGEST_TOTAL_STEPS,
            percent: 8.0 + ratio * 14.0,
            message: "Copying the original without modification.".into(),
            warnings: warnings.clone(),
        });
    })?;

    *stage = IngestStage::Hashing;
    emit_progress(
        library,
        progress,
        job_id,
        *stage,
        25.0,
        "Verifying SHA-256 for source and preserved copy.",
        warnings,
    )?;
    let object_path = library.object_path(&source_sha256, &extension);
    preserve_content_addressed_object(&partial, &object_path, &source_sha256)?;
    let source_after_copy = media::sha256_file(source)?;
    if source_after_copy != source_sha256 {
        return Err(CestaNativeError::ChecksumMismatch {
            path: source.to_path_buf(),
        });
    }
    let preserved_sha256 = media::sha256_file(&object_path)?;
    if preserved_sha256 != source_sha256 {
        return Err(CestaNativeError::ChecksumMismatch {
            path: object_path.clone(),
        });
    }

    *stage = IngestStage::Inspecting;
    emit_progress(
        library,
        progress,
        job_id,
        *stage,
        35.0,
        "Inspecting technical and embedded metadata.",
        warnings,
    )?;
    let inspection = media::inspect_audio(&object_path, &options.tools)?;
    warnings.extend(inspection.warnings.iter().cloned());
    let derivative_directory = library.derivative_directory(asset_id);
    fs::create_dir_all(&derivative_directory)
        .map_err(|source_error| CestaNativeError::io(&derivative_directory, source_error))?;
    let ffprobe_report_path = derivative_directory.join("ffprobe.json");
    let mediainfo_report_path = derivative_directory.join("mediainfo.json");
    media::write_report(&ffprobe_report_path, &inspection.ffprobe)?;
    media::write_report(&mediainfo_report_path, &inspection.mediainfo)?;

    *stage = IngestStage::MetadataReady;
    emit_progress(
        library,
        progress,
        job_id,
        *stage,
        52.0,
        "Technical metadata and raw reports are ready.",
        warnings,
    )?;

    let mut tool_versions = inspection.tool_versions.clone();
    let ffmpeg_version = match media::ffmpeg_version(&options.tools) {
        Ok(version) => {
            tool_versions.insert("ffmpeg".into(), version.clone());
            Some(version)
        }
        Err(error) => {
            warnings.push(format!(
                "FFmpeg derivatives are unavailable; the verified original and metadata remain preserved. {error}"
            ));
            None
        }
    };
    let mut artifacts = Vec::new();
    artifacts.push(artifact_from_existing(
        library,
        "raw_ffprobe",
        &ffprobe_report_path,
        "application/json",
        "ffprobe",
        inspection.ffprobe.version.as_deref().unwrap_or("unknown"),
    )?);
    artifacts.push(artifact_from_existing(
        library,
        "raw_mediainfo",
        &mediainfo_report_path,
        "application/json",
        "mediainfo",
        inspection
            .mediainfo
            .version
            .as_deref()
            .unwrap_or("unavailable"),
    )?);

    if let Some(ffmpeg_version) = ffmpeg_version.as_deref() {
        *stage = IngestStage::GeneratingPreview;
        emit_progress(
            library,
            progress,
            job_id,
            *stage,
            64.0,
            "Generating listening preview, waveform peaks, and spectrogram.",
            warnings,
        )?;
        let preview_path = derivative_directory.join("preview.m4a");
        let peaks_path = derivative_directory.join("peaks.json");
        let waveform_path = derivative_directory.join("waveform.png");
        let spectrogram_path = derivative_directory.join("spectrogram.png");

        // All four FFmpeg derivatives read the immutable original and write disjoint files;
        // running them in parallel cuts desktop ingest latency across multi-core machines.
        let (preview_res, peaks_res, waveform_res, spectrogram_res) = std::thread::scope(|scope| {
            let preview_handle = scope
                .spawn(|| media::generate_preview(&object_path, &preview_path, &options.tools));
            let peaks_handle = scope.spawn(|| {
                media::generate_peaks(
                    &object_path,
                    &peaks_path,
                    inspection.normalized.duration_ms,
                    &source_sha256,
                    &options.tools,
                )
            });
            let waveform_handle = scope.spawn(|| {
                media::generate_waveform_image(&object_path, &waveform_path, &options.tools)
            });
            let spectrogram_handle = scope.spawn(|| {
                media::generate_spectrogram(&object_path, &spectrogram_path, &options.tools)
            });
            (
                preview_handle.join(),
                peaks_handle.join(),
                waveform_handle.join(),
                spectrogram_handle.join(),
            )
        });

        match preview_res {
            Ok(Ok(())) => artifacts.push(artifact_from_existing(
                library,
                "preview",
                &preview_path,
                "audio/mp4",
                "ffmpeg",
                ffmpeg_version,
            )?),
            Ok(Err(error)) => warnings.push(format!(
                "Preview generation failed; the verified original remains valid. {error}"
            )),
            Err(_) => warnings.push(
                "Preview generation worker panicked; the verified original remains valid.".into(),
            ),
        }

        *stage = IngestStage::GeneratingVisuals;
        emit_progress(
            library,
            progress,
            job_id,
            *stage,
            84.0,
            "Recording waveform peaks and spectrogram.",
            warnings,
        )?;
        match peaks_res {
            Ok(Ok(())) => artifacts.push(artifact_from_existing(
                library,
                "waveform_peaks",
                &peaks_path,
                "application/json",
                "ffmpeg",
                ffmpeg_version,
            )?),
            Ok(Err(error)) => warnings.push(format!("Waveform peak generation failed. {error}")),
            Err(_) => warnings.push("Waveform peak generation worker panicked.".into()),
        }
        match waveform_res {
            Ok(Ok(())) => artifacts.push(artifact_from_existing(
                library,
                "waveform_image",
                &waveform_path,
                "image/png",
                "ffmpeg",
                ffmpeg_version,
            )?),
            Ok(Err(error)) => warnings.push(format!("Waveform image generation failed. {error}")),
            Err(_) => warnings.push("Waveform image generation worker panicked.".into()),
        }
        match spectrogram_res {
            Ok(Ok(())) => artifacts.push(artifact_from_existing(
                library,
                "spectrogram",
                &spectrogram_path,
                "image/png",
                "ffmpeg",
                ffmpeg_version,
            )?),
            Ok(Err(error)) => warnings.push(format!("Spectrogram generation failed. {error}")),
            Err(_) => warnings.push("Spectrogram generation worker panicked.".into()),
        }
    }

    let analysis_path = derivative_directory.join("analysis.json");
    write_json_atomic(
        &analysis_path,
        &json!({
            "version": 1,
            "source_sha256": source_sha256,
            "technical": technical_json(&inspection.normalized),
            "warnings": warnings,
            "interpretation": null,
            "note": "Technical measurements are stored separately from listening records."
        }),
    )?;
    artifacts.push(artifact_from_existing(
        library,
        "analysis",
        &analysis_path,
        "application/json",
        "cesta-desktop-native",
        env!("CARGO_PKG_VERSION"),
    )?);

    let sidecar = build_sidecar(
        library,
        request,
        item_id,
        asset_id,
        created_at,
        &object_path,
        &source_sha256,
        original_size,
        &inspection.normalized,
        &inspection.ffprobe,
        &inspection.mediainfo,
        &artifacts,
        warnings,
    )?;
    let sidecar = match &request.target {
        Some(target) => finish_target(target, &sidecar)?,
        None => sidecar,
    };
    *stage = IngestStage::Ready;
    let completed_at = now_iso();
    let (sidecar, job) = db::finalize_ingest(
        library,
        &sidecar,
        request.target.as_ref(),
        item_id,
        asset_id,
        job_id,
        &artifacts,
        warnings,
        &tool_versions,
        created_at,
        &completed_at,
    )?;
    // Clean up temporary microphone recordings staged inside the Library after
    // preservation and DB commit succeed. Never remove user-chosen files outside
    // staging/recordings, and leave failed takes intact for retry.
    let staged_recordings = library.root().join("staging").join("recordings");
    if request.source_path.starts_with(&staged_recordings) {
        let _ = fs::remove_file(&request.source_path);
    }
    progress(IngestProgress {
        job_id: job_id.to_owned(),
        stage: *stage,
        completed_steps: stage.completed_steps(),
        total_steps: INGEST_TOTAL_STEPS,
        percent: 100.0,
        message: "Original, metadata, sidecar, preview, and visuals are ready.".to_owned(),
        warnings: warnings.clone(),
    });

    Ok(IngestResult {
        item_id: item_id.to_owned(),
        asset_id: asset_id.to_owned(),
        item_sidecar: sidecar,
        sidecar_path: library.item_sidecar_path(item_id),
        original_path: object_path,
        original_sha256: source_sha256,
        artifacts,
        job,
        warnings: warnings.clone(),
    })
}

fn emit_progress(
    library: &CestaLibrary,
    callback: &ProgressCallback<'_>,
    job_id: &str,
    stage: IngestStage,
    percent: f64,
    message: &str,
    warnings: &[String],
) -> Result<()> {
    db::update_ingest_job(&library.connection()?, job_id, stage, percent, warnings)?;
    callback(IngestProgress {
        job_id: job_id.to_owned(),
        stage,
        completed_steps: stage.completed_steps(),
        total_steps: INGEST_TOTAL_STEPS,
        percent,
        message: message.to_owned(),
        warnings: warnings.to_vec(),
    });
    Ok(())
}

// The UI supplies one complete revision, including the capture, markers and listening
// targets. Only the native inspection can supply the immutable original and its paths.
fn finish_target(target: &crate::IngestTarget, generated: &Value) -> Result<Value> {
    let mut next = target.sidecar.clone();
    let invalid = || {
        CestaNativeError::InvalidSidecar("Missing or mismatched staged original and capture".into())
    };
    let assets = next["audio_assets"].as_array_mut().ok_or_else(invalid)?;
    let index = assets
        .iter()
        .position(|a| a["id"] == target.asset_id)
        .ok_or_else(invalid)?;
    let staged = &assets[index];
    let original = &generated["audio_assets"][0];
    if staged["sha256"] != original["sha256"]
        || staged["file_size_bytes"] != original["file_size_bytes"]
        || staged["item_id"] != generated["id"]
        || staged["role"] != "original"
    {
        return Err(invalid());
    }
    let mut inspected = original.clone();
    inspected["original_filename"] = staged["original_filename"].clone();
    assets[index] = inspected;
    let capture = next["capture_events"]
        .as_array_mut()
        .and_then(|events| {
            events
                .iter_mut()
                .find(|c| c["asset_id"] == target.asset_id && c["item_id"] == generated["id"])
        })
        .ok_or_else(invalid)?;
    if capture.get("started_at").is_none()
        && let Some(start) = generated["capture_events"][0].get("started_at")
    {
        capture["started_at"] = start.clone();
    }
    if let Some(generated_derivatives) = generated["custom_fields"].get("cesta:derivatives") {
        let has_existing = next["custom_fields"]
            .get("cesta:derivatives")
            .and_then(Value::as_object)
            .is_some();
        if !has_existing {
            next["custom_fields"]["cesta:derivatives"] = generated_derivatives.clone();
        } else if let Some(generated_by_asset) = generated_derivatives
            .get("byAsset")
            .and_then(Value::as_object)
            && let Some(target_entry) = generated_by_asset.get(&target.asset_id)
            && let Some(existing_map) = next["custom_fields"]["cesta:derivatives"].as_object_mut()
        {
            let by_asset = existing_map
                .entry("byAsset".to_string())
                .or_insert_with(|| Value::Object(Map::new()));
            if let Some(by_asset_map) = by_asset.as_object_mut() {
                by_asset_map.insert(target.asset_id.clone(), target_entry.clone());
            }
        }
    }
    next["provenance"][format!("/audio_assets/{index}/sha256")] =
        generated["provenance"]["/audio_assets/0/sha256"].clone();
    Ok(next)
}

fn validate_request(request: &IngestRequest) -> Result<()> {
    for (name, value) in [
        ("workspace_id", &request.workspace_id),
        ("project_id", &request.project_id),
        ("owner_user_id", &request.owner_user_id),
        ("created_by_user_id", &request.created_by_user_id),
    ] {
        if !value.starts_with("urn:uuid:") {
            return Err(CestaNativeError::InvalidSidecar(format!(
                "{name} must be a stable UUID URN"
            )));
        }
    }
    if let Some(activity_id) = &request.activity_id
        && !activity_id.starts_with("urn:uuid:")
    {
        return Err(CestaNativeError::InvalidSidecar(
            "activity_id must be a stable UUID URN".into(),
        ));
    }
    if let Some(recordist_actor_id) = &request.recordist_actor_id
        && !recordist_actor_id.starts_with("urn:uuid:")
    {
        return Err(CestaNativeError::InvalidSidecar(
            "recordist_actor_id must be a stable UUID URN".into(),
        ));
    }
    if !matches!(request.language.as_str(), "en" | "es") {
        return Err(CestaNativeError::InvalidSidecar(
            "language must be `en` or `es`".into(),
        ));
    }
    if !request.rights.is_object() {
        return Err(CestaNativeError::InvalidSidecar(
            "rights must be an object".into(),
        ));
    }
    Ok(())
}

/// Removes the staged partial copy when ingestion leaves scope without
/// promoting it into the content-addressed store.
struct PartialFileGuard<'a>(&'a Path);

impl Drop for PartialFileGuard<'_> {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.0);
    }
}

fn validate_source(path: &Path) -> Result<PathBuf> {
    if !path.is_file() {
        return Err(CestaNativeError::InvalidSourcePath(path.to_path_buf()));
    }
    path.canonicalize()
        .map_err(|source| CestaNativeError::io(path, source))
}

fn safe_extension(path: &Path) -> Result<String> {
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| CestaNativeError::UnsupportedExtension("missing".into()))?;
    let allowed = [
        "wav", "bwf", "rf64", "aif", "aiff", "flac", "mp3", "m4a", "aac", "ogg", "opus", "webm",
        "mp4",
    ];
    if !allowed.contains(&extension.as_str()) {
        return Err(CestaNativeError::UnsupportedExtension(extension));
    }
    Ok(extension)
}

fn copy_and_hash(
    source: &Path,
    partial: &Path,
    size: u64,
    on_progress: impl Fn(f64),
) -> Result<String> {
    let input = fs::File::open(source).map_err(|error| CestaNativeError::io(source, error))?;
    let output = fs::File::create(partial).map_err(|error| CestaNativeError::io(partial, error))?;
    let mut reader = BufReader::new(input);
    let mut writer = BufWriter::new(output);
    let mut digest = Sha256::new();
    let mut buffer = vec![0_u8; 256 * 1_024].into_boxed_slice();
    let mut copied = 0_u64;
    loop {
        let read = reader
            .read(&mut buffer)
            .map_err(|error| CestaNativeError::io(source, error))?;
        if read == 0 {
            break;
        }
        writer
            .write_all(&buffer[..read])
            .map_err(|error| CestaNativeError::io(partial, error))?;
        digest.update(&buffer[..read]);
        copied = copied.saturating_add(u64::try_from(read).unwrap_or(0));
        let ten_thousandths = if size == 0 {
            10_000
        } else {
            let scaled = u128::from(copied.min(size)) * 10_000 / u128::from(size);
            u32::try_from(scaled).unwrap_or(10_000)
        };
        on_progress(f64::from(ten_thousandths) / 10_000.0);
    }
    writer
        .flush()
        .map_err(|error| CestaNativeError::io(partial, error))?;
    writer
        .get_ref()
        .sync_all()
        .map_err(|error| CestaNativeError::io(partial, error))?;
    Ok(hex_lower(&digest.finalize()))
}

/// Lower-case hexadecimal of a digest; sha2 0.11 outputs no longer implement `LowerHex`.
pub(crate) fn hex_lower(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut out, byte| {
            let _ = write!(out, "{byte:02x}");
            out
        })
}

fn preserve_content_addressed_object(partial: &Path, target: &Path, sha256: &str) -> Result<()> {
    let parent = target
        .parent()
        .ok_or_else(|| CestaNativeError::InvalidSourcePath(target.into()))?;
    fs::create_dir_all(parent).map_err(|error| CestaNativeError::io(parent, error))?;
    if target.exists() {
        if media::sha256_file(target)? != sha256 {
            return Err(CestaNativeError::ChecksumMismatch {
                path: target.to_path_buf(),
            });
        }
        fs::remove_file(partial).map_err(|error| CestaNativeError::io(partial, error))?;
        return Ok(());
    }
    fs::rename(partial, target).map_err(|error| CestaNativeError::io(target, error))?;
    let mut permissions = fs::metadata(target)
        .map_err(|error| CestaNativeError::io(target, error))?
        .permissions();
    permissions.set_readonly(true);
    fs::set_permissions(target, permissions)
        .map_err(|error| CestaNativeError::io(target, error))?;
    sync_directory(parent)?;
    Ok(())
}

fn artifact_from_existing(
    library: &CestaLibrary,
    kind: &str,
    path: &Path,
    mime_type: &str,
    tool_name: &str,
    tool_version: &str,
) -> Result<ArtifactRecord> {
    Ok(ArtifactRecord {
        id: new_stable_id(),
        kind: kind.into(),
        relative_uri: library.relative_uri(path)?,
        absolute_path: path.to_path_buf(),
        mime_type: mime_type.into(),
        sha256: media::sha256_file(path)?,
        file_size_bytes: fs::metadata(path)
            .map_err(|error| CestaNativeError::io(path, error))?
            .len(),
        tool_name: tool_name.into(),
        tool_version: tool_version.into(),
    })
}

#[allow(clippy::too_many_arguments)]
#[allow(clippy::too_many_lines)]
fn build_sidecar(
    library: &CestaLibrary,
    request: &IngestRequest,
    item_id: &str,
    asset_id: &str,
    created_at: &str,
    object_path: &Path,
    sha256: &str,
    file_size_bytes: u64,
    metadata: &NormalizedAudioMetadata,
    ffprobe: &crate::types::ToolReport,
    mediainfo: &crate::types::ToolReport,
    artifacts: &[ArtifactRecord],
    warnings: &[String],
) -> Result<Value> {
    let source_filename = request
        .source_path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("recording.wav");
    let title_from_filename = request
        .title
        .as_ref()
        .is_none_or(|title| title.trim().is_empty());
    let title = request
        .title
        .as_deref()
        .filter(|title| !title.trim().is_empty())
        .map(str::trim)
        .map_or_else(|| humanize_filename(source_filename), ToOwned::to_owned);
    let capture_event_id = new_stable_id();
    let storage_uri = library.relative_uri(object_path)?;
    let embedded_created_at = embedded_capture_datetime(&metadata.format_tags);
    let per_asset_map = artifacts
        .iter()
        .map(|artifact| {
            (
                artifact.kind.clone(),
                Value::String(artifact.relative_uri.clone()),
            )
        })
        .collect::<Map<_, _>>();
    let mut derivative_map = per_asset_map.clone();
    if !per_asset_map.is_empty() {
        let mut by_asset = Map::new();
        by_asset.insert(asset_id.to_string(), Value::Object(per_asset_map));
        derivative_map.insert("byAsset".to_string(), Value::Object(by_asset));
    }
    let extractor_name = if mediainfo.status == "complete" {
        "ffprobe + MediaInfo"
    } else {
        "ffprobe"
    };
    let extractor_version = ffprobe.version.clone().unwrap_or_else(|| "unknown".into());
    let mime_type = mime_guess::from_path(source_filename)
        .first_raw()
        .unwrap_or("audio/wav");

    let mut sidecar = json!({
        "$schema": "https://labs.sonicfield.org/cesta/schemas/0.1.0/item.schema.json",
        "@context": [
            "https://schema.org",
            "https://www.w3.org/ns/anno.jsonld",
            {
                "cesta": "https://labs.sonicfield.org/ns/cesta/",
                "dc": "http://purl.org/dc/terms/"
            }
        ],
        "schema_version": "0.1.0",
        "id": item_id,
        "workspace_id": request.workspace_id,
        "project_id": request.project_id,
        "activity_id": request.activity_id,
        "owner_user_id": request.owner_user_id,
        "created_by_user_id": request.created_by_user_id,
        "title": title,
        "summary": "",
        "status": "draft",
        "visibility": request.visibility,
        "derived_kind": "recording",
        "language": request.language,
        "tags": [],
        "custom_fields": {
            "cesta:derivatives": derivative_map,
            "cesta:ingest_warnings": warnings
        },
        "provenance": {
            "/title": {
                "source": if title_from_filename { "detected" } else { "user" },
                "source_field": if title_from_filename { "filesystem:filename" } else { "import_form:title" },
                "actor_id": if title_from_filename { Value::Null } else { Value::String(request.recordist_actor_id.clone().unwrap_or_else(||request.created_by_user_id.clone())) },
                "extractor": if title_from_filename { Value::String("cesta filename mapping".into()) } else { Value::Null },
                "accepted_by_user": !title_from_filename,
                "updated_at": created_at
            },
            "/audio_assets/0/sha256": {
                "source": "detected",
                "source_field": "source bytes",
                "extractor": "SHA-256",
                "extractor_version": "FIPS 180-4",
                "accepted_by_user": false,
                "updated_at": created_at
            }
        },
        "contributors": [{
            "actor_id": request.recordist_actor_id.as_ref().unwrap_or(&request.owner_user_id),
            "user_id": request.owner_user_id,
            "roles": ["recordist", "uploader"]
        }],
        "audio_assets": [{
            "id": asset_id,
            "item_id": item_id,
            "role": "original",
            "original_filename": source_filename,
            "storage_uri": storage_uri,
            "mime_type": mime_type,
            "container": metadata.container,
            "codec": metadata.codec,
            "file_size_bytes": file_size_bytes,
            "sha256": sha256,
            "duration_ms": metadata.duration_ms,
            "sample_rate_hz": metadata.sample_rate_hz,
            "bit_depth": metadata.bit_depth,
            "channels": metadata.channels,
            "channel_layout": metadata.channel_layout,
            "embedded_created_at": embedded_created_at,
            "embedded_metadata": {
                "format_long_name": metadata.format_long_name,
                "codec_long_name": metadata.codec_long_name,
                "format_tags": metadata.format_tags,
                "stream_tags": metadata.stream_tags
            },
            "raw_extraction": {
                "ffprobe": ffprobe,
                "mediainfo": mediainfo,
                "warnings": warnings
            },
            "extractor_name": extractor_name,
            "extractor_version": extractor_version,
            "ingest_status": "ready",
            "created_at": created_at
        }],
        "capture_events": [{
            "id": capture_event_id,
            "item_id": item_id,
            "asset_id": asset_id,
            "started_at": embedded_created_at,
            "recordist_identity_ids": [request.recordist_actor_id.as_ref().unwrap_or(&request.owner_user_id)],
            "equipment": {},
            "custom_fields": {},
            "created_at": created_at,
            "updated_at": created_at,
            "revision": 1
        }],
        "listening_records": [],
        "locations": [],
        "rights": request.rights,
        "created_at": created_at,
        "updated_at": created_at,
        "revision": 1
    });
    prune_null_object_fields(&mut sidecar);
    Ok(sidecar)
}

fn technical_json(metadata: &NormalizedAudioMetadata) -> Value {
    json!({
        "container": metadata.container,
        "codec": metadata.codec,
        "codec_long_name": metadata.codec_long_name,
        "duration_ms": metadata.duration_ms,
        "sample_rate_hz": metadata.sample_rate_hz,
        "bit_depth": metadata.bit_depth,
        "channels": metadata.channels,
        "channel_layout": metadata.channel_layout,
        "format_long_name": metadata.format_long_name
    })
}

fn embedded_capture_datetime(tags: &Value) -> Option<Value> {
    let date = tags
        .get("date")
        .or_else(|| tags.get("origination_date"))
        .and_then(Value::as_str)?;
    let time = tags
        .get("creation_time")
        .or_else(|| tags.get("origination_time"))
        .and_then(Value::as_str)
        .unwrap_or("00:00:00");
    let local = format!("{date}T{time}");
    Some(json!({
        "local": local,
        "source": "embedded_bwf",
        "confirmed": false,
        "raw": format!("{date} {time}")
    }))
}

fn humanize_filename(filename: &str) -> String {
    let stem = filename.rsplit_once('.').map_or(filename, |(stem, _)| stem);
    let words = stem
        .split(['_', '-'])
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let mut characters = words.chars();
    characters.next().map_or_else(
        || "Untitled recording".into(),
        |first| first.to_uppercase().collect::<String>() + characters.as_str(),
    )
}

fn prune_null_object_fields(value: &mut Value) {
    match value {
        Value::Object(object) => {
            object.retain(|_, child| !child.is_null());
            for child in object.values_mut() {
                prune_null_object_fields(child);
            }
        }
        Value::Array(values) => {
            for child in values {
                prune_null_object_fields(child);
            }
        }
        _ => {}
    }
}

/// Rights for a new Item: the licence is stored as an identifier, `all-rights-reserved` when none
/// was given.
fn ingest_rights(rights: &Value) -> Value {
    let mut rights = rights.clone();
    crate::license::normalize_rights_license(&mut rights, true);
    rights["publication_allowed"] = json!(false);
    rights["machine_processing_allowed"] = json!(false);
    rights["download_policy"] = json!("none");
    if !matches!(
        rights["consent_status"].as_str(),
        Some("unknown" | "pending" | "restricted" | "withdrawn")
    ) {
        rights["consent_status"] = json!("pending");
    }
    rights
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filename_fallback_is_readable_and_does_not_invent_context() {
        assert_eq!(
            humanize_filename("ANTIOQUIA_001_BWF.wav"),
            "ANTIOQUIA 001 BWF"
        );
        assert_eq!(humanize_filename("field-take.wav"), "Field take");
    }

    #[test]
    fn capture_time_from_bwf_remains_unconfirmed_without_a_timezone() {
        let value = embedded_capture_datetime(&json!({
            "date": "2026-08-09",
            "creation_time": "09:14:31"
        }))
        .expect("embedded date");
        assert_eq!(value["local"], "2026-08-09T09:14:31");
        assert_eq!(value["source"], "embedded_bwf");
        assert_eq!(value["confirmed"], false);
        assert!(value.get("utc").is_none());
    }
}
