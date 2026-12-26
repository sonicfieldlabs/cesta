use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::SystemTime;

use cesta_desktop_native::{
    CestaLibrary, EditRenderProgress, EditRenderStage, IngestOptions, IngestProgress,
    IngestRequest, IngestResult, IngestStage, SpatialBounds, SpatialGeometryScope, SpatialQuery,
    ToolPaths,
};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const EXPECTED_FIXTURE_SHA256: &str =
    "27fff65434a63921a22c0a9b1b1b6782d518d9e560aace979eb73a42e971a11a";

fn minimal_sidecar(revision: i64, title: &str) -> Value {
    json!({
        "schema_version": "0.1.0",
        "id": "urn:uuid:019c0000-0000-7000-8000-000000000901",
        "workspace_id": "urn:uuid:019c0000-0000-7000-8000-000000000902",
        "project_id": "urn:uuid:019c0000-0000-7000-8000-000000000903",
        "owner_user_id": "urn:uuid:019c0000-0000-7000-8000-000000000904",
        "created_by_user_id": "urn:uuid:019c0000-0000-7000-8000-000000000904",
        "title": title,
        "summary": "",
        "status": "draft",
        "visibility": "private",
        "derived_kind": "listening",
        "language": "en",
        "audio_assets": [],
        "capture_events": [],
        "listening_records": [],
        "locations": [],
        "created_at": "2026-09-22T00:00:00.000Z",
        "updated_at": "2026-09-22T00:00:00.000Z",
        "revision": revision
    })
}

#[test]
fn concurrent_item_saves_allow_only_one_revision_and_recover_crash_window() {
    let temporary = tempfile::tempdir().expect("temporary directory");
    let root = temporary.path().join("Cesta Library");
    let library = CestaLibrary::initialize(&root).expect("initialize");
    library
        .save_item_sidecar(&minimal_sidecar(1, "Base"), None)
        .expect("base sidecar");
    let first = library.clone();
    let second = library.clone();
    let left =
        std::thread::spawn(move || first.save_item_sidecar(&minimal_sidecar(2, "Left"), Some(1)));
    let right =
        std::thread::spawn(move || second.save_item_sidecar(&minimal_sidecar(2, "Right"), Some(1)));
    let results = [
        left.join().expect("left thread"),
        right.join().expect("right thread"),
    ];
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert_eq!(results.iter().filter(|result| result.is_err()).count(), 1);
    let committed = library.list_item_sidecars().expect("SQLite item").remove(0);
    let id = "019c0000-0000-7000-8000-000000000901";
    let path = root.join("sidecars/items").join(format!("{id}.json"));
    fs::write(
        &path,
        serde_json::to_vec(&minimal_sidecar(3, "Interrupted")).expect("json"),
    )
    .expect("inject divergent sidecar after simulated crash");
    drop(library);
    let reopened = CestaLibrary::open(&root).expect("recover after crash");
    assert_eq!(
        reopened.list_item_sidecars().expect("SQLite item"),
        vec![committed.clone()]
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(path).expect("repaired sidecar")).expect("JSON"),
        committed
    );
    assert!(fs::read_dir(root.join("backups")).expect("backups").count() > 0);
}

#[test]
fn local_state_is_scoped_to_each_library_and_revision_checked() {
    let temporary = tempfile::tempdir().expect("temporary directory");
    let first_root = temporary.path().join("first");
    let second_root = temporary.path().join("second");
    let first = CestaLibrary::initialize(&first_root).expect("first library");
    let second = CestaLibrary::initialize(&second_root).expect("second library");
    let value = json!({ "value": { "projects": [], "activities": [], "projectTemplates": [], "attribution": { "displayName": "First" }, "workstation": "notes" } });
    assert_eq!(
        first.save_local_state(&value, 0).expect("first write")["revision"],
        1
    );
    assert!(first.save_local_state(&value, 0).is_err());
    assert_eq!(second.read_local_state().expect("second read"), None);
    assert_eq!(
        second.save_local_state(&value, 0).expect("second write")["revision"],
        1
    );
    drop(first);
    let reopened = CestaLibrary::open(&first_root).expect("reopen first");
    assert_eq!(
        reopened
            .read_local_state()
            .expect("durable state")
            .expect("document")["value"]["attribution"]["displayName"],
        "First"
    );
}

fn copy_closed_library(source: &Path, destination: &Path) {
    fs::create_dir_all(destination).expect("create backup directory");
    for entry in fs::read_dir(source).expect("read closed library") {
        let entry = entry.expect("library entry");
        let target = destination.join(entry.file_name());
        if entry.file_type().expect("entry type").is_dir() {
            copy_closed_library(&entry.path(), &target);
        } else {
            fs::copy(entry.path(), target).expect("copy library file");
        }
    }
}

#[test]
fn attach_ingested_audio_to_an_existing_item() {
    require_tool("ffprobe");
    require_tool("ffmpeg");
    let temporary = tempfile::tempdir().expect("temporary directory");
    let root = temporary.path().join("attachment-library");
    let library = CestaLibrary::initialize(&root).expect("initialize");
    let mut target = minimal_sidecar(1, "Existing listening");
    let mut input = request(&fixture_path());
    input.workspace_id = target["workspace_id"].as_str().unwrap().into();
    input.project_id = target["project_id"].as_str().unwrap().into();
    input.owner_user_id = target["owner_user_id"].as_str().unwrap().into();
    input.created_by_user_id.clone_from(&input.owner_user_id);
    input.activity_id = None;
    input.visibility = "private".into();
    library
        .save_item_sidecar(&target, None)
        .expect("save target");

    let asset_id = cesta_desktop_native::new_stable_id();
    target["revision"] = json!(2);
    target["derived_kind"] = json!("recording");
    target["audio_assets"] = json!([{"id":asset_id,"item_id":target["id"],"role":"original",
        "original_filename":"fixture.wav","sha256":EXPECTED_FIXTURE_SHA256,"file_size_bytes":fs::metadata(fixture_path()).unwrap().len()}]);
    target["capture_events"] = json!([{"id":cesta_desktop_native::new_stable_id(),"item_id":target["id"],"asset_id":asset_id,
        "equipment":{"recorder":"test recorder"},"recordist_identity_ids":[input.owner_user_id],"custom_fields":{},
        "created_at":target["created_at"],"updated_at":target["updated_at"],"revision":1}]);
    input.target = Some(cesta_desktop_native::IngestTarget {
        library_id: library.manifest().library_id.clone(),
        expected_revision: Some(1),
        asset_id: asset_id.clone(),
        sidecar: target.clone(),
    });
    let imported = library
        .ingest_audio(&input)
        .expect("attach preserved audio to target");
    assert_eq!(imported.asset_id, asset_id);
    assert_eq!(
        imported.item_sidecar["capture_events"][0]["equipment"]["recorder"],
        "test recorder"
    );
    assert!(matches!(
        library.ingest_audio(&input),
        Err(cesta_desktop_native::CestaNativeError::RevisionConflict { .. })
    ));
    drop(library);
    let reopened = CestaLibrary::open(&root).expect("reopen");
    let items = reopened.list_item_sidecars().expect("read saved items");
    assert_eq!(items.len(), 1, "temporary ingest Item must not remain");
    assert_eq!(items[0]["id"], target["id"]);
    assert_eq!(
        items[0]["audio_assets"][0]["sha256"],
        EXPECTED_FIXTURE_SHA256
    );
    assert_eq!(
        items[0]["capture_events"][0]["asset_id"],
        items[0]["audio_assets"][0]["id"]
    );
    assert_eq!(sha256(&imported.original_path), EXPECTED_FIXTURE_SHA256);
}

