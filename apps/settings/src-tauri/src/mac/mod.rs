//! Edición Mac: Launchpad, Spotlight and stacks.
//!
//! They live in this process, which stays in the background for them
//! (`--launcher`, started by the dock) with their three windows made in
//! advance and hidden, so they open at once. A message-only window
//! receives the dock's requests (`muelle_shell::launcher_link`) and the
//! Spotlight shortcut, Alt+Space.

pub mod apps;
pub mod files;
pub mod icons;

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use muelle_config::{Config, StackView};
use muelle_shell::launcher_link::{self, Command};
use serde::Serialize;
use serde_json::Value;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, WindowEvent, utils::config::WindowEffectsConfig,
    window::Effect,
};
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        Graphics::Dwm::{DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND, DwmSetWindowAttribute},
        System::{
            Com::{COINIT_APARTMENTTHREADED, CoInitializeEx},
            LibraryLoader::GetModuleHandleW,
        },
        UI::{
            Input::KeyboardAndMouse::{
                MOD_ALT, MOD_NOREPEAT, RegisterHotKey, UnregisterHotKey, VK_SPACE,
            },
            WindowsAndMessaging::{
                CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, HWND_MESSAGE, MSG,
                RegisterClassW, RegisterWindowMessageW, TranslateMessage, WINDOW_EX_STYLE,
                WINDOW_STYLE, WM_HOTKEY, WNDCLASSW,
            },
        },
    },
    core::w,
};

pub use apps::AppEntry;
pub use files::FileEntry;

/// The background mode's argument.
pub const RESIDENT_ARG: &str = "--launcher";

const LAUNCHPAD: &str = "launchpad";
const SPOTLIGHT: &str = "spotlight";
const STACK: &str = "stack";
const SPOTLIGHT_SIZE: (f64, f64) = (680.0, 58.0);
const HOTKEY_ID: i32 = 1;
/// A click on the dock icon of an open Launchpad first takes the focus away
/// from it, which closes it; the click that follows must not open it again.
const REOPEN_GUARD: Duration = Duration::from_millis(450);

static RESIDENT: AtomicBool = AtomicBool::new(false);
static APP: OnceLock<AppHandle> = OnceLock::new();
static MESSAGE: OnceLock<u32> = OnceLock::new();

/// `true` while this process stays in the background for Launchpad,
/// Spotlight and stacks: closing Settings then does not end it.
pub fn is_resident() -> bool {
    RESIDENT.load(Ordering::Relaxed)
}

/// State shared by the commands.
#[derive(Default)]
pub struct Launcher {
    apps: apps::AppList,
    files: Arc<files::FileIndex>,
    /// What a window must show when it is ready (an event sent before its
    /// page listened would be lost).
    pending: Mutex<HashMap<&'static str, Value>>,
    /// When each window last lost the focus.
    blurred: Mutex<HashMap<String, Instant>>,
}

fn config() -> Config {
    muelle_config::load(&muelle_config::default_path())
        .ok()
        .flatten()
        .unwrap_or_default()
}

fn wanted(config: &Config) -> bool {
    config.show_launchpad || config.spotlight || config.downloads_stack
}

/// Starts the background mode once: the message window, the shortcut and
/// the hidden windows. Called with `--launcher`, or from Settings when a Mac
/// feature is turned on while it is open.
pub fn start(app: &AppHandle) {
    if RESIDENT.swap(true, Ordering::Relaxed) {
        return;
    }
    let _ = APP.set(app.clone());
    let _ = thread::Builder::new()
        .name("muelle-launcher".into())
        .spawn(message_loop);
    for label in [LAUNCHPAD, SPOTLIGHT, STACK] {
        if let Err(error) = window(app, label) {
            eprintln!("muelle-settings: ventana {label}: {error}");
        }
    }
    // The first Launchpad and Spotlight find everything ready.
    let launcher = app.state::<Launcher>();
    launcher.files.refresh();
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = handle.state::<Launcher>().apps.get();
    });
}

/// Starts the background mode if a Mac feature is on (after Settings saved).
pub fn apply_preferences(app: &AppHandle, config: &Config) {
    if wanted(config) {
        start(app);
    }
    // Registers or drops Alt+Space on the message window's thread.
    let _ = launcher_link::send(Command::Reload, (0, 0));
}

