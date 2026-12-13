use std::collections::HashSet;
use std::fs;
use std::path::Path;

use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde_json::Value;

use crate::error::{CestaNativeError, Result};
use crate::layout::{CestaLibrary, write_json_atomic};
use crate::now_iso;
use crate::types::{
    ArtifactRecord, IngestJobRecord, IngestRequest, IngestStage, SpatialGeometryScope, SpatialQuery,
};

const INGESTION_MIGRATION_VERSION: i64 = 1;
const INGESTION_MIGRATION_DESCRIPTION: &str = "local ingestion vertical slice";
const INGESTION_MIGRATION_SQL: &str = include_str!("../migrations/0001_local_ingestion.sql");
const LISTENING_MIGRATION_VERSION: i64 = 2;
const LISTENING_MIGRATION_DESCRIPTION: &str = "listening records and annotations";
const LISTENING_MIGRATION_SQL: &str = include_str!("../migrations/0002_listening_records.sql");
const SPATIAL_MIGRATION_VERSION: i64 = 3;
const SPATIAL_MIGRATION_DESCRIPTION: &str = "locations and R-Tree viewport indexes";
const SPATIAL_MIGRATION_SQL: &str = include_str!("../migrations/0003_spatial_index.sql");
const PUBLIC_SPATIAL_REBUILD_VERSION: i64 = 9;
const BATCH_MIGRATION_VERSION: i64 = 4;
const BATCH_MIGRATION_DESCRIPTION: &str = "batch workflows and retryable ingestion jobs";
const BATCH_MIGRATION_SQL: &str = include_str!("../migrations/0004_batch_jobs.sql");
const EDITING_MIGRATION_VERSION: i64 = 5;
const EDITING_MIGRATION_DESCRIPTION: &str = "non-destructive audio edit recipes";

const ASSET_IDENTITY_MIGRATION_VERSION: i64 = 6;
const ASSET_IDENTITY_MIGRATION_DESCRIPTION: &str = "scope asset uniqueness per item";
const EDITING_MIGRATION_SQL: &str = include_str!("../migrations/0005_audio_editing.sql");
const ASSET_IDENTITY_MIGRATION_SQL: &str =
    include_str!("../migrations/0006_per_item_asset_identity.sql");
const LISTENING_AUTHORSHIP_MIGRATION_VERSION: i64 = 7;
const LISTENING_AUTHORSHIP_MIGRATION_DESCRIPTION: &str =
    "listening authorship and additive revision lineage";
const LISTENING_AUTHORSHIP_MIGRATION_SQL: &str =
    include_str!("../migrations/0007_listening_authorship.sql");

pub(crate) fn open_connection(path: &Path) -> Result<Connection> {
    let connection = Connection::open(path)?;
    connection.pragma_update(None, "foreign_keys", true)?;
    connection.pragma_update(None, "journal_mode", "WAL")?;
    connection.pragma_update(None, "synchronous", "FULL")?;
    connection.pragma_update(None, "busy_timeout", 5_000_i64)?;
    Ok(connection)
}

pub(crate) fn migrate(connection: &mut Connection) -> Result<()> {
    let transaction = connection.transaction()?;
    transaction.execute_batch(INGESTION_MIGRATION_SQL)?;
    transaction.execute(
        "INSERT OR IGNORE INTO schema_migrations (version, description, applied_at) VALUES (?1, ?2, ?3)",
        params![
            INGESTION_MIGRATION_VERSION,
            INGESTION_MIGRATION_DESCRIPTION,
            now_iso()
        ],
    )?;
    transaction.execute_batch(LISTENING_MIGRATION_SQL)?;
    transaction.execute(
        "INSERT OR IGNORE INTO schema_migrations (version, description, applied_at) VALUES (?1, ?2, ?3)",
        params![
            LISTENING_MIGRATION_VERSION,
            LISTENING_MIGRATION_DESCRIPTION,
            now_iso()
        ],
    )?;
    let spatial_needs_backfill = transaction.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version = ?1)",
        [PUBLIC_SPATIAL_REBUILD_VERSION],
        |row| row.get::<_, bool>(0),
    )?;
    transaction.execute_batch(SPATIAL_MIGRATION_SQL)?;
    if spatial_needs_backfill {
        let mut statement = transaction
            .prepare("SELECT id, sidecar_json FROM items WHERE deleted_at IS NULL ORDER BY id")?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let item_id: String = row.get(0)?;
            let sidecar: String = row.get(1)?;
            replace_locations(&transaction, &item_id, &serde_json::from_str(&sidecar)?)?;
        }
        transaction.execute(
            "INSERT INTO schema_migrations (version, description, applied_at) VALUES (?1, ?2, ?3)",
            params![
                PUBLIC_SPATIAL_REBUILD_VERSION,
                "canonical public location grid",
                now_iso()
            ],
        )?;
    }
    transaction.execute(
        "INSERT OR IGNORE INTO schema_migrations (version, description, applied_at) VALUES (?1, ?2, ?3)",
        params![
            SPATIAL_MIGRATION_VERSION,
            SPATIAL_MIGRATION_DESCRIPTION,
            now_iso()
        ],
    )?;
    apply_versioned_migration(
        &transaction,
        BATCH_MIGRATION_VERSION,
        BATCH_MIGRATION_DESCRIPTION,
        BATCH_MIGRATION_SQL,
    )?;
    apply_versioned_migration(
        &transaction,
        EDITING_MIGRATION_VERSION,
        EDITING_MIGRATION_DESCRIPTION,
        EDITING_MIGRATION_SQL,
    )?;
    apply_versioned_migration(
        &transaction,
        ASSET_IDENTITY_MIGRATION_VERSION,
        ASSET_IDENTITY_MIGRATION_DESCRIPTION,
        ASSET_IDENTITY_MIGRATION_SQL,
    )?;
    apply_versioned_migration(
        &transaction,
        LISTENING_AUTHORSHIP_MIGRATION_VERSION,
        LISTENING_AUTHORSHIP_MIGRATION_DESCRIPTION,
        LISTENING_AUTHORSHIP_MIGRATION_SQL,
    )?;
    transaction.commit()?;
    Ok(())
}

fn apply_versioned_migration(
    transaction: &rusqlite::Transaction<'_>,
    version: i64,
    description: &str,
    sql: &str,
) -> Result<()> {
    let needs_migration = transaction.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version = ?1)",
        [version],
        |row| row.get::<_, bool>(0),
    )?;
    if needs_migration {
        transaction.execute_batch(sql)?;
        transaction.execute(
            "INSERT INTO schema_migrations (version, description, applied_at) VALUES (?1, ?2, ?3)",
            params![version, description, now_iso()],
        )?;
    }
    Ok(())
}

pub(crate) fn item_count(connection: &Connection) -> Result<usize> {
    let count = connection.query_row(
        "SELECT COUNT(*) FROM items WHERE deleted_at IS NULL",
        [],
        |row| row.get::<_, i64>(0),
    )?;
    usize::try_from(count)
        .map_err(|_| CestaNativeError::InvalidSidecar("negative item count".into()))
}

pub(crate) fn pending_job_count(connection: &Connection) -> Result<usize> {
    let count = connection.query_row(
        "SELECT COUNT(*) FROM jobs WHERE state IN ('queued', 'running')",
        [],
        |row| row.get::<_, i64>(0),
    )?;
    usize::try_from(count)
        .map_err(|_| CestaNativeError::InvalidSidecar("negative job count".into()))
}

pub(crate) fn list_item_sidecars(connection: &Connection) -> Result<Vec<Value>> {
    let mut statement = connection.prepare(
        "SELECT sidecar_json FROM items WHERE deleted_at IS NULL ORDER BY updated_at DESC",
    )?;
    let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
    rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
}

