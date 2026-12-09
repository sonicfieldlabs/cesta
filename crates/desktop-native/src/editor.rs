use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::process::Command;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::db;
use crate::error::{CestaNativeError, Result};
use crate::layout::CestaLibrary;
use crate::media;
use crate::types::{EditRenderProgress, EditRenderResult, EditRenderStage, ToolPaths};
use crate::{new_stable_id, now_iso};

pub type EditProgressCallback<'a> = dyn Fn(EditRenderProgress) + Send + Sync + 'a;

#[derive(Debug, Clone, Deserialize)]
struct Recipe {
    id: String,
    source_asset_id: String,
    version: u32,
    name: String,
    operations: Vec<Operation>,
    output: RecipeOutput,
}

#[derive(Debug, Clone, Deserialize)]
struct EqFilterStage {
    enabled: bool,
    frequency_hz: f64,
}

#[derive(Debug, Clone, Deserialize)]
struct EqPeakingBand {
    enabled: bool,
    frequency_hz: f64,
    gain_db: f64,
    q: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Operation {
    Trim {
        start_ms: f64,
        end_ms: f64,
    },
    FadeIn {
        duration_ms: f64,
        curve: String,
    },
    FadeOut {
        duration_ms: f64,
        curve: String,
    },
    Eq {
        highpass: EqFilterStage,
        bands: Vec<EqPeakingBand>,
        lowpass: EqFilterStage,
    },
    Gain {
        db: f64,
    },
    ChannelSelect {
        channels: Vec<u16>,
    },
    MonoDownmix {
        strategy: String,
    },
    PeakNormalize {
        target_dbfs: f64,
    },
    LoudnessNormalize {
        integrated_lufs: f64,
        true_peak_dbtp: f64,
        mode: String,
    },
}

#[derive(Debug, Clone, Deserialize)]
struct RecipeOutput {
    container: String,
    codec: Option<String>,
    sample_rate_policy: String,
    channel_policy: String,
}

impl CestaLibrary {
    /// Renders one immutable derivative from a validated recipe stored in an Item sidecar.
    ///
    /// # Errors
    ///
    /// Returns an error when the recipe/source is missing, the source checksum changes, `FFmpeg`
    /// cannot render the requested operations, the output fails inspection, or persistence fails.
    #[allow(clippy::too_many_lines)]
    pub fn render_edit_recipe(
        &self,
        item_sidecar: &Value,
        recipe_id: &str,
        expected_revision: i64,
        tools: &ToolPaths,
        progress: &EditProgressCallback<'_>,
    ) -> Result<EditRenderResult> {
        emit(
            progress,
            recipe_id,
            EditRenderStage::Queued,
            3.0,
            "Render queued without modifying the original.",
        );
        let mut sidecar = item_sidecar.clone();
        let item_id = string(&sidecar, "id")?;
        let revision = integer(&sidecar, "revision")?;
        if revision != expected_revision {
            return Err(CestaNativeError::RevisionConflict {
                id: item_id,
                expected: expected_revision,
                actual: revision,
            });
        }
        let recipe_value = array(&sidecar, "edit_recipes")?
            .iter()
            .find(|candidate| candidate.get("id").and_then(Value::as_str) == Some(recipe_id))
            .cloned()
            .ok_or_else(|| {
                CestaNativeError::InvalidSidecar(format!("missing Edit Recipe {recipe_id}"))
            })?;
        let recipe: Recipe = serde_json::from_value(recipe_value.clone())?;
        let source = array(&sidecar, "audio_assets")?
            .iter()
            .find(|candidate| {
                candidate.get("id").and_then(Value::as_str) == Some(recipe.source_asset_id.as_str())
            })
            .ok_or_else(|| {
                CestaNativeError::InvalidSidecar(format!(
                    "missing source Asset {}",
                    recipe.source_asset_id
                ))
            })?
            .clone();
        let source_uri = string(&source, "storage_uri")?;
        let source_path = self.resolve_relative(&source_uri)?;
        let recorded_sha256 = string(&source, "sha256")?;

        emit(
            progress,
            recipe_id,
            EditRenderStage::VerifyingSource,
            16.0,
            "Verifying the source checksum.",
        );
        let before_sha256 = media::sha256_file(&source_path)?;
        if before_sha256 != recorded_sha256 {
            return Err(CestaNativeError::ChecksumMismatch { path: source_path });
        }

        emit(
            progress,
            recipe_id,
            EditRenderStage::Analyzing,
            34.0,
            "Preparing filters and normalization measurements.",
        );
        let (mut filters, duration_ms, normalization) = compile_filters(&recipe, &source)?;
        match normalization {
            Some(Normalization::Peak(target)) => {
                let measured = detect_peak_db(&source_path, &filters, tools)?;
                filters.push(format!("volume={:.4}dB", target - measured));
            }
            Some(Normalization::Loudness {
                integrated_lufs,
                true_peak_dbtp,
            }) => {
                let measurement = analyze_loudness(
                    &source_path,
                    &filters,
                    integrated_lufs,
                    true_peak_dbtp,
                    tools,
                )?;
                filters.push(format!(
                    "loudnorm=I={integrated_lufs}:TP={true_peak_dbtp}:LRA=11:measured_I={}:measured_TP={}:measured_LRA={}:measured_thresh={}:offset={}:linear=true:print_format=summary",
                    measurement.input_i,
                    measurement.input_tp,
                    measurement.input_lra,
                    measurement.input_thresh,
                    measurement.target_offset,
                ));
            }
            None => {}
        }

        let asset_id = new_stable_id();
        let extension = output_extension(&recipe.output.container)?;
        let filename = format!(
            "{}-v{}-{}.{}",
            safe_slug(&recipe.name),
            recipe.version,
            asset_id
                .trim_start_matches("urn:uuid:")
                .get(..8)
                .unwrap_or("render"),
            extension,
        );
        let output_directory = self
            .derivative_directory(&recipe.source_asset_id)
            .join("edits");
        let output_path = output_directory.join(&filename);
        // `loudnorm` resamples to 192 kHz internally; `preserve` must name the source rate.
        let source_sample_rate = if recipe.output.sample_rate_policy == "preserve" {
            match source
                .get("sample_rate_hz")
                .and_then(Value::as_u64)
                .and_then(|rate| u32::try_from(rate).ok())
            {
                Some(rate) => Some(rate),
                None => {
                    media::inspect_audio(&source_path, tools)?
                        .normalized
                        .sample_rate_hz
                }
            }
        } else {
            None
        };
        let arguments = render_arguments(&recipe.output, &filters, source_sample_rate)?;

        emit(
            progress,
            recipe_id,
            EditRenderStage::Rendering,
            63.0,
            "Rendering a new derivative with FFmpeg.",
        );
        media::render_audio(&source_path, &output_path, &arguments, tools)?;

        let persist_result = (|| {
            emit(
                progress,
                recipe_id,
                EditRenderStage::Validating,
                87.0,
                "Validating and hashing the rendered derivative.",
            );
            let after_sha256 = media::sha256_file(&source_path)?;
            if after_sha256 != before_sha256 {
                return Err(CestaNativeError::ChecksumMismatch {
                    path: source_path.clone(),
                });
            }
            let output_sha256 = media::sha256_file(&output_path)?;
            let inspection = media::inspect_audio(&output_path, tools)?;
            let metadata = fs::metadata(&output_path)
                .map_err(|source_error| CestaNativeError::io(&output_path, source_error))?;
            let created_at = now_iso();
            let relative_uri = self.relative_uri(&output_path)?;
            let mime_type = output_mime(&recipe.output.container)?;
            let normalized = inspection.normalized;
            let asset = json!({
                "id": asset_id,
                "item_id": item_id,
                "role": "edited_derivative",
                "source_asset_id": recipe.source_asset_id,
                "edit_recipe_id": recipe.id,
                "original_filename": filename,
                "storage_uri": relative_uri,
                "mime_type": mime_type,
                "container": normalized.container.unwrap_or_else(|| recipe.output.container.clone()),
                "codec": normalized.codec.or_else(|| recipe.output.codec.clone()),
                "file_size_bytes": metadata.len(),
                "sha256": output_sha256,
                "duration_ms": normalized.duration_ms.or(duration_ms),
                "sample_rate_hz": normalized.sample_rate_hz,
                "bit_depth": normalized.bit_depth,
                "channels": normalized.channels,
                "channel_layout": normalized.channel_layout,
                "embedded_metadata": {},
                "raw_extraction": {
                    "renderer": {
                        "tool": "ffmpeg",
                        "version": inspection.tool_versions.get("ffprobe"),
                        "source_sha256": before_sha256,
                        "recipe_id": recipe.id,
                        "recipe": recipe_value,
                    },
                    "ffprobe": inspection.ffprobe,
                    "mediainfo": inspection.mediainfo,
                },
                "extractor_name": "ffmpeg/ffprobe",
                "extractor_version": inspection.tool_versions.get("ffprobe"),
                "ingest_status": "ready",
                "created_at": created_at,
            });
            sidecar
                .get_mut("audio_assets")
                .and_then(Value::as_array_mut)
                .ok_or_else(|| {
                    CestaNativeError::InvalidSidecar("audio_assets must be an array".into())
                })?
                .push(asset);
            sidecar["revision"] = Value::from(revision + 1);
            sidecar["updated_at"] = Value::from(created_at);
            let saved = db::persist_sidecar(self, &sidecar, Some(expected_revision))?;
            let mut tool_versions = BTreeMap::new();
            tool_versions.insert("ffmpeg".into(), media::ffmpeg_version(tools)?);
            if let Some(version) = inspection.tool_versions.get("ffprobe") {
                tool_versions.insert("ffprobe".into(), version.clone());
            }
            Ok(EditRenderResult {
                item_id,
                recipe_id: recipe.id,
                source_asset_id: recipe.source_asset_id,
                asset_id,
                item_sidecar: saved,
                output_path: output_path.clone(),
                source_sha256: before_sha256,
                output_sha256,
                tool_versions,
            })
        })();
        if persist_result.is_err() {
            let _ = fs::remove_file(&output_path);
        }
        let result = persist_result?;
        emit(
            progress,
            recipe_id,
            EditRenderStage::Ready,
            100.0,
            "Edited derivative is ready; the original checksum is unchanged.",
        );
        Ok(result)
    }
}

enum Normalization {
    Peak(f64),
    Loudness {
        integrated_lufs: f64,
        true_peak_dbtp: f64,
    },
}

fn compile_filters(
    recipe: &Recipe,
    source: &Value,
) -> Result<(Vec<String>, Option<u64>, Option<Normalization>)> {
    let mut filters = Vec::new();
    let mut duration_ms = source.get("duration_ms").and_then(Value::as_f64);
    let mut normalization = None;
    for operation in &recipe.operations {
        match operation {
            Operation::Trim { start_ms, end_ms } => {
                filters.push(format!(
                    "atrim=start={}:end={}",
                    seconds(*start_ms),
                    seconds(*end_ms)
                ));
                filters.push("asetpts=N/SR/TB".into());
                duration_ms = Some(end_ms - start_ms);
            }
            Operation::FadeIn { duration_ms, curve } => {
                filters.push(format!(
                    "afade=t=in:st=0:d={}:curve={}",
                    seconds(*duration_ms),
                    ffmpeg_fade_curve(curve)?
                ));
            }
            Operation::FadeOut {
                duration_ms: fade_ms,
                curve,
            } => {
                let total = duration_ms.ok_or_else(|| {
                    CestaNativeError::InvalidSidecar(
                        "fade-out requires a known source or trim duration".into(),
                    )
                })?;
                let start = (total - fade_ms).max(0.0);
                filters.push(format!(
                    "afade=t=out:st={}:d={}:curve={}",
                    seconds(start),
                    seconds(*fade_ms),
                    ffmpeg_fade_curve(curve)?
                ));
            }
            Operation::Eq {
                highpass,
                bands,
                lowpass,
            } => compile_eq_filters(highpass, bands, lowpass, &mut filters)?,
            Operation::Gain { db } => filters.push(format!("volume={db}dB")),
            Operation::ChannelSelect { channels } => {
                let mapping = channels
                    .iter()
                    .enumerate()
                    .map(|(output, input)| format!("c{output}=c{}", input.saturating_sub(1)))
                    .collect::<Vec<_>>()
                    .join("|");
                filters.push(format!("pan={}c|{mapping}", channels.len()));
            }
            Operation::MonoDownmix { strategy } => match strategy.as_str() {
                "average" => filters.push("aformat=channel_layouts=mono".into()),
                "left" => filters.push("pan=mono|c0=c0".into()),
                "right" => filters.push("pan=mono|c0=c1".into()),
                _ => {
                    return Err(CestaNativeError::InvalidSidecar(
                        "unsupported mono strategy".into(),
                    ));
                }
            },
            Operation::PeakNormalize { target_dbfs } => {
                normalization = Some(Normalization::Peak(*target_dbfs));
            }
            Operation::LoudnessNormalize {
                integrated_lufs,
                true_peak_dbtp,
                mode,
            } => {
                if mode != "two_pass" {
                    return Err(CestaNativeError::InvalidSidecar(
                        "loudness normalization must use two_pass mode".into(),
                    ));
                }
                normalization = Some(Normalization::Loudness {
                    integrated_lufs: *integrated_lufs,
                    true_peak_dbtp: *true_peak_dbtp,
                });
            }
        }
    }
    // The channel policy joins the chain before normalisation, so a mono or stereo output is
    // measured as it will be written (the `-ac` output option alone would downmix afterwards).
    match recipe.output.channel_policy.as_str() {
        "mono" => filters.push("aformat=channel_layouts=mono".into()),
        "stereo" => filters.push("aformat=channel_layouts=stereo".into()),
        _ => {}
    }
    Ok((
        filters,
        duration_ms.map(rounded_milliseconds).transpose()?,
        normalization,
    ))
}

const EQ_MAX_PEAKING_BANDS: usize = 6;

fn compile_eq_filters(
    highpass: &EqFilterStage,
    bands: &[EqPeakingBand],
    lowpass: &EqFilterStage,
    filters: &mut Vec<String>,
) -> Result<()> {
    // Same limit as `EQ_MAX_PEAKING_BANDS` in `@cesta/domain` and the recipe schema.
    if bands.len() > EQ_MAX_PEAKING_BANDS {
        return Err(CestaNativeError::InvalidSidecar(format!(
            "EQ operation supports at most {EQ_MAX_PEAKING_BANDS} peaking bands"
        )));
    }
    if highpass.enabled {
        let freq = validate_eq_frequency(highpass.frequency_hz)?;
        filters.push(format!("highpass=f={freq:.2}"));
    }
    for band in bands {
        if !band.enabled {
            continue;
        }
        let freq = validate_eq_frequency(band.frequency_hz)?;
        if !band.gain_db.is_finite() || !(-18.0..=18.0).contains(&band.gain_db) {
            return Err(CestaNativeError::InvalidSidecar(
                "EQ band gain must be between -18 and 18 dB".into(),
            ));
        }
        if !band.q.is_finite() || !(0.2..=12.0).contains(&band.q) {
            return Err(CestaNativeError::InvalidSidecar(
                "EQ band Q must be between 0.2 and 12".into(),
            ));
        }
        if band.gain_db.abs() > 1e-4 {
            filters.push(format!(
                "equalizer=f={freq:.2}:t=q:w={:.4}:g={:.4}",
                band.q, band.gain_db
            ));
        }
    }
    if lowpass.enabled {
        let freq = validate_eq_frequency(lowpass.frequency_hz)?;
        filters.push(format!("lowpass=f={freq:.2}"));
    }
    Ok(())
}

fn validate_eq_frequency(hz: f64) -> Result<f64> {
    if !hz.is_finite() || !(20.0..=20_000.0).contains(&hz) {
        return Err(CestaNativeError::InvalidSidecar(
            "EQ frequency must be between 20 and 20000 Hz".into(),
        ));
    }
    Ok(hz)
}

fn rounded_milliseconds(value: f64) -> Result<u64> {
    let duration =
        std::time::Duration::try_from_secs_f64(value.round() / 1_000.0).map_err(|_| {
            CestaNativeError::InvalidSidecar(
                "operation duration must be finite and non-negative".into(),
            )
        })?;
    u64::try_from(duration.as_millis()).map_err(|_| {
        CestaNativeError::InvalidSidecar("operation duration exceeds the supported range".into())
    })
}

fn render_arguments(
    output: &RecipeOutput,
    filters: &[String],
    source_sample_rate: Option<u32>,
) -> Result<Vec<String>> {
    let codec = match output.codec.as_deref() {
        Some(value) if allowed_codec(&output.container, value) => value.to_owned(),
        Some(_) => {
            return Err(CestaNativeError::InvalidSidecar(
                "unsupported output codec".into(),
            ));
        }
        None => default_codec(&output.container)?.into(),
    };
    let mut arguments = vec!["-vn".into(), "-map_metadata".into(), "-1".into()];
    if !filters.is_empty() {
        arguments.extend(["-af".into(), filters.join(",")]);
    }
    arguments.extend(["-c:a".into(), codec]);
    if output.sample_rate_policy != "preserve" {
        arguments.extend(["-ar".into(), output.sample_rate_policy.clone()]);
    } else if let Some(rate) = source_sample_rate {
        arguments.extend(["-ar".into(), rate.to_string()]);
    }
    match output.channel_policy.as_str() {
        "preserve" => {}
        "mono" => arguments.extend(["-ac".into(), "1".into()]),
        "stereo" => arguments.extend(["-ac".into(), "2".into()]),
        _ => {
            return Err(CestaNativeError::InvalidSidecar(
                "unsupported channel policy".into(),
            ));
        }
    }
    Ok(arguments)
}

fn analysis_output(
    input: &Path,
    filters: &[String],
    final_filter: &str,
    tools: &ToolPaths,
) -> Result<String> {
    let chain = filters
        .iter()
        .cloned()
        .chain([final_filter.to_owned()])
        .collect::<Vec<_>>()
        .join(",");
    let output = crate::media::capture_tool_output(
        Command::new(&tools.ffmpeg)
            .args(["-hide_banner", "-nostats", "-i"])
            .arg(input)
            .args(["-af", &chain, "-f", "null", "-"]),
        "ffmpeg",
        128 * 1024,
    )?;
    if !output.status.success() {
        return Err(CestaNativeError::ToolFailed {
            tool: "ffmpeg".into(),
            message: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
        });
    }
    Ok(String::from_utf8_lossy(&output.stderr).into_owned())
}

fn detect_peak_db(input: &Path, filters: &[String], tools: &ToolPaths) -> Result<f64> {
    let output = analysis_output(input, filters, "volumedetect", tools)?;
    output
        .lines()
        .find_map(|line| line.split("max_volume:").nth(1))
        .and_then(|value| value.trim().strip_suffix(" dB"))
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| CestaNativeError::ToolFailed {
            tool: "ffmpeg".into(),
            message: "peak analysis did not return max_volume".into(),
        })
}

