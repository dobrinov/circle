//! Reads bookmarks, history and open tabs of the other browsers on this
//! computer. Everything is only read, from copies where a browser may be
//! using the file; passwords, cookies and payment details are never touched.

use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

/// As many visits as Circle's own history keeps.
const MAX_VISITS: usize = 20_000;
const MAX_TABS: usize = 100;
/// Seconds between 1601, where Chromium's clock starts, and 1970.
const CHROMIUM_EPOCH: i64 = 11_644_473_600;

/// A browser, or one profile of it, to bring things from.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Source {
    pub id: String,
    pub name: &'static str,
    /// Its name for the profile, when there are several.
    pub profile: Option<String>,
    pub bookmarks: bool,
    pub history: bool,
    pub tabs: bool,
    /// macOS keeps other apps out of Safari's files, so it exports one.
    pub file: bool,
    #[serde(skip)]
    kind: Kind,
}

#[derive(Clone, Debug, PartialEq)]
enum Kind {
    Chromium(PathBuf),
    Arc(PathBuf),
    Firefox(PathBuf),
    File,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Wanted {
    pub bookmarks: bool,
    pub history: bool,
    pub tabs: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Page {
    pub url: String,
    pub title: String,
    pub favicon: Option<String>,
    /// When it was bookmarked (Unix seconds, 0 if unknown).
    pub added: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Item {
    Page(Page),
    Folder(String, Vec<Item>),
}

/// What goes into one space.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Place {
    /// A space of its own, for browsers that have them.
    pub name: Option<String>,
    pub icon: String,
    pub favorites: Vec<Page>,
    /// What the browser keeps in sight: its bookmarks bar, or pinned tabs.
    pub items: Vec<Item>,
    /// The bookmarks it keeps in a menu.
    pub others: Vec<Item>,
    pub tabs: Vec<Page>,
}

#[derive(Clone, Debug, Default)]
pub struct Brought {
    pub from: String,
    pub places: Vec<Place>,
    /// Newest first.
    pub visits: Vec<crate::history::Visit>,
}

impl Brought {
    fn is_empty(&self) -> bool {
        self.visits.is_empty()
            && self.places.iter().all(|p| {
                p.favorites.is_empty()
                    && p.items.is_empty()
                    && p.others.is_empty()
                    && p.tabs.is_empty()
            })
    }
}

// ----- which browsers there are ----------------------------------------------

/// The folders browsers keep their profiles in: (settings, local data).
/// `CIRCLE_IMPORT_DIR` stands in for both in tests.
fn homes() -> Option<(PathBuf, PathBuf)> {
    if let Some(dir) = std::env::var_os("CIRCLE_IMPORT_DIR") {
        return Some((PathBuf::from(&dir), PathBuf::from(dir)));
    }
    Some((dirs::config_dir()?, dirs::data_local_dir()?))
}

pub fn sources() -> Vec<Source> {
    homes()
        .map(|(config, local)| sources_in(&config, &local))
        .unwrap_or_default()
}

fn sources_in(config: &Path, local: &Path) -> Vec<Source> {
    let mac = cfg!(target_os = "macos");
    let chromium: &[(&'static str, &str, &str)] = &if cfg!(windows) {
        [
            ("Chrome", "chrome", "Google/Chrome/User Data"),
            ("Edge", "edge", "Microsoft/Edge/User Data"),
            ("Brave", "brave", "BraveSoftware/Brave-Browser/User Data"),
            ("Vivaldi", "vivaldi", "Vivaldi/User Data"),
            ("Chromium", "chromium", "Chromium/User Data"),
        ]
    } else if mac {
        [
            ("Chrome", "chrome", "Google/Chrome"),
            ("Edge", "edge", "Microsoft Edge"),
            ("Brave", "brave", "BraveSoftware/Brave-Browser"),
            ("Vivaldi", "vivaldi", "Vivaldi"),
            ("Chromium", "chromium", "Chromium"),
        ]
    } else {
        [
            ("Chrome", "chrome", "google-chrome"),
            ("Edge", "edge", "microsoft-edge"),
            ("Brave", "brave", "BraveSoftware/Brave-Browser"),
            ("Vivaldi", "vivaldi", "vivaldi"),
            ("Chromium", "chromium", "chromium"),
        ]
    };
    let base = if cfg!(windows) { local } else { config };
    let mut found = Vec::new();
    for (name, id, folder) in chromium {
        found.extend(chromium_sources(name, id, &base.join(folder)));
    }
    if let Some(arc) = arc_folder(config, local) {
        let profiles = chromium_profiles(&arc.join("User Data"));
        found.push(Source {
            id: "arc".into(),
            name: "Arc",
            profile: None,
            bookmarks: true,
            history: profiles.iter().any(|(dir, _)| dir.join("History").exists()),
            tabs: true,
            file: false,
            kind: Kind::Arc(arc),
        });
    }
    let firefox = if mac {
        config.join("Firefox")
    } else if cfg!(windows) {
        config.join("Mozilla/Firefox")
    } else {
        config.parent().unwrap_or(config).join(".mozilla/firefox")
    };
    found.extend(firefox_sources(&firefox));
    if mac {
        found.push(Source {
            id: "safari".into(),
            name: "Safari",
            profile: None,
            bookmarks: true,
            history: true,
            tabs: false,
            file: true,
            kind: Kind::File,
        });
    }
    found
}

fn arc_folder(config: &Path, local: &Path) -> Option<PathBuf> {
    let has = |dir: PathBuf| dir.join("StorableSidebar.json").exists().then_some(dir);
    if cfg!(windows) {
        fs::read_dir(local.join("Packages"))
            .ok()?
            .flatten()
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("TheBrowserCompany.Arc")
            })
            .find_map(|e| has(e.path().join("LocalCache/Local/Arc")))
    } else {
        has(config.join("Arc"))
    }
}

/// The profiles in a Chromium browser's data folder, with their names.
fn chromium_profiles(root: &Path) -> Vec<(PathBuf, String)> {
    let state = read_json(&root.join("Local State")).unwrap_or_default();
    let mut profiles: Vec<_> = state["profile"]["info_cache"]
        .as_object()
        .map(|cache| {
            cache
                .iter()
                .map(|(dir, info)| (dir.clone(), text(&info["name"])))
                .collect()
        })
        .unwrap_or_default();
    if profiles.is_empty() {
        profiles.push(("Default".to_owned(), String::new()));
    }
    profiles
        .into_iter()
        // A name in a file, so not one to follow out of the folder.
        .filter(|(dir, _)| !dir.contains(['/', '\\']) && dir != "..")
        .map(|(dir, name)| (root.join(dir), name))
        .filter(|(dir, _)| dir.join("Bookmarks").exists() || dir.join("History").exists())
        .collect()
}

fn chromium_sources(name: &'static str, id: &str, root: &Path) -> Vec<Source> {
    let profiles = chromium_profiles(root);
    let several = profiles.len() > 1;
    profiles
        .into_iter()
        .map(|(dir, profile)| Source {
            id: format!(
                "{id}:{}",
                dir.file_name().unwrap_or_default().to_string_lossy()
            ),
            name,
            profile: (several && !profile.is_empty()).then_some(profile),
            bookmarks: dir.join("Bookmarks").exists(),
            history: dir.join("History").exists(),
            tabs: dir.join("Sessions").is_dir(),
            file: false,
            kind: Kind::Chromium(dir),
        })
        .collect()
}

fn firefox_sources(root: &Path) -> Vec<Source> {
    let Ok(ini) = fs::read_to_string(root.join("profiles.ini")) else {
        return Vec::new();
    };
    let mut profiles: Vec<(String, PathBuf)> = Vec::new();
    for section in ini.split("\n[").filter(|s| {
        s.trim_start_matches('[')
            .to_ascii_lowercase()
            .starts_with("profile")
    }) {
        let value = |key: &str| {
            section
                .lines()
                .find_map(|line| line.trim().strip_prefix(key)?.strip_prefix('='))
        };
        let Some(path) = value("Path") else { continue };
        let dir = match value("IsRelative") {
            Some("0") => PathBuf::from(path),
            _ => root.join(path),
        };
        if dir.join("places.sqlite").exists() {
            profiles.push((value("Name").unwrap_or_default().to_owned(), dir));
        }
    }
    let several = profiles.len() > 1;
    profiles
        .into_iter()
        .map(|(name, dir)| Source {
            id: format!(
                "firefox:{}",
                dir.file_name().unwrap_or_default().to_string_lossy()
            ),
            name: "Firefox",
            profile: (several && !name.is_empty()).then_some(name),
            bookmarks: true,
            history: true,
            tabs: firefox_session(&dir).is_some(),
            file: false,
            kind: Kind::Firefox(dir),
        })
        .collect()
}

// ----- reading them ------------------------------------------------------------

/// Reads what is wanted from a source; takes a while, so not on the UI thread.
pub fn read(id: &str, wanted: Wanted) -> Result<Brought, String> {
    let source = sources()
        .into_iter()
        .find(|s| s.id == id)
        .ok_or("That browser isn't there any more.")?;
    let brought = read_source(&source, wanted)?;
    if brought.is_empty() {
        return Err(format!("There was nothing to bring from {}.", source.name));
    }
    Ok(brought)
}

fn read_source(source: &Source, wanted: Wanted) -> Result<Brought, String> {
    let mut brought = Brought {
        from: source.name.to_owned(),
        ..Default::default()
    };
    let copies = Copies::new()?;
    match &source.kind {
        Kind::Chromium(dir) => {
            let mut place = Place::default();
            if wanted.bookmarks
                && let Some(json) = read_json(&dir.join("Bookmarks"))
            {
                (place.items, place.others) = chromium_bookmarks(&json);
            }
            if wanted.tabs {
                place.tabs = chromium_tabs(&dir.join("Sessions"));
            }
            if let Some(icons) = copies.open(&dir.join("Favicons")) {
                add_icons(&mut place, |url| chromium_icon(&icons, url));
            }
            brought.places.push(place);
            if wanted.history {
                brought.visits = chromium_history(&copies, dir)?;
            }
        }
        Kind::Arc(dir) => {
            let profiles = chromium_profiles(&dir.join("User Data"));
            if wanted.bookmarks || wanted.tabs {
                let json = read_json(&dir.join("StorableSidebar.json"))
                    .ok_or("Circle couldn't read Arc's sidebar.")?;
                brought.places = arc_places(&json, wanted);
                for (profile, _) in &profiles {
                    if let Some(icons) = copies.open(&profile.join("Favicons")) {
                        for place in &mut brought.places {
                            add_icons(place, |url| chromium_icon(&icons, url));
                        }
                    }
                }
            }
            if wanted.history {
                for (profile, _) in &profiles {
                    if profile.join("History").exists() {
                        brought.visits.extend(chromium_history(&copies, profile)?);
                    }
                }
            }
        }
        Kind::Firefox(dir) => {
            let mut place = Place::default();
            let places = copies
                .open(&dir.join("places.sqlite"))
                .ok_or("Circle couldn't read Firefox's bookmarks and history.")?;
            if wanted.bookmarks {
                place.items = firefox_folder(&places, "toolbar_____")?;
                for root in ["menu________", "unfiled_____", "mobile______"] {
                    place.others.extend(firefox_folder(&places, root)?);
                }
            }
            if wanted.tabs
                && let Some(session) = firefox_session(dir)
            {
                place.tabs = firefox_tabs(&session);
            }
            if let Some(icons) = copies.open(&dir.join("favicons.sqlite")) {
                add_icons(&mut place, |url| firefox_icon(&icons, url));
            }
            brought.places.push(place);
            if wanted.history {
                brought.visits = visits(
                    &places,
                    "SELECT p.url, p.title, v.visit_date / 1000000
                     FROM moz_historyvisits v JOIN moz_places p ON p.id = v.place_id
                     WHERE p.hidden = 0 AND v.visit_type NOT IN (4, 8)
                     ORDER BY v.visit_date DESC",
                )?;
            }
        }
        Kind::File => return Err("Choose the file Safari exported.".into()),
    }
    brought.visits.sort_by_key(|v| std::cmp::Reverse(v.at));
    brought.visits.truncate(MAX_VISITS);
    Ok(brought)
}

/// Reads a file of bookmarks any browser can export, or the ZIP file Safari
/// makes. Only the bookmarks and history in that are opened.
pub fn read_file(path: &Path, wanted: Wanted) -> Result<Brought, String> {
    let unreadable = |_| "Circle couldn't read that file.".to_owned();
    let mut brought = Brought {
        from: "that file".into(),
        ..Default::default()
    };
    let zipped = path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("zip"));
    let (mut bookmarks, mut history) = (None, None);
    if zipped {
        brought.from = "Safari".into();
        let file = fs::File::open(path).map_err(unreadable)?;
        let mut zip =
            zip::ZipArchive::new(file).map_err(|_| "That isn't a ZIP file Circle can open.")?;
        for i in 0..zip.len() {
            let Ok(mut entry) = zip.by_index(i) else {
                continue;
            };
            let Ok(name) = entry.name().map(|n| n.to_ascii_lowercase()) else {
                continue;
            };
            let slot = match name.rsplit('/').next().unwrap_or_default() {
                n if n.starts_with("bookmarks") && n.ends_with(".html") => &mut bookmarks,
                n if n.starts_with("history") && n.ends_with(".json") => &mut history,
                _ => continue,
            };
            let mut bytes = Vec::new();
            let limited = &mut std::io::Read::take(&mut entry, 256 << 20);
            std::io::Read::read_to_end(limited, &mut bytes).map_err(unreadable)?;
            slot.get_or_insert(String::from_utf8_lossy(&bytes).into_owned());
        }
    } else {
        let bytes = fs::read(path).map_err(unreadable)?;
        bookmarks = Some(String::from_utf8_lossy(&bytes).into_owned());
    }
    if wanted.bookmarks
        && let Some(html) = bookmarks
    {
        let (items, others) = html_bookmarks(&html);
        brought.places.push(Place {
            items,
            others,
            ..Default::default()
        });
    }
    if wanted.history
        && let Some(json) = history.and_then(|h| serde_json::from_str::<Value>(&h).ok())
    {
        for visit in json["history"].as_array().into_iter().flatten() {
            if let Some(url) = web(visit["url"].as_str()) {
                brought.visits.push(crate::history::Visit {
                    url,
                    title: text(&visit["title"]),
                    at: visit["time_usec"].as_u64().unwrap_or(0) / 1_000_000,
                });
            }
        }
        brought.visits.retain(|v| v.at > 0);
        brought.visits.sort_by_key(|v| std::cmp::Reverse(v.at));
        brought.visits.truncate(MAX_VISITS);
    }
    if brought.is_empty() {
        return Err("There are no bookmarks or history in that file.".into());
    }
    Ok(brought)
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn text(value: &Value) -> String {
    value.as_str().unwrap_or_default().trim().to_owned()
}

/// Only web pages come along, not scripts or a browser's own pages.
fn web(url: Option<&str>) -> Option<String> {
    url.filter(|u| u.starts_with("https://") || u.starts_with("http://"))
        .map(str::to_owned)
}

/// Copies of databases, in a folder only this person can open, which goes
/// away with this value. The browser may be running and hold the originals.
struct Copies(PathBuf);

impl Copies {
    fn new() -> Result<Self, String> {
        let mut name = [0u8; 8];
        getrandom::fill(&mut name).map_err(|e| e.to_string())?;
        let name: String = name.iter().map(|b| format!("{b:02x}")).collect();
        let dir = std::env::temp_dir().join(format!("circle-import-{name}"));
        #[cfg_attr(windows, allow(unused_mut))]
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder
            .create(&dir)
            .map_err(|e| format!("Circle couldn't make a folder to work in: {e}"))?;
        Ok(Self(dir))
    }