pub(crate) fn query_spatial_item_sidecars(
    connection: &Connection,
    query: &SpatialQuery,
) -> Result<Vec<Value>> {
    validate_spatial_query(query)?;
    let (rtree, geometry_type_column) = match query.scope {
        SpatialGeometryScope::Exact => ("location_exact_rtree", "exact_geometry_type"),
        SpatialGeometryScope::Public => ("location_public_rtree", "public_geometry_type"),
    };
    let longitude_predicate = if query.bounds.west <= query.bounds.east {
        "spatial.min_longitude <= ?1 AND spatial.max_longitude >= ?2"
    } else {
        // Antimeridian-crossing viewport: match either [west..180] or [-180..east].
        "((spatial.min_longitude <= 180.0 AND spatial.max_longitude >= ?2) \
          OR (spatial.min_longitude <= ?1 AND spatial.max_longitude >= -180.0))"
    };
    let sql = format!(
        "SELECT DISTINCT i.sidecar_json, i.updated_at
         FROM {rtree} AS spatial
         JOIN locations AS location ON location.spatial_id = spatial.spatial_id
         JOIN items AS i ON i.id = location.item_id
         WHERE {longitude_predicate}
           AND spatial.min_latitude <= ?3
           AND spatial.max_latitude >= ?4
           AND (?5 = '' OR instr(',' || ?5 || ',', ',' || location.role || ',') > 0)
           AND (?6 = '' OR instr(',' || ?6 || ',', ',' || location.{geometry_type_column} || ',') > 0)
           AND (?7 = '' OR lower(i.title || ' ' || i.summary || ' ' || location.label)
                LIKE '%' || lower(?7) || '%')
           AND i.deleted_at IS NULL
         ORDER BY i.updated_at DESC",
    );
    let roles = query.roles.join(",");
    let geometry_types = query.geometry_types.join(",");
    let text = query.text.as_deref().unwrap_or("").trim();
    let mut statement = connection.prepare(&sql)?;
    let rows = statement.query_map(
        params![
            query.bounds.east,
            query.bounds.west,
            query.bounds.north,
            query.bounds.south,
            roles,
            geometry_types,
            text,
        ],
        |row| row.get::<_, String>(0),
    )?;
    rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
}

fn validate_spatial_query(query: &SpatialQuery) -> Result<()> {
    const ROLES: &[&str] = &[
        "capture",
        "listening",
        "activity_route",
        "representative",
        "publication",
        "source_described",
        "other",
    ];
    const GEOMETRY_TYPES: &[&str] = &["Point", "LineString", "Polygon", "MultiPolygon"];

    let bounds = query.bounds;
    if ![bounds.west, bounds.south, bounds.east, bounds.north]
        .iter()
        .all(|coordinate| coordinate.is_finite())
        || bounds.west < -180.0
        || bounds.west > 180.0
        || bounds.east < -180.0
        || bounds.east > 180.0
        || bounds.south < -90.0
        || bounds.north > 90.0
        || bounds.south > bounds.north
    {
        return Err(CestaNativeError::InvalidSidecar(
            "spatial query bounds must be finite, ordered WGS84 coordinates".into(),
        ));
    }
    if query
        .roles
        .iter()
        .any(|role| !ROLES.contains(&role.as_str()))
        || query
            .geometry_types
            .iter()
            .any(|geometry_type| !GEOMETRY_TYPES.contains(&geometry_type.as_str()))
    {
        return Err(CestaNativeError::InvalidSidecar(
            "spatial query contains an unsupported role or geometry type".into(),
        ));
    }
    Ok(())
}

pub(crate) fn insert_ingest_job(
    connection: &Connection,
    job_id: &str,
    resource_ids: &[String],
    created_at: &str,
    total_steps: u8,
    request: &IngestRequest,
    retry_of_job_id: Option<&str>,
) -> Result<()> {
    connection.execute(
        "INSERT INTO jobs (
            id, type, resource_ids_json, state, stage, completed_steps, total_steps,
            progress_percent, attempt_count, warnings_json, tool_versions_json,
            output_artifact_ids_json, created_at, started_at, request_json, retry_of_job_id
         ) VALUES (?1, 'extract_metadata', ?2, 'running', 'selected', 1, ?3, 0, 1, '[]', '{}', '[]', ?4, ?4, ?5, ?6)",
        params![
            job_id,
            serde_json::to_string(resource_ids)?,
            i64::from(total_steps),
            created_at,
            serde_json::to_string(request)?,
            retry_of_job_id,
        ],
    )?;
    Ok(())
}

pub(crate) fn update_ingest_job(
    connection: &Connection,
    job_id: &str,
    stage: IngestStage,
    percent: f64,
    warnings: &[String],
) -> Result<()> {
    connection.execute(
        "UPDATE jobs SET stage = ?2, completed_steps = ?3, progress_percent = ?4, warnings_json = ?5 WHERE id = ?1",
        params![
            job_id,
            stage_name(stage),
            i64::from(stage.completed_steps()),
            percent,
            serde_json::to_string(warnings)?
        ],
    )?;
    Ok(())
}

fn complete_ingest_job_in_tx(
    transaction: &Transaction<'_>,
    job_id: &str,
    warnings: &[String],
    tool_versions: &std::collections::BTreeMap<String, String>,
    artifacts: &[ArtifactRecord],
    completed_at: &str,
) -> Result<()> {
    let artifact_ids = artifacts
        .iter()
        .map(|artifact| artifact.id.clone())
        .collect::<Vec<_>>();
    transaction.execute(
        "UPDATE jobs SET
            state = 'succeeded', stage = 'ready', completed_steps = total_steps,
            progress_percent = 100, warnings_json = ?2, tool_versions_json = ?3,
            output_artifact_ids_json = ?4, completed_at = ?5
         WHERE id = ?1",
        params![
            job_id,
            serde_json::to_string(warnings)?,
            serde_json::to_string(tool_versions)?,
            serde_json::to_string(&artifact_ids)?,
            completed_at
        ],
    )?;
    Ok(())
}

pub(crate) fn fail_ingest_job(
    connection: &Connection,
    job_id: &str,
    stage: IngestStage,
    error_code: &str,
    error_message: &str,
    warnings: &[String],
    completed_at: &str,
) -> Result<()> {
    connection.execute(
        "UPDATE jobs SET
            state = 'failed', stage = ?2, error_code = ?3, error_message = ?4,
            warnings_json = ?5, completed_at = ?6
         WHERE id = ?1",
        params![
            job_id,
            stage_name(stage),
            error_code,
            error_message,
            serde_json::to_string(warnings)?,
            completed_at
        ],
    )?;
    Ok(())
}

/// Fails every job left `running` by a process that died mid-work so it counts
/// as retryable instead of pending forever.
pub(crate) fn fail_interrupted_jobs(connection: &Connection, completed_at: &str) -> Result<usize> {
    connection
        .execute(
            "UPDATE jobs SET
                state = 'failed', error_code = 'interrupted',
                error_message = 'interrupted: application closed during processing',
                completed_at = ?1
             WHERE state = 'running'",
            [completed_at],
        )
        .map_err(Into::into)
}

fn job_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<IngestJobRecord> {
    let stage: String = row.get(2)?;
    let warnings: String = row.get(7)?;
    let tool_versions: String = row.get(8)?;
    let artifacts: String = row.get(9)?;
    let request_json: Option<String> = row.get(13)?;
    let source_name = request_json
        .as_deref()
        .and_then(|value| serde_json::from_str::<IngestRequest>(value).ok())
        .and_then(|request| {
            request
                .source_path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
        });
    Ok(IngestJobRecord {
        id: row.get(0)?,
        state: row.get(1)?,
        stage: parse_stage(&stage),
        progress_percent: row.get(3)?,
        attempt_count: row.get::<_, u32>(4)?,
        error_code: row.get(5)?,
        error_message: row.get(6)?,
        warnings: serde_json::from_str(&warnings).unwrap_or_default(),
        tool_versions: serde_json::from_str(&tool_versions).unwrap_or_default(),
        output_artifact_ids: serde_json::from_str(&artifacts).unwrap_or_default(),
        created_at: row.get(10)?,
        started_at: row.get(11)?,
        completed_at: row.get(12)?,
        source_name,
        retry_of_job_id: row.get(14)?,
    })
}