#[derive(Deserialize)]
struct LoudnessMeasurement {
    input_i: String,
    input_tp: String,
    input_lra: String,
    input_thresh: String,
    target_offset: String,
}

fn analyze_loudness(
    input: &Path,
    filters: &[String],
    integrated_lufs: f64,
    true_peak_dbtp: f64,
    tools: &ToolPaths,
) -> Result<LoudnessMeasurement> {
    let output = analysis_output(
        input,
        filters,
        &format!("loudnorm=I={integrated_lufs}:TP={true_peak_dbtp}:LRA=11:print_format=json"),
        tools,
    )?;
    let start = output
        .rfind('{')
        .ok_or_else(|| CestaNativeError::ToolFailed {
            tool: "ffmpeg".into(),
            message: "loudness analysis returned no JSON".into(),
        })?;
    let end = output[start..]
        .find('}')
        .map(|index| start + index + 1)
        .ok_or_else(|| CestaNativeError::ToolFailed {
            tool: "ffmpeg".into(),
            message: "loudness analysis returned incomplete JSON".into(),
        })?;
    serde_json::from_str(&output[start..end]).map_err(Into::into)
}

/// Recipes come from user-editable sidecar JSON, so the curve name must be
/// allowlisted before it is interpolated into an ffmpeg filtergraph. The
/// domain enum's `linear` maps to ffmpeg's `tri` (ffmpeg has no `linear`).
fn ffmpeg_fade_curve(curve: &str) -> Result<&'static str> {
    match curve {
        "linear" | "tri" => Ok("tri"),
        "qsin" => Ok("qsin"),
        "exp" => Ok("exp"),
        other => Err(CestaNativeError::InvalidSidecar(format!(
            "unsupported fade curve: {other}"
        ))),
    }
}