    fn open(&self, original: &Path) -> Option<Connection> {
        if !original.exists() {
            return None;
        }
        let number = fs::read_dir(&self.0).ok()?.count();
        let copy = self.0.join(format!("{number}.db"));
        fs::copy(original, &copy).ok()?;
        // What was written lately may still be beside it.
        for end in ["-wal", "-journal"] {
            let beside = |path: &Path| {
                let mut name = path.as_os_str().to_owned();
                name.push(end);
                PathBuf::from(name)
            };
            if beside(original).exists() {
                fs::copy(beside(original), beside(&copy)).ok();
            }
        }
        Connection::open(copy).ok()
    }
}

impl Drop for Copies {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).ok();
    }
}

/// Runs a query for (address, title, Unix seconds), newest first.
fn visits(db: &Connection, query: &str) -> Result<Vec<crate::history::Visit>, String> {
    let failed = |e: rusqlite::Error| format!("Circle couldn't read the history: {e}");
    let mut statement = db.prepare(query).map_err(failed)?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(failed)?;
    Ok(rows
        .flatten()
        .filter_map(|(url, title, at)| {
            Some(crate::history::Visit {
                url: web(Some(&url))?,
                title: title.unwrap_or_default(),
                at: u64::try_from(at).ok().filter(|at| *at > 0)?,
            })
        })
        .take(MAX_VISITS)
        .collect())
}