/// Handles the launcher arguments of a launch (the first one, or one passed
/// on by the single-instance plugin). `true` if they were launcher arguments.
pub fn handle_arguments(app: &AppHandle, arguments: &[String]) -> bool {
    if !arguments.iter().any(|argument| argument == RESIDENT_ARG) {
        return false;
    }
    start(app);
    let command = arguments
        .iter()
        .position(|argument| Command::from_argument(argument).is_some())
        .map(|index| {
            let command = Command::from_argument(&arguments[index]);
            let number = |offset: usize| {
                arguments
                    .get(index + offset)
                    .and_then(|value| value.parse::<i32>().ok())
                    .unwrap_or(0)
            };
            (command, (number(1), number(2)))
        });
    if let Some((Some(command), point)) = command {
        run(app, command, point);
    }
    true
}

/* ------------------------------------------------------------- windows */

fn window(app: &AppHandle, label: &'static str) -> tauri::Result<WebviewWindow> {
    if let Some(window) = app.get_webview_window(label) {
        return Ok(window);
    }
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("launcher.html".into()))
        .initialization_script(format!("window.__MUELLE_VIEW__ = \"{label}\";"))
        .title(match label {
            LAUNCHPAD => "Launchpad",
            SPOTLIGHT => "Spotlight",
            _ => "Muelle",
        })
        .decorations(false)
        .transparent(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .visible(false)
        .focused(false);
    let window = match label {
        SPOTLIGHT => builder
            .inner_size(SPOTLIGHT_SIZE.0, SPOTLIGHT_SIZE.1)
            .shadow(true)
            .always_on_top(true)
            .effects(WindowEffectsConfig {
                effects: vec![Effect::Acrylic],
                ..WindowEffectsConfig::default()
            })
            .build()?,
        // Launchpad stays under the dock, as on macOS; a stack opens over it.
        LAUNCHPAD => builder.inner_size(800.0, 600.0).shadow(false).build()?,
        _ => builder
            .inner_size(800.0, 600.0)
            .shadow(false)
            .always_on_top(true)
            .build()?,
    };
    if label == SPOTLIGHT {
        round_corners(&window);
    }
    let blurred_label = label.to_owned();
    let handle = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Focused(false) = event
            && let Ok(mut blurred) = handle.state::<Launcher>().blurred.lock()
        {
            blurred.insert(blurred_label.clone(), Instant::now());
        }
    });
    Ok(window)
}

/// Windows 11 rounds the corners of Spotlight's acrylic panel.
fn round_corners(window: &WebviewWindow) {
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(hwnd.0 as _);
    let preference = DWMWCP_ROUND;
    // SAFETY: Our own window; the value lives for the call.
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            (&raw const preference).cast(),
            size_of_val(&preference) as u32,
        );
    }
}

fn recently_blurred(app: &AppHandle, label: &str) -> bool {
    app.state::<Launcher>()
        .blurred
        .lock()
        .ok()
        .and_then(|blurred| blurred.get(label).copied())
        .is_some_and(|when| when.elapsed() < REOPEN_GUARD)
}

fn monitor_at(app: &AppHandle, point: Option<(f64, f64)>) -> Option<Monitor> {
    let (x, y) = point.or_else(|| {
        app.cursor_position()
            .ok()
            .map(|position| (position.x, position.y))
    })?;
    app.monitor_from_point(x, y)
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())
}

fn cover(window: &WebviewWindow, monitor: &Monitor) {
    let _ = window.set_position(*monitor.position());
    let _ = window.set_size(*monitor.size());
}

fn present(
    app: &AppHandle,
    window: &WebviewWindow,
    label: &'static str,
    event: &str,
    payload: Value,
) {
    if let Ok(mut pending) = app.state::<Launcher>().pending.lock() {
        pending.insert(label, payload.clone());
    }
    let _ = window.show();
    let _ = window.set_focus();
    let _ = app.emit_to(label, event, payload);
}

fn run(app: &AppHandle, command: Command, point: (i32, i32)) {
    match command {
        Command::Launchpad => show_launchpad(app),
        Command::Spotlight => toggle_spotlight(app),
        Command::StackBottom => show_stack(app, "bottom", point),
        Command::StackLeft => show_stack(app, "left", point),
        Command::StackRight => show_stack(app, "right", point),
        Command::Reload => {}
    }
}

