use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::error::{CestaNativeError, Result};
use crate::layout::{sync_directory, write_json_atomic};
use crate::types::{NormalizedAudioMetadata, ToolPaths, ToolReport};

pub(crate) struct Inspection {
    pub ffprobe: ToolReport,
    pub mediainfo: ToolReport,
    pub normalized: NormalizedAudioMetadata,
    pub tool_versions: BTreeMap<String, String>,
    pub warnings: Vec<String>,
}

const MAX_DIAGNOSTIC_BYTES: usize = 128 * 1024;
const MAX_METADATA_BYTES: usize = 8 * 1024 * 1024;

fn process_timeout() -> Duration {
    let milliseconds = std::env::var("CESTA_NATIVE_PROCESS_TIMEOUT_MS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|value| (1_000..=4 * 60 * 60 * 1_000).contains(value))
        .unwrap_or(30 * 60 * 1_000);
    Duration::from_millis(milliseconds)
}

fn capture_pipe(
    mut pipe: impl Read,
    limit: usize,
    keep_tail: bool,
) -> std::io::Result<(Vec<u8>, bool)> {
    let mut bytes = Vec::new();
    let mut overflow = false;
    let mut chunk = [0_u8; 8_192];
    loop {
        let count = pipe.read(&mut chunk)?;
        if count == 0 {
            break;
        }
        overflow |= bytes.len().saturating_add(count) > limit;
        if keep_tail {
            bytes.extend_from_slice(&chunk[..count]);
            if bytes.len() > limit {
                bytes.drain(..bytes.len() - limit);
            }
        } else if bytes.len() < limit {
            bytes.extend_from_slice(&chunk[..count.min(limit - bytes.len())]);
        }
    }
    Ok((bytes, overflow))
}

pub(crate) fn capture_tool_output(
    command: &mut Command,
    tool: &str,
    stdout_limit: usize,
) -> Result<Output> {
    capture_tool_output_with_timeout(command, tool, stdout_limit, process_timeout())
}

fn capture_tool_output_with_timeout(
    command: &mut Command,
    tool: &str,
    stdout_limit: usize,
    timeout: Duration,
) -> Result<Output> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|source| map_tool_spawn_error(tool, source))?;
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    let stdout_reader = std::thread::spawn(move || capture_pipe(stdout, stdout_limit, false));
    let stderr_reader =
        std::thread::spawn(move || capture_pipe(stderr, MAX_DIAGNOSTIC_BYTES, true));
    let started = Instant::now();
    let mut timed_out = false;
    let status = loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|source| CestaNativeError::io(tool, source))?
        {
            break status;
        }
        if started.elapsed() >= timeout {
            timed_out = true;
            let _ = child.kill();
            break child
                .wait()
                .map_err(|source| CestaNativeError::io(tool, source))?;
        }
        std::thread::sleep(Duration::from_millis(25));
    };
    let (stdout, stdout_overflow) = stdout_reader
        .join()
        .map_err(|_| CestaNativeError::ToolFailed {
            tool: tool.into(),
            message: "stdout reader failed".into(),
        })?
        .map_err(|source| CestaNativeError::io(tool, source))?;
    let (stderr, _) = stderr_reader
        .join()
        .map_err(|_| CestaNativeError::ToolFailed {
            tool: tool.into(),
            message: "stderr reader failed".into(),
        })?
        .map_err(|source| CestaNativeError::io(tool, source))?;
    if timed_out {
        return Err(CestaNativeError::ToolFailed {
            tool: tool.into(),
            message: format!(
                "process exceeded its {} ms timeout: {}",
                timeout.as_millis(),
                stderr_message(&stderr)
            ),
        });
    }
    if stdout_overflow {
        return Err(CestaNativeError::ToolFailed {
            tool: tool.into(),
            message: format!("process output exceeded {stdout_limit} bytes"),
        });
    }
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