fn add_icons(place: &mut Place, icon: impl Fn(&str) -> Option<String>) {
    fn each(items: &mut [Item], act: &mut impl FnMut(&mut Page)) {
        for item in items {
            match item {
                Item::Page(page) => act(page),
                Item::Folder(_, items) => each(items, act),
            }
        }
    }
    let mut add = |page: &mut Page| {
        if page.favicon.is_none() {
            page.favicon = icon(&page.url).filter(|i| i.starts_with("https://"));
        }
    };
    place.favorites.iter_mut().for_each(&mut add);
    place.tabs.iter_mut().for_each(&mut add);
    each(&mut place.items, &mut add);
    each(&mut place.others, &mut add);
}

// ----- Chrome and its relatives --------------------------------------------------

fn chromium_time(micros: i64) -> i64 {
    micros / 1_000_000 - CHROMIUM_EPOCH
}

/// The bookmarks bar, and everything else.
fn chromium_bookmarks(json: &Value) -> (Vec<Item>, Vec<Item>) {
    fn items(folder: &Value) -> Vec<Item> {
        let children = folder["children"].as_array().into_iter().flatten();
        children
            .filter_map(|node| match node["type"].as_str()? {
                "folder" => Some(Item::Folder(text(&node["name"]), items(node))),
                _ => {
                    let added = text(&node["date_added"]).parse().unwrap_or(0);
                    Some(Item::Page(Page {
                        url: web(node["url"].as_str())?,
                        title: text(&node["name"]),
                        favicon: None,
                        added: chromium_time(added).max(0) as u64,
                    }))
                }
            })
            .collect()
    }
    let roots = &json["roots"];
    let mut others = items(&roots["other"]);
    others.extend(items(&roots["synced"]));
    (items(&roots["bookmark_bar"]), others)
}