pub(crate) fn load_job(connection: &Connection, job_id: &str) -> Result<IngestJobRecord> {
    connection
        .query_row(
            "SELECT id, state, stage, progress_percent, attempt_count, error_code, error_message,
                warnings_json, tool_versions_json, output_artifact_ids_json,
                created_at, started_at, completed_at, request_json, retry_of_job_id
         FROM jobs WHERE id = ?1",
            [job_id],
            job_from_row,
        )
        .map_err(Into::into)
}

pub(crate) fn list_ingest_jobs(connection: &Connection) -> Result<Vec<IngestJobRecord>> {
    let mut statement = connection.prepare(
        "SELECT id, state, stage, progress_percent, attempt_count, error_code, error_message,
                warnings_json, tool_versions_json, output_artifact_ids_json,
                created_at, started_at, completed_at, request_json, retry_of_job_id
         FROM jobs ORDER BY created_at DESC, id",
    )?;
    let rows = statement.query_map([], job_from_row)?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(Into::into)
}

pub(crate) fn retryable_ingest_request(
    connection: &Connection,
    job_id: &str,
) -> Result<IngestRequest> {
    let value = connection
        .query_row(
            "SELECT request_json FROM jobs WHERE id = ?1 AND state = 'failed'",
            [job_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten()
        .ok_or_else(|| {
            CestaNativeError::InvalidSidecar(
                "only failed ingestion jobs with a preserved request can be retried".into(),
            )
        })?;
    Ok(serde_json::from_str(&value)?)
}

fn insert_derivatives_in_tx(
    transaction: &Transaction<'_>,
    item_id: &str,
    asset_id: &str,
    artifacts: &[ArtifactRecord],
    created_at: &str,
) -> Result<()> {
    for artifact in artifacts {
        transaction.execute(
            "INSERT INTO derivatives (
                id, item_id, source_asset_id, kind, relative_uri, mime_type,
                sha256, file_size_bytes, tool_name, tool_version, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(source_asset_id, kind) DO UPDATE SET
                id = excluded.id,
                relative_uri = excluded.relative_uri,
                mime_type = excluded.mime_type,
                sha256 = excluded.sha256,
                file_size_bytes = excluded.file_size_bytes,
                tool_name = excluded.tool_name,
                tool_version = excluded.tool_version,
                created_at = excluded.created_at",
            params![
                artifact.id,
                item_id,
                asset_id,
                artifact.kind,
                artifact.relative_uri,
                artifact.mime_type,
                artifact.sha256,
                i64::try_from(artifact.file_size_bytes).unwrap_or(i64::MAX),
                artifact.tool_name,
                artifact.tool_version,
                created_at,
            ],
        )?;
    }
    Ok(())
}

// Check both before processing and again under the SQLite writer lease.
pub(crate) fn check_ingest_target(
    connection: &Connection,
    target: &crate::IngestTarget,
) -> Result<()> {
    let item = SidecarFields::from_value(&target.sidecar)?;
    let current = connection
        .query_row(
            "SELECT revision,sidecar_json FROM items WHERE id=?1 AND deleted_at IS NULL",
            [&item.id],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()?;
    let actual = current.as_ref().map(|row| row.0);
    if actual != target.expected_revision || item.revision <= actual.unwrap_or(0) {
        return Err(CestaNativeError::RevisionConflict {
            id: item.id,
            expected: target.expected_revision.unwrap_or(0),
            actual: actual.unwrap_or(0),
        });
    }
    if let Some((_, json)) = current {
        let previous: Value = serde_json::from_str(&json)?;
        assert_preserved_history(&previous, &target.sidecar)?;
        for key in ["workspace_id", "project_id", "owner_user_id"] {
            if previous[key] != target.sidecar[key] {
                return Err(CestaNativeError::InvalidSidecar(
                    "Ingest cannot move an Item".into(),
                ));
            }
        }
    } else if connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM items WHERE id=?1)",
        [&item.id],
        |row| row.get::<_, bool>(0),
    )? {
        return Err(CestaNativeError::InvalidSidecar(
            "Item already archived".into(),
        ));
    }
    if connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM audio_assets WHERE id=?1)",
        [&target.asset_id],
        |row| row.get::<_, bool>(0),
    )? {
        return Err(CestaNativeError::InvalidSidecar(
            "Ingest Asset already exists".into(),
        ));
    }
    Ok(())
}

/// Atomically persists the ingested Item sidecar, its derived artifacts, and
/// the job completion state in a single `SQLite` transaction.
#[allow(clippy::too_many_arguments)]
pub(crate) fn finalize_ingest(
    library: &CestaLibrary,
    sidecar: &Value,
    target: Option<&crate::IngestTarget>,
    item_id: &str,
    asset_id: &str,
    job_id: &str,
    artifacts: &[ArtifactRecord],
    warnings: &[String],
    tool_versions: &std::collections::BTreeMap<String, String>,
    created_at: &str,
    completed_at: &str,
) -> Result<(Value, IngestJobRecord)> {
    let item = SidecarFields::from_value(sidecar)?;
    let mut connection = library.connection()?;
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if let Some(target) = target {
        check_ingest_target(&transaction, target)?;
    }
    let sidecar_path = library.item_sidecar_path(&item.id);
    let previous_bytes = if sidecar_path.exists() {
        Some(
            fs::read(&sidecar_path)
                .map_err(|source| CestaNativeError::io(&sidecar_path, source))?,
        )
    } else {
        None
    };
    write_item_rows(&transaction, &item, sidecar)?;
    insert_derivatives_in_tx(&transaction, item_id, asset_id, artifacts, created_at)?;
    complete_ingest_job_in_tx(
        &transaction,
        job_id,
        warnings,
        tool_versions,
        artifacts,
        completed_at,
    )?;
    write_json_atomic(&sidecar_path, sidecar)?;

    if let Err(error) = transaction.commit() {
        if let Some(previous) = previous_bytes {
            let previous_value: Value = serde_json::from_slice(&previous)?;
            let _ = write_json_atomic(&sidecar_path, &previous_value);
        } else {
            let _ = fs::remove_file(&sidecar_path);
        }
        return Err(error.into());
    }
    let job = load_job(&connection, job_id)?;
    Ok((sidecar.clone(), job))
}

fn stage_name(stage: IngestStage) -> &'static str {
    match stage {
        IngestStage::Selected => "selected",
        IngestStage::Copying => "copying",
        IngestStage::Hashing => "hashing",
        IngestStage::Inspecting => "inspecting",
        IngestStage::MetadataReady => "metadata_ready",
        IngestStage::GeneratingPreview => "generating_preview",
        IngestStage::GeneratingVisuals => "generating_visuals",
        IngestStage::Ready => "ready",
        IngestStage::Failed => "failed",
    }
}

fn parse_stage(stage: &str) -> IngestStage {
    match stage {
        "selected" => IngestStage::Selected,
        "copying" => IngestStage::Copying,
        "hashing" => IngestStage::Hashing,
        "inspecting" => IngestStage::Inspecting,
        "metadata_ready" => IngestStage::MetadataReady,
        "generating_preview" => IngestStage::GeneratingPreview,
        "generating_visuals" => IngestStage::GeneratingVisuals,
        "ready" => IngestStage::Ready,
        _ => IngestStage::Failed,
    }
}