fn seconds(milliseconds: f64) -> String {
    format!("{:.6}", milliseconds / 1_000.0)
}

fn output_extension(container: &str) -> Result<&'static str> {
    match container {
        "wav" => Ok("wav"),
        "flac" => Ok("flac"),
        "mp3" => Ok("mp3"),
        "m4a" => Ok("m4a"),
        "ogg" => Ok("ogg"),
        _ => Err(CestaNativeError::InvalidSidecar(
            "unsupported output container".into(),
        )),
    }
}

fn output_mime(container: &str) -> Result<&'static str> {
    match container {
        "wav" => Ok("audio/wav"),
        "flac" => Ok("audio/flac"),
        "mp3" => Ok("audio/mpeg"),
        "m4a" => Ok("audio/mp4"),
        "ogg" => Ok("audio/ogg"),
        _ => Err(CestaNativeError::InvalidSidecar(
            "unsupported output container".into(),
        )),
    }
}

fn default_codec(container: &str) -> Result<&'static str> {
    match container {
        "wav" => Ok("pcm_s24le"),
        "flac" => Ok("flac"),
        "mp3" => Ok("libmp3lame"),
        "m4a" => Ok("aac"),
        "ogg" => Ok("libopus"),
        _ => Err(CestaNativeError::InvalidSidecar(
            "unsupported output container".into(),
        )),
    }
}