#[test]
fn cold_library_backup_restores_metadata_and_original_bytes() {
    require_tool("ffprobe");
    require_tool("ffmpeg");
    let temporary = tempfile::tempdir().expect("temporary directory");
    let root = temporary.path().join("live-library");
    let backup = temporary.path().join("backup-library");
    let library = CestaLibrary::initialize(&root).expect("initialize");
    let result = library
        .ingest_audio_with_options(
            &request(&fixture_path()),
            &IngestOptions::default(),
            &|_| {},
        )
        .expect("ingest original");
    let note_bytes = b"portable-note-attachment";
    let mut upload = library.begin_upload(1024).expect("begin attachment");
    upload.write(note_bytes).expect("write attachment");
    let attachment = library
        .store_uploaded_object(upload.finish().expect("finish"), "txt", None)
        .expect("store note file");
    let workstation = json!({
        "format": "cesta-workstation-state@0.3",
        "notes": [{"id":"urn:uuid:019c0000-0000-7000-8000-000000000901",
            "attachments":[{"storageUri": attachment.storage_uri,"sha256":attachment.sha256}]}],
        "scores": []
    });
    library
        .save_local_state(
            &json!({ "value": { "projects": [], "activities": [], "projectTemplates": [], "attribution": { "displayName": "Backup test" }, "workstation": workstation.to_string() } }),
            0,
        )
        .expect("save local archive");
    let relative_original = result
        .original_path
        .strip_prefix(library.root())
        .expect("original belongs to library")
        .to_path_buf();
    let original_id = library.manifest().library_id.clone();
    drop(library);

    copy_closed_library(&root, &backup);
    let restored = CestaLibrary::open(&backup).expect("open restored library");
    assert_eq!(restored.manifest().library_id, original_id);
    assert_eq!(restored.status().expect("restored status").item_count, 1);
    let document = restored
        .read_local_state()
        .expect("state")
        .expect("document");
    let saved: Value = serde_json::from_str(
        document["value"]["workstation"]
            .as_str()
            .expect("workstation"),
    )
    .expect("read workstation");
    let note_file = &saved["notes"][0]["attachments"][0];
    let path = restored
        .resolve_relative(note_file["storageUri"].as_str().expect("note URI"))
        .expect("portable note path");
    assert!(
        path.canonicalize()
            .expect("note path")
            .starts_with(backup.canonicalize().expect("backup path"))
    );
    assert_eq!(sha256(&path), note_file["sha256"]);
    assert_eq!(fs::read(path).expect("reopen note"), note_bytes);
    assert_eq!(
        sha256(&backup.join(relative_original)),
        EXPECTED_FIXTURE_SHA256
    );
    assert_eq!(
        restored
            .read_local_state()
            .expect("restored state")
            .expect("local archive")["value"]["attribution"]["displayName"],
        "Backup test"
    );
    assert_eq!(
        restored.list_item_sidecars().expect("restored sidecar")[0]["audio_assets"][0]["sha256"],
        EXPECTED_FIXTURE_SHA256
    );
}

#[test]
fn reopening_quarantines_a_new_sidecar_written_before_its_database_commit() {
    let temporary = tempfile::tempdir().expect("temporary directory");
    let root = temporary.path().join("Cesta Library");
    let library = CestaLibrary::initialize(&root).expect("initialize");
    let orphan = root.join("sidecars/items/019c0000-0000-7000-8000-000000000901.json");
    fs::write(
        &orphan,
        serde_json::to_vec(&minimal_sidecar(1, "Interrupted new Item")).expect("json"),
    )
    .expect("simulate sidecar rename before commit");
    drop(library);
    let reopened = CestaLibrary::open(&root).expect("recover incomplete write");
    assert_eq!(
        reopened.list_item_sidecars().expect("SQLite items"),
        Vec::<Value>::new()
    );
    assert!(!orphan.exists());
    assert!(
        fs::read_dir(root.join("backups"))
            .expect("backups")
            .any(|entry| entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .starts_with("uncommitted-item-sidecar-"))
    );
}

#[test]
fn ownership_rejects_another_process() {
    if let Ok(root) = std::env::var("CESTA_TEST_LOCKED_LIBRARY") {
        let error = CestaLibrary::open(root).expect_err("another process owns this library");
        assert!(error.to_string().contains("Library is in use"));
        return;
    }
    let temporary = tempfile::tempdir().expect("temporary directory");
    let library = CestaLibrary::initialize(temporary.path()).expect("library owner");
    let status = Command::new(std::env::current_exe().expect("test executable"))
        .args([
            "--exact",
            "ownership_rejects_another_process",
            "--nocapture",
        ])
        .env("CESTA_TEST_LOCKED_LIBRARY", temporary.path())
        .status()
        .expect("second process");
    assert!(status.success());
    drop(library);
    CestaLibrary::open(temporary.path()).expect("ownership released with last handle");
}

