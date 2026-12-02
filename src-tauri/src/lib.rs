mod commands;
mod vault;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let root = app.path().document_dir()?.join("c2kim-notes");
            app.manage(commands::VaultRoot(root));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_tree,
            commands::read_note,
            commands::write_note,
            commands::create_note,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