pub(crate) fn inspect_audio(path: &Path, tools: &ToolPaths) -> Result<Inspection> {
    let ffprobe_version = tool_version(&tools.ffprobe, &["-version"])?;
    let ffprobe_output = capture_tool_output(
        Command::new(&tools.ffprobe)
            .args([
                OsStr::new("-v"),
                OsStr::new("error"),
                OsStr::new("-print_format"),
                OsStr::new("json"),
                OsStr::new("-show_format"),
                OsStr::new("-show_streams"),
                OsStr::new("-show_chapters"),
            ])
            .arg(path),
        "ffprobe",
        MAX_METADATA_BYTES,
    )?;
    if !ffprobe_output.status.success() {
        return Err(CestaNativeError::ToolFailed {
            tool: "ffprobe".into(),
            message: stderr_message(&ffprobe_output.stderr),
        });
    }
    let ffprobe_data: Value = serde_json::from_slice(&ffprobe_output.stdout).map_err(|error| {
        CestaNativeError::ToolFailed {
            tool: "ffprobe".into(),
            message: format!("invalid JSON output: {error}"),
        }
    })?;
    let normalized = normalize_ffprobe(&ffprobe_data);
    let ffprobe = ToolReport {
        tool: "ffprobe".into(),
        status: "complete".into(),
        version: Some(ffprobe_version.clone()),
        data: Some(ffprobe_data),
        error_code: None,
        message: None,
    };

    let mut warnings = Vec::new();
    let mediainfo = inspect_mediainfo(path, &tools.mediainfo);
    if mediainfo.status != "complete" {
        warnings.push(mediainfo.message.clone().unwrap_or_else(|| {
            "MediaInfo extraction is unavailable; ffprobe metadata was retained.".into()
        }));
    }

    let mut tool_versions = BTreeMap::new();
    tool_versions.insert("ffprobe".into(), ffprobe_version);
    if let Some(version) = &mediainfo.version {
        tool_versions.insert("mediainfo".into(), version.clone());
    }

    Ok(Inspection {
        ffprobe,
        mediainfo,
        normalized,
        tool_versions,
        warnings,
    })
}

pub(crate) fn ffmpeg_version(tools: &ToolPaths) -> Result<String> {
    tool_version(&tools.ffmpeg, &["-version"])
}

fn inspect_mediainfo(path: &Path, binary: &Path) -> ToolReport {
    let version = match tool_version(binary, &["--Version"]) {
        Ok(version) => Some(version),
        Err(CestaNativeError::ToolUnavailable { .. }) => {
            return ToolReport {
                tool: "mediainfo".into(),
                status: "unavailable".into(),
                version: None,
                data: None,
                error_code: Some("tool_unavailable".into()),
                message: Some("MediaInfo unavailable — import can continue.".into()),
            };
        }
        Err(error) => {
            return ToolReport {
                tool: "mediainfo".into(),
                status: "error".into(),
                version: None,
                data: None,
                error_code: Some(error.code().into()),
                message: Some(error.to_string()),
            };
        }
    };

    match capture_tool_output(
        Command::new(binary).arg("--Output=JSON").arg(path),
        "mediainfo",
        MAX_METADATA_BYTES,
    ) {
        Ok(output) if output.status.success() => match serde_json::from_slice(&output.stdout) {
            Ok(data) => ToolReport {
                tool: "mediainfo".into(),
                status: "complete".into(),
                version,
                data: Some(data),
                error_code: None,
                message: None,
            },
            Err(error) => ToolReport {
                tool: "mediainfo".into(),
                status: "error".into(),
                version,
                data: None,
                error_code: Some("invalid_json".into()),
                message: Some(format!("MediaInfo returned invalid JSON: {error}")),
            },
        },
        Ok(output) => ToolReport {
            tool: "mediainfo".into(),
            status: "error".into(),
            version,
            data: None,
            error_code: Some("tool_failed".into()),
            message: Some(format!(
                "MediaInfo failed but the original remains preserved: {}",
                stderr_message(&output.stderr)
            )),
        },
        Err(error) => ToolReport {
            tool: "mediainfo".into(),
            status: "error".into(),
            version,
            data: None,
            error_code: Some(error.code().into()),
            message: Some(format!("MediaInfo could not run: {error}")),
        },
    }
}

pub(crate) fn write_report(path: &Path, report: &ToolReport) -> Result<()> {
    write_json_atomic(path, &serde_json::to_value(report)?)
}

