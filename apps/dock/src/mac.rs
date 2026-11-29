//! Edición Mac: Launchpad, Spotlight and stacks run in the Settings process,
//! which stays in the background for them (see
//! `muelle_shell::launcher_link`). The dock asks it with a posted message
//! and, the first time, starts it.

use std::{env, path::PathBuf, process::Command as Process};

use muelle_config::Config;
use muelle_core::frame::DockEdge;
use muelle_shell::launcher_link::{self, Command};
use windows::Win32::Foundation::POINT;

/// The background process's argument: start without opening a window.
const RESIDENT: &str = "--launcher";

fn settings_exe() -> Option<PathBuf> {
    env::current_exe()
        .ok()
        .map(|exe| exe.with_file_name("muelle-settings.exe"))
        .filter(|path| path.exists())
}

fn wanted(config: &Config) -> bool {
    // MUELLE_NO_LAUNCHER: the dock alone, for comparisons in tests.
    env::var_os("MUELLE_NO_LAUNCHER").is_none()
        && (config.show_launchpad || config.spotlight || config.downloads_stack)
}

fn spawn(arguments: &[String]) {
    let Some(settings) = settings_exe() else {
        eprintln!("muelle: no se encontró muelle-settings.exe junto al dock");
        return;
    };
    if let Err(error) = Process::new(settings).args(arguments).spawn() {
        eprintln!("muelle: no se pudo abrir Launchpad/Spotlight: {error}");
    }
}

/// Starts the background process if a Mac feature is on and it is not
/// running yet, so the first Launchpad or Spotlight opens at once.
pub(crate) fn start_if_wanted(config: &Config) {
    if wanted(config) && !launcher_link::is_running() {
        spawn(&[RESIDENT.to_owned()]);
    }
}

/// Asks for `command`, starting the background process with it if needed.
fn send_or_start(command: Command, point: POINT) {
    if launcher_link::send(command, (point.x, point.y)) {
        return;
    }
    launcher_link::grant_foreground();
    spawn(&[
        RESIDENT.to_owned(),
        command.argument().to_owned(),
        point.x.to_string(),
        point.y.to_string(),
    ]);
}

pub(crate) fn open_launchpad() {
    send_or_start(Command::Launchpad, POINT::default());
}

/// The Downloads stack, opening from `anchor`, a screen point just off its
/// icon on the side away from `edge`.
pub(crate) fn open_stack(anchor: POINT, edge: DockEdge) {
    let command = match edge {
        DockEdge::Bottom => Command::StackBottom,
        DockEdge::Left => Command::StackLeft,
        DockEdge::Right => Command::StackRight,
    };
    send_or_start(command, anchor);
}