fn chromium_history(copies: &Copies, dir: &Path) -> Result<Vec<crate::history::Visit>, String> {
    let db = copies
        .open(&dir.join("History"))
        .ok_or("Circle couldn't read the history.")?;
    // The last page of each chain of redirects, and none of the frames.
    visits(
        &db,
        "SELECT u.url, u.title, v.visit_time / 1000000 - 11644473600
         FROM visits v JOIN urls u ON u.id = v.url
         WHERE u.hidden = 0 AND (v.transition & 0x20000000) != 0
           AND (v.transition & 255) NOT IN (3, 4)
         ORDER BY v.visit_time DESC",
    )
}

fn chromium_icon(db: &Connection, url: &str) -> Option<String> {
    db.query_row(
        "SELECT f.url FROM icon_mapping m JOIN favicons f ON f.id = m.icon_id
         WHERE m.page_url = ?1 LIMIT 1",
        [url],
        |row| row.get(0),
    )
    .ok()
}

/// The tabs of the newest session that had any.
fn chromium_tabs(sessions: &Path) -> Vec<Page> {
    let mut files: Vec<_> = fs::read_dir(sessions)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with("Session_"))
        .map(|e| e.path())
        .collect();
    // Named by the time they were made.
    files.sort();
    files
        .iter()
        .rev()
        .filter_map(|path| fs::read(path).ok())
        .map(|bytes| session_tabs(&bytes))
        .find(|tabs| !tabs.is_empty())
        .unwrap_or_default()
}

