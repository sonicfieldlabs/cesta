mod commands;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// Starts the native Cesta application and registers its least-privilege command surface.
///
/// # Panics
///
/// Panics when Tauri cannot initialize or run the desktop application.
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(commands::ActiveLibraryState::default())
        .manage(commands::UploadState::default())
        .setup(|app| {
            if let Ok(Some(library)) = commands::active_library(app.handle()) {
                commands::allow_library_media(app.handle(), library.root())?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::initialize_library,
            commands::get_active_library,
            commands::get_import_candidate,
            commands::list_import_candidates,
            commands::list_item_sidecars,
            commands::inventory_objects,
            commands::read_local_state,
            commands::save_local_state,
            commands::commit_project_bundle,
            commands::list_ingest_jobs,
            commands::query_spatial_item_sidecars,
            commands::save_item_sidecar,
            commands::render_edit_recipe,
            commands::import_audio,
            commands::retry_ingest_job,
            commands::begin_upload,
            commands::append_upload,
            commands::finish_upload,
            commands::abort_upload,
        ])
        .run(tauri::generate_context!())
        .expect("Cesta Desktop failed to start");
}