#[test]
#[allow(clippy::too_many_lines)]
fn persists_listening_authorship_and_additive_revision_lineage() {
    let temporary = tempfile::tempdir().expect("temporary directory");
    let root = temporary.path().join("Cesta Library");
    let library = CestaLibrary::initialize(&root).expect("initialize library");
    let item_id = "urn:uuid:019c0000-0000-7000-8000-000000000711";
    let base_record_id = "urn:uuid:019c0000-0000-7000-8000-000000000712";
    let revised_record_id = "urn:uuid:019c0000-0000-7000-8000-000000000713";
    let machine_record_id = "urn:uuid:019c0000-0000-7000-8000-000000000714";
    let sidecar = json!({
        "schema_version": "0.1.0",
        "id": item_id,
        "workspace_id": "urn:uuid:019c0000-0000-7000-8000-000000000715",
        "project_id": "urn:uuid:019c0000-0000-7000-8000-000000000716",
        "owner_user_id": "urn:uuid:019c0000-0000-7000-8000-000000000717",
        "created_by_user_id": "urn:uuid:019c0000-0000-7000-8000-000000000717",
        "title": "Listening without retained audio",
        "summary": "A human account, its revision, and an agent account.",
        "status": "draft",
        "visibility": "private",
        "derived_kind": "listening",
        "language": "en",
        "audio_assets": [],
        "capture_events": [],
        "listening_records": [
            {
                "id": revised_record_id,
                "item_id": item_id,
                "target": { "type": "item" },
                "author_identity_id": "urn:uuid:019c0000-0000-7000-8000-000000000718",
                "actor_kind": "human",
                "authorship": "human",
                "revises_record_id": base_record_id,
                "body": "A lower pulse also becomes perceptible.",
                "language": "en",
                "visibility": "private",
                "epistemic_summary": ["heard"],
                "statements": [{
                    "id": "urn:uuid:019c0000-0000-7000-8000-000000000720",
                    "category": "heard",
                    "body": "A lower pulse becomes perceptible."
                }],
                "annotations": [],
                "custom_fields": {},
                "created_at": "2026-08-11T13:05:00.000Z",
                "updated_at": "2026-08-11T13:05:00.000Z",
                "revision": 2
            },
            {
                "id": base_record_id,
                "item_id": item_id,
                "target": { "type": "item" },
                "author_identity_id": "urn:uuid:019c0000-0000-7000-8000-000000000718",
                "actor_kind": "human",
                "authorship": "human",
                "body": "A broad room tone is present.",
                "language": "en",
                "visibility": "private",
                "epistemic_summary": ["heard"],
                "statements": [{
                    "id": "urn:uuid:019c0000-0000-7000-8000-000000000721",
                    "category": "heard",
                    "body": "A broad room tone is present."
                }],
                "annotations": [],
                "custom_fields": {},
                "created_at": "2026-08-11T13:00:00.000Z",
                "updated_at": "2026-08-11T13:00:00.000Z",
                "revision": 1
            },
            {
                "id": machine_record_id,
                "item_id": item_id,
                "target": { "type": "item" },
                "author_identity_id": "urn:uuid:019c0000-0000-7000-8000-000000000719",
                "actor_kind": "agent",
                "authorship": "machine",
                "body": "A periodic component was inferred from the supplied context.",
                "language": "en",
                "visibility": "private",
                "epistemic_summary": ["inferred"],
                "agent_provenance": {
                    "model": "fixture-model",
                    "model_version": "1",
                    "provider_or_runtime": "local-test",
                    "harness": "cesta-native-test",
                    "executed_at": "2026-08-11T13:10:00.000Z"
                },
                "statements": [{
                    "id": "urn:uuid:019c0000-0000-7000-8000-000000000722",
                    "category": "inferred",
                    "body": "A periodic component may be present."
                }],
                "annotations": [],
                "custom_fields": {},
                "created_at": "2026-08-11T13:10:00.000Z",
                "updated_at": "2026-08-11T13:10:00.000Z",
                "revision": 1
            }
        ],
        "locations": [],
        "created_at": "2026-08-11T13:00:00.000Z",
        "updated_at": "2026-08-11T13:15:00.000Z",
        "revision": 2
    });

    let mut initial_sidecar = sidecar.clone();
    initial_sidecar["listening_records"]
        .as_array_mut()
        .expect("initial listening records")
        .retain(|record| record["id"] != revised_record_id);
    initial_sidecar["updated_at"] = json!("2026-08-11T13:10:00.000Z");
    initial_sidecar["revision"] = json!(1);
    assert_eq!(
        library
            .save_item_sidecar(&initial_sidecar, None)
            .expect("persist initial listening-only sidecar"),
        initial_sidecar
    );

    let persisted = library
        .save_item_sidecar(&sidecar, Some(1))
        .expect("persist additive human revision");
    assert_eq!(persisted, sidecar);

    let mut rewritten = sidecar.clone();
    rewritten["revision"] = json!(3);
    rewritten["listening_records"][2]["body"] = json!("Changed protected history");
    assert!(library.save_item_sidecar(&rewritten, Some(2)).is_err());
    assert!(library.save_item_sidecar(&rewritten, None).is_err());
    assert_eq!(
        library
            .save_item_sidecar(&sidecar, None)
            .expect("idempotent import"),
        sidecar
    );

    let connection = Connection::open(library.database_path()).expect("open normalized database");
    let normalized = {
        let mut statement = connection
            .prepare(
                "SELECT id, authorship, revises_record_id
                 FROM listening_records ORDER BY revision, id",
            )
            .expect("prepare normalized listening query");
        statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })
            .expect("query normalized listening rows")
            .collect::<std::result::Result<Vec<_>, _>>()
            .expect("collect normalized listening rows")
    };
    assert_eq!(
        normalized,
        vec![
            (base_record_id.to_owned(), Some("human".to_owned()), None),
            (
                machine_record_id.to_owned(),
                Some("machine".to_owned()),
                None,
            ),
            (
                revised_record_id.to_owned(),
                Some("human".to_owned()),
                Some(base_record_id.to_owned()),
            ),
        ]
    );

    drop(connection);
    drop(library);
    let reopened = CestaLibrary::open(&root).expect("reopen library");
    assert_eq!(
        reopened.list_item_sidecars().expect("recover sidecar"),
        vec![sidecar]
    );
}

#[test]
fn imports_bwf_preserves_original_and_recovers_after_reopen() {
    require_tool("ffprobe");
    require_tool("ffmpeg");
    let fixture = fixture_path();
    let source_before = fs::metadata(&fixture)
        .and_then(|metadata| metadata.modified())
        .expect("fixture modification time");
    assert_eq!(sha256(&fixture), EXPECTED_FIXTURE_SHA256);

    let temporary = tempfile::tempdir().expect("temporary directory");
    let root = temporary.path().join("Cesta Library");
    let library = CestaLibrary::initialize(&root).expect("initialize library");
    let progress = Mutex::new(Vec::new());
    let result = library
        .ingest_audio_with_options(&request(&fixture), &IngestOptions::default(), &|event| {
            if event.stage == IngestStage::Hashing {
                let concurrent = CestaLibrary::open(&root).expect("read while ingesting");
                assert!(
                    concurrent
                        .list_ingest_jobs()
                        .expect("active jobs")
                        .iter()
                        .any(|job| job.state == "running")
                );
            }
            progress.lock().expect("progress lock").push(event);
        })
        .expect("ingest BWF fixture");
    let progress = progress.lock().expect("progress lock after ingest");
    assert_preserved_ingest(&fixture, source_before, &result, &progress);
    assert_artifacts(&result);
    let derivatives_before = derivative_rows(&library);
    assert!(
        derivatives_before > 0,
        "ingest indexes derivative artifacts"
    );
    let annotated_sidecar = persist_annotated_sidecar(&library, &result);
    assert_eq!(
        derivative_rows(&library),
        derivatives_before,
        "sidecar saves preserve indexed derivative rows"
    );
    assert_normalized_listening_rows(&library);
    assert_spatial_rows_and_queries(&library, &result.item_id);

    drop(library);
    // A Library from before the grid migration may carry only the legacy public point.
    let connection = Connection::open(root.join("cesta.sqlite")).expect("open old spatial index");
    connection
        .execute_batch(
            "DELETE FROM schema_migrations WHERE version = 9;
         DELETE FROM location_public_rtree;",
        )
        .expect("simulate the previous public index");
    drop(connection);
    let reopened = CestaLibrary::open(&root).expect("reopen library");
    assert_spatial_rows_and_queries(&reopened, &result.item_id);
    let recovered = reopened.list_item_sidecars().expect("recover sidecars");
    assert_eq!(recovered, vec![annotated_sidecar]);
    assert_eq!(reopened.status().expect("library status").item_count, 1);
}