pub(crate) fn generate_preview(input: &Path, output: &Path, tools: &ToolPaths) -> Result<()> {
    run_ffmpeg_atomic(
        input,
        output,
        &[
            "-vn",
            "-map_metadata",
            "-1",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-movflags",
            "+faststart",
        ],
        tools,
    )
}

pub(crate) fn generate_waveform_image(
    input: &Path,
    output: &Path,
    tools: &ToolPaths,
) -> Result<()> {
    run_ffmpeg_atomic(
        input,
        output,
        &[
            "-filter_complex",
            "aformat=channel_layouts=mono,showwavespic=s=1400x180:colors=0x173b2b:scale=sqrt,format=rgba",
            "-frames:v",
            "1",
        ],
        tools,
    )
}

pub(crate) fn generate_spectrogram(input: &Path, output: &Path, tools: &ToolPaths) -> Result<()> {
    run_ffmpeg_atomic(
        input,
        output,
        &[
            "-lavfi",
            "showspectrumpic=s=1400x360:legend=disabled:color=intensity:scale=cbrt:gain=1",
            "-frames:v",
            "1",
        ],
        tools,
    )
}

pub(crate) fn generate_peaks(
    input: &Path,
    output: &Path,
    duration_ms: Option<u64>,
    source_sha256: &str,
    tools: &ToolPaths,
) -> Result<()> {
    generate_peaks_with_timeout(
        input,
        output,
        duration_ms,
        source_sha256,
        tools,
        process_timeout(),
    )
}

fn generate_peaks_with_timeout(
    input: &Path,
    output: &Path,
    _duration_ms: Option<u64>,
    source_sha256: &str,
    tools: &ToolPaths,
    timeout: Duration,
) -> Result<()> {
    const SAMPLE_RATE: usize = 8_000;

    let mut child = Command::new(&tools.ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-i"])
        .arg(input)
        .args(["-vn", "-ac", "1", "-ar", "8000", "-f", "f32le", "pipe:1"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|source| map_tool_spawn_error("ffmpeg", source))?;

    let stderr = child.stderr.take();
    let stderr_thread = std::thread::spawn(move || {
        stderr
            .and_then(|stream| capture_pipe(stream, MAX_DIAGNOSTIC_BYTES, true).ok())
            .map_or_else(Vec::new, |(bytes, _)| bytes)
    });

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| CestaNativeError::ToolFailed {
            tool: "ffmpeg".into(),
            message: "waveform process did not expose stdout".into(),
        })?;
    let peak_reader = std::thread::spawn(move || read_peak_stream(stdout));
    let started = Instant::now();
    let mut timed_out = false;
    let status = loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|source| CestaNativeError::io(input, source))?
        {
            break status;
        }
        if started.elapsed() >= timeout {
            timed_out = true;
            let _ = child.kill();
            break child
                .wait()
                .map_err(|source| CestaNativeError::io(input, source))?;
        }
        std::thread::sleep(Duration::from_millis(25));
    };
    let PeakStreamResult {
        sample_count: sample_index,
        resolutions,
        normalized_peaks,
    } = peak_reader
        .join()
        .map_err(|_| CestaNativeError::ToolFailed {
            tool: "ffmpeg".into(),
            message: "waveform reader failed".into(),
        })?
        .map_err(|source| CestaNativeError::io(input, source))?;
    let stderr = stderr_thread.join().unwrap_or_default();
    if timed_out {
        return Err(CestaNativeError::ToolFailed {
            tool: "ffmpeg".into(),
            message: format!(
                "waveform process exceeded its {} ms timeout: {}",
                timeout.as_millis(),
                stderr_message(&stderr)
            ),
        });
    }
    if !status.success() {
        return Err(CestaNativeError::ToolFailed {
            tool: "ffmpeg".into(),
            message: stderr_message(&stderr),
        });
    }

    let value = json!({
        "version": 1,
        "source_sha256": source_sha256,
        "sample_rate_hz": SAMPLE_RATE,
        "sample_count": sample_index,
        "channels": 1,
        "buckets": normalized_peaks.len(),
        "peaks": normalized_peaks,
        "resolutions": resolutions,
    });
    write_json_atomic(output, &value)
}

