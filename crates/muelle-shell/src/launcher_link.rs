//! Edición Mac: how the dock talks to Launchpad, Spotlight and stacks.
//!
//! They live in the Settings process, which stays in the background with a
//! message-only window (`WINDOW_CLASS`). A posted message reaches it at once,
//! with no new process: the dock passes a command and, for stacks, the
//! screen point the stack opens from.

use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, WPARAM},
        UI::WindowsAndMessaging::{
            FindWindowExW, GetWindowThreadProcessId, HWND_MESSAGE, PostMessageW,
            RegisterWindowMessageW,
        },
    },
    core::{PCWSTR, w},
};

/// Class of the background window of Launchpad, Spotlight and stacks.
pub const WINDOW_CLASS: PCWSTR = w!("MuelleLauncherWindow");
/// Name of the registered window message carrying a [`Command`].
pub const MESSAGE: PCWSTR = w!("Muelle.Launcher");

/// What the dock asks for. The number travels in `WPARAM`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Command {
    Launchpad,
    Spotlight,
    /// The Downloads stack, opening from a dock at that edge.
    StackBottom,
    StackLeft,
    StackRight,
    /// The preferences changed: register or drop the Spotlight shortcut.
    Reload,
}

impl Command {
    #[must_use]
    pub const fn code(self) -> usize {
        match self {
            Self::Launchpad => 1,
            Self::Spotlight => 2,
            Self::StackBottom => 3,
            Self::StackLeft => 4,
            Self::StackRight => 5,
            Self::Reload => 6,
        }
    }

    #[must_use]
    pub const fn from_code(code: usize) -> Option<Self> {
        Some(match code {
            1 => Self::Launchpad,
            2 => Self::Spotlight,
            3 => Self::StackBottom,
            4 => Self::StackLeft,
            5 => Self::StackRight,
            6 => Self::Reload,
            _ => return None,
        })
    }

    /// The command-line argument that asks a new Settings process for the
    /// same thing, used when none is running yet.
    #[must_use]
    pub const fn argument(self) -> &'static str {
        match self {
            Self::Launchpad => "--launchpad",
            Self::Spotlight => "--spotlight",
            Self::StackBottom => "--stack-bottom",
            Self::StackLeft => "--stack-left",
            Self::StackRight => "--stack-right",
            Self::Reload => "--launcher",
        }
    }

    #[must_use]
    pub fn from_argument(argument: &str) -> Option<Self> {
        [
            Self::Launchpad,
            Self::Spotlight,
            Self::StackBottom,
            Self::StackLeft,
            Self::StackRight,
        ]
        .into_iter()
        .find(|command| command.argument() == argument)
    }
}

/// Packs a screen point into an `LPARAM`, as Windows packs mouse positions
/// (16 signed bits each: monitors left of or above the primary one are
/// negative).
#[must_use]
pub fn pack(x: i32, y: i32) -> isize {
    let low = u32::from(x as i16 as u16);
    let high = u32::from(y as i16 as u16);
    ((high << 16) | low) as i32 as isize
}

#[must_use]
pub fn unpack(value: isize) -> (i32, i32) {
    let bits = value as u32;
    (
        i32::from((bits & 0xffff) as u16 as i16),
        i32::from((bits >> 16) as u16 as i16),
    )
}

/// Lets the process started next take the foreground: the dock calls it
/// while handling the click that asked for Launchpad or a stack.
pub fn grant_foreground() {
    crate::launcher::allow_foreground();
}

fn window() -> Option<HWND> {
    // SAFETY: Read-only lookup among message-only windows.
    unsafe { FindWindowExW(Some(HWND_MESSAGE), None, WINDOW_CLASS, PCWSTR::null()).ok() }
}

/// The process that shows Launchpad, Spotlight and stacks, if running.
/// Its windows are part of Muelle, not apps: a full-screen Launchpad must
/// not hide the dock, which stays over it as on macOS.
#[must_use]
pub fn owner_process() -> Option<u32> {
    let hwnd = window()?;
    let mut pid = 0u32;
    // SAFETY: Read-only query on a window handle.
    unsafe { GetWindowThreadProcessId(hwnd, Some(&raw mut pid)) };
    (pid != 0).then_some(pid)
}

/// `true` if Launchpad, Spotlight and stacks are ready in the background.
#[must_use]
pub fn is_running() -> bool {
    window().is_some()
}

/// Asks the background process for `command`; `false` if it is not running
/// (the caller then starts it with [`Command::argument`]).
///
/// Call it while handling the user's click or key: Windows lets the process
/// that received the input hand the foreground on, so the window that opens
/// gets the keyboard.
pub fn send(command: Command, point: (i32, i32)) -> bool {
    let Some(target) = window() else {
        return false;
    };
    crate::launcher::allow_foreground();
    // SAFETY: Posts a message with plain numbers; no pointers cross processes.
    unsafe {
        let message = RegisterWindowMessageW(MESSAGE);
        PostMessageW(
            Some(target),
            message,
            WPARAM(command.code()),
            LPARAM(pack(point.0, point.1)),
        )
        .is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn points_survive_packing_including_negative_monitors() {
        for point in [(0, 0), (1919, 1079), (-1280, 300), (3840, -200), (-1, -1)] {
            assert_eq!(unpack(pack(point.0, point.1)), point);
        }
    }

    #[test]
    fn commands_round_trip_through_codes_and_arguments() {
        for command in [
            Command::Launchpad,
            Command::Spotlight,
            Command::StackBottom,
            Command::StackLeft,
            Command::StackRight,
            Command::Reload,
        ] {
            assert_eq!(Command::from_code(command.code()), Some(command));
        }
        assert_eq!(
            Command::from_argument("--spotlight"),
            Some(Command::Spotlight)
        );
        assert_eq!(Command::from_argument("--update"), None);
        assert_eq!(Command::from_code(0), None);
    }
}