fn assert_preserved_history(previous: &Value, next: &Value) -> Result<()> {
    let old_records = previous["listening_records"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let new_records = next["listening_records"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    for record in &old_records {
        let machine = record["authorship"] == "machine"
            || (record.get("authorship").is_none()
                && (record["actor_kind"] == "agent" || record["actor_kind"] == "hybrid"));
        let revised = old_records.iter().chain(&new_records).any(|candidate| {
            candidate
                .get("revises_record_id")
                .is_some_and(|id| id == &record["id"])
        });
        if (machine || revised) && !new_records.iter().any(|candidate| candidate == record) {
            return Err(CestaNativeError::InvalidSidecar(
                "Immutable Listening history cannot be changed or removed".into(),
            ));
        }
    }
    if let Some(assets) = previous["audio_assets"].as_array() {
        for original in assets.iter().filter(|asset| asset["role"] == "original") {
            let replacement = next["audio_assets"]
                .as_array()
                .and_then(|entries| entries.iter().find(|entry| entry["id"] == original["id"]));
            let Some(replacement) = replacement else {
                return Err(CestaNativeError::InvalidSidecar(
                    "Original Asset cannot be removed".into(),
                ));
            };
            for key in [
                "role",
                "sha256",
                "file_size_bytes",
                "storage_uri",
                "original_filename",
            ] {
                if original.get(key) != replacement.get(key) {
                    return Err(CestaNativeError::InvalidSidecar(
                        "Original Asset cannot be replaced".into(),
                    ));
                }
            }
        }
    }
    Ok(())
}

pub(crate) fn persist_sidecar(
    library: &CestaLibrary,
    sidecar: &Value,
    expected_revision: Option<i64>,
) -> Result<Value> {
    let item = SidecarFields::from_value(sidecar)?;
    let mut connection = library.connection()?;
    // Acquire the SQLite writer lease before reading the revision. Two handles
    // in this process must not both validate against the same old value.
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let current = transaction
        .query_row(
            "SELECT revision, sidecar_json FROM items WHERE id = ?1",
            [&item.id],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()?;

    if current.is_none()
        && let Some(expected) = expected_revision
    {
        return Err(CestaNativeError::RevisionConflict {
            id: item.id.clone(),
            expected,
            actual: 0,
        });
    }

    if let Some((actual_revision, current_json)) = &current {
        let previous: Value = serde_json::from_str(current_json)?;
        if let Some(expected) = expected_revision {
            if expected != *actual_revision {
                return Err(CestaNativeError::RevisionConflict {
                    id: item.id.clone(),
                    expected,
                    actual: *actual_revision,
                });
            }
            if previous == *sidecar {
                return Ok(previous);
            }
            if item.revision <= expected {
                return Err(CestaNativeError::InvalidSidecar(
                    "an edited sidecar must advance its revision".into(),
                ));
            }
            assert_preserved_history(&previous, sidecar)?;
        } else {
            if previous == *sidecar {
                return Ok(previous);
            }
            return Err(CestaNativeError::InvalidSidecar(
                "Sidecar import conflicts with an existing Item; explicit revision-checked save required".into()));
        }
    }

    let sidecar_path = library.item_sidecar_path(&item.id);
    let previous_bytes = if sidecar_path.exists() {
        Some(
            fs::read(&sidecar_path)
                .map_err(|source| CestaNativeError::io(&sidecar_path, source))?,
        )
    } else {
        None
    };
    write_item_rows(&transaction, &item, sidecar)?;

    write_json_atomic(&sidecar_path, sidecar)?;

    if let Err(error) = transaction.commit() {
        if let Some(previous) = previous_bytes {
            let previous_value: Value = serde_json::from_slice(&previous)?;
            let _ = write_json_atomic(&sidecar_path, &previous_value);
        } else {
            let _ = fs::remove_file(&sidecar_path);
        }
        return Err(error.into());
    }
    Ok(sidecar.clone())
}

/// `SQLite` is authoritative after a process crash between the atomic sidecar
/// rename and transaction commit. Restore any divergent file on next open.
pub(crate) fn reconcile_item_sidecars(
    library: &CestaLibrary,
    connection: &Connection,
) -> Result<()> {
    let mut statement = connection.prepare("SELECT id, sidecar_json FROM items")?;
    let rows = statement.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut indexed = HashSet::new();
    for row in rows {
        let (id, json) = row?;
        let expected: Value = serde_json::from_str(&json)?;
        let path = library.item_sidecar_path(&id);
        indexed.insert(path.clone());
        let matches = fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .is_some_and(|actual| actual == expected);
        if !matches {
            if path.exists() {
                let backup = library.root().join("backups").join(format!(
                    "item-sidecar-recovery-{}-{}.json",
                    id.replace(':', "_"),
                    uuid::Uuid::now_v7()
                ));
                fs::copy(&path, &backup).map_err(|source| CestaNativeError::io(&backup, source))?;
            }
            write_json_atomic(&path, &expected)?;
        }
    }
    let directory = library.root().join("sidecars/items");
    for entry in
        fs::read_dir(&directory).map_err(|source| CestaNativeError::io(&directory, source))?
    {
        let path = entry
            .map_err(|source| CestaNativeError::io(&directory, source))?
            .path();
        if path.extension().and_then(|extension| extension.to_str()) != Some("json")
            || indexed.contains(&path)
        {
            continue;
        }
        let backup = library.root().join("backups").join(format!(
            "uncommitted-item-sidecar-{}-{}.json",
            path.file_stem().unwrap_or_default().to_string_lossy(),
            uuid::Uuid::now_v7()
        ));
        fs::rename(&path, &backup).map_err(|source| CestaNativeError::io(&path, source))?;
    }
    Ok(())
}

fn upsert_item(transaction: &Transaction<'_>, item: &SidecarFields, sidecar: &Value) -> Result<()> {
    transaction.execute(
        "INSERT INTO items (
            id, workspace_id, project_id, activity_id, owner_user_id, created_by_user_id,
            title, summary, status, visibility, derived_kind, language, sidecar_json,
            revision, created_at, updated_at, deleted_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
         ON CONFLICT(id) DO UPDATE SET
            project_id = excluded.project_id,
            activity_id = excluded.activity_id,
            owner_user_id = excluded.owner_user_id,
            title = excluded.title,
            summary = excluded.summary,
            status = excluded.status,
            visibility = excluded.visibility,
            derived_kind = excluded.derived_kind,
            language = excluded.language,
            sidecar_json = excluded.sidecar_json,
            revision = excluded.revision,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at",
        params![
            item.id,
            item.workspace_id,
            item.project_id,
            item.activity_id,
            item.owner_user_id,
            item.created_by_user_id,
            item.title,
            item.summary,
            item.status,
            item.visibility,
            item.derived_kind,
            item.language,
            serde_json::to_string(sidecar)?,
            item.revision,
            item.created_at,
            item.updated_at,
            item.deleted_at,
        ],
    )?;
    Ok(())
}

fn replace_audio_assets(
    transaction: &Transaction<'_>,
    item_id: &str,
    sidecar: &Value,
) -> Result<()> {
    // Derivative rows cannot be rebuilt from the sidecar (it carries only a
    // kind -> uri map), and deleting the audio Assets would cascade over
    // them, so they are captured first and restored for every source Asset
    // the rewritten sidecar still contains.
    let preserved_derivatives = load_item_derivatives(transaction, item_id)?;
    transaction.execute("DELETE FROM derivatives WHERE item_id = ?1", [item_id])?;
    transaction.execute("DELETE FROM capture_events WHERE item_id = ?1", [item_id])?;
    clear_audio_assets(transaction, item_id)?;
    let mut pending = array(sidecar, "audio_assets")?.to_vec();
    while !pending.is_empty() {
        let previous_count = pending.len();
        let mut deferred = Vec::new();
        for asset in pending {
            let source_id = optional_string(&asset, "source_asset_id");
            let source_ready = match source_id {
                Some(ref id) => transaction.query_row(
                    "SELECT EXISTS(SELECT 1 FROM audio_assets WHERE id = ?1)",
                    [id],
                    |row| row.get::<_, bool>(0),
                )?,
                None => true,
            };
            if source_ready {
                insert_audio_asset(transaction, item_id, &asset)?;
            } else {
                deferred.push(asset);
            }
        }
        if deferred.len() == previous_count {
            return Err(CestaNativeError::InvalidSidecar(
                "audio Asset source lineage is cyclic or missing".into(),
            ));
        }
        pending = deferred;
    }
    restore_item_derivatives(transaction, item_id, &preserved_derivatives)?;
    Ok(())
}

struct StoredDerivative {
    id: String,
    source_asset_id: String,
    kind: String,
    relative_uri: String,
    mime_type: String,
    sha256: String,
    file_size_bytes: i64,
    tool_name: String,
    tool_version: String,
    created_at: String,
}

fn load_item_derivatives(
    transaction: &Transaction<'_>,
    item_id: &str,
) -> Result<Vec<StoredDerivative>> {
    let mut statement = transaction.prepare(
        "SELECT id, source_asset_id, kind, relative_uri, mime_type,
                sha256, file_size_bytes, tool_name, tool_version, created_at
         FROM derivatives WHERE item_id = ?1",
    )?;
    let rows = statement.query_map([item_id], |row| {
        Ok(StoredDerivative {
            id: row.get(0)?,
            source_asset_id: row.get(1)?,
            kind: row.get(2)?,
            relative_uri: row.get(3)?,
            mime_type: row.get(4)?,
            sha256: row.get(5)?,
            file_size_bytes: row.get(6)?,
            tool_name: row.get(7)?,
            tool_version: row.get(8)?,
            created_at: row.get(9)?,
        })
    })?;
    let mut derivatives = Vec::new();
    for row in rows {
        derivatives.push(row?);
    }
    Ok(derivatives)
}

fn restore_item_derivatives(
    transaction: &Transaction<'_>,
    item_id: &str,
    derivatives: &[StoredDerivative],
) -> Result<()> {
    for derivative in derivatives {
        let source_exists = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM audio_assets WHERE id = ?1)",
            [&derivative.source_asset_id],
            |row| row.get::<_, bool>(0),
        )?;
        // A derivative whose source Asset the sidecar no longer contains is
        // genuinely gone and stays deleted.
        if !source_exists {
            continue;
        }
        transaction.execute(
            "INSERT INTO derivatives (
                id, item_id, source_asset_id, kind, relative_uri, mime_type,
                sha256, file_size_bytes, tool_name, tool_version, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                derivative.id,
                item_id,
                derivative.source_asset_id,
                derivative.kind,
                derivative.relative_uri,
                derivative.mime_type,
                derivative.sha256,
                derivative.file_size_bytes,
                derivative.tool_name,
                derivative.tool_version,
                derivative.created_at,
            ],
        )?;
    }
    Ok(())
}