struct PeakStreamResult {
    sample_count: usize,
    resolutions: Vec<PeakResolution>,
    normalized_peaks: Vec<f64>,
}

fn read_peak_stream(stdout: impl Read) -> std::io::Result<PeakStreamResult> {
    const RESOLUTIONS: [usize; 3] = [256, 1_024, 4_096];
    const NORMALIZED_BUCKETS: usize = 240;
    let mut reader = BufReader::new(stdout);
    let mut accumulator = PeakAccumulator::new(4_096);
    let mut sample_index = 0_usize;
    let mut sample = [0_u8; 4];
    loop {
        match reader.read_exact(&mut sample) {
            Ok(()) => {
                let value = f32::from_le_bytes(sample).clamp(-1.0, 1.0);
                accumulator.push(value);
                sample_index += 1;
            }
            Err(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(error) => return Err(error),
        }
    }
    let resolutions = RESOLUTIONS
        .iter()
        .map(|&points| accumulator.finish_resolution(points))
        .collect::<Vec<_>>();
    let normalized_peaks = accumulator.finish_normalized_peaks(NORMALIZED_BUCKETS);
    Ok(PeakStreamResult {
        sample_count: sample_index,
        resolutions,
        normalized_peaks,
    })
}

pub(crate) fn sha256_file(path: &Path) -> Result<String> {
    let file = fs::File::open(path).map_err(|source| CestaNativeError::io(path, source))?;
    let mut reader = BufReader::new(file);
    let mut digest = Sha256::new();
    let mut buffer = vec![0_u8; 128 * 1_024].into_boxed_slice();
    loop {
        let read = reader
            .read(&mut buffer)
            .map_err(|source| CestaNativeError::io(path, source))?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(crate::ingest::hex_lower(&digest.finalize()))
}

fn run_ffmpeg_atomic<S: AsRef<OsStr>>(
    input: &Path,
    output: &Path,
    output_arguments: &[S],
    tools: &ToolPaths,
) -> Result<()> {
    let parent = output
        .parent()
        .ok_or_else(|| CestaNativeError::ToolFailed {
            tool: "ffmpeg".into(),
            message: format!("output path has no parent: {}", output.display()),
        })?;
    fs::create_dir_all(parent).map_err(|source| CestaNativeError::io(parent, source))?;
    let extension = output.extension().and_then(OsStr::to_str).unwrap_or("tmp");
    let temporary = parent.join(format!(
        ".{}.{}.{}",
        "cesta",
        uuid::Uuid::now_v7(),
        extension
    ));
    let output_result = capture_tool_output(
        Command::new(&tools.ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-y", "-i"])
            .arg(input)
            .args(output_arguments)
            .arg(&temporary),
        "ffmpeg",
        MAX_DIAGNOSTIC_BYTES,
    );
    let output_result = match output_result {
        Ok(output) => output,
        Err(error) => {
            let _ = fs::remove_file(&temporary);
            return Err(error);
        }
    };
    if !output_result.status.success() {
        let _ = fs::remove_file(&temporary);
        return Err(CestaNativeError::ToolFailed {
            tool: "ffmpeg".into(),
            message: stderr_message(&output_result.stderr),
        });
    }
    let generated =
        fs::File::open(&temporary).map_err(|source| CestaNativeError::io(&temporary, source))?;
    generated
        .sync_all()
        .map_err(|source| CestaNativeError::io(&temporary, source))?;
    fs::rename(&temporary, output).map_err(|source| CestaNativeError::io(output, source))?;
    sync_directory(parent)?;
    Ok(())
}

pub(crate) fn render_audio(
    input: &Path,
    output: &Path,
    output_arguments: &[String],
    tools: &ToolPaths,
) -> Result<()> {
    run_ffmpeg_atomic(input, output, output_arguments, tools)
}

fn tool_version(binary: &Path, arguments: &[&str]) -> Result<String> {
    let output = capture_tool_output(
        Command::new(binary).args(arguments),
        binary.to_string_lossy().as_ref(),
        MAX_DIAGNOSTIC_BYTES,
    )?;
    if !output.status.success() {
        return Err(CestaNativeError::ToolFailed {
            tool: binary.to_string_lossy().into_owned(),
            message: stderr_message(&output.stderr),
        });
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(stdout
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("unknown version")
        .trim()
        .to_owned())
}

fn map_tool_spawn_error(tool: &str, source: std::io::Error) -> CestaNativeError {
    if source.kind() == std::io::ErrorKind::NotFound {
        CestaNativeError::ToolUnavailable {
            tool: tool.to_owned(),
        }
    } else {
        CestaNativeError::Io {
            path: PathBuf::from(tool),
            source,
        }
    }
}

fn stderr_message(stderr: &[u8]) -> String {
    let message = String::from_utf8_lossy(stderr).trim().to_owned();
    if message.is_empty() {
        "process exited without diagnostic output".into()
    } else {
        message
    }
}

fn normalize_ffprobe(value: &Value) -> NormalizedAudioMetadata {
    let stream = value
        .get("streams")
        .and_then(Value::as_array)
        .and_then(|streams| {
            streams
                .iter()
                .find(|stream| stream.get("codec_type").and_then(Value::as_str) == Some("audio"))
        });
    let format = value.get("format");
    let duration = stream
        .and_then(|stream| stream.get("duration"))
        .or_else(|| format.and_then(|format| format.get("duration")))
        .and_then(Value::as_str)
        .and_then(|duration| duration.parse::<f64>().ok())
        .filter(|duration| duration.is_finite() && *duration >= 0.0)
        .and_then(|duration| std::time::Duration::try_from_secs_f64(duration).ok())
        .and_then(|duration| u64::try_from(duration.as_millis()).ok());
    let bit_depth = stream
        .and_then(|stream| stream.get("bits_per_raw_sample"))
        .and_then(Value::as_str)
        .and_then(|depth| depth.parse::<u16>().ok())
        .or_else(|| {
            stream
                .and_then(|stream| stream.get("bits_per_sample"))
                .and_then(Value::as_u64)
                .and_then(|depth| u16::try_from(depth).ok())
        });

    NormalizedAudioMetadata {
        container: format
            .and_then(|format| format.get("format_name"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
        codec: stream
            .and_then(|stream| stream.get("codec_name"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
        codec_long_name: stream
            .and_then(|stream| stream.get("codec_long_name"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
        duration_ms: duration,
        sample_rate_hz: stream
            .and_then(|stream| stream.get("sample_rate"))
            .and_then(Value::as_str)
            .and_then(|rate| rate.parse::<u32>().ok()),
        bit_depth,
        channels: stream
            .and_then(|stream| stream.get("channels"))
            .and_then(Value::as_u64)
            .and_then(|channels| u16::try_from(channels).ok()),
        channel_layout: stream
            .and_then(|stream| stream.get("channel_layout"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
        format_long_name: format
            .and_then(|format| format.get("format_long_name"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
        format_tags: format
            .and_then(|format| format.get("tags"))
            .cloned()
            .unwrap_or_else(|| json!({})),
        stream_tags: stream
            .and_then(|stream| stream.get("tags"))
            .cloned()
            .unwrap_or_else(|| json!({})),
    }
}

#[derive(Debug, Clone, Serialize)]
struct PeakResolution {
    points: usize,
    minimum: Vec<f32>,
    maximum: Vec<f32>,
}

/// Streaming peak envelope over a mono PCM stream of arbitrary length in bounded O(points) memory.
/// When the accumulated buckets reach `2 * max_buckets`, adjacent pairs fold via min/max and the
/// bucket stride doubles, so streams of any duration keep uniform time resolution without tail clamping.
struct PeakAccumulator {
    max_buckets: usize,
    min_buckets: Vec<f32>,
    max_buckets_vals: Vec<f32>,
    samples_per_bucket: usize,
    in_bucket: usize,
    cur_min: f32,
    cur_max: f32,
}

impl PeakAccumulator {
    fn new(max_buckets: usize) -> Self {
        let cap = max_buckets.max(1);
        Self {
            max_buckets: cap,
            min_buckets: Vec::with_capacity(cap * 2),
            max_buckets_vals: Vec::with_capacity(cap * 2),
            samples_per_bucket: 1,
            in_bucket: 0,
            cur_min: 0.0,
            cur_max: 0.0,
        }
    }

    fn push(&mut self, value: f32) {
        if self.in_bucket == 0 {
            self.cur_min = value;
            self.cur_max = value;
        } else {
            self.cur_min = self.cur_min.min(value);
            self.cur_max = self.cur_max.max(value);
        }
        self.in_bucket += 1;
        if self.in_bucket < self.samples_per_bucket {
            return;
        }
        self.min_buckets.push(self.cur_min);
        self.max_buckets_vals.push(self.cur_max);
        self.in_bucket = 0;
        self.cur_min = 0.0;
        self.cur_max = 0.0;
        if self.min_buckets.len() >= self.max_buckets * 2 {
            let mut write = 0;
            let len = self.min_buckets.len();
            let mut read = 0;
            while read < len {
                let min_a = self.min_buckets[read];
                let max_a = self.max_buckets_vals[read];
                let (merged_min, merged_max) = if read + 1 < len {
                    (
                        min_a.min(self.min_buckets[read + 1]),
                        max_a.max(self.max_buckets_vals[read + 1]),
                    )
                } else {
                    (min_a, max_a)
                };
                self.min_buckets[write] = merged_min;
                self.max_buckets_vals[write] = merged_max;
                write += 1;
                read += 2;
            }
            self.min_buckets.truncate(write);
            self.max_buckets_vals.truncate(write);
            self.samples_per_bucket = self.samples_per_bucket.saturating_mul(2);
        }
    }

    fn raw_slices(&self) -> (Vec<f32>, Vec<f32>) {
        let mut mins = self.min_buckets.clone();
        let mut maxs = self.max_buckets_vals.clone();
        if self.in_bucket > 0 {
            mins.push(self.cur_min);
            maxs.push(self.cur_max);
        }
        (mins, maxs)
    }

    fn finish_resolution(&self, points: usize) -> PeakResolution {
        let (mins, maxs) = self.raw_slices();
        if mins.is_empty() {
            return PeakResolution {
                points,
                minimum: vec![0.0; points],
                maximum: vec![0.0; points],
            };
        }
        let len = mins.len();
        let mut minimum = Vec::with_capacity(points);
        let mut maximum = Vec::with_capacity(points);
        for index in 0..points {
            let start = (index.saturating_mul(len)) / points;
            let end = (((index + 1).saturating_mul(len)) / points)
                .max(start + 1)
                .min(len);
            let mut lo = 0.0_f32;
            let mut hi = 0.0_f32;
            for cursor in start..end {
                lo = lo.min(mins[cursor]);
                hi = hi.max(maxs[cursor]);
            }
            minimum.push(lo);
            maximum.push(hi);
        }
        PeakResolution {
            points,
            minimum,
            maximum,
        }
    }

    fn finish_normalized_peaks(&self, buckets: usize) -> Vec<f64> {
        let (mins, maxs) = self.raw_slices();
        if mins.is_empty() {
            return Vec::new();
        }
        let len = mins.len();
        let count = buckets.min(len);
        let mut raw = Vec::with_capacity(count);
        let mut global_max = 0.0_f64;
        for index in 0..count {
            let start = (index.saturating_mul(len)) / count;
            let end = (((index + 1).saturating_mul(len)) / count)
                .max(start + 1)
                .min(len);
            let mut peak = 0.0_f64;
            for cursor in start..end {
                let mag = f64::from(mins[cursor].abs().max(maxs[cursor].abs()));
                if mag > peak {
                    peak = mag;
                }
            }
            if peak > global_max {
                global_max = peak;
            }
            raw.push(peak);
        }
        let scale = if global_max > 0.0 {
            1.0 / global_max
        } else {
            1.0
        };
        raw.into_iter()
            .map(|value| ((value * scale).min(1.0) * 1_000.0).round() / 1_000.0)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[cfg(unix)]
    #[test]
    fn captured_processes_have_output_and_time_limits() {
        let noisy = capture_tool_output_with_timeout(
            Command::new("/bin/echo").arg("a".repeat(100)),
            "echo",
            16,
            Duration::from_secs(2),
        );
        assert!(
            noisy
                .expect_err("stdout cap")
                .to_string()
                .contains("exceeded 16 bytes")
        );

        let started = Instant::now();
        let stalled = capture_tool_output_with_timeout(
            Command::new("/bin/sleep").arg("2"),
            "sleep",
            16,
            Duration::from_millis(100),
        );
        assert!(
            stalled
                .expect_err("timeout")
                .to_string()
                .contains("timeout")
        );
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn streaming_peak_accumulator_handles_long_streams_without_tail_clamping() {
        let mut acc = PeakAccumulator::new(256);
        // Push 1,000,000 samples (125 s at 8 kHz, well past the legacy 60 s fallback).
        // Put a loud pulse near 75% of the stream and quiet level everywhere else.
        let total = 1_000_000_usize;
        let pulse_at = 750_000_usize;
        for i in 0..total {
            let sample = if (pulse_at..pulse_at + 100).contains(&i) {
                0.9_f32
            } else {
                0.05_f32
            };
            acc.push(sample);
        }
        let res = acc.finish_resolution(256);
        assert_eq!(res.points, 256);
        assert_eq!(res.maximum.len(), 256);
        // Pulse around 75% => bucket ~192; final bucket 255 must stay quiet (no tail clamping).
        let peak_around_75: f32 = res.maximum[188..196]
            .iter()
            .copied()
            .fold(0.0_f32, f32::max);
        assert!(
            peak_around_75 > 0.85,
            "expected pulse near 75%, got {peak_around_75}"
        );
        assert!(
            res.maximum[255] < 0.1,
            "final bucket should stay quiet, got {}",
            res.maximum[255]
        );
        let normalized = acc.finish_normalized_peaks(240);
        assert_eq!(normalized.len(), 240);
        assert!(normalized[178..184].iter().any(|&v| (v - 1.0).abs() < 1e-3));
    }

    #[cfg(unix)]
    #[test]
    fn waveform_stream_has_a_wall_clock_deadline() {
        use std::os::unix::fs::PermissionsExt;

        let temporary = tempfile::tempdir().expect("temporary directory");
        let binary = temporary.path().join("stalled-ffmpeg");
        fs::write(&binary, b"#!/bin/sh\nexec /bin/sleep 2\n").expect("write executable");
        let mut permissions = fs::metadata(&binary).expect("metadata").permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&binary, permissions).expect("make executable");
        let tools = ToolPaths {
            ffmpeg: binary,
            ..ToolPaths::default()
        };
        let output = temporary.path().join("peaks.json");
        let started = Instant::now();
        let result = generate_peaks_with_timeout(
            Path::new("unused.wav"),
            &output,
            None,
            "unused",
            &tools,
            Duration::from_millis(100),
        );
        assert!(result.expect_err("timeout").to_string().contains("timeout"));
        assert!(started.elapsed() < Duration::from_secs(1));
        assert!(!output.exists());
    }

    #[cfg(unix)]
    #[test]
    fn parses_a_controlled_mediainfo_json_executable() {
        use std::os::unix::fs::PermissionsExt;

        let temporary = tempfile::tempdir().expect("temporary directory");
        let binary = temporary.path().join("mediainfo-fixture");
        let mut file = fs::File::create(&binary).expect("create fake mediainfo");
        file.write_all(
            br#"#!/bin/sh
if [ "$1" = "--Version" ]; then
  echo "MediaInfoLib - v25.04"
else
  echo '{"media":{"track":[{"@type":"General","Format":"Wave"}]}}'
fi
"#,
        )
        .expect("write fake mediainfo");
        let mut permissions = file.metadata().expect("metadata").permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&binary, permissions).expect("make executable");
        drop(file);

        let report = inspect_mediainfo(Path::new("unused.wav"), &binary);
        assert_eq!(report.status, "complete");
        assert_eq!(report.version.as_deref(), Some("MediaInfoLib - v25.04"));
        assert_eq!(
            report
                .data
                .as_ref()
                .and_then(|value| value.pointer("/media/track/0/Format"))
                .and_then(Value::as_str),
            Some("Wave")
        );
    }
}