fn show_launchpad(app: &AppHandle) {
    let Ok(window) = window(app, LAUNCHPAD) else {
        return;
    };
    // Its own dock icon closes an open Launchpad (see `REOPEN_GUARD`).
    if window.is_visible().unwrap_or(false) || recently_blurred(app, LAUNCHPAD) {
        let _ = app.emit_to(LAUNCHPAD, "close", ());
        return;
    }
    if let Some(monitor) = monitor_at(app, None) {
        cover(&window, &monitor);
    }
    present(app, &window, LAUNCHPAD, "show", Value::Null);
}

fn toggle_spotlight(app: &AppHandle) {
    let Ok(window) = window(app, SPOTLIGHT) else {
        return;
    };
    if window.is_visible().unwrap_or(false) {
        let _ = window.hide();
        return;
    }
    if let Some(monitor) = monitor_at(app, None) {
        let scale = monitor.scale_factor();
        let (position, size) = (monitor.position(), monitor.size());
        let width = (SPOTLIGHT_SIZE.0 * scale).round() as i32;
        let _ = window.set_size(LogicalSize::new(SPOTLIGHT_SIZE.0, SPOTLIGHT_SIZE.1));
        let _ = window.set_position(PhysicalPosition::new(
            position.x + (size.width as i32 - width) / 2,
            position.y + (f64::from(size.height) * 0.22).round() as i32,
        ));
    }
    present(app, &window, SPOTLIGHT, "show", Value::Null);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StackRequest {
    path: String,
    name: String,
    x: f64,
    y: f64,
    edge: &'static str,
    view: StackView,
}

fn show_stack(app: &AppHandle, edge: &'static str, point: (i32, i32)) {
    let Some(folder) = files::downloads() else {
        return;
    };
    let Ok(window) = window(app, STACK) else {
        return;
    };
    let monitor = monitor_at(app, Some((f64::from(point.0), f64::from(point.1))));
    let (origin, scale) = monitor.as_ref().map_or(((0, 0), 1.0), |monitor| {
        let position = monitor.position();
        ((position.x, position.y), monitor.scale_factor())
    });
    if let Some(monitor) = &monitor {
        cover(&window, monitor);
    } else {
        let _ = window.set_size(PhysicalSize::new(1920, 1080));
    }
    let request = StackRequest {
        name: display_name(&folder),
        path: folder.to_string_lossy().into_owned(),
        x: f64::from(point.0 - origin.0) / scale,
        y: f64::from(point.1 - origin.1) / scale,
        edge,
        view: config().stack_view,
    };
    let payload = serde_json::to_value(request).unwrap_or(Value::Null);
    present(app, &window, STACK, "stack", payload);
}

fn display_name(folder: &std::path::Path) -> String {
    let name = muelle_shell::names::display_name(&folder.to_string_lossy());
    if name.is_empty() {
        folder
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default()
    } else {
        name
    }
}

/* ------------------------------------------- message window and shortcut */

fn message_loop() {
    // SAFETY: A message-only window owned by this thread, and its loop.
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let Ok(instance) = GetModuleHandleW(None) else {
            return;
        };
        let class = WNDCLASSW {
            lpfnWndProc: Some(window_proc),
            hInstance: instance.into(),
            lpszClassName: launcher_link::WINDOW_CLASS,
            ..WNDCLASSW::default()
        };
        RegisterClassW(&raw const class);
        let _ = MESSAGE.set(RegisterWindowMessageW(launcher_link::MESSAGE));
        let Ok(hwnd) = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            launcher_link::WINDOW_CLASS,
            w!("Muelle Launcher"),
            WINDOW_STYLE(0),
            0,
            0,
            0,
            0,
            Some(HWND_MESSAGE),
            None,
            Some(instance.into()),
            None,
        ) else {
            return;
        };
        register_shortcut(hwnd);
        let mut message = MSG::default();
        while GetMessageW(&raw mut message, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&raw const message);
            DispatchMessageW(&raw const message);
        }
    }
}

/// Alt+Space opens Spotlight when it is on in Settings. Another app may
/// already own the shortcut (PowerToys Run): then it simply stays theirs.
fn register_shortcut(hwnd: HWND) {
    // SAFETY: Our own window and hotkey id.
    unsafe {
        let _ = UnregisterHotKey(Some(hwnd), HOTKEY_ID);
        if config().spotlight
            && RegisterHotKey(
                Some(hwnd),
                HOTKEY_ID,
                MOD_ALT | MOD_NOREPEAT,
                u32::from(VK_SPACE.0),
            )
            .is_err()
        {
            eprintln!("muelle-settings: Alt+Espacio ya lo usa otra aplicación");
        }
    }
}