#[test]
#[allow(clippy::too_many_lines)]
fn renders_a_versioned_derivative_without_changing_the_original() {
    require_tool("ffprobe");
    require_tool("ffmpeg");
    let temporary = tempfile::tempdir().expect("temporary directory");
    let library = CestaLibrary::initialize(temporary.path().join("Cesta Library"))
        .expect("initialize library");
    let ingested = library
        .ingest_audio_with_options(
            &request(&fixture_path()),
            &IngestOptions::default(),
            &|_| {},
        )
        .expect("ingest source");
    let source_asset = &ingested.item_sidecar["audio_assets"][0];
    let source_id = source_asset["id"].as_str().expect("source asset id");
    let source_path = &ingested.original_path;
    let source_before = sha256(source_path);
    let recipe_id = "urn:uuid:019c0000-0000-7000-8000-000000000801";
    let mut sidecar = ingested.item_sidecar.clone();
    sidecar["edit_recipes"] = json!([{
        "id": recipe_id,
        "family_id": recipe_id,
        "item_id": ingested.item_id,
        "source_asset_id": source_id,
        "version": 1,
        "name": "Quiet excerpt",
        "operations": [
            { "type": "trim", "start_ms": 500, "end_ms": 2500 },
            { "type": "fade_in", "duration_ms": 100, "curve": "qsin" },
            { "type": "fade_out", "duration_ms": 200, "curve": "qsin" },
            { "type": "gain", "db": -2.0 }
        ],
        "output": {
            "container": "wav",
            "codec": "pcm_s24le",
            "sample_rate_policy": "preserve",
            "channel_policy": "mono"
        },
        "created_by_user_id": "urn:uuid:01990a00-0000-7000-8000-000000000004",
        "created_at": "2026-08-10T18:00:00.000Z"
    }]);
    sidecar["revision"] = json!(2);
    sidecar["updated_at"] = json!("2026-08-10T18:00:00.000Z");
    let saved = library
        .save_item_sidecar(&sidecar, Some(1))
        .expect("save edit recipe");
    let progress = Mutex::new(Vec::<EditRenderProgress>::new());
    let rendered = library
        .render_edit_recipe(&saved, recipe_id, 2, &ToolPaths::default(), &|event| {
            progress.lock().expect("progress lock").push(event);
        })
        .expect("render derivative");

    assert_eq!(sha256(source_path), source_before);
    assert_ne!(rendered.output_sha256, source_before);
    assert!(rendered.output_path.is_file());
    assert_eq!(rendered.item_sidecar["revision"], 3);
    let derivative = rendered.item_sidecar["audio_assets"]
        .as_array()
        .expect("audio assets")
        .iter()
        .find(|asset| asset["id"] == rendered.asset_id)
        .expect("rendered derivative");
    assert_eq!(derivative["role"], "edited_derivative");
    assert_eq!(derivative["source_asset_id"], source_id);
    assert_eq!(derivative["edit_recipe_id"], recipe_id);
    assert_eq!(derivative["channels"], 1);
    assert_eq!(derivative["duration_ms"], 2_000);
    let stages = progress
        .lock()
        .expect("progress lock after render")
        .iter()
        .map(|event| event.stage)
        .collect::<Vec<_>>();
    assert_eq!(stages.first(), Some(&EditRenderStage::Queued));
    assert_eq!(stages.last(), Some(&EditRenderStage::Ready));

    let second_recipe_id = "urn:uuid:019c0000-0000-7000-8000-000000000802";
    let mut versioned_sidecar = rendered.item_sidecar.clone();
    versioned_sidecar["edit_recipes"]
        .as_array_mut()
        .expect("edit recipe array")
        .insert(
            0,
            json!({
                "id": second_recipe_id,
                "family_id": recipe_id,
                "item_id": ingested.item_id,
                "source_asset_id": source_id,
                "previous_version_id": recipe_id,
                "version": 2,
                "name": "Quieter excerpt",
                "operations": [
                    { "type": "trim", "start_ms": 500, "end_ms": 2500 },
                    { "type": "gain", "db": -4.0 }
                ],
                "output": {
                    "container": "wav",
                    "codec": "pcm_s24le",
                    "sample_rate_policy": "preserve",
                    "channel_policy": "mono"
                },
                "created_by_user_id": "urn:uuid:01990a00-0000-7000-8000-000000000004",
                "created_at": "2026-08-10T18:05:00.000Z"
            }),
        );
    versioned_sidecar["audio_assets"]
        .as_array_mut()
        .expect("audio Asset array")
        .reverse();
    versioned_sidecar["revision"] = json!(4);
    versioned_sidecar["updated_at"] = json!("2026-08-10T18:05:00.000Z");
    let versioned_saved = library
        .save_item_sidecar(&versioned_sidecar, Some(3))
        .expect("save a later recipe version after rendering");

    drop(library);
    let reopened = CestaLibrary::open(temporary.path().join("Cesta Library"))
        .expect("reopen rendered library");
    let recovered = reopened
        .list_item_sidecars()
        .expect("recover rendered item");
    assert_eq!(recovered, vec![versioned_saved]);
}

fn assert_preserved_ingest(
    fixture: &Path,
    source_before: SystemTime,
    result: &IngestResult,
    progress: &[IngestProgress],
) {
    assert_eq!(result.original_sha256, EXPECTED_FIXTURE_SHA256);
    assert_eq!(sha256(fixture), EXPECTED_FIXTURE_SHA256);
    assert_eq!(sha256(&result.original_path), EXPECTED_FIXTURE_SHA256);
    assert_eq!(
        fs::metadata(fixture)
            .and_then(|metadata| metadata.modified())
            .expect("fixture modification time after ingest"),
        source_before
    );
    assert!(
        fs::metadata(&result.original_path)
            .expect("preserved object metadata")
            .permissions()
            .readonly()
    );
    assert_eq!(result.job.state, "succeeded");
    assert_eq!(result.job.stage, IngestStage::Ready);
    assert_eq!(
        progress.first().map(|event| event.stage),
        Some(IngestStage::Selected)
    );
    assert_eq!(
        progress.last().map(|event| event.stage),
        Some(IngestStage::Ready)
    );

    let asset = &result.item_sidecar["audio_assets"][0];
    assert_eq!(asset["sha256"], EXPECTED_FIXTURE_SHA256);
    assert_eq!(asset["container"], "wav");
    assert_eq!(asset["codec"], "pcm_s24le");
    assert_eq!(asset["duration_ms"], 6_000);
    assert_eq!(asset["sample_rate_hz"], 48_000);
    assert_eq!(asset["bit_depth"], 24);
    assert_eq!(asset["channels"], 2);
    assert_eq!(asset["embedded_created_at"]["source"], "embedded_bwf");
    assert_eq!(asset["embedded_created_at"]["confirmed"], false);
    assert_eq!(
        result.item_sidecar["capture_events"][0]["started_at"]["local"],
        "2026-08-09T09:14:31"
    );
}

fn assert_artifacts(result: &IngestResult) {
    let artifact_kinds = result
        .artifacts
        .iter()
        .map(|artifact| artifact.kind.as_str())
        .collect::<Vec<_>>();
    for required in [
        "raw_ffprobe",
        "raw_mediainfo",
        "preview",
        "waveform_peaks",
        "waveform_image",
        "spectrogram",
        "analysis",
    ] {
        assert!(
            artifact_kinds.contains(&required),
            "missing artifact {required}"
        );
    }
    let preview = result
        .artifacts
        .iter()
        .find(|artifact| artifact.kind == "preview")
        .expect("preview artifact");
    let preview_probe = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "json",
        ])
        .arg(&preview.absolute_path)
        .output()
        .expect("probe preview");
    assert!(preview_probe.status.success());
}