fn clear_audio_assets(transaction: &Transaction<'_>, item_id: &str) -> Result<()> {
    let mut remaining = transaction.query_row(
        "SELECT COUNT(*) FROM audio_assets WHERE item_id = ?1",
        [item_id],
        |row| row.get::<_, i64>(0),
    )?;
    while remaining > 0 {
        let deleted = transaction.execute(
            "DELETE FROM audio_assets
             WHERE item_id = ?1
               AND id NOT IN (
                 SELECT source_asset_id FROM audio_assets WHERE source_asset_id IS NOT NULL
               )",
            [item_id],
        )?;
        if deleted == 0 {
            return Err(CestaNativeError::InvalidSidecar(
                "stored audio Asset source lineage is cyclic".into(),
            ));
        }
        remaining = remaining.saturating_sub(i64::try_from(deleted).unwrap_or(i64::MAX));
    }
    Ok(())
}

fn insert_audio_asset(transaction: &Transaction<'_>, item_id: &str, asset: &Value) -> Result<()> {
    transaction.execute(
        "INSERT INTO audio_assets (
                id, item_id, role, source_asset_id, edit_recipe_id,
                original_filename, storage_uri, mime_type, container, codec,
                file_size_bytes, sha256, duration_ms, sample_rate_hz, bit_depth, channels,
                channel_layout, embedded_metadata_json, raw_extraction_json, extractor_name,
                extractor_version, ingest_status, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23)",
        params![
            string(asset, "id")?,
            item_id,
            string(asset, "role")?,
            optional_string(asset, "source_asset_id"),
            optional_string(asset, "edit_recipe_id"),
            string(asset, "original_filename")?,
            string(asset, "storage_uri")?,
            string(asset, "mime_type")?,
            optional_string(asset, "container"),
            optional_string(asset, "codec"),
            integer(asset, "file_size_bytes")?,
            string(asset, "sha256")?,
            optional_integer(asset, "duration_ms"),
            optional_integer(asset, "sample_rate_hz"),
            optional_integer(asset, "bit_depth"),
            optional_integer(asset, "channels"),
            optional_string(asset, "channel_layout"),
            serde_json::to_string(value(asset, "embedded_metadata")?)?,
            serde_json::to_string(value(asset, "raw_extraction")?)?,
            optional_string(asset, "extractor_name"),
            optional_string(asset, "extractor_version"),
            string(asset, "ingest_status")?,
            string(asset, "created_at")?,
        ],
    )?;
    Ok(())
}

fn clear_edit_recipes(transaction: &Transaction<'_>, item_id: &str) -> Result<()> {
    let ids = {
        let mut statement = transaction.prepare(
            "SELECT id FROM edit_recipes WHERE item_id = ?1 ORDER BY version DESC, id DESC",
        )?;
        statement
            .query_map([item_id], |row| row.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?
    };
    for id in ids {
        transaction.execute("DELETE FROM edit_recipes WHERE id = ?1", [id])?;
    }
    Ok(())
}

fn replace_edit_recipes(
    transaction: &Transaction<'_>,
    item_id: &str,
    sidecar: &Value,
) -> Result<()> {
    let mut recipes = sidecar
        .get("edit_recipes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    recipes.sort_by_key(|recipe| integer(recipe, "version").unwrap_or(i64::MAX));
    for recipe in recipes {
        transaction.execute(
            "INSERT INTO edit_recipes (
                id, family_id, item_id, source_asset_id, previous_version_id,
                version, name, recipe_json, created_by_user_id, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                string(&recipe, "id")?,
                string(&recipe, "family_id")?,
                item_id,
                string(&recipe, "source_asset_id")?,
                optional_string(&recipe, "previous_version_id"),
                integer(&recipe, "version")?,
                string(&recipe, "name")?,
                serde_json::to_string(&recipe)?,
                string(&recipe, "created_by_user_id")?,
                string(&recipe, "created_at")?,
            ],
        )?;
    }
    Ok(())
}

fn replace_capture_events(
    transaction: &Transaction<'_>,
    item_id: &str,
    sidecar: &Value,
) -> Result<()> {
    for event in array(sidecar, "capture_events")? {
        transaction.execute(
            "INSERT INTO capture_events (
                id, item_id, asset_id, started_at_json, location_id,
                recordist_identity_ids_json, equipment_json, field_context,
                custom_fields_json, revision, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                string(event, "id")?,
                item_id,
                string(event, "asset_id")?,
                event
                    .get("started_at")
                    .map(serde_json::to_string)
                    .transpose()?,
                optional_string(event, "location_id"),
                serde_json::to_string(value(event, "recordist_identity_ids")?)?,
                serde_json::to_string(value(event, "equipment")?)?,
                optional_string(event, "field_context"),
                serde_json::to_string(value(event, "custom_fields")?)?,
                integer(event, "revision")?,
                string(event, "created_at")?,
                string(event, "updated_at")?,
            ],
        )?;
    }
    Ok(())
}

fn clear_listening_records(transaction: &Transaction<'_>, item_id: &str) -> Result<()> {
    transaction.execute(
        "DELETE FROM annotations WHERE listening_record_id IN (
            SELECT id FROM listening_records WHERE item_id = ?1
        )",
        [item_id],
    )?;
    transaction.execute(
        "DELETE FROM listening_records WHERE item_id = ?1",
        [item_id],
    )?;
    Ok(())
}

