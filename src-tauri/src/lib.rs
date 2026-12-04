mod commands;
mod connection;
mod github;
mod merge;
mod repo;
mod settings;
mod vault;
mod window;

use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // GitHub와의 통신은 30초 동안 응답이 없으면 실패로 본다(story.md 범위 3).
    repo::set_timeouts();
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        // 테마 가져오기의 파일 고르기 창. Rust 명령만 띄운다(화면에 권한을 주지 않는다).
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // 노트 폴더는 연결했는지·로컬로 쓰는지에 따라 정해진다. 옛 `~/Documents/c2kim-notes`는 더 이상 쓰지 않는다.
            let dirs = connection::Dirs {
                config: app.path().app_config_dir()?,
                notes: app.path().document_dir()?.join("C2Kim Notes"),
            };
            let root = connection::resolve(&dirs, |login| matches!(connection::keychain::read(login), Ok(Some(_))));
            let mode = match &root {
                None => window::Mode::Onboarding,
                Some(root) => window::Mode::Notes { connected: root.login.is_some() },
            };
            app.manage(commands::Vault::new(root));
            app.manage(commands::Connect::new(dirs));
            #[cfg(target_os = "macos")]
            {
                let (menu, disconnect, settings) = menu::build(app.handle())?;
                app.set_menu(menu)?;
                app.manage(window::DisconnectMenu(disconnect));
                app.manage(window::SettingsMenu(settings));
            }
            // 창은 숨긴 채 만들어진다(tauri.conf.json). 안내 창 또는 노트 창 크기로 맞춘 뒤 보인다.
            window::apply(app.handle(), mode)?;
            if let Some(main) = app.get_webview_window("main") {
                main.show()?;
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            // ⌘Q도 창 닫기와 같게: 창에 닫기 요청을 보내 화면이 저장을 마치거나 확인을 받은 뒤 닫는다.
            if event.id() == menu::QUIT {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.close();
                }
            }
            // 연결 해제도 화면이 먼저 묻고 저장한 뒤 해제 명령을 부른다(종료와 같은 방향).
            if event.id() == menu::DISCONNECT {
                let _ = app.emit(menu::DISCONNECT_REQUESTED, ());
            }
            // `설정…`(⌘,): 화면이 설정 창을 열거나 닫는다. 이 단축키는 메뉴만 받는다(화면이 같은 키를 다시 처리하지 않는다).
            if event.id() == menu::SETTINGS {
                let _ = app.emit(menu::SETTINGS_REQUESTED, ());
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_tree,
            commands::read_note,
            commands::write_note,
            commands::create_note,
            commands::create_folder,
            commands::rename_entry,
            commands::move_entry,
            commands::list_trash,
            commands::trash_entry,
            commands::restore_entry,
            commands::purge_entry,
            commands::empty_trash,
            commands::read_settings,
            commands::update_settings,
            commands::reset_settings,
            commands::list_themes,
            commands::save_theme,
            commands::delete_theme,
            commands::import_theme,
            commands::open_settings_file,
            commands::open_themes_folder,
            commands::connection_status,
            commands::use_local,
            commands::auth_start,
            commands::open_login_page,
            commands::auth_poll,
            commands::auth_cancel,
            commands::prepare_repo,
            commands::disconnect,
            commands::start_notes,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

mod menu {
    pub const QUIT: &str = "quit";
    pub const DISCONNECT: &str = "disconnect";
    pub const SETTINGS: &str = "settings";
    /// 화면에 보내는 이벤트: 앱 메뉴의 `연결 해제…`를 눌렀다.
    pub const DISCONNECT_REQUESTED: &str = "disconnect-requested";
    /// 화면에 보내는 이벤트: 앱 메뉴의 `설정…`을 눌렀다(⌘, 포함).
    pub const SETTINGS_REQUESTED: &str = "settings-requested";

    /// macOS 앱 메뉴와 그 안의 `설정…`·`연결 해제…` 항목(처음에는 흐리다. 노트 화면을 열 때 켠다. 연결 해제는 연결돼 있을 때만).
    /// 기본 메뉴의 종료는 저장을 기다리지 않고 끝내므로 종료만 직접 만든다.
    /// 되돌리기는 편집기(CodeMirror)가 맡도록 편집 메뉴에 넣지 않는다.
    #[cfg(target_os = "macos")]
    pub fn build<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
    ) -> tauri::Result<(tauri::menu::Menu<R>, tauri::menu::MenuItem<R>, tauri::menu::MenuItem<R>)> {
        use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};

        let disconnect = MenuItem::with_id(app, DISCONNECT, "연결 해제…", false, None::<&str>)?;
        let settings = MenuItem::with_id(app, SETTINGS, "설정…", false, Some("CmdOrCtrl+,"))?;

        let app_menu = Submenu::with_items(
            app,
            "C2Kim Notes",
            true,
            &[
                &PredefinedMenuItem::about(app, None, None)?,
                &PredefinedMenuItem::separator(app)?,
                &settings,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::hide(app, None)?,
                &PredefinedMenuItem::hide_others(app, None)?,
                &PredefinedMenuItem::show_all(app, None)?,
                &PredefinedMenuItem::separator(app)?,
                &disconnect,
                &PredefinedMenuItem::separator(app)?,
                &MenuItem::with_id(app, QUIT, "C2Kim Notes 종료", true, Some("CmdOrCtrl+Q"))?,
            ],
        )?;
        let edit_menu = Submenu::with_items(
            app,
            "편집",
            true,
            &[
                &PredefinedMenuItem::cut(app, None)?,
                &PredefinedMenuItem::copy(app, None)?,
                &PredefinedMenuItem::paste(app, None)?,
                &PredefinedMenuItem::select_all(app, None)?,
            ],
        )?;
        let window_menu = Submenu::with_items(
            app,
            "윈도우",
            true,
            &[
                &PredefinedMenuItem::minimize(app, None)?,
                &PredefinedMenuItem::close_window(app, None)?,
            ],
        )?;
        Ok((Menu::with_items(app, &[&app_menu, &edit_menu, &window_menu])?, disconnect, settings))
    }
}
