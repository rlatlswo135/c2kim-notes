//! 앱 창의 크기와 앱 메뉴의 `연결 해제…`·`설정…`. 첫 실행 안내 동안은 작은 고정 창, 노트 화면은 크기를 조절할 수 있는 큰 창이다.

use tauri::menu::MenuItem;
use tauri::{AppHandle, LogicalSize, Manager, Runtime};

/// 첫 실행 안내 창의 안쪽 크기(고정).
const ONBOARDING: (f64, f64) = (720.0, 520.0);
/// 노트 창의 크기. 화면(작업 영역)이 작으면 화면에 맞춘다.
const NOTES: (f64, f64) = (1280.0, 800.0);
/// 노트 창의 최소 크기(tauri.conf.json과 같다).
const NOTES_MIN: (f64, f64) = (480.0, 420.0);

/// 앱 메뉴의 `연결 해제…`. 연결돼 있고 노트 화면일 때만 누를 수 있다.
pub struct DisconnectMenu<R: Runtime>(pub MenuItem<R>);

/// 앱 메뉴의 `설정…`(⌘,). 노트 화면일 때만 누를 수 있다(안내 중에는 노트 폴더가 없다).
pub struct SettingsMenu<R: Runtime>(pub MenuItem<R>);

pub enum Mode {
    /// 첫 실행 안내.
    Onboarding,
    /// 노트 화면. `connected`면 `연결 해제…`를 켠다.
    Notes { connected: bool },
}

/// 창 크기와 메뉴를 그 모드에 맞추고 창을 가운데에 둔다.
pub fn apply<R: Runtime>(app: &AppHandle<R>, mode: Mode) -> tauri::Result<()> {
    let connected = matches!(mode, Mode::Notes { connected: true });
    if let Some(menu) = app.try_state::<DisconnectMenu<R>>() {
        menu.0.set_enabled(connected)?;
    }
    if let Some(menu) = app.try_state::<SettingsMenu<R>>() {
        menu.0.set_enabled(matches!(mode, Mode::Notes { .. }))?;
    }
    let Some(window) = app.get_webview_window("main") else { return Ok(()) };
    match mode {
        Mode::Onboarding => {
            window.unmaximize()?;
            window.set_min_size(None::<LogicalSize<f64>>)?;
            window.set_resizable(false)?;
            window.set_maximizable(false)?;
            window.set_size(LogicalSize::new(ONBOARDING.0, ONBOARDING.1))?;
        }
        Mode::Notes { .. } => {
            window.set_resizable(true)?;
            window.set_maximizable(true)?;
            window.set_min_size(Some(LogicalSize::new(NOTES_MIN.0, NOTES_MIN.1)))?;
            let (mut width, mut height) = NOTES;
            if let Some(monitor) = window.current_monitor()? {
                let area = monitor.work_area().size.to_logical::<f64>(monitor.scale_factor());
                width = width.min(area.width);
                // 크기는 창의 안쪽이다. 제목 막대만큼 남겨 화면 안에 들어오게 한다.
                height = height.min(area.height - 32.0);
            }
            window.set_size(LogicalSize::new(width, height))?;
        }
    }
    window.center()
}