/// Reads the commands in a Chromium session file ("SNSS"): each changed the
/// tabs in some way, so the tabs are what is left after all of them.
fn session_tabs(bytes: &[u8]) -> Vec<Page> {
    #[derive(Default)]
    struct Open {
        window: i32,
        place: i32,
        selected: i32,
        pages: std::collections::BTreeMap<i32, Page>,
    }
    let int = |bytes: &[u8], at: usize| -> Option<i32> {
        Some(i32::from_le_bytes(
            bytes.get(at..at.checked_add(4)?)?.try_into().ok()?,
        ))
    };
    // Versions 2 and 4 are encrypted.
    if !bytes.starts_with(b"SNSS") || !matches!(int(bytes, 4), Some(1 | 3)) {
        return Vec::new();
    }
    let mut tabs: HashMap<i32, Open> = HashMap::new();
    let mut at = 8;
    while let Some(size) = bytes.get(at..at + 2) {
        let size = u16::from_le_bytes([size[0], size[1]]) as usize;
        let Some(command) = bytes.get(at + 2..at + 2 + size).filter(|c| !c.is_empty()) else {
            break;
        };
        at += 2 + size;
        let (id, data) = (command[0], &command[1..]);
        let (Some(first), second) = (int(data, 0), int(data, 4)) else {
            continue;
        };
        match (id, second) {
            // A tab's window, and its place there.
            (0, Some(tab)) => tabs.entry(tab).or_default().window = first,
            (2, Some(place)) => tabs.entry(first).or_default().place = place,
            // A page in a tab: a length, then the tab, the page's number in
            // the tab, its address and its title.
            (6, Some(tab)) => {
                let page = (|| {
                    let number = int(data, 8)?;
                    let length = usize::try_from(int(data, 12)?).ok()?;
                    let url = data.get(16..16usize.checked_add(length)?)?;
                    let next = 16 + length.next_multiple_of(4);
                    let letters = usize::try_from(int(data, next)?).ok()?;
                    let title = data.get(next + 4..(next + 4).checked_add(letters * 2)?)?;
                    let title: Vec<u16> = title
                        .as_chunks::<2>()
                        .0
                        .iter()
                        .map(|c| u16::from_le_bytes([c[0], c[1]]))
                        .collect();
                    Some((
                        number,
                        Page {
                            url: String::from_utf8_lossy(url).into_owned(),
                            title: String::from_utf16_lossy(&title),
                            ..Default::default()
                        },
                    ))
                })();
                if let Some((number, page)) = page {
                    tabs.entry(tab).or_default().pages.insert(number, page);
                }
            }
            (7, Some(number)) => tabs.entry(first).or_default().selected = number,
            (16, _) => {
                tabs.remove(&first);
            }
            (17, _) => tabs.retain(|_, tab| tab.window != first),
            _ => {}
        }
    }
    let mut open: Vec<_> = tabs.into_iter().collect();
    open.sort_by_key(|(id, tab)| (tab.window, tab.place, *id));
    let pages = open.into_iter().filter_map(|(_, mut tab)| {
        let page = tab.pages.remove(&tab.selected);
        page.or_else(|| tab.pages.pop_last().map(|(_, page)| page))
    });
    keep_tabs(pages)
}