fn allowed_codec(container: &str, codec: &str) -> bool {
    matches!(
        (container, codec),
        ("wav", "pcm_s16le" | "pcm_s24le" | "pcm_s32le" | "pcm_f32le")
            | ("flac", "flac")
            | ("mp3", "libmp3lame")
            | ("m4a", "aac")
            | ("ogg", "libopus" | "libvorbis")
    )
}

fn safe_slug(value: &str) -> String {
    let slug = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() {
                character.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect::<String>();
    let trimmed = slug
        .trim_matches('-')
        .split('-')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    if trimmed.is_empty() {
        "cesta-edit".into()
    } else {
        trimmed.chars().take(80).collect()
    }
}

fn emit(
    progress: &EditProgressCallback<'_>,
    recipe_id: &str,
    stage: EditRenderStage,
    percent: f64,
    message: &str,
) {
    progress(EditRenderProgress {
        recipe_id: recipe_id.to_owned(),
        stage,
        percent,
        message: message.into(),
    });
}

fn string(value: &Value, key: &str) -> Result<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| CestaNativeError::InvalidSidecar(format!("{key} must be a string")))
}

fn integer(value: &Value, key: &str) -> Result<i64> {
    value
        .get(key)
        .and_then(Value::as_i64)
        .ok_or_else(|| CestaNativeError::InvalidSidecar(format!("{key} must be an integer")))
}