fn dispatch(command: Command, point: (i32, i32)) {
    let Some(app) = APP.get() else {
        return;
    };
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || run(&handle, command, point));
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_HOTKEY && wparam.0 == HOTKEY_ID as usize {
        dispatch(Command::Spotlight, (0, 0));
        return LRESULT(0);
    }
    if MESSAGE.get() == Some(&msg) {
        match Command::from_code(wparam.0) {
            Some(Command::Reload) => register_shortcut(hwnd),
            Some(command) => dispatch(command, launcher_link::unpack(lparam.0)),
            None => {}
        }
        return LRESULT(0);
    }
    // SAFETY: Default handling of every other message of our window.
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

/* ------------------------------------------------------------ commands */

fn with_com<T>(work: impl FnOnce() -> T) -> T {
    // SAFETY: COM on this blocking-pool thread; it stays initialized for the
    // thread's next tasks, which also call the shell.
    let _ = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    work()
}

#[tauri::command]
pub async fn launcher_apps(app: AppHandle) -> Vec<AppEntry> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Launcher>().apps.get())
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn launcher_open(id: String, as_admin: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        with_com(|| {
            let opened = if as_admin {
                muelle_shell::launcher::open_as_admin(&id)
            } else {
                muelle_shell::launcher::open(&id)
            };
            opened.map_err(|error| error.to_string())
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Where an app of the Apps folder lives on disk, when it is a program:
/// `{known folder}\relative\path.exe` or a full path. Store apps have none.
#[must_use]
pub fn program_path(id: &str) -> Option<PathBuf> {
    let parsing = id.strip_prefix("shell:AppsFolder\\").unwrap_or(id);
    if parsing.contains('!') {
        return None;
    }
    if let Some(rest) = parsing.strip_prefix('{') {
        let (guid, relative) = rest.split_once('}')?;
        let value = u128::from_str_radix(&guid.replace('-', ""), 16).ok()?;
        let root = files::known_folder_path(&windows::core::GUID::from_u128(value))?;
        return Some(root.join(relative.trim_start_matches('\\')));
    }
    let path = PathBuf::from(parsing);
    path.is_absolute().then_some(path)
}

#[tauri::command]
pub async fn launcher_reveal(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        with_com(|| {
            let target = if path.starts_with("shell:") {
                program_path(&path)
                    .filter(|program| program.exists())
                    .ok_or_else(|| "esta app no tiene una carpeta que mostrar".to_owned())?
                    .to_string_lossy()
                    .into_owned()
            } else {
                path
            };
            muelle_shell::launcher::reveal(&target).map_err(|error| error.to_string())
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn launcher_search_files(app: AppHandle, query: String) -> Vec<FileEntry> {
    tauri::async_runtime::spawn_blocking(move || {
        let files = Arc::clone(&app.state::<Launcher>().files);
        files.search(&query, 40)
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn launcher_stack_items(path: String) -> Vec<FileEntry> {
    tauri::async_runtime::spawn_blocking(move || {
        files::stack_items(std::path::Path::new(&path), 200)
    })
    .await
    .unwrap_or_default()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LauncherPreferences {
    language: Value,
    stack_view: StackView,
}

#[tauri::command]
pub fn launcher_preferences() -> LauncherPreferences {
    let config = config();
    LauncherPreferences {
        language: serde_json::to_value(config.language).unwrap_or(Value::Null),
        stack_view: config.stack_view,
    }
}

/// What the calling window must show, if it was asked before its page
/// was listening (the first stack, right after the process starts).
#[tauri::command]
pub fn launcher_take_pending(window: WebviewWindow, app: AppHandle) -> Option<Value> {
    let launcher = app.state::<Launcher>();
    let mut pending = launcher.pending.lock().ok()?;
    let key = pending.keys().copied().find(|key| *key == window.label())?;
    pending.remove(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn store_apps_have_no_program_path() {
        assert_eq!(
            program_path("shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"),
            None
        );
    }

    #[test]
    fn full_paths_are_programs() {
        assert_eq!(
            program_path("shell:AppsFolder\\C:\\Tools\\app.exe"),
            Some(PathBuf::from("C:\\Tools\\app.exe"))
        );
    }
}