fn keep_tabs(pages: impl Iterator<Item = Page>) -> Vec<Page> {
    let mut seen = HashSet::new();
    pages
        .filter(|page| web(Some(&page.url)).is_some() && seen.insert(page.url.clone()))
        .take(MAX_TABS)
        .collect()
}

// ----- Arc -------------------------------------------------------------------------

/// Arc's sidebar: spaces with pinned tabs, folders and today's tabs, and the
/// favorites above them.
fn arc_places(json: &Value, wanted: Wanted) -> Vec<Place> {
    /// Lists alternate between ids and what they stand for.
    fn by_id(list: &Value) -> HashMap<&str, &Value> {
        let entries = list.as_array().into_iter().flatten();
        entries
            .filter_map(|v| Some((v["id"].as_str()?, v)))
            .collect()
    }
    fn page(item: &Value) -> Option<Page> {
        let tab = &item["data"]["tab"];
        let given = text(&item["title"]);
        Some(Page {
            url: web(tab["savedURL"].as_str())?,
            title: if given.is_empty() {
                text(&tab["savedTitle"])
            } else {
                given
            },
            ..Default::default()
        })
    }
    fn items(all: &HashMap<&str, &Value>, parent: &str, depth: usize) -> Vec<Item> {
        let children = all
            .get(parent)
            .and_then(|p| p["childrenIds"].as_array())
            .into_iter()
            .flatten()
            .filter_map(|id| all.get(id.as_str()?).copied());
        let mut out = Vec::new();
        for item in children {
            if let Some(page) = page(item) {
                out.push(Item::Page(page));
            } else if depth < 20 {
                let inner = items(all, item["id"].as_str().unwrap_or_default(), depth + 1);
                let data = &item["data"];
                if data.get("list").is_some() && !inner.is_empty() {
                    out.push(Item::Folder(text(&item["title"]), inner));
                } else {
                    // A split view: its tabs, one by one.
                    out.extend(inner);
                }
            }
        }
        out
    }
    fn pages(items: Vec<Item>, out: &mut Vec<Page>) {
        for item in items {
            match item {
                Item::Page(page) => out.push(page),
                Item::Folder(_, items) => pages(items, out),
            }
        }
    }

    let containers = json["sidebar"]["containers"].as_array();
    let Some(sidebar) = containers
        .into_iter()
        .flatten()
        .find(|c| c.get("spaces").is_some())
    else {
        return Vec::new();
    };
    let all = by_id(&sidebar["items"]);
    let mut places: Vec<Place> = sidebar["spaces"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|space| space.is_object())
        .map(|space| {
            // ["unpinned", id, "pinned", id], in either order.
            let ids: Vec<&str> = space["containerIDs"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            let part = |name: &str| {
                let at = ids.iter().position(|id| *id == name);
                at.and_then(|i| ids.get(i + 1))
                    .map(|id| items(&all, id, 0))
                    .unwrap_or_default()
            };
            let mut place = Place {
                name: Some(text(&space["title"])).filter(|n| !n.is_empty()),
                icon: text(&space["customInfo"]["iconType"]["emoji_v2"]),
                ..Default::default()
            };
            if wanted.bookmarks {
                place.items = part("pinned");
            }
            if wanted.tabs {
                let mut tabs = Vec::new();
                pages(part("unpinned"), &mut tabs);
                place.tabs = keep_tabs(tabs.into_iter());
            }
            place
        })
        .collect();
    if wanted.bookmarks
        && let Some(first) = places.first_mut()
    {
        let mut seen = HashSet::new();
        for id in sidebar["topAppsContainerIDs"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            pages(items(&all, id, 0), &mut first.favorites);
        }
        first.favorites.retain(|p| seen.insert(p.url.clone()));
    }
    places
}

// ----- Firefox -----------------------------------------------------------------------

fn firefox_folder(db: &Connection, guid: &str) -> Result<Vec<Item>, String> {
    fn items(db: &Connection, parent: i64, depth: usize) -> rusqlite::Result<Vec<Item>> {
        let mut statement = db.prepare(
            "SELECT b.id, b.type, b.title, p.url, p.title, b.dateAdded / 1000000
             FROM moz_bookmarks b LEFT JOIN moz_places p ON p.id = b.fk
             WHERE b.parent = ?1 ORDER BY b.position",
        )?;
        type Row = (
            i64,
            i64,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<i64>,
        );
        let rows: Vec<Row> = statement
            .query_map([parent], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            })?
            .collect::<Result<_, _>>()?;
        let mut out = Vec::new();
        for (id, kind, title, url, page_title, added) in rows {
            if kind == 2 && depth < 20 {
                let inner = items(db, id, depth + 1)?;
                out.push(Item::Folder(title.unwrap_or_default(), inner));
            } else if let Some(url) = web(url.as_deref()) {
                let title = title.filter(|t| !t.is_empty()).or(page_title);
                out.push(Item::Page(Page {
                    url,
                    title: title.unwrap_or_default(),
                    favicon: None,
                    added: added.unwrap_or(0).max(0) as u64,
                }));
            }
        }
        Ok(out)
    }
    let root = db.query_row(
        "SELECT id FROM moz_bookmarks WHERE guid = ?1",
        [guid],
        |row| row.get(0),
    );
    match root {
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(Vec::new()),
        root => root
            .and_then(|id| items(db, id, 0))
            .map_err(|e| format!("Circle couldn't read Firefox's bookmarks: {e}")),
    }
}