fn array<'a>(value: &'a Value, key: &str) -> Result<&'a Vec<Value>> {
    value
        .get(key)
        .and_then(Value::as_array)
        .ok_or_else(|| CestaNativeError::InvalidSidecar(format!("{key} must be an array")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_domain_fade_curves_and_rejects_injection() {
        // The domain enum's `linear` is ffmpeg's `tri`; ffmpeg has no `linear`.
        assert_eq!(ffmpeg_fade_curve("linear").expect("linear maps"), "tri");
        assert_eq!(ffmpeg_fade_curve("qsin").expect("qsin maps"), "qsin");
        assert_eq!(ffmpeg_fade_curve("exp").expect("exp maps"), "exp");
        // Recipes come from user-editable sidecars, so anything that could
        // extend the filtergraph must be refused outright.
        assert!(ffmpeg_fade_curve("qsin,volumedetect").is_err());
        assert!(ffmpeg_fade_curve("").is_err());
    }

    #[test]
    fn compiles_bounded_filters_without_shell_fragments() {
        let recipe = Recipe {
            id: "urn:uuid:019c0000-0000-7000-8000-000000000801".into(),
            source_asset_id: "urn:uuid:019c0000-0000-7000-8000-000000000802".into(),
            version: 1,
            name: "Excerpt".into(),
            operations: vec![
                Operation::Trim {
                    start_ms: 100.0,
                    end_ms: 900.0,
                },
                Operation::FadeOut {
                    duration_ms: 100.0,
                    curve: "qsin".into(),
                },
                Operation::Gain { db: -1.5 },
            ],
            output: RecipeOutput {
                container: "wav".into(),
                codec: None,
                sample_rate_policy: "preserve".into(),
                channel_policy: "mono".into(),
            },
        };
        let source = json!({ "duration_ms": 1000 });
        let (filters, duration, normalization) = compile_filters(&recipe, &source).unwrap();
        assert_eq!(duration, Some(800));
        assert!(normalization.is_none());
        assert!(
            filters
                .join(",")
                .contains("afade=t=out:st=0.700000:d=0.100000")
        );
        let args = render_arguments(&recipe.output, &filters, None).unwrap();
        assert!(args.windows(2).any(|pair| pair == ["-ac", "1"]));
        let preserved = render_arguments(&recipe.output, &filters, Some(44_100)).unwrap();
        assert!(preserved.windows(2).any(|pair| pair == ["-ar", "44100"]));
        let chosen = RecipeOutput {
            sample_rate_policy: "48000".into(),
            ..recipe.output.clone()
        };
        let chosen_args = render_arguments(&chosen, &filters, Some(44_100)).unwrap();
        assert!(chosen_args.windows(2).any(|pair| pair == ["-ar", "48000"]));
        assert_eq!(chosen_args.iter().filter(|arg| *arg == "-ar").count(), 1);
    }

    #[test]
    fn compiles_parametric_eq_and_rejects_out_of_bounds_values() {
        let recipe = Recipe {
            id: "urn:uuid:019c0000-0000-7000-8000-000000000805".into(),
            source_asset_id: "urn:uuid:019c0000-0000-7000-8000-000000000806".into(),
            version: 1,
            name: "Wind cut".into(),
            operations: vec![Operation::Eq {
                highpass: EqFilterStage {
                    enabled: true,
                    frequency_hz: 100.0,
                },
                bands: vec![
                    EqPeakingBand {
                        enabled: true,
                        frequency_hz: 220.0,
                        gain_db: -2.5,
                        q: 1.4,
                    },
                    EqPeakingBand {
                        enabled: true,
                        frequency_hz: 1000.0,
                        gain_db: 0.0,
                        q: 1.0,
                    },
                ],
                lowpass: EqFilterStage {
                    enabled: true,
                    frequency_hz: 12_000.0,
                },
            }],
            output: RecipeOutput {
                container: "wav".into(),
                codec: None,
                sample_rate_policy: "preserve".into(),
                channel_policy: "preserve".into(),
            },
        };
        let source = json!({ "duration_ms": 1000 });
        let (filters, _, _) = compile_filters(&recipe, &source).expect("valid EQ compiles");
        assert_eq!(
            filters,
            vec![
                "highpass=f=100.00",
                "equalizer=f=220.00:t=q:w=1.4000:g=-2.5000",
                "lowpass=f=12000.00",
            ]
        );

        let invalid = Recipe {
            operations: vec![Operation::Eq {
                highpass: EqFilterStage {
                    enabled: true,
                    frequency_hz: 5.0,
                },
                bands: vec![],
                lowpass: EqFilterStage {
                    enabled: false,
                    frequency_hz: 16_000.0,
                },
            }],
            ..recipe
        };
        assert!(compile_filters(&invalid, &source).is_err());
    }
}