fn replace_listening_records(
    transaction: &Transaction<'_>,
    item_id: &str,
    sidecar: &Value,
) -> Result<()> {
    for record in array(sidecar, "listening_records")? {
        let target = value(record, "target")?;
        transaction.execute(
            "INSERT INTO listening_records (
                id, item_id, target_type, target_asset_id, target_start_ms, target_end_ms,
                author_identity_id, actor_kind, authorship, revises_record_id, title, body,
                language, listened_at_json, location_id, method, context, visibility,
                epistemic_summary_json, agent_provenance_json, statements_json,
                custom_fields_json, revision, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13,
                ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25)",
            params![
                string(record, "id")?,
                item_id,
                string(target, "type")?,
                optional_string(target, "asset_id"),
                optional_integer(target, "start_ms"),
                optional_integer(target, "end_ms"),
                string(record, "author_identity_id")?,
                string(record, "actor_kind")?,
                optional_string(record, "authorship"),
                optional_string(record, "revises_record_id"),
                optional_string(record, "title"),
                string(record, "body")?,
                string(record, "language")?,
                record
                    .get("listened_at")
                    .map(serde_json::to_string)
                    .transpose()?,
                optional_string(record, "location_id"),
                optional_string(record, "method"),
                optional_string(record, "context"),
                string(record, "visibility")?,
                record
                    .get("epistemic_summary")
                    .map(serde_json::to_string)
                    .transpose()?,
                record
                    .get("agent_provenance")
                    .map(serde_json::to_string)
                    .transpose()?,
                serde_json::to_string(value(record, "statements")?)?,
                serde_json::to_string(value(record, "custom_fields")?)?,
                integer(record, "revision")?,
                string(record, "created_at")?,
                string(record, "updated_at")?,
            ],
        )?;

        for annotation in array(record, "annotations")? {
            transaction.execute(
                "INSERT INTO annotations (
                    id, listening_record_id, target_asset_id, start_ms, end_ms, body,
                    motivation, epistemic_status, confidence, tags_json, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    string(annotation, "id")?,
                    string(record, "id")?,
                    string(annotation, "target_asset_id")?,
                    integer(annotation, "start_ms")?,
                    optional_integer(annotation, "end_ms"),
                    string(annotation, "body")?,
                    string(annotation, "motivation")?,
                    string(annotation, "epistemic_status")?,
                    optional_number(annotation, "confidence"),
                    serde_json::to_string(value(annotation, "tags")?)?,
                    string(annotation, "created_at")?,
                    string(annotation, "updated_at")?,
                ],
            )?;
        }
    }
    Ok(())
}

fn replace_locations(transaction: &Transaction<'_>, item_id: &str, sidecar: &Value) -> Result<()> {
    transaction.execute("DELETE FROM locations WHERE item_id = ?1", [item_id])?;
    let item_policy = sidecar
        .pointer("/rights/public_location_policy")
        .and_then(Value::as_str)
        .unwrap_or("exact");
    for location in array(sidecar, "locations")? {
        let exact_geometry = location.get("geometry");
        let privacy = string(location, "privacy")?;
        let public_geometry = indexed_public_geometry(exact_geometry, &privacy, item_policy);
        let public_geometry = public_geometry.as_ref();
        let exact_type = exact_geometry.and_then(geometry_type);
        let public_type = public_geometry.and_then(geometry_type);
        transaction.execute(
            "INSERT INTO locations (
                id, item_id, role, exact_geometry_type, exact_geometry_json,
                public_geometry_type, public_geometry_json, label, accuracy_m, altitude_m,
                source, privacy, municipality, administrative_area, country_code, notes,
                created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13,
                ?14, ?15, ?16, ?17, ?18)",
            params![
                string(location, "id")?,
                item_id,
                string(location, "role")?,
                exact_type,
                exact_geometry.map(serde_json::to_string).transpose()?,
                public_type,
                public_geometry.map(serde_json::to_string).transpose()?,
                string(location, "label")?,
                optional_number(location, "accuracy_m"),
                optional_number(location, "altitude_m"),
                string(location, "source")?,
                privacy,
                optional_string(location, "municipality"),
                optional_string(location, "administrative_area"),
                optional_string(location, "country_code"),
                optional_string(location, "notes"),
                string(location, "created_at")?,
                string(location, "updated_at")?,
            ],
        )?;
        let spatial_id = transaction.last_insert_rowid();
        if let Some(bbox) = exact_geometry.map(geometry_bbox).transpose()?.flatten() {
            insert_spatial_bounds(transaction, "location_exact_rtree", spatial_id, bbox)?;
        }
        if let Some(bbox) = public_geometry.map(geometry_bbox).transpose()?.flatten() {
            insert_spatial_bounds(transaction, "location_public_rtree", spatial_id, bbox)?;
        }
    }
    Ok(())
}

/// Mirrors the public projection in packages/geospatial. Legacy assertions stay in the sidecar.
fn indexed_public_geometry(
    exact: Option<&Value>,
    location_privacy: &str,
    item_policy: &str,
) -> Option<Value> {
    let exact = exact?;
    match (location_privacy, item_policy) {
        ("hidden", _) | (_, "hidden") => return None,
        ("exact", "exact") => return Some(exact.clone()),
        _ => {}
    }
    if exact.get("type").and_then(Value::as_str) != Some("Point") {
        return None;
    }
    let longitude = exact.pointer("/coordinates/0")?.as_f64()?;
    let latitude = exact.pointer("/coordinates/1")?.as_f64()?;
    let step: f64 = if location_privacy == "area_only" || item_policy == "area_only" {
        1.0
    } else {
        0.25
    };
    let latitude_index = (180.0 / step - 1.0).min(((latitude + 90.0) / step).floor());
    let south = latitude_index * step - 90.0;
    let north = south + step;
    let band_center = south + step / 2.0;
    let cells = (360.0 * 111.32 * band_center.to_radians().cos() / (step * 110.0))
        .floor()
        .max(1.0);
    let cell_width = 360.0 / cells;
    let longitude_index = (cells - 1.0).min(((longitude + 180.0) / cell_width).floor());
    let west = longitude_index * cell_width - 180.0;
    let east = if longitude_index >= cells - 1.0 {
        180.0
    } else {
        west + cell_width
    };
    Some(serde_json::json!({
        "type": "Polygon",
        "coordinates": [[[west, south], [east, south], [east, north], [west, north], [west, south]]]
    }))
}

fn geometry_type(geometry: &Value) -> Option<String> {
    geometry
        .get("type")
        .and_then(Value::as_str)
        .map(str::to_owned)
}

fn geometry_bbox(geometry: &Value) -> Result<Option<[f64; 4]>> {
    let coordinates = geometry.get("coordinates").ok_or_else(|| {
        CestaNativeError::InvalidSidecar("location geometry must contain coordinates".into())
    })?;
    let mut positions = Vec::new();
    collect_positions(coordinates, &mut positions)?;
    if positions.is_empty() {
        return Ok(None);
    }
    let mut bbox = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for [longitude, latitude] in positions {
        bbox[0] = bbox[0].min(longitude);
        bbox[1] = bbox[1].min(latitude);
        bbox[2] = bbox[2].max(longitude);
        bbox[3] = bbox[3].max(latitude);
    }
    Ok(Some(bbox))
}

fn collect_positions(value: &Value, positions: &mut Vec<[f64; 2]>) -> Result<()> {
    let array = value.as_array().ok_or_else(|| {
        CestaNativeError::InvalidSidecar("location coordinates must be nested arrays".into())
    })?;
    if array.len() >= 2 && array[0].is_number() && array[1].is_number() {
        let longitude = array[0]
            .as_f64()
            .ok_or_else(|| CestaNativeError::InvalidSidecar("longitude must be a number".into()))?;
        let latitude = array[1]
            .as_f64()
            .ok_or_else(|| CestaNativeError::InvalidSidecar("latitude must be a number".into()))?;
        if !longitude.is_finite() || !latitude.is_finite() {
            return Err(CestaNativeError::InvalidSidecar(
                "location coordinates must be finite".into(),
            ));
        }
        positions.push([longitude, latitude]);
        return Ok(());
    }
    for child in array {
        collect_positions(child, positions)?;
    }
    Ok(())
}