fn firefox_icon(db: &Connection, url: &str) -> Option<String> {
    db.query_row(
        "SELECT i.icon_url FROM moz_pages_w_icons p
         JOIN moz_icons_to_pages l ON l.page_id = p.id
         JOIN moz_icons i ON i.id = l.icon_id
         WHERE p.page_url = ?1 ORDER BY i.width LIMIT 1",
        [url],
        |row| row.get(0),
    )
    .ok()
}

/// The windows Firefox has open, or had when it was closed.
fn firefox_session(dir: &Path) -> Option<PathBuf> {
    [
        "sessionstore-backups/recovery.jsonlz4",
        "sessionstore.jsonlz4",
        "sessionstore-backups/previous.jsonlz4",
    ]
    .iter()
    .map(|name| dir.join(name))
    .find(|path| path.exists())
}

fn firefox_tabs(session: &Path) -> Vec<Page> {
    let json = fs::read(session)
        .ok()
        .and_then(|bytes| mozlz4(&bytes))
        .and_then(|text| serde_json::from_slice::<Value>(&text).ok())
        .unwrap_or_default();
    let tabs = json["windows"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|window| window["tabs"].as_array().into_iter().flatten());
    keep_tabs(tabs.filter_map(|tab| {
        let entries = tab["entries"].as_array()?;
        let index = tab["index"].as_u64().unwrap_or(entries.len() as u64);
        let entry = entries
            .get((index as usize).checked_sub(1)?)
            .or(entries.last())?;
        Some(Page {
            url: text(&entry["url"]),
            title: text(&entry["title"]),
            ..Default::default()
        })
    }))
}