fn derivative_rows(library: &CestaLibrary) -> i64 {
    let connection = Connection::open(library.database_path()).expect("open database");
    connection
        .query_row("SELECT COUNT(*) FROM derivatives", [], |row| row.get(0))
        .expect("count derivative rows")
}

fn persist_annotated_sidecar(library: &CestaLibrary, result: &IngestResult) -> Value {
    let expected_revision = result.item_sidecar["revision"]
        .as_i64()
        .expect("ingested item revision");
    let sidecar = annotated_sidecar(result, expected_revision);
    library
        .save_item_sidecar(&sidecar, Some(expected_revision))
        .expect("persist listening record and annotation")
}

fn annotated_sidecar(result: &IngestResult, expected_revision: i64) -> Value {
    let asset_id = result.item_sidecar["audio_assets"][0]["id"]
        .as_str()
        .expect("ingested asset id");
    let mut sidecar = result.item_sidecar.clone();
    sidecar["derived_kind"] = json!("mixed");
    sidecar["revision"] = json!(expected_revision + 1);
    sidecar["updated_at"] = json!("2026-08-09T18:30:00.000Z");
    sidecar["listening_records"] = json!([{
        "id": "urn:uuid:01990a00-0000-7000-8000-000000000020",
        "item_id": result.item_id,
        "target": { "type": "asset", "asset_id": asset_id },
        "author_identity_id": "urn:uuid:01990a00-0000-7000-8000-000000000004",
        "actor_kind": "human",
        "body": "A metallic contact appears behind the room tone.",
        "language": "en",
        "listened_at": {
            "local": "2026-08-09T13:28:00",
            "time_zone": "America/Bogota",
            "utc": "2026-08-09T18:28:00.000Z",
            "source": "user",
            "confirmed": true
        },
        "method": "headphones",
        "location_id": "urn:uuid:01990a00-0000-7000-8000-000000000031",
        "visibility": "project",
        "epistemic_summary": ["heard"],
        "statements": [],
        "annotations": [{
            "id": "urn:uuid:01990a00-0000-7000-8000-000000000021",
            "listening_record_id": "urn:uuid:01990a00-0000-7000-8000-000000000020",
            "target_asset_id": asset_id,
            "start_ms": 1100,
            "end_ms": 2400,
            "body": "Metallic contact.",
            "motivation": "describing",
            "epistemic_status": "heard",
            "tags": ["metal"],
            "created_at": "2026-08-09T18:28:00.000Z",
            "updated_at": "2026-08-09T18:28:00.000Z"
        }],
        "custom_fields": {},
        "created_at": "2026-08-09T18:28:00.000Z",
        "updated_at": "2026-08-09T18:28:00.000Z",
        "revision": 1
    }]);
    sidecar["locations"] = json!([
        {
            "id": "urn:uuid:01990a00-0000-7000-8000-000000000030",
            "role": "capture",
            "geometry": { "type": "Point", "coordinates": [-75.7861, 5.7934] },
            "public_geometry": { "type": "Point", "coordinates": [-75.786, 5.793] },
            "bbox": [-75.7861, 5.7934, -75.7861, 5.7934],
            "label": "Jerico capture site",
            "source": "manual",
            "privacy": "blurred",
            "created_at": "2026-08-09T18:28:00.000Z",
            "updated_at": "2026-08-09T18:28:00.000Z"
        },
        {
            "id": "urn:uuid:01990a00-0000-7000-8000-000000000031",
            "role": "listening",
            "geometry": { "type": "Point", "coordinates": [-75.624, 6.251] },
            "bbox": [-75.624, 6.251, -75.624, 6.251],
            "label": "Medellin listening room",
            "source": "manual",
            "privacy": "hidden",
            "created_at": "2026-08-09T18:28:00.000Z",
            "updated_at": "2026-08-09T18:28:00.000Z"
        }
    ]);
    sidecar
}