fn insert_spatial_bounds(
    transaction: &Transaction<'_>,
    table: &str,
    spatial_id: i64,
    bbox: [f64; 4],
) -> Result<()> {
    let sql = format!(
        "INSERT INTO {table} (
            spatial_id, min_longitude, max_longitude, min_latitude, max_latitude
         ) VALUES (?1, ?2, ?3, ?4, ?5)",
    );
    transaction.execute(
        &sql,
        params![spatial_id, bbox[0], bbox[2], bbox[1], bbox[3]],
    )?;
    Ok(())
}

struct SidecarFields {
    id: String,
    workspace_id: String,
    project_id: String,
    activity_id: Option<String>,
    owner_user_id: String,
    created_by_user_id: String,
    title: String,
    summary: String,
    status: String,
    visibility: String,
    derived_kind: Option<String>,
    language: String,
    revision: i64,
    created_at: String,
    updated_at: String,
    deleted_at: Option<String>,
}

impl SidecarFields {
    fn from_value(sidecar: &Value) -> Result<Self> {
        if sidecar.get("schema_version").and_then(Value::as_str) != Some("0.1.0") {
            return Err(CestaNativeError::InvalidSidecar(
                "schema_version must be 0.1.0".into(),
            ));
        }
        Ok(Self {
            id: string(sidecar, "id")?,
            workspace_id: string(sidecar, "workspace_id")?,
            project_id: string(sidecar, "project_id")?,
            activity_id: optional_string(sidecar, "activity_id"),
            owner_user_id: string(sidecar, "owner_user_id")?,
            created_by_user_id: string(sidecar, "created_by_user_id")?,
            title: string(sidecar, "title")?,
            summary: string(sidecar, "summary")?,
            status: string(sidecar, "status")?,
            visibility: string(sidecar, "visibility")?,
            derived_kind: optional_string(sidecar, "derived_kind"),
            language: string(sidecar, "language")?,
            revision: integer(sidecar, "revision")?,
            created_at: string(sidecar, "created_at")?,
            updated_at: string(sidecar, "updated_at")?,
            deleted_at: optional_string(sidecar, "deleted_at"),
        })
    }
}

fn value<'a>(object: &'a Value, key: &str) -> Result<&'a Value> {
    object.get(key).ok_or_else(|| {
        CestaNativeError::InvalidSidecar(format!("required field `{key}` is missing"))
    })
}

fn string(object: &Value, key: &str) -> Result<String> {
    value(object, key)?
        .as_str()
        .map(ToOwned::to_owned)
        .ok_or_else(|| CestaNativeError::InvalidSidecar(format!("field `{key}` must be a string")))
}

fn optional_string(object: &Value, key: &str) -> Option<String> {
    object
        .get(key)
        .and_then(Value::as_str)
        .map(ToOwned::to_owned)
}

fn integer(object: &Value, key: &str) -> Result<i64> {
    value(object, key)?.as_i64().ok_or_else(|| {
        CestaNativeError::InvalidSidecar(format!("field `{key}` must be an integer"))
    })
}

fn optional_integer(object: &Value, key: &str) -> Option<i64> {
    object.get(key).and_then(Value::as_i64)
}

fn optional_number(object: &Value, key: &str) -> Option<f64> {
    object.get(key).and_then(Value::as_f64)
}

fn array<'a>(object: &'a Value, key: &str) -> Result<&'a [Value]> {
    value(object, key)?
        .as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| CestaNativeError::InvalidSidecar(format!("field `{key}` must be an array")))
}

fn write_item_rows(
    transaction: &Transaction<'_>,
    item: &SidecarFields,
    sidecar: &Value,
) -> Result<()> {
    upsert_item(transaction, item, sidecar)?;
    clear_listening_records(transaction, &item.id)?;
    clear_edit_recipes(transaction, &item.id)?;
    replace_audio_assets(transaction, &item.id, sidecar)?;
    replace_edit_recipes(transaction, &item.id, sidecar)?;
    replace_capture_events(transaction, &item.id, sidecar)?;
    replace_listening_records(transaction, &item.id, sidecar)?;
    replace_locations(transaction, &item.id, sidecar)?;

    Ok(())
}

pub(crate) fn migrate_local_state(
    library: &CestaLibrary,
    connection: &mut Connection,
) -> Result<()> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let applied: bool = transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 8)",
        [],
        |row| row.get(0),
    )?;
    if !applied {
        transaction.execute_batch(include_str!("../migrations/0008_local_archive_state.sql"))?;
        let path = library.root().join("sidecars/local-archive.json");
        let previous = if path.exists() {
            let bytes = fs::read(&path).map_err(|error| CestaNativeError::io(&path, error))?;
            let document: Value = serde_json::from_slice(&bytes)?;
            if document["format"] != "cesta-local-archive@1"
                || document["revision"].as_i64().is_none_or(|value| value < 1)
                || !document["value"].is_object()
            {
                return Err(CestaNativeError::InvalidSidecar(
                    "invalid legacy local archive".into(),
                ));
            }
            Some(serde_json::to_string(&document)?)
        } else {
            None
        };
        transaction.execute(
            "INSERT INTO local_archive_state (id, document) VALUES (1, ?1)",
            [previous],
        )?;
        transaction.execute(
            "INSERT INTO schema_migrations (version, description, applied_at) VALUES (8, 'atomic local archive restoration', ?1)",
            [now_iso()])?;
    }
    transaction.commit()?;
    Ok(())
}

pub(crate) fn read_local_state(connection: &Connection) -> Result<Option<Value>> {
    let document: Option<String> = connection.query_row(
        "SELECT document FROM local_archive_state WHERE id = 1",
        [],
        |row| row.get(0),
    )?;
    document
        .map(|json| Ok(serde_json::from_str(&json)?))
        .transpose()
}

pub(crate) fn commit_archive(
    library: &CestaLibrary,
    sidecars: &[Value],
    value: &Value,
    expected_revision: i64,
) -> Result<Value> {
    let mut connection = library.connection()?;
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let current = read_local_state(&transaction)?;
    let actual = current
        .as_ref()
        .and_then(|document| document["revision"].as_i64())
        .unwrap_or(0);
    if actual != expected_revision {
        return Err(CestaNativeError::RevisionConflict {
            id: "local-archive".into(),
            expected: expected_revision,
            actual,
        });
    }
    if !value["value"].is_object() {
        return Err(CestaNativeError::InvalidSidecar(
            "local state value must be an object".into(),
        ));
    }
    let revision = actual
        .checked_add(1)
        .ok_or_else(|| CestaNativeError::InvalidSidecar("local revision overflow".into()))?;
    let next = serde_json::json!({"format": "cesta-local-archive@1", "revision": revision, "value": value["value"]});
    let mut ids = HashSet::new();
    let mut files = Vec::new();
    for sidecar in sidecars {
        let item = SidecarFields::from_value(sidecar)?;
        let exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM items WHERE id = ?1)",
            [&item.id],
            |row| row.get(0),
        )?;
        if !ids.insert(item.id.clone()) || exists {
            return Err(CestaNativeError::InvalidSidecar(
                "Project import conflicts with an existing or duplicate Item".into(),
            ));
        }
        write_item_rows(&transaction, &item, sidecar)?;
        files.push((library.item_sidecar_path(&item.id), sidecar.clone()));
    }
    transaction.execute(
        "UPDATE local_archive_state SET document = ?1 WHERE id = 1",
        [serde_json::to_string(&next)?],
    )?;
    files.push((
        library.root().join("sidecars/local-archive.json"),
        next.clone(),
    ));
    let backups = files
        .iter()
        .map(|(path, _)| {
            let previous = if path.exists() {
                let bytes = fs::read(path).map_err(|error| CestaNativeError::io(path, error))?;
                Some(serde_json::from_slice::<Value>(&bytes)?)
            } else {
                None
            };
            Ok((path.clone(), previous))
        })
        .collect::<Result<Vec<_>>>()?;
    for (index, (path, document)) in files.iter().enumerate() {
        if let Err(error) = write_json_atomic(path, document) {
            restore_archive_files(&backups[..=index]);
            return Err(error);
        }
    }
    if let Err(error) = transaction.commit() {
        restore_archive_files(&backups);
        return Err(error.into());
    }
    Ok(next)
}

