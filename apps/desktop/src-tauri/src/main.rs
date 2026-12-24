// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod db;
mod migration;
mod sidecar;

use std::sync::Mutex;

use tauri::Manager;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            // 一次性迁移旧 bundle identifier 对应的数据目录到新目录，避免升级后丢数据。
            if let Some(legacy_data_dir) = migration::legacy_app_data_dir(&data_dir) {
                migration::migrate_legacy_dir(&legacy_data_dir, &data_dir)?;
            }
            std::fs::create_dir_all(&data_dir)?;
            // 旧数据库文件名一并改名为 melot.db（含 -wal/-shm）。
            migration::migrate_legacy_db_files(&data_dir)?;
            // sidecar 独立运行默认数据目录同步迁移到 ~/.melot。
            if let Ok(home_dir) = app.path().home_dir() {
                let (legacy_home, current_home) = migration::legacy_home_data_dirs(&home_dir);
                migration::migrate_legacy_dir(&legacy_home, &current_home)?;
            }
            let profiles_root = data_dir.join("profiles");
            std::fs::create_dir_all(&profiles_root)?;
            let db = db::Db::open(&data_dir.join(migration::DB_FILE_NAME))?;
            let resource_dir = app.path().resource_dir().ok();
            app.manage(commands::AppState {
                db: Mutex::new(db),
                sidecar: Mutex::new(None),
                profiles_root,
                resource_dir,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_account_groups,
            commands::create_account_group,
            commands::update_account_group,
            commands::delete_account_group,
            commands::list_drafts,
            commands::save_draft,
            commands::delete_draft,
            commands::open_platform_login,
            commands::check_platform_status,
            commands::prepare_dispatch,
            commands::start_manual_dispatch,
            commands::list_dispatch_runs
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // App 退出时优雅回收 Sidecar 子进程
                if let Some(state) = app.try_state::<commands::AppState>() {
                    state.shutdown_sidecar();
                }
            }
        });
}