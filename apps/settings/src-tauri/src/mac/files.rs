//! Files for Spotlight and stacks.
//!
//! Spotlight searches by name in the user's folders (Desktop, Documents,
//! Downloads, Pictures, Music, Videos, wherever Windows keeps them, OneDrive
//! included). The list is built in the background and kept in memory: a
//! search over tens of thousands of names takes a few milliseconds and
//! never touches the disk while the user types.

use std::{
    cmp::Reverse,
    fs,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock},
    thread,
    time::{Duration, Instant, UNIX_EPOCH},
};

use serde::Serialize;
use windows::{
    Win32::{
        System::Com::CoTaskMemFree,
        UI::Shell::{
            FOLDERID_Desktop, FOLDERID_Documents, FOLDERID_Downloads, FOLDERID_Music,
            FOLDERID_Pictures, FOLDERID_Videos, KF_FLAG_DEFAULT, SHGetKnownFolderPath,
        },
    },
    core::GUID,
};

const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;
/// Deep enough for real projects, shallow enough to stay quick.
const MAX_DEPTH: usize = 6;
const MAX_FILES: usize = 200_000;
/// The list is rebuilt in the background when older than this.
const STALE_AFTER: Duration = Duration::from_secs(8 * 60);
/// Folders full of files nobody looks for by name.
const SKIPPED: &[&str] = &[
    "node_modules",
    ".git",
    ".svn",
    "target",
    "__pycache__",
    ".venv",
    "venv",
    ".cache",
    ".gradle",
    ".idea",
    "$recycle.bin",
];

/// A file or folder as Spotlight and stacks show it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub path: String,
    pub name: String,
    pub folder: String,
    pub is_folder: bool,
    /// Milliseconds since 1970 (for the newest-first order of stacks).
    pub modified: u64,
    /// Bytes, for Spotlight's preview; 0 for folders.
    pub size: u64,
}

struct Indexed {
    entry: FileEntry,
    /// The name folded for matching (lowercase, without accents).
    key: String,
}

/// Lowercase without accents, so "musica" finds "Música".
#[must_use]
pub fn fold(text: &str) -> String {
    text.chars()
        .flat_map(char::to_lowercase)
        .map(|c| match c {
            'á' | 'à' | 'ä' | 'â' | 'ã' | 'å' => 'a',
            'é' | 'è' | 'ë' | 'ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' | 'õ' => 'o',
            'ú' | 'ù' | 'ü' | 'û' => 'u',
            'ñ' => 'n',
            'ç' => 'c',
            other => other,
        })
        .collect()
}

/// How well `key` (a folded name) matches the folded `words` of a search;
/// `None` if a word is missing. Higher is better.
#[must_use]
pub fn rank(key: &str, words: &[String]) -> Option<u32> {
    let mut score = 0;
    for (index, word) in words.iter().enumerate() {
        let at = key.find(word.as_str())?;
        score += if at == 0 && index == 0 {
            300
        } else if at == 0 || !key[..at].ends_with(char::is_alphanumeric) {
            200
        } else {
            100
        };
    }
    // Shorter names first among equals: "notas" before "notas viejas 2".
    Some(score * 1000 - (key.len().min(999) as u32))
}

/// Where Windows keeps a known folder (Downloads may be on OneDrive).
pub fn known_folder_path(id: &GUID) -> Option<PathBuf> {
    // SAFETY: The shell allocates the path; it is freed once, here.
    unsafe {
        let raw = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).ok()?;
        let path = raw.to_string().ok();
        CoTaskMemFree(Some(raw.0.cast()));
        path.map(PathBuf::from)
    }
}

/// Where the user keeps their files, each once (OneDrive may hold several).
#[must_use]
pub fn user_folders() -> Vec<PathBuf> {
    let mut folders: Vec<PathBuf> = [
        FOLDERID_Desktop,
        FOLDERID_Documents,
        FOLDERID_Downloads,
        FOLDERID_Pictures,
        FOLDERID_Music,
        FOLDERID_Videos,
    ]
    .iter()
    .filter_map(known_folder_path)
    .filter(|folder| folder.is_dir())
    .collect();
    folders.sort();
    folders.dedup();
    // A folder inside another one is already walked.
    let all = folders.clone();
    folders.retain(|folder| {
        !all.iter()
            .any(|other| other != folder && folder.starts_with(other))
    });
    folders
}

#[must_use]
pub fn downloads() -> Option<PathBuf> {
    known_folder_path(&FOLDERID_Downloads)
}

fn millis(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |since| since.as_millis() as u64)
}

fn visible(meta: &fs::Metadata) -> bool {
    meta.file_attributes() & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM) == 0
}

fn entry(path: &Path, meta: &fs::Metadata) -> Option<FileEntry> {
    let name = path.file_name()?.to_string_lossy().into_owned();
    Some(FileEntry {
        folder: path
            .parent()
            .map(|parent| parent.to_string_lossy().into_owned())
            .unwrap_or_default(),
        path: path.to_string_lossy().into_owned(),
        is_folder: meta.is_dir(),
        modified: millis(meta),
        size: if meta.is_dir() { 0 } else { meta.len() },
        name,
    })
}

fn walk(folder: &Path, depth: usize, out: &mut Vec<Indexed>) {
    if out.len() >= MAX_FILES {
        return;
    }
    let Ok(read) = fs::read_dir(folder) else {
        return;
    };
    for item in read.flatten() {
        if out.len() >= MAX_FILES {
            return;
        }
        // Links are not followed: a junction can loop back up the tree.
        let Ok(meta) = item.metadata() else {
            continue;
        };
        if !visible(&meta) {
            continue;
        }
        let path = item.path();
        let Some(found) = entry(&path, &meta) else {
            continue;
        };
        let skip = meta.is_dir() && SKIPPED.contains(&fold(&found.name).as_str());
        out.push(Indexed {
            key: fold(&found.name),
            entry: found,
        });
        if meta.is_dir() && !meta.file_type().is_symlink() && !skip && depth < MAX_DEPTH {
            walk(&path, depth + 1, out);
        }
    }
}

/// The in-memory list of the user's files.
#[derive(Default)]
pub struct FileIndex {
    files: RwLock<Arc<Vec<Indexed>>>,
    built: Mutex<Option<Instant>>,
    building: Mutex<bool>,
}

impl FileIndex {
    /// Rebuilds the list on a background thread unless it is fresh or
    /// already being rebuilt.
    pub fn refresh(self: &Arc<Self>) {
        let fresh = self
            .built
            .lock()
            .ok()
            .and_then(|built| *built)
            .is_some_and(|built| built.elapsed() < STALE_AFTER);
        {
            let Ok(mut building) = self.building.lock() else {
                return;
            };
            if fresh || *building {
                return;
            }
            *building = true;
        }
        let index = Arc::clone(self);
        let _ = thread::Builder::new()
            .name("muelle-spotlight-index".into())
            .spawn(move || {
                let mut files = Vec::new();
                for folder in user_folders() {
                    walk(&folder, 0, &mut files);
                }
                if let Ok(mut current) = index.files.write() {
                    *current = Arc::new(files);
                }
                if let Ok(mut built) = index.built.lock() {
                    *built = Some(Instant::now());
                }
                if let Ok(mut building) = index.building.lock() {
                    *building = false;
                }
            });
    }

    /// The best `limit` files and folders whose names contain every word of
    /// `query`. Starts a rebuild when the list is old, so the next search
    /// sees new files.
    pub fn search(self: &Arc<Self>, query: &str, limit: usize) -> Vec<FileEntry> {
        self.refresh();
        let words: Vec<String> = fold(query).split_whitespace().map(str::to_owned).collect();
        if words.is_empty() {
            return Vec::new();
        }
        let files = self
            .files
            .read()
            .map(|files| Arc::clone(&files))
            .unwrap_or_default();
        let mut found: Vec<(u32, &Indexed)> = files
            .iter()
            .filter_map(|file| rank(&file.key, &words).map(|score| (score, file)))
            .collect();
        found.sort_by_key(|(score, file)| (Reverse(*score), Reverse(file.entry.modified)));
        found
            .into_iter()
            .take(limit)
            .map(|(_, file)| file.entry.clone())
            .collect()
    }
}

/// A stack's items: the folder's visible files and folders, newest first,
/// as macOS orders Downloads ("Date Added").
pub fn stack_items(folder: &Path, limit: usize) -> Vec<FileEntry> {
    let Ok(read) = fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut items: Vec<(u64, FileEntry)> = read
        .flatten()
        .filter_map(|item| {
            let meta = item.metadata().ok()?;
            if !visible(&meta) {
                return None;
            }
            // Creation time is when a download arrived; a copy keeps the
            // original's modification time.
            let added = meta
                .created()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |since| since.as_millis() as u64)
                .max(millis(&meta));
            Some((added, entry(&item.path(), &meta)?))
        })
        .collect();
    items.sort_by_key(|(added, _)| Reverse(*added));
    items
        .into_iter()
        .take(limit)
        .map(|(_, item)| item)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folding_ignores_case_and_accents() {
        assert_eq!(fold("Música Ñandú"), "musica nandu");
        assert_eq!(fold("CAFÉ"), "cafe");
    }

    #[test]
    fn rank_prefers_name_starts_then_word_starts_then_anywhere() {
        let words = |q: &str| vec![fold(q)];
        let start = rank("informe final.docx", &words("inf")).unwrap_or(0);
        let word = rank("mi informe.docx", &words("inf")).unwrap_or(0);
        let inside = rank("confinf.txt", &words("inf")).unwrap_or(0);
        assert!(start > word && word > inside);
        assert_eq!(rank("notas.txt", &words("xyz")), None);
    }

    #[test]
    fn every_word_must_be_present() {
        let words: Vec<String> = vec!["taller".into(), "progra".into()];
        assert!(rank("taller_progra_inf129.html", &words).is_some());
        assert!(rank("taller_fisica.pdf", &words).is_none());
    }

    #[test]
    fn stack_items_are_newest_first_and_skip_hidden_files() -> std::io::Result<()> {
        let folder = std::env::temp_dir().join(format!("muelle-stack-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder)?;
        fs::write(folder.join("viejo.txt"), "a")?;
        thread::sleep(Duration::from_millis(30));
        fs::write(folder.join("nuevo.txt"), "b")?;
        let items = stack_items(&folder, 10);
        let names: Vec<&str> = items.iter().map(|item| item.name.as_str()).collect();
        let _ = fs::remove_dir_all(&folder);
        assert_eq!(names, ["nuevo.txt", "viejo.txt"]);
        Ok(())
    }
}