fn restore_archive_files(backups: &[(std::path::PathBuf, Option<Value>)]) {
    for (path, document) in backups {
        if let Some(document) = document {
            let _ = write_json_atomic(path, document);
        } else {
            let _ = fs::remove_file(path);
        }
    }
}

pub(crate) fn reconcile_local_state(library: &CestaLibrary, connection: &Connection) -> Result<()> {
    let path = library.root().join("sidecars/local-archive.json");
    let expected = read_local_state(connection)?;
    let actual = fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    if actual == expected && (expected.is_some() || !path.exists()) {
        return Ok(());
    }
    if path.exists() {
        let backup = library.root().join("backups").join(format!(
            "local-archive-recovery-{}.json",
            uuid::Uuid::now_v7()
        ));
        fs::rename(&path, &backup).map_err(|error| CestaNativeError::io(&path, error))?;
    }
    if let Some(document) = expected {
        write_json_atomic(&path, &document)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migration_is_idempotent_and_enables_foreign_keys() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let database = temporary.path().join("cesta.sqlite");
        let mut connection = open_connection(&database).expect("open database");
        migrate(&mut connection).expect("first migration");
        migrate(&mut connection).expect("second migration");
        let version: i64 = connection
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
                row.get(0)
            })
            .expect("migration version");
        let foreign_keys: i64 = connection
            .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .expect("foreign key pragma");
        assert_eq!(version, PUBLIC_SPATIAL_REBUILD_VERSION);
        assert_eq!(foreign_keys, 1);
        for table in [
            "listening_records",
            "annotations",
            "locations",
            "location_exact_rtree",
            "location_public_rtree",
        ] {
            let exists: i64 = connection
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    [table],
                    |row| row.get(0),
                )
                .expect("listening table");
            assert_eq!(exists, 1);
        }
    }

    #[test]
    fn migrates_existing_listening_rows_without_inventing_authorship_or_lineage() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let database = temporary.path().join("cesta.sqlite");
        let mut connection = open_connection(&database).expect("open database");
        connection
            .execute_batch(INGESTION_MIGRATION_SQL)
            .expect("legacy ingestion schema");
        connection
            .execute_batch(LISTENING_MIGRATION_SQL)
            .expect("legacy listening schema");
        connection
            .execute(
                "INSERT INTO schema_migrations (version, description, applied_at)
                 VALUES (1, 'legacy ingestion', ?1), (2, 'legacy listening', ?1)",
                ["2026-08-10T00:00:00.000Z"],
            )
            .expect("legacy migration ledger");
        connection
            .execute(
                "INSERT INTO items (
                    id, workspace_id, project_id, owner_user_id, created_by_user_id, title,
                    summary, status, visibility, language, sidecar_json, revision, created_at,
                    updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?4, 'Legacy listening', '', 'draft', 'private',
                    'en', '{\"locations\":[]}', 1, ?5, ?5)",
                params![
                    "urn:uuid:019c0000-0000-7000-8000-000000000701",
                    "urn:uuid:019c0000-0000-7000-8000-000000000702",
                    "urn:uuid:019c0000-0000-7000-8000-000000000703",
                    "urn:uuid:019c0000-0000-7000-8000-000000000704",
                    "2026-08-10T00:00:00.000Z",
                ],
            )
            .expect("legacy item");
        connection
            .execute(
                "INSERT INTO listening_records (
                    id, item_id, target_type, author_identity_id, actor_kind, body, language,
                    visibility, statements_json, custom_fields_json, revision, created_at,
                    updated_at
                 ) VALUES (?1, ?2, 'item', ?3, 'human', 'Legacy account', 'en', 'private',
                    '[]', '{}', 1, ?4, ?4)",
                params![
                    "urn:uuid:019c0000-0000-7000-8000-000000000705",
                    "urn:uuid:019c0000-0000-7000-8000-000000000701",
                    "urn:uuid:019c0000-0000-7000-8000-000000000704",
                    "2026-08-10T00:00:00.000Z",
                ],
            )
            .expect("legacy listening record");

        migrate(&mut connection).expect("migrate legacy database");

        let version: i64 = connection
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
                row.get(0)
            })
            .expect("migration version");
        let migrated_fields: (Option<String>, Option<String>) = connection
            .query_row(
                "SELECT authorship, revises_record_id FROM listening_records WHERE body = 'Legacy account'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("migrated listening row");
        assert_eq!(version, PUBLIC_SPATIAL_REBUILD_VERSION);
        assert_eq!(migrated_fields, (None, None));
    }

    #[test]
    fn spatial_query_supports_antimeridian_crossing_bounds() {
        let temporary = tempfile::tempdir().expect("temporary directory");
        let database = temporary.path().join("cesta.sqlite");
        let mut connection = open_connection(&database).expect("open database");
        migrate(&mut connection).expect("migrate");

        let insert_point =
            |connection: &mut Connection, id: &str, title: &str, lon: f64, lat: f64| {
                let sidecar = serde_json::json!({
                    "schema_version": "0.1.0",
                    "id": id,
                    "workspace_id": "urn:uuid:019c0000-0000-7000-8000-000000000801",
                    "project_id": "urn:uuid:019c0000-0000-7000-8000-000000000802",
                    "owner_user_id": "urn:uuid:019c0000-0000-7000-8000-000000000803",
                    "created_by_user_id": "urn:uuid:019c0000-0000-7000-8000-000000000803",
                    "title": title,
                    "summary": "",
                    "status": "draft",
                    "visibility": "private",
                    "language": "en",
                    "revision": 1,
                    "created_at": "2026-08-10T00:00:00.000Z",
                    "updated_at": "2026-08-10T00:00:00.000Z",
                    "locations": [{
                        "id": format!("{id}-loc"),
                        "role": "capture",
                        "label": title,
                        "source": "manual",
                        "privacy": "exact",
                        "geometry": { "type": "Point", "coordinates": [lon, lat] },
                        "public_geometry": { "type": "Point", "coordinates": [lon, lat] },
                        "created_at": "2026-08-10T00:00:00.000Z",
                        "updated_at": "2026-08-10T00:00:00.000Z"
                    }]
                });
                let fields = SidecarFields::from_value(&sidecar).expect("parse sidecar fields");
                let tx = connection.transaction().expect("transaction");
                upsert_item(&tx, &fields, &sidecar).expect("upsert item");
                replace_locations(&tx, &fields.id, &sidecar).expect("replace locations");
                tx.commit().expect("commit spatial item");
            };

        insert_point(
            &mut connection,
            "urn:uuid:019c0000-0000-7000-8000-000000000811",
            "Fiji East",
            175.0,
            -18.0,
        );
        insert_point(
            &mut connection,
            "urn:uuid:019c0000-0000-7000-8000-000000000812",
            "Samoa West",
            -175.0,
            -14.0,
        );
        insert_point(
            &mut connection,
            "urn:uuid:019c0000-0000-7000-8000-000000000813",
            "Greenwich",
            0.0,
            -15.0,
        );

        let hits = query_spatial_item_sidecars(
            &connection,
            &SpatialQuery {
                bounds: crate::types::SpatialBounds {
                    west: 170.0,
                    south: -25.0,
                    east: -170.0,
                    north: -10.0,
                },
                scope: SpatialGeometryScope::Exact,
                roles: vec![],
                geometry_types: vec![],
                text: None,
            },
        )
        .expect("antimeridian query");
        let titles: Vec<&str> = hits
            .iter()
            .filter_map(|item| item["title"].as_str())
            .collect();
        assert_eq!(titles.len(), 2);
        assert!(titles.contains(&"Fiji East"));
        assert!(titles.contains(&"Samoa West"));
        assert!(!titles.contains(&"Greenwich"));
    }
}