fn assert_normalized_listening_rows(library: &CestaLibrary) {
    let connection = Connection::open(library.database_path()).expect("open normalized database");
    let (record_count, annotation_start, annotation_end): (i64, i64, i64) = connection
        .query_row(
            "SELECT
                (SELECT COUNT(*) FROM listening_records),
                start_ms,
                end_ms
             FROM annotations LIMIT 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .expect("normalized listening rows");
    assert_eq!(record_count, 1);
    assert_eq!((annotation_start, annotation_end), (1100, 2400));
}

fn assert_spatial_rows_and_queries(library: &CestaLibrary, item_id: &str) {
    let exact = library
        .query_spatial_item_sidecars(&SpatialQuery {
            bounds: SpatialBounds {
                west: -75.79,
                south: 5.79,
                east: -75.78,
                north: 5.80,
            },
            scope: SpatialGeometryScope::Exact,
            roles: vec!["capture".into()],
            geometry_types: vec!["Point".into()],
            text: None,
        })
        .expect("query exact R-Tree");
    assert_eq!(exact.len(), 1);
    assert_eq!(exact[0]["id"], item_id);

    let listening_exact = library
        .query_spatial_item_sidecars(&SpatialQuery {
            bounds: SpatialBounds {
                west: -75.63,
                south: 6.24,
                east: -75.61,
                north: 6.27,
            },
            scope: SpatialGeometryScope::Exact,
            roles: vec!["listening".into()],
            geometry_types: Vec::new(),
            text: None,
        })
        .expect("query distinct listening location");
    assert_eq!(listening_exact.len(), 1);

    let generalized_capture = library
        .query_spatial_item_sidecars(&SpatialQuery {
            bounds: SpatialBounds {
                west: -75.7862,
                south: 5.88,
                east: -75.7860,
                north: 5.89,
            },
            scope: SpatialGeometryScope::Public,
            roles: vec!["capture".into()],
            geometry_types: vec!["Polygon".into()],
            text: None,
        })
        .expect("query the public grid beyond the exact point");
    assert_eq!(generalized_capture.len(), 1);
    assert_eq!(generalized_capture[0]["id"], item_id);

    let listening_public = library
        .query_spatial_item_sidecars(&SpatialQuery {
            bounds: SpatialBounds {
                west: -75.63,
                south: 6.24,
                east: -75.61,
                north: 6.27,
            },
            scope: SpatialGeometryScope::Public,
            roles: vec!["listening".into()],
            geometry_types: Vec::new(),
            text: None,
        })
        .expect("query public R-Tree");
    assert_eq!(listening_public, Vec::<Value>::new());

    let connection = Connection::open(library.database_path()).expect("open spatial database");
    let (locations, exact_indexed, public_indexed): (i64, i64, i64) = connection
        .query_row(
            "SELECT
                (SELECT COUNT(*) FROM locations),
                (SELECT COUNT(*) FROM location_exact_rtree),
                (SELECT COUNT(*) FROM location_public_rtree)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .expect("normalized location counts");
    assert_eq!((locations, exact_indexed, public_indexed), (2, 2, 1));

    let mut plan = connection
        .prepare(
            "EXPLAIN QUERY PLAN
             SELECT i.id FROM location_exact_rtree AS spatial
             JOIN locations AS location ON location.spatial_id = spatial.spatial_id
             JOIN items AS i ON i.id = location.item_id
             WHERE spatial.min_longitude <= -75.78
               AND spatial.max_longitude >= -75.79
               AND spatial.min_latitude <= 5.80
               AND spatial.max_latitude >= 5.79",
        )
        .expect("prepare R-Tree query plan");
    let details = plan
        .query_map([], |row| row.get::<_, String>(3))
        .expect("read R-Tree query plan")
        .collect::<std::result::Result<Vec<_>, _>>()
        .expect("collect R-Tree query plan")
        .join(" ");
    assert!(
        details.contains("VIRTUAL TABLE INDEX"),
        "query plan: {details}"
    );
}

#[test]
fn a_required_extractor_failure_keeps_the_original_and_can_be_retried_durably() {
    let fixture = fixture_path();
    let temporary = tempfile::tempdir().expect("temporary directory");
    let root = temporary.path().join("Cesta Library");
    let library = CestaLibrary::initialize(&root).expect("initialize library");
    let options = IngestOptions {
        tools: ToolPaths {
            ffprobe: PathBuf::from("definitely-missing-cesta-ffprobe"),
            ..ToolPaths::default()
        },
    };

    let error = library
        .ingest_audio_with_options(&request(&fixture), &options, &|_| {})
        .expect_err("missing ffprobe must fail inspection");
    assert_eq!(error.code(), "tool_unavailable");

    let objects = files_below(&root.join("objects/sha256"));
    assert_eq!(objects.len(), 1);
    assert_eq!(sha256(&objects[0]), EXPECTED_FIXTURE_SHA256);
    assert_eq!(
        library.list_item_sidecars().expect("list sidecars"),
        Vec::<Value>::new()
    );

    let connection = Connection::open(library.database_path()).expect("open database");
    let (status_value, progress_stage, error_code): (String, String, String) = connection
        .query_row(
            "SELECT state, stage, error_code FROM jobs ORDER BY created_at DESC LIMIT 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .expect("failed job row");
    assert_eq!(status_value, "failed");
    assert_eq!(progress_stage, "inspecting");
    assert_eq!(error_code, "tool_unavailable");

    let failed_jobs = library.list_ingest_jobs().expect("list failed jobs");
    assert_eq!(failed_jobs.len(), 1);
    assert_eq!(failed_jobs[0].state, "failed");
    assert_eq!(
        failed_jobs[0].source_name.as_deref(),
        Some("ANTIOQUIA_001_BWF.wav")
    );

    require_tool("ffprobe");
    // Simulate a job created by the old drawer before it rejected inherited grants.
    let mut legacy = request(&fixture);
    legacy.rights["publication_allowed"] = json!(true);
    legacy.rights["machine_processing_allowed"] = json!(true);
    legacy.rights["consent_status"] = json!("granted");
    connection
        .execute(
            "UPDATE jobs SET request_json = ?1 WHERE id = ?2",
            [
                serde_json::to_string(&legacy).unwrap(),
                failed_jobs[0].id.clone(),
            ],
        )
        .expect("install older request");
    let retried = library
        .retry_ingest_job_with_options(&failed_jobs[0].id, &IngestOptions::default(), &|_| {})
        .expect("retry with available extractor");
    assert_eq!(retried.job.state, "succeeded");
    let rights = &retried.item_sidecar["rights"];
    assert_eq!(rights["consent_status"], "pending");
    assert_eq!(rights["publication_allowed"], false);
    assert_eq!(rights["machine_processing_allowed"], false);
    let reopened = CestaLibrary::open(&root).expect("reopen");
    assert_eq!(&reopened.list_item_sidecars().unwrap()[0]["rights"], rights);
    assert_eq!(
        retried.job.retry_of_job_id.as_deref(),
        Some(failed_jobs[0].id.as_str())
    );
    assert_eq!(files_below(&root.join("objects/sha256")).len(), 1);
}

#[test]
fn rejects_unsupported_extensions_before_copying_any_bytes() {
    let temporary = tempfile::tempdir().expect("temporary directory");
    let root = temporary.path().join("Cesta Library");
    let library = CestaLibrary::initialize(&root).expect("initialize library");
    let source = temporary.path().join("notes.txt");
    fs::write(&source, b"not audio").expect("write unsupported source");

    let error = library
        .ingest_audio_with_options(&request(&source), &IngestOptions::default(), &|_| {})
        .expect_err("unsupported extension must fail before preservation");
    assert_eq!(error.code(), "unsupported_extension");
    assert_eq!(
        files_below(&root.join("objects/sha256")),
        Vec::<PathBuf>::new()
    );
    assert_eq!(files_below(&root.join("jobs")), Vec::<PathBuf>::new());
}

#[test]
fn a_corrupted_stored_object_fails_without_leaking_the_staged_partial() {
    let fixture = fixture_path();
    let temporary = tempfile::tempdir().expect("temporary directory");
    let root = temporary.path().join("Cesta Library");
    let library = CestaLibrary::initialize(&root).expect("initialize library");
    // A missing extractor fails ingestion after the original is preserved, so
    // the content-addressed object exists without requiring media tools.
    let options = IngestOptions {
        tools: ToolPaths {
            ffprobe: PathBuf::from("definitely-missing-cesta-ffprobe"),
            ..ToolPaths::default()
        },
    };
    let error = library
        .ingest_audio_with_options(&request(&fixture), &options, &|_| {})
        .expect_err("missing ffprobe must fail inspection");
    assert_eq!(error.code(), "tool_unavailable");
    let object = files_below(&root.join("objects/sha256"))
        .pop()
        .expect("preserved object");
    let mut permissions = fs::metadata(&object)
        .expect("object metadata")
        .permissions();
    #[allow(clippy::permissions_set_readonly_false)]
    permissions.set_readonly(false);
    fs::set_permissions(&object, permissions).expect("make object writable");
    fs::write(&object, b"corrupted bytes").expect("corrupt stored object");

    let error = library
        .ingest_audio_with_options(&request(&fixture), &options, &|_| {})
        .expect_err("checksum mismatch against the corrupted object must fail");
    assert_eq!(error.code(), "checksum_mismatch");
    assert!(
        files_below(&root.join("jobs")).is_empty(),
        "the staged partial must not leak"
    );
}

#[test]
fn reopening_recovers_jobs_interrupted_by_a_killed_process() {
    let temporary = tempfile::tempdir().expect("temporary directory");
    let root = temporary.path().join("Cesta Library");
    let job_id = "urn:uuid:019c0000-0000-7000-8000-000000000901";
    {
        let library = CestaLibrary::initialize(&root).expect("initialize library");
        // Simulate a process killed mid-ingest: a durable `running` job row
        // plus its staged partial copy.
        let connection = Connection::open(library.database_path()).expect("open database");
        connection
            .execute(
                "INSERT INTO jobs (
                    id, type, resource_ids_json, state, stage, completed_steps, total_steps,
                    progress_percent, attempt_count, warnings_json, tool_versions_json,
                    output_artifact_ids_json, created_at, started_at, request_json
                 ) VALUES (?1, 'extract_metadata', '[]', 'running', 'copying', 2, 8, 10, 1,
                    '[]', '{}', '[]', ?2, ?2, ?3)",
                params![
                    job_id,
                    "2026-08-11T13:00:00.000Z",
                    serde_json::to_string(&request(&fixture_path())).expect("request JSON"),
                ],
            )
            .expect("insert interrupted job");
        fs::write(
            root.join("jobs/019c0000-0000-7000-8000-000000000901.partial"),
            b"partial bytes",
        )
        .expect("write orphaned partial");
    }

    let reopened = CestaLibrary::open(&root).expect("reopen library");
    assert_eq!(
        reopened.status().expect("library status").pending_job_count,
        0
    );
    assert_eq!(files_below(&root.join("jobs")), Vec::<PathBuf>::new());
    let jobs = reopened.list_ingest_jobs().expect("list recovered jobs");
    assert_eq!(jobs.len(), 1);
    assert_eq!(jobs[0].state, "failed");
    assert_eq!(jobs[0].error_code.as_deref(), Some("interrupted"));
    assert_eq!(
        jobs[0].error_message.as_deref(),
        Some("interrupted: application closed during processing")
    );
    // The preserved request keeps the failed job retryable.
    assert_eq!(
        jobs[0].source_name.as_deref(),
        Some("ANTIOQUIA_001_BWF.wav")
    );
}

/// The same original may legitimately belong to more than one Item; the
/// content-addressed store already deduplicates the bytes, so asset identity
/// is scoped per Item rather than globally.
#[test]
fn sidecar_saves_store_licence_identifiers_and_keep_custom_licences() {
    let temporary = tempfile::tempdir().expect("temporary directory");
    let library = CestaLibrary::initialize(temporary.path().join("Cesta Library"))
        .expect("initialize library");
    let mut legacy = minimal_sidecar(1, "Legacy spelling");
    legacy["rights"] = json!({ "license": "All rights reserved", "publication_allowed": false });
    let saved = library
        .save_item_sidecar(&legacy, None)
        .expect("legacy sidecar");
    assert_eq!(saved["rights"]["license"], "all-rights-reserved");
    assert_eq!(
        library.list_item_sidecars().expect("items")[0]["rights"]["license"],
        "all-rights-reserved"
    );

    let mut custom = minimal_sidecar(2, "Custom licence");
    custom["rights"] = json!({ "license": "Licencia comunitaria", "publication_allowed": false });
    let saved = library
        .save_item_sidecar(&custom, Some(1))
        .expect("custom sidecar");
    assert_eq!(saved["rights"]["license"], "Licencia comunitaria");
}

#[test]
fn ingest_stores_the_licence_as_an_identifier() {
    require_tool("ffprobe");
    require_tool("ffmpeg");
    let temporary = tempfile::tempdir().expect("temporary directory");
    let library = CestaLibrary::initialize(temporary.path().join("Cesta Library"))
        .expect("initialize library");
    let mut spelled = request(&fixture_path());
    spelled.rights["license"] = json!("CC BY-NC 4.0");
    spelled.rights["consent_status"] = json!("not_required");
    spelled.rights["publication_allowed"] = json!(true);
    spelled.rights["machine_processing_allowed"] = json!(true);
    spelled.rights["download_policy"] = json!("public_original");
    let result = library
        .ingest_audio_with_options(&spelled, &IngestOptions::default(), &|_| {})
        .expect("import");
    assert_eq!(result.item_sidecar["rights"]["license"], "CC-BY-NC-4.0");
    let disk: Value = serde_json::from_slice(&fs::read(result.sidecar_path).unwrap()).unwrap();
    assert_eq!(disk["rights"]["consent_status"], "pending");
    assert_eq!(disk["rights"]["publication_allowed"], false);
    assert_eq!(disk["rights"]["machine_processing_allowed"], false);
    assert_eq!(disk["rights"]["download_policy"], "none");

    let mut blank = request(&fixture_path());
    blank.rights["license"] = json!("");
    blank.rights["consent_status"] = json!("withdrawn");
    let result = library
        .ingest_audio_with_options(&blank, &IngestOptions::default(), &|_| {})
        .expect("import");
    assert_eq!(
        result.item_sidecar["rights"]["license"],
        "all-rights-reserved"
    );
    assert_eq!(result.item_sidecar["rights"]["consent_status"], "withdrawn");
}

#[test]
fn imports_the_same_original_into_two_items() {
    require_tool("ffprobe");
    require_tool("ffmpeg");
    let temporary = tempfile::tempdir().expect("temporary directory");
    let library = CestaLibrary::initialize(temporary.path().join("Cesta Library"))
        .expect("initialize library");
    let fixture = fixture_path();

    let first = library
        .ingest_audio_with_options(&request(&fixture), &IngestOptions::default(), &|_| {})
        .expect("first import");
    let second = library
        .ingest_audio_with_options(&request(&fixture), &IngestOptions::default(), &|_| {})
        .expect("second import of the same original must succeed");

    assert_ne!(first.item_id, second.item_id);
    assert_eq!(first.original_sha256, second.original_sha256);
    assert_eq!(library.status().expect("status").item_count, 2);
}

fn request(source_path: &Path) -> IngestRequest {
    IngestRequest {
        target: None,
        source_path: source_path.to_path_buf(),
        workspace_id: "urn:uuid:01990a00-0000-7000-8000-000000000001".into(),
        project_id: "urn:uuid:01990a00-0000-7000-8000-000000000002".into(),
        activity_id: Some("urn:uuid:01990a00-0000-7000-8000-000000000003".into()),
        owner_user_id: "urn:uuid:01990a00-0000-7000-8000-000000000004".into(),
        created_by_user_id: "urn:uuid:01990a00-0000-7000-8000-000000000004".into(),
        recordist_actor_id: None,
        title: Some("Antioquia field recorder test".into()),
        language: "en".into(),
        visibility: "project".into(),
        rights: json!({
            "license": "all-rights-reserved",
            "consent_status": "pending",
            "sensitivity": "normal",
            "publication_allowed": false,
            "machine_processing_allowed": false,
            "public_location_policy": "blurred"
        }),
    }
}

fn fixture_path() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/public/demo/ANTIOQUIA_001_BWF.wav")
        .canonicalize()
        .expect("BWF fixture")
}

fn sha256(path: &Path) -> String {
    let bytes = fs::read(path).expect("read file for checksum");
    Sha256::digest(bytes)
        .iter()
        .fold(String::with_capacity(64), |mut out, byte| {
            let _ = write!(out, "{byte:02x}");
            out
        })
}

fn require_tool(tool: &str) {
    let available = Command::new(tool)
        .arg("-version")
        .output()
        .is_ok_and(|output| output.status.success());
    assert!(
        available,
        "required integration-test tool `{tool}` is unavailable"
    );
}

fn files_below(path: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let mut directories = vec![path.to_path_buf()];
    while let Some(directory) = directories.pop() {
        for entry in fs::read_dir(directory).expect("read fixture tree") {
            let path = entry.expect("directory entry").path();
            if path.is_dir() {
                directories.push(path);
            } else {
                files.push(path);
            }
        }
    }
    files
}

#[test]
fn project_restore_commits_items_and_metadata_together_and_rejects_conflicts() {
    let temporary = tempfile::tempdir().expect("temporary directory");
    let library = CestaLibrary::initialize(temporary.path()).expect("initialize");
    let first = minimal_sidecar(1, "First");
    let mut second = minimal_sidecar(1, "Second");
    second["id"] = json!("urn:uuid:019c0000-0000-7000-8000-000000000911");
    let state = json!({"value": {"projects": ["fixture project"]}});
    let saved = library
        .commit_project_bundle(&[first.clone(), second.clone()], &state, 0)
        .expect("restore");
    assert_eq!(saved["revision"], 1);
    assert_eq!(library.status().expect("status").item_count, 2);
    assert_eq!(
        library.read_local_state().expect("state"),
        Some(saved.clone())
    );
    let mut third = minimal_sidecar(1, "Third");
    third["id"] = json!("urn:uuid:019c0000-0000-7000-8000-000000000912");
    assert!(
        library
            .commit_project_bundle(&[third.clone(), first], &state, 1)
            .is_err()
    );
    assert_eq!(library.status().expect("status").item_count, 2);
    assert_eq!(library.read_local_state().expect("state"), Some(saved));
    assert!(library.commit_project_bundle(&[third], &state, 0).is_err());
    assert_eq!(library.status().expect("status").item_count, 2);
}

#[test]
fn concurrent_last_handle_drop_and_reopen_preserve_library_ownership() {
    use std::sync::{Arc, Barrier};

    let temporary = tempfile::tempdir().expect("temporary directory");
    let root = temporary.path();
    drop(CestaLibrary::initialize(root).expect("initialize"));
    let start = Arc::new(Barrier::new(8));
    std::thread::scope(|scope| {
        for _ in 0..8 {
            let start = Arc::clone(&start);
            scope.spawn(move || {
                start.wait();
                for _ in 0..100 {
                    let library = CestaLibrary::open(root).expect("concurrent reopen");
                    let clone = library.clone();
                    drop(library);
                    std::thread::yield_now();
                    drop(clone);
                }
            });
        }
    });
    CestaLibrary::open(root).expect("final ownership is released");
}

#[test]
fn local_archive_migrates_legacy_metadata_once_and_recovers_a_crash_window() {
    let temporary = tempfile::tempdir().expect("temporary directory");
    let root = temporary.path();
    drop(CestaLibrary::initialize(root).expect("initialize"));
    let connection = Connection::open(root.join("cesta.sqlite")).expect("SQLite");
    connection
        .execute_batch(
            "DROP TABLE local_archive_state; DELETE FROM schema_migrations WHERE version = 8;",
        )
        .expect("simulate version 7 Library");
    drop(connection);
    let legacy = json!({"format": "cesta-local-archive@1", "revision": 3, "value": {"projects": ["preserved"]}});
    let path = root.join("sidecars/local-archive.json");
    fs::write(&path, serde_json::to_vec(&legacy).expect("json")).expect("legacy archive");
    let library = CestaLibrary::open(root).expect("migrate");
    assert_eq!(
        library.read_local_state().expect("state"),
        Some(legacy.clone())
    );
    fs::write(
        &path,
        b"{\"format\":\"cesta-local-archive@1\",\"revision\":4,\"value\":{}}",
    )
    .expect("simulate uncommitted mirror");
    drop(library);
    let reopened = CestaLibrary::open(root).expect("recover");
    assert_eq!(
        reopened.read_local_state().expect("state"),
        Some(legacy.clone())
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(path).expect("mirror")).expect("json"),
        legacy
    );
    assert!(
        fs::read_dir(root.join("backups"))
            .expect("backups")
            .any(|entry| entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .starts_with("local-archive-recovery-"))
    );
}

