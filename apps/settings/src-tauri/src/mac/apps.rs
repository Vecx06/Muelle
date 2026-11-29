//! Every installed app, as Windows lists them in the Apps folder
//! (`shell:AppsFolder`): programs from the Start menu and Store apps.

use std::{
    collections::HashSet,
    sync::Mutex,
    time::{Duration, Instant},
};

use serde::Serialize;
use windows::{
    Win32::{
        System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize},
        UI::Shell::{
            BHID_EnumItems, FOLDERID_AppsFolder, IEnumShellItems, IShellItem, KF_FLAG_DEFAULT,
            SHGetKnownFolderItem, SIGDN, SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING,
        },
    },
    core::PWSTR,
};

/// What Launchpad and Spotlight need of an app.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppEntry {
    /// `shell:AppsFolder\<parsing name>`: opens the app and gives its icon.
    pub id: String,
    pub name: String,
}

/// Apps change rarely; listing them takes a few hundred milliseconds.
const FRESH_FOR: Duration = Duration::from_secs(45);

#[derive(Default)]
pub struct AppList(Mutex<Option<(Instant, Vec<AppEntry>)>>);

impl AppList {
    /// The apps, listed again only when the last list is old.
    pub fn get(&self) -> Vec<AppEntry> {
        if let Ok(cached) = self.0.lock()
            && let Some((when, apps)) = cached.as_ref()
            && when.elapsed() < FRESH_FOR
        {
            return apps.clone();
        }
        let apps = list();
        if let Ok(mut cached) = self.0.lock() {
            *cached = Some((Instant::now(), apps.clone()));
        }
        apps
    }
}

/// Names that are not apps to open: uninstallers, manuals, read-me files
/// and websites the Start menu also lists.
const NOT_APPS: &[&str] = &[
    "uninstall",
    "desinstalar",
    "désinstaller",
    "deinstall",
    "remove ",
    "readme",
    "read me",
    "léame",
    "leeme",
    "release notes",
    "help",
    "ayuda de",
    "documentation",
    "documentación",
    "manual",
    "website",
    "sitio web",
    "license",
    "licencia",
];

/// Files the Start menu lists that are documents, not programs.
const NOT_APP_EXTENSIONS: &[&str] = &[
    ".url", ".txt", ".chm", ".pdf", ".htm", ".html", ".rtf", ".ini", ".log", ".md", ".hlp", ".xml",
    ".json", ".doc", ".docx",
];

/// `true` if an Apps folder entry is an app Launchpad should show.
#[must_use]
pub fn is_app(name: &str, parsing: &str) -> bool {
    let name = name.trim().to_lowercase();
    let parsing = parsing.to_lowercase();
    if name.is_empty() || parsing.starts_with("http:") || parsing.starts_with("https:") {
        return false;
    }
    if NOT_APP_EXTENSIONS.iter().any(|ext| parsing.ends_with(ext)) {
        return false;
    }
    !NOT_APPS.iter().any(|word| name.contains(word))
}

/// The apps, without duplicates (Windows lists some twice, under a program
/// and its shortcut): the first of each name stays.
#[must_use]
pub fn deduplicate(apps: Vec<AppEntry>) -> Vec<AppEntry> {
    let mut seen = HashSet::new();
    apps.into_iter()
        .filter(|app| seen.insert(app.name.to_lowercase()))
        .collect()
}

struct Com(bool);

impl Drop for Com {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: Balances the successful CoInitializeEx below.
            unsafe { CoUninitialize() };
        }
    }
}

fn display_name(item: &IShellItem, kind: SIGDN) -> Option<String> {
    // SAFETY: The shell allocates the string; it is freed once, here.
    unsafe {
        let raw: PWSTR = item.GetDisplayName(kind).ok()?;
        let text = raw.to_string().ok();
        CoTaskMemFree(Some(raw.0.cast()));
        text
    }
}

/// Lists the Apps folder. Needs a thread of its own for COM: call it from
/// a blocking task.
#[must_use]
pub fn list() -> Vec<AppEntry> {
    // SAFETY: COM for this thread only, released by `Com` on every return.
    let _com = Com(unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok());
    let mut apps = Vec::new();
    // SAFETY: Shell calls on items owned by this function.
    unsafe {
        let Ok(folder) =
            SHGetKnownFolderItem::<IShellItem>(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None)
        else {
            return apps;
        };
        let Ok(items) = folder.BindToHandler::<_, IEnumShellItems>(None, &BHID_EnumItems) else {
            return apps;
        };
        loop {
            let mut next = [None];
            let mut fetched = 0u32;
            if items.Next(&mut next, Some(&raw mut fetched)).is_err() || fetched == 0 {
                break;
            }
            let Some(item) = next[0].take() else {
                break;
            };
            let (Some(name), Some(parsing)) = (
                display_name(&item, SIGDN_NORMALDISPLAY),
                display_name(&item, SIGDN_PARENTRELATIVEPARSING),
            ) else {
                continue;
            };
            if is_app(&name, &parsing) {
                apps.push(AppEntry {
                    id: format!("shell:AppsFolder\\{parsing}"),
                    name,
                });
            }
        }
    }
    deduplicate(apps)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn programs_and_store_apps_are_apps() {
        assert!(is_app("Google Chrome", "Chrome"));
        assert!(is_app(
            "Calculadora",
            "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"
        ));
        assert!(is_app(
            "Notepad++",
            "{6D809377-6AF0-444B-8957-A3773F02200E}\\Notepad++\\notepad++.exe"
        ));
    }

    #[test]
    fn uninstallers_documents_and_websites_are_not() {
        assert!(!is_app(
            "Desinstalar Telegram",
            "C:\\Telegram\\unins000.exe"
        ));
        assert!(!is_app("Uninstall Python", "x"));
        assert!(!is_app(
            "Python 3.13 Manuals (64-bit)",
            "C:\\Python\\Doc\\python.chm"
        ));
        assert!(!is_app("Visite Java.com", "https://java.com"));
        assert!(!is_app("Léame", "C:\\App\\readme.txt"));
        assert!(!is_app("", "x"));
    }

    #[test]
    fn duplicates_keep_the_first_by_name() {
        let app = |id: &str, name: &str| AppEntry {
            id: id.into(),
            name: name.into(),
        };
        let apps = deduplicate(vec![
            app("a", "Fotos"),
            app("b", "fotos"),
            app("c", "Paint"),
        ]);
        assert_eq!(apps, vec![app("a", "Fotos"), app("c", "Paint")]);
    }
}