/// Mozilla's LZ4 files: a mark, the size, then one LZ4 block.
fn mozlz4(bytes: &[u8]) -> Option<Vec<u8>> {
    let rest = bytes.strip_prefix(b"mozLz40\0")?;
    let size = u32::from_le_bytes(rest.get(..4)?.try_into().ok()?) as usize;
    if size > 512 << 20 {
        return None;
    }
    let input = &rest[4..];
    let mut out: Vec<u8> = Vec::with_capacity(size.min(input.len().saturating_mul(4)));
    let mut at = 0;
    // Lengths of 15 go on in the next bytes, until one isn't 255.
    let length = |start: u8, at: &mut usize| -> Option<usize> {
        let mut total = start as usize;
        if start == 15 {
            loop {
                let more = *input.get(*at)?;
                *at += 1;
                total += more as usize;
                if more != 255 {
                    break;
                }
            }
        }
        Some(total)
    };
    while at < input.len() {
        let token = input[at];
        at += 1;
        let literals = length(token >> 4, &mut at)?;
        out.extend_from_slice(input.get(at..at.checked_add(literals)?)?);
        at += literals;
        if at >= input.len() {
            break;
        }
        let back = u16::from_le_bytes([*input.get(at)?, *input.get(at + 1)?]) as usize;
        at += 2;
        let repeat = length(token & 15, &mut at)? + 4;
        let start = out.len().checked_sub(back).filter(|_| back > 0)?;
        if out.len() + repeat > size {
            return None;
        }
        // Byte by byte, as it may repeat what it is just writing.
        for i in 0..repeat {
            out.push(out[start + i]);
        }
    }
    (out.len() == size).then_some(out)
}

// ----- files of bookmarks ----------------------------------------------------------------

/// The HTML every browser exports bookmarks as: nested `<DL>` lists with an
/// `<H3>` before each folder. Returns the bookmarks bar, and the rest.
fn html_bookmarks(html: &str) -> (Vec<Item>, Vec<Item>) {
    let lower = html.to_ascii_lowercase();
    let mut bar: Option<Vec<Item>> = None;
    let mut open: Vec<(String, bool, Vec<Item>)> = vec![(String::new(), false, Vec::new())];
    let mut folder: Option<(String, bool)> = None;
    let mut at = 0;
    while let Some(start) = lower[at..].find('<').map(|i| at + i) {
        let Some(end) = lower[start..].find('>').map(|i| start + i) else {
            break;
        };
        let tag = &lower[start + 1..end];
        at = end + 1;
        // The text up to the closing tag.
        let inside = |close: &str| {
            let stop = lower[at..].find(close).map_or(at, |i| at + i);
            unescape(html[at..stop].trim())
        };
        if tag.starts_with("h3") {
            let name = inside("</h3");
            let is_bar = tag.contains("personal_toolbar_folder=\"true\"")
                || (open.len() <= 2 && name == "Favorites");
            folder = Some((name, is_bar));
        } else if tag == "dl" || tag.starts_with("dl ") {
            let (name, is_bar) = folder.take().unwrap_or_default();
            open.push((name, is_bar, Vec::new()));
        } else if tag == "/dl" && open.len() > 1 {
            let (name, is_bar, items) = open.pop().unwrap_or_default();
            let outer = &mut open.last_mut().expect("the outermost list stays").2;
            if is_bar && bar.is_none() {
                bar = Some(items);
            } else if name.is_empty() {
                outer.extend(items);
            } else {
                outer.push(Item::Folder(name, items));
            }
        } else if tag.starts_with("a ") {
            let title = inside("</a");
            let value = |key: &str| {
                let from = tag.find(key)? + key.len();
                let to = tag[from..].find('"')? + from;
                html.get(start + 1 + from..start + 1 + to)
            };
            if let Some(url) = web(value("href=\"").map(unescape).as_deref()) {
                let added = value("add_date=\"").and_then(|d| d.parse().ok());
                open.last_mut()
                    .expect("the outermost list stays")
                    .2
                    .push(Item::Page(Page {
                        url,
                        title,
                        favicon: None,
                        added: added.unwrap_or(0),
                    }));
            }
        }
    }
    // Lists left open by a file that ends early still count.
    while open.len() > 1 {
        let (_, _, items) = open.pop().unwrap_or_default();
        open.last_mut()
            .expect("the outermost list stays")
            .2
            .extend(items);
    }
    let rest = open.pop().unwrap_or_default().2;
    match bar {
        Some(bar) => (bar, rest),
        None => (rest, Vec::new()),
    }
}

fn unescape(text: &str) -> String {
    text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

#[cfg(test)]
mod tests;