#[cfg(unix)]
#[test]
fn failed_archive_mirror_rolls_back_item_rows_and_files() {
    use std::os::unix::fs::PermissionsExt;
    let temporary = tempfile::tempdir().expect("temporary directory");
    let library = CestaLibrary::initialize(temporary.path()).expect("initialize");
    let sidecars = temporary.path().join("sidecars");
    fs::set_permissions(&sidecars, fs::Permissions::from_mode(0o500))
        .expect("inject state write failure");
    let result =
        library.commit_project_bundle(&[minimal_sidecar(1, "Rejected")], &json!({"value": {}}), 0);
    fs::set_permissions(&sidecars, fs::Permissions::from_mode(0o700))
        .expect("restore test permissions");
    assert!(result.is_err());
    assert_eq!(library.status().expect("status").item_count, 0);
    assert_eq!(library.read_local_state().expect("state"), None);
    assert_eq!(
        fs::read_dir(sidecars.join("items"))
            .expect("sidecars")
            .count(),
        0
    );
}

#[test]
fn loudness_normalised_render_keeps_the_source_sample_rate() {
    require_tool("ffprobe");
    require_tool("ffmpeg");
    let temporary = tempfile::tempdir().expect("temporary directory");
    let library = CestaLibrary::initialize(temporary.path().join("Cesta Library"))
        .expect("initialize library");
    let ingested = library
        .ingest_audio_with_options(
            &request(&fixture_path()),
            &IngestOptions::default(),
            &|_| {},
        )
        .expect("ingest source");
    let source_asset = &ingested.item_sidecar["audio_assets"][0];
    let source_id = source_asset["id"].as_str().expect("source asset id");
    let source_rate = source_asset["sample_rate_hz"].clone();
    assert!(source_rate.is_u64(), "ingest records the source rate");
    let recipe_id = "urn:uuid:019c0000-0000-7000-8000-000000000811";
    let mut sidecar = ingested.item_sidecar.clone();
    sidecar["edit_recipes"] = json!([{
        "id": recipe_id,
        "family_id": recipe_id,
        "item_id": ingested.item_id,
        "source_asset_id": source_id,
        "version": 1,
        "name": "Broadcast loudness",
        "operations": [
            { "type": "trim", "start_ms": 0, "end_ms": 2000 },
            { "type": "loudness_normalize", "integrated_lufs": -23.0, "true_peak_dbtp": -1.0, "mode": "two_pass" }
        ],
        "output": {
            "container": "wav",
            "codec": "pcm_s24le",
            "sample_rate_policy": "preserve",
            "channel_policy": "preserve"
        },
        "created_by_user_id": "urn:uuid:01990a00-0000-7000-8000-000000000004",
        "created_at": "2026-12-07T18:00:00.000Z"
    }]);
    sidecar["revision"] = json!(2);
    sidecar["updated_at"] = json!("2026-12-07T18:00:00.000Z");
    let saved = library
        .save_item_sidecar(&sidecar, Some(1))
        .expect("save edit recipe");
    let rendered = library
        .render_edit_recipe(&saved, recipe_id, 2, &ToolPaths::default(), &|_| {})
        .expect("render loudness-normalised derivative");
    let derivative = rendered.item_sidecar["audio_assets"]
        .as_array()
        .expect("audio assets")
        .iter()
        .find(|asset| asset["id"] == rendered.asset_id)
        .expect("rendered derivative");
    assert_eq!(derivative["sample_rate_hz"], source_rate);
}
