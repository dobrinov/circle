//! The persisted browsing session: spaces, favorites, pinned and "today"
//! tabs, plus the archive of closed tabs. This is plain data and knows
//! nothing about CEF.

use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

pub type TabId = u64;

pub const START_URL: &str = "https://www.google.com/";
const ARCHIVE_LIMIT: usize = 200;
/// New spaces cycle through these; the first three are the logo's blue, teal
/// and green.
const SPACE_HUES: [u16; 8] = [229, 184, 130, 262, 340, 28, 300, 50];

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Tab {
    pub id: TabId,
    pub url: String,
    #[serde(default)]
    pub title: String,
    /// A name the user gave the tab; shown instead of the page title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_title: Option<String>,
    /// The folder (pinned tabs only) the tab is in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<u64>,
    #[serde(default)]
    pub favicon: Option<String>,
    /// For pinned tabs and favorites: the URL the tab returns to when it is
    /// "closed" (Arc-style reset).
    #[serde(default)]
    pub home_url: Option<String>,
    #[serde(default)]
    pub last_active: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Space {
    pub id: u64,
    pub name: String,
    pub icon: String,
    pub hue: u16,
    #[serde(default)]
    pub pinned: Vec<Tab>,
    #[serde(default)]
    pub tabs: Vec<Tab>,
    #[serde(default)]
    pub active: Option<TabId>,
    /// Folders that group the space's pinned tabs.
    #[serde(default)]
    pub folders: Vec<Folder>,
    /// Pinned tabs that open together in split view.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub splits: Vec<SavedSplit>,
    /// A private space: its tabs use a memory-only browsing session and it
    /// is never saved, archived or recorded in history.
    #[serde(skip)]
    pub private: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Folder {
    pub id: u64,
    pub name: String,
    #[serde(default)]
    pub collapsed: bool,
    /// The folder this one is in, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<u64>,
}

/// Two pinned tabs that open together in split view.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedSplit {
    /// The left (or top) tab.
    pub first: TabId,
    pub second: TabId,
    #[serde(default)]
    pub stacked: bool,
    /// How much of the space the first tab gets, in thousandths.
    #[serde(default = "even_share")]
    pub share: u16,
}

/// How narrow and wide the sidebar can be dragged.
pub const SIDEBAR_MIN: i32 = 220;
pub const SIDEBAR_MAX: i32 = 480;

pub const EVEN_SHARE: u16 = 500;

fn even_share() -> u16 {
    EVEN_SHARE
}

impl SavedSplit {
    pub fn has(&self, id: TabId) -> bool {
        self.first == id || self.second == id
    }
}

impl Tab {
    /// The user's name for the tab, or the page title.
    pub fn display_title(&self) -> &str {
        self.custom_title.as_deref().unwrap_or(&self.title)
    }
}

impl Space {
    /// Folders in the order the sidebar shows their tabs: a folder's
    /// subfolders come before its own tabs, so before the folder itself.
    pub fn folders_inside_out(&self) -> Vec<&Folder> {
        fn visit<'a>(space: &'a Space, parent: Option<u64>, out: &mut Vec<&'a Folder>) {
            for folder in space.folders.iter().filter(|f| f.parent == parent) {
                visit(space, Some(folder.id), out);
                out.push(folder);
            }
        }
        let mut folders = Vec::with_capacity(self.folders.len());
        visit(self, None, &mut folders);
        folders
    }

    /// Whether `folder` is `ancestor` or somewhere inside it.
    fn folder_is_within(&self, folder: u64, ancestor: u64) -> bool {
        let mut current = Some(folder);
        // No chain is longer than the list, even in a damaged session.
        for _ in 0..=self.folders.len() {
            match current {
                Some(id) if id == ancestor => return true,
                Some(id) => {
                    current = self
                        .folders
                        .iter()
                        .find(|f| f.id == id)
                        .and_then(|f| f.parent)
                }
                None => return false,
            }
        }
        false
    }

    /// A folder's name with those it is in: "Payments › Staging".
    pub fn folder_path(&self, folder: u64) -> String {
        let mut names = Vec::new();
        let mut current = Some(folder);
        while let Some(f) = current.and_then(|id| self.folders.iter().find(|f| f.id == id)) {
            names.insert(0, f.name.as_str());
            current = f.parent;
            if names.len() > self.folders.len() {
                break;
            }
        }
        names.join(" › ")
    }

    /// The split view a tab opens in, if it has one.
    pub fn split_of(&self, id: TabId) -> Option<SavedSplit> {
        self.splits.iter().copied().find(|s| s.has(id))
    }

    /// Forgets split views whose tabs aren't both pinned here any more.
    fn prune_splits(&mut self) {
        let pinned = &self.pinned;
        self.splits.retain(|s| {
            s.first != s.second
                && [s.first, s.second]
                    .iter()
                    .all(|id| pinned.iter().any(|t| t.id == *id))
        });
    }

    /// Makes a loaded space consistent: folders in a missing folder, or in
    /// each other, would never show, so they move to the top level.
    fn repair(&mut self) {
        for i in 0..self.folders.len() {
            let Some(parent) = self.folders[i].parent else {
                continue;
            };
            let id = self.folders[i].id;
            if !self.folders.iter().any(|f| f.id == parent) || self.folder_is_within(parent, id) {
                self.folders[i].parent = None;
            }
        }
        self.prune_splits();
    }

    /// Pinned tabs in the order the sidebar shows them: folder by folder,
    /// then those outside any folder.
    pub fn pinned_in_display_order(&self) -> Vec<&Tab> {
        let mut tabs: Vec<&Tab> = Vec::with_capacity(self.pinned.len());
        for folder in self.folders_inside_out() {
            tabs.extend(self.pinned.iter().filter(|t| t.folder == Some(folder.id)));
        }
        tabs.extend(self.pinned.iter().filter(|t| {
            t.folder
                .is_none_or(|f| !self.folders.iter().any(|folder| folder.id == f))
        }));
        tabs
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Archived {
    pub url: String,
    pub title: String,
    #[serde(default)]
    pub favicon: Option<String>,
    pub closed_at: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Section {
    Favorites,
    Pinned,
    Today,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Session {
    #[serde(default)]
    pub spaces: Vec<Space>,
    #[serde(default)]
    pub active_space: usize,
    #[serde(default)]
    pub favorites: Vec<Tab>,
    #[serde(default)]
    pub archive: Vec<Archived>,
    #[serde(default)]
    pub next_id: u64,
    #[serde(default = "yes")]
    pub sidebar_visible: bool,
    /// The sidebar's width in points, set by dragging its edge.
    #[serde(default = "default_sidebar_width")]
    pub sidebar_width: i32,
    /// Unpinned tabs idle for longer than this are archived (0 = never).
    #[serde(default = "default_archive_hours")]
    pub archive_after_hours: u64,
    #[serde(default = "default_search")]
    pub search_url: String,
    /// Remembered permission grants, keyed by `"<kind>:<origin>"`.
    #[serde(default)]
    pub grants: BTreeMap<String, u32>,
    /// What sites were told they may not use, keyed the same way.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub blocked: BTreeMap<String, u32>,
    /// Permissions given for one visit only, to take back when it ends.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub visits: Vec<Visit>,
    /// Whether local AI agents may control the browser (off by default).
    #[serde(default)]
    pub agent_access: bool,
    /// Download updates in the background and install them on quit.
    #[serde(default = "yes")]
    pub auto_update: bool,
    /// Recordings show the pointer and clicks.
    #[serde(default = "yes")]
    pub recording_clicks: bool,
    /// Recordings show the keys being pressed.
    #[serde(default = "yes")]
    pub recording_keys: bool,
    /// While the sidebar is hidden, recording controls float over the page.
    #[serde(default = "yes")]
    pub recording_float: bool,
    /// The Circle version that last ran with this profile, so the next
    /// version knows to show what's new.
    #[serde(default)]
    pub seen_version: Option<String>,
    /// The step of the welcome a new install is at; `None` once it is over.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub welcome: Option<u8>,
    /// The first tips in the sidebar, while they show: a bit for each done.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tips: Option<u8>,
    /// Blur the page behind Spotlight (otherwise it is only dimmed).
    #[serde(default = "yes")]
    pub spotlight_blur: bool,
    /// Circle's own password manager: suggest saved logins in pages. Off
    /// for people who use another password manager.
    #[serde(default = "yes")]
    pub passwords_enabled: bool,
    /// Offer to save passwords after signing in.
    #[serde(default = "yes")]
    pub passwords_offer: bool,
    /// Show JSON and Markdown files formatted.
    #[serde(default = "yes")]
    pub file_viewers: bool,
    /// Show what an agent is doing with a pointer on the page.
    #[serde(default = "yes")]
    pub agent_pointer: bool,
    /// The folder an agent last got to work in.
    #[serde(default)]
    pub task_folder: Option<std::path::PathBuf>,
    /// Where developer tools open.
    #[serde(default)]
    pub devtools_dock: DevToolsDock,
    /// Docked developer tools' width (right) and height (bottom).
    #[serde(default = "default_devtools_width")]
    pub devtools_width: i32,
    #[serde(default = "default_devtools_height")]
    pub devtools_height: i32,
    /// The Network tool's width (docked right) and height (docked bottom).
    #[serde(default = "default_network_width")]
    pub network_width: i32,
    #[serde(default = "default_devtools_height")]
    pub network_height: i32,
    /// Light or dark, for Circle and the pages it shows.
    #[serde(default)]
    pub appearance: Appearance,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Appearance {
    /// Follow the operating system.
    #[default]
    System,
    Light,
    Dark,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DevToolsDock {
    #[default]
    Right,
    Bottom,
    Window,
}

fn default_sidebar_width() -> i32 {
    crate::views::SIDEBAR_WIDTH
}

fn default_devtools_width() -> i32 {
    480
}

fn default_network_width() -> i32 {
    640
}

fn default_devtools_height() -> i32 {
    320
}

fn yes() -> bool {
    true
}

fn default_archive_hours() -> u64 {
    12
}

fn default_search() -> String {
    "https://www.google.com/search?q=%s".to_owned()
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or_default()
}

impl Default for Session {
    fn default() -> Self {
        let mut session = Session {
            spaces: Vec::new(),
            active_space: 0,
            favorites: Vec::new(),
            archive: Vec::new(),
            next_id: 1,
            sidebar_visible: true,
            sidebar_width: default_sidebar_width(),
            archive_after_hours: default_archive_hours(),
            search_url: default_search(),
            grants: BTreeMap::new(),
            blocked: BTreeMap::new(),
            visits: Vec::new(),
            agent_access: false,
            auto_update: true,
            spotlight_blur: true,
            passwords_enabled: true,
            passwords_offer: true,
            file_viewers: true,
            agent_pointer: true,
            task_folder: None,
            seen_version: None,
            welcome: None,
            tips: None,
            recording_clicks: true,
            recording_keys: true,
            recording_float: true,
            devtools_dock: DevToolsDock::default(),
            devtools_width: default_devtools_width(),
            devtools_height: default_devtools_height(),
            network_width: default_network_width(),
            network_height: default_devtools_height(),
            appearance: Appearance::default(),
        };
        session.add_space("Personal");
        let tab = session.new_tab(START_URL);
        let space = &mut session.spaces[0];
        space.active = Some(tab.id);
        space.tabs.push(tab);
        session
    }
}

/// A permission a site has only while it stays open in a tab.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Visit {
    pub tab: TabId,
    pub origin: String,
    pub mask: u32,
}

/// What clearing or deleting took away, so it can be put back.
#[derive(Clone, Debug)]
pub enum Removed {
    /// Today's tabs of a space, with their places.
    Tabs {
        space: u64,
        tabs: Vec<(usize, Tab)>,
    },
    Space {
        index: usize,
        space: Box<Space>,
    },
    /// A folder; its tabs and inner folders moved up one level.
    Folder {
        space: u64,
        index: usize,
        folder: Folder,
        inner: Vec<u64>,
        tabs: Vec<TabId>,
    },
    /// What came from another browser: putting things back takes it out.
    Brought {
        tabs: Vec<TabId>,
        folders: Vec<u64>,
        spaces: Vec<u64>,
        /// A space that took the name of the other browser's: its own name
        /// and icon, and the new name.
        renamed: Option<(u64, String, String, String)>,
    },
}

/// What bringing things from another browser did (see [`Session::bring`]).
#[derive(Debug)]
pub struct Placed {
    pub favorites: usize,
    pub pinned: usize,
    pub folders: usize,
    pub spaces: usize,
    pub tabs: usize,
    /// Bookmarks that would make the sidebar too long.
    pub rest: Vec<crate::import::Page>,
    /// For taking it all out again.
    pub removed: Removed,
}

/// The most tabs an import pins: a sidebar isn't an archive.
const MAX_BROUGHT: usize = 150;
/// How many links of a bookmarks bar become favorites, when there are none.
const FIRST_FAVORITES: usize = 4;

/// Where a tab lives in the session.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Location {
    Favorite(usize),
    Pinned(usize, usize),
    Today(usize, usize),
}

impl Session {
    pub fn load(path: &Path) -> Self {
        let mut session = fs::read_to_string(path)
            .ok()
            .and_then(|text| serde_json::from_str::<Session>(&text).ok())
            .unwrap_or_default();
        if session.spaces.is_empty() {
            session.add_space("Personal");
        }
        session.active_space = session.active_space.min(session.spaces.len() - 1);
        let max_id = session
            .all_tabs()
            .map(|t| t.id)
            .chain(
                session
                    .spaces
                    .iter()
                    .flat_map(|s| s.folders.iter().map(|f| f.id)),
            )
            .max()
            .unwrap_or(0);
        session.next_id = session.next_id.max(max_id + 1);
        session.spaces.iter_mut().for_each(Space::repair);
        session.use_direct_urls();
        session.sidebar_width = session.sidebar_width.clamp(SIDEBAR_MIN, SIDEBAR_MAX);
        session
    }

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let tmp = path.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(&self.without_private())?)?;
        fs::rename(tmp, path)
    }

    pub fn path(profile_dir: &Path) -> PathBuf {
        profile_dir.join("session.json")
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    pub fn new_tab(&mut self, url: &str) -> Tab {
        Tab {
            id: self.alloc_id(),
            url: url.to_owned(),
            title: String::new(),
            custom_title: None,
            folder: None,
            favicon: None,
            home_url: None,
            last_active: now(),
        }
    }

    pub fn add_space(&mut self, name: &str) -> usize {
        let index = self.spaces.len();
        let id = self.alloc_id();
        self.spaces.push(Space {
            id,
            name: name.to_owned(),
            icon: String::new(),
            hue: SPACE_HUES[index % SPACE_HUES.len()],
            pinned: Vec::new(),
            tabs: Vec::new(),
            active: None,
            folders: Vec::new(),
            splits: Vec::new(),
            private: false,
        });
        index
    }

    /// Whether a tab lives in a private space.
    pub fn is_private_tab(&self, id: TabId) -> bool {
        match self.locate(id) {
            Some(Location::Pinned(space, _) | Location::Today(space, _)) => {
                self.spaces[space].private
            }
            _ => false,
        }
    }

    /// The session as written to disk: without private spaces.
    pub fn without_private(&self) -> Session {
        let mut saved = self.clone();
        let active_id = saved.spaces.get(saved.active_space).map(|s| s.id);
        saved.spaces.retain(|s| !s.private);
        saved.active_space = active_id
            .and_then(|id| saved.spaces.iter().position(|s| s.id == id))
            .unwrap_or(0);
        saved
    }

    /// Where a folder lives: (space index, folder index).
    pub fn locate_folder(&self, folder: u64) -> Option<(usize, usize)> {
        self.spaces.iter().enumerate().find_map(|(si, space)| {
            space
                .folders
                .iter()
                .position(|f| f.id == folder)
                .map(|fi| (si, fi))
        })
    }

    /// Adds a folder to a space, inside `parent` if that is a folder there.
    pub fn add_folder(&mut self, space: usize, name: &str, parent: Option<u64>) -> u64 {
        let id = self.alloc_id();
        let space = &mut self.spaces[space];
        let parent = parent.filter(|p| space.folders.iter().any(|f| f.id == *p));
        space.folders.push(Folder {
            id,
            name: name.to_owned(),
            collapsed: false,
            parent,
        });
        id
    }

    /// Moves a folder, with everything in it, into another folder of its
    /// space (`None`: the top level), just before the folder `before` (or
    /// last). A folder can't go inside itself.
    pub fn move_folder(&mut self, id: u64, parent: Option<u64>, before: Option<u64>) {
        let Some((si, from)) = self.locate_folder(id) else {
            return;
        };
        let space = &mut self.spaces[si];
        if let Some(parent) = parent
            && (!space.folders.iter().any(|f| f.id == parent) || space.folder_is_within(parent, id))
        {
            return;
        }
        let mut folder = space.folders.remove(from);
        folder.parent = parent;
        let to = before
            .and_then(|b| space.folders.iter().position(|f| f.id == b))
            .unwrap_or(space.folders.len());
        space.folders.insert(to, folder);
    }

    /// Remembers that two pinned tabs of one space open together, replacing
    /// other split views they were in. Other tabs aren't remembered.
    pub fn save_split(&mut self, first: TabId, second: TabId, stacked: bool, share: u16) {
        let (Some(Location::Pinned(a, _)), Some(Location::Pinned(b, _))) =
            (self.locate(first), self.locate(second))
        else {
            return;
        };
        if a != b || first == second {
            return;
        }
        let splits = &mut self.spaces[a].splits;
        splits.retain(|s| !s.has(first) && !s.has(second));
        splits.push(SavedSplit {
            first,
            second,
            stacked,
            share,
        });
    }

    /// The remembered split view a tab opens in.
    pub fn split_of(&self, id: TabId) -> Option<SavedSplit> {
        self.spaces.iter().find_map(|s| s.split_of(id))
    }

    /// Puts the tab `id` opens with in split view right next to it, in the
    /// same folder: the sidebar shows them as one.
    pub fn gather_split(&mut self, id: TabId) {
        let (Some(split), Some(Location::Pinned(space, _))) = (self.split_of(id), self.locate(id))
        else {
            return;
        };
        let partner = if split.first == id {
            split.second
        } else {
            split.first
        };
        let pinned = &mut self.spaces[space].pinned;
        let Some(from) = pinned.iter().position(|t| t.id == partner) else {
            return;
        };
        let mut tab = pinned.remove(from);
        let at = pinned.iter().position(|t| t.id == id).unwrap_or(0);
        tab.folder = pinned[at].folder;
        pinned.insert(if split.first == id { at + 1 } else { at }, tab);
    }

    /// Favorites and pinned tabs kept as gmail.com and the like go straight
    /// to the app (see `google::direct_url`).
    fn use_direct_urls(&mut self) {
        let pinned = self.spaces.iter_mut().flat_map(|s| s.pinned.iter_mut());
        for tab in self.favorites.iter_mut().chain(pinned) {
            let Some(direct) = tab.home_url.as_deref().and_then(crate::google::direct_url) else {
                continue;
            };
            if crate::google::direct_url(&tab.url).is_some()
                || crate::google::sign_in_url(direct, &tab.url).is_some()
            {
                tab.url = direct.to_owned();
            }
            tab.home_url = Some(direct.to_owned());
        }
    }

    pub fn forget_split(&mut self, split: SavedSplit) {
        for space in &mut self.spaces {
            space.splits.retain(|s| *s != split);
        }
    }

    /// Moves a tab within its list so it sits just before `anchor` (or last).
    pub fn place_before(&mut self, id: TabId, anchor: Option<TabId>) {
        let list = match self.locate(id) {
            Some(Location::Favorite(_)) => &mut self.favorites,
            Some(Location::Pinned(s, _)) => &mut self.spaces[s].pinned,
            Some(Location::Today(s, _)) => &mut self.spaces[s].tabs,
            None => return,
        };
        let Some(from) = list.iter().position(|t| t.id == id) else {
            return;
        };
        let tab = list.remove(from);
        let to = anchor
            .and_then(|a| list.iter().position(|t| t.id == a))
            .unwrap_or(list.len());
        list.insert(to, tab);
    }

    /// Removes a folder; its tabs and subfolders move up to where it was.
    pub fn delete_folder(&mut self, folder: u64) -> Option<Removed> {
        let (si, fi) = self.locate_folder(folder)?;
        let space = &mut self.spaces[si];
        let removed = space.folders.remove(fi);
        let parent = removed.parent;
        let inner = space.folders.iter().filter(|f| f.parent == Some(folder));
        let tabs = space.pinned.iter().filter(|t| t.folder == Some(folder));
        let removed = Removed::Folder {
            space: space.id,
            index: fi,
            folder: removed,
            inner: inner.map(|f| f.id).collect(),
            tabs: tabs.map(|t| t.id).collect(),
        };
        for inner in &mut space.folders {
            if inner.parent == Some(folder) {
                inner.parent = parent;
            }
        }
        for tab in &mut space.pinned {
            if tab.folder == Some(folder) {
                tab.folder = parent;
            }
        }
        Some(removed)
    }

    /// Puts what came from another browser into the sidebar: the first place
    /// into `space`, others into spaces of their own. Sites that are there
    /// already don't come twice.
    pub fn bring(&mut self, space: usize, from: &str, places: Vec<crate::import::Place>) -> Placed {
        let mut bring = Bringing {
            known: self
                .all_tabs()
                .flat_map(|t| [Some(t.url.clone()), t.home_url.clone()])
                .flatten()
                .collect(),
            room: MAX_BROUGHT,
            tabs: Vec::new(),
            folders: Vec::new(),
            rest: Vec::new(),
        };
        let (mut favorites, mut today) = (0, 0);
        let mut spaces = Vec::new();
        let mut renamed = None;
        for (i, mut place) in places.into_iter().enumerate() {
            let named = place.name.as_ref().and_then(|name| {
                self.spaces
                    .iter()
                    .position(|s| !s.private && s.name == *name)
            });
            let unused = |s: &Space| s.pinned.is_empty() && s.folders.is_empty();
            let si = match (&place.name, named) {
                (None, _) => space,
                (_, Some(si)) => si,
                (Some(name), None) if i == 0 && unused(&self.spaces[space]) => {
                    let s = &mut self.spaces[space];
                    renamed = Some((s.id, s.name.clone(), s.icon.clone(), name.clone()));
                    s.name = name.clone();
                    s.icon = place.icon.clone();
                    space
                }
                (Some(name), None) => {
                    let si = self.add_space(name);
                    self.spaces[si].icon = place.icon.clone();
                    spaces.push(self.spaces[si].id);
                    si
                }
            };
            // Among pins of one's own, what is new stays together.
            let own = !unused(&self.spaces[si]);

            if i == 0 && self.favorites.is_empty() {
                // A bookmarks bar holds what is used most.
                if place.favorites.is_empty() && place.name.is_none() {
                    let mut first = Vec::new();
                    place.items.retain(|item| match item {
                        crate::import::Item::Page(page) if first.len() < FIRST_FAVORITES => {
                            first.push(page.clone());
                            false
                        }
                        _ => true,
                    });
                    place.favorites = first;
                }
                for page in std::mem::take(&mut place.favorites) {
                    if let Some(tab) = bring.pin(self, page) {
                        self.favorites.push(tab);
                        favorites += 1;
                    }
                }
            }
            let loose = place.favorites.into_iter().map(crate::import::Item::Page);
            let mut items: Vec<_> = loose.chain(place.items).collect();
            if !place.others.is_empty() {
                let name = "Other bookmarks".to_owned();
                items.push(crate::import::Item::Folder(name, place.others));
            }
            if own && !items.is_empty() {
                let name = format!("From {from}");
                items = vec![crate::import::Item::Folder(name, items)];
            }
            bring.items(self, si, None, items);

            for page in place.tabs {
                if !bring.known.insert(page.url.clone()) {
                    continue;
                }
                let mut tab = self.new_tab(&page.url);
                tab.title = page.title;
                tab.favicon = page.favicon;
                bring.tabs.push(tab.id);
                self.spaces[si].tabs.push(tab);
                today += 1;
            }
        }
        // Spaces that would come empty don't come.
        spaces.retain(|id| {
            let empty = |s: &Space| s.id == *id && s.pinned.is_empty() && s.tabs.is_empty();
            let gone = self.spaces.iter().position(empty);
            if let Some(si) = gone {
                self.spaces.remove(si);
            }
            gone.is_none()
        });
        Placed {
            favorites,
            pinned: bring.tabs.len() - favorites - today,
            folders: bring.folders.len(),
            spaces: spaces.len(),
            tabs: today,
            rest: bring.rest,
            removed: Removed::Brought {
                tabs: bring.tabs,
                folders: bring.folders,
                spaces,
                renamed,
            },
        }
    }

    /// Puts back what was cleared or deleted, as far as it still fits: tabs
    /// that exist again, or whose space is gone, stay as they are now.
    pub fn put_back(&mut self, removed: Removed) {
        match removed {
            Removed::Tabs { space, tabs } => {
                let Some(si) = self.space_index(space) else {
                    return;
                };
                for (index, tab) in tabs {
                    if self.locate(tab.id).is_some() {
                        continue;
                    }
                    self.archive.retain(|a| a.url != tab.url);
                    let list = &mut self.spaces[si].tabs;
                    list.insert(index.min(list.len()), tab);
                }
            }
            Removed::Space { index, space } => {
                if self.space_index(space.id).is_some() {
                    return;
                }
                let tabs = || space.pinned.iter().chain(&space.tabs);
                self.archive.retain(|a| !tabs().any(|t| t.url == a.url));
                let index = index.min(self.spaces.len());
                if self.active_space >= index {
                    self.active_space += 1;
                }
                self.spaces.insert(index, *space);
            }
            Removed::Folder {
                space,
                index,
                folder,
                inner,
                tabs,
            } => {
                let Some(si) = self.space_index(space) else {
                    return;
                };
                let space = &mut self.spaces[si];
                for f in &mut space.folders {
                    if inner.contains(&f.id) && f.parent == folder.parent {
                        f.parent = Some(folder.id);
                    }
                }
                for tab in &mut space.pinned {
                    if tabs.contains(&tab.id) && tab.folder == folder.parent {
                        tab.folder = Some(folder.id);
                    }
                }
                space.folders.insert(index.min(space.folders.len()), folder);
                space.repair();
            }
            Removed::Brought {
                tabs,
                folders,
                spaces,
                renamed,
            } => {
                self.favorites.retain(|t| !tabs.contains(&t.id));
                for space in &mut self.spaces {
                    space.pinned.retain(|t| !tabs.contains(&t.id));
                    space.tabs.retain(|t| !tabs.contains(&t.id));
                    // Tabs put into such a folder since then stay, without it.
                    for tab in &mut space.pinned {
                        tab.folder = tab.folder.filter(|f| !folders.contains(f));
                    }
                    space.folders.retain(|f| !folders.contains(&f.id));
                    space.active = space.active.filter(|id| !tabs.contains(id));
                    space.repair();
                }
                if let Some((id, name, icon, new)) = renamed
                    && let Some(si) = self.space_index(id)
                    // Not a name given since then.
                    && self.spaces[si].name == new
                {
                    (self.spaces[si].name, self.spaces[si].icon) = (name, icon);
                }
                let current = self.spaces[self.active_space].id;
                let used = |s: &Space| !s.pinned.is_empty() || !s.tabs.is_empty();
                self.spaces
                    .retain(|s| !spaces.contains(&s.id) || used(s) || s.id == current);
                self.active_space = self.space_index(current).unwrap_or(0);
            }
        }
    }

    /// Puts a tab in a folder (or takes it out with `None`), pinning it in
    /// the folder's space if it wasn't already.
    pub fn move_to_folder(&mut self, id: TabId, folder: Option<u64>) {
        match folder {
            Some(folder) => {
                let Some((si, _)) = self.locate_folder(folder) else {
                    return;
                };
                if !matches!(self.locate(id), Some(Location::Pinned(s, _)) if s == si) {
                    let end = self.spaces[si].pinned.len();
                    self.move_tab(id, Section::Pinned, si, end);
                }
                if let Some(tab) = self.tab_mut(id) {
                    tab.folder = Some(folder);
                }
            }
            None => {
                if let Some(tab) = self.tab_mut(id) {
                    tab.folder = None;
                }
            }
        }
    }

    pub fn space_index(&self, space_id: u64) -> Option<usize> {
        self.spaces.iter().position(|s| s.id == space_id)
    }

    pub fn space(&self) -> &Space {
        &self.spaces[self.active_space]
    }

    pub fn space_mut(&mut self) -> &mut Space {
        &mut self.spaces[self.active_space]
    }

    pub fn all_tabs(&self) -> impl Iterator<Item = &Tab> {
        self.favorites.iter().chain(
            self.spaces
                .iter()
                .flat_map(|s| s.pinned.iter().chain(s.tabs.iter())),
        )
    }

    pub fn locate(&self, id: TabId) -> Option<Location> {
        if let Some(i) = self.favorites.iter().position(|t| t.id == id) {
            return Some(Location::Favorite(i));
        }
        for (si, space) in self.spaces.iter().enumerate() {
            if let Some(i) = space.pinned.iter().position(|t| t.id == id) {
                return Some(Location::Pinned(si, i));
            }
            if let Some(i) = space.tabs.iter().position(|t| t.id == id) {
                return Some(Location::Today(si, i));
            }
        }
        None
    }

    pub fn tab(&self, id: TabId) -> Option<&Tab> {
        Some(match self.locate(id)? {
            Location::Favorite(i) => &self.favorites[i],
            Location::Pinned(s, i) => &self.spaces[s].pinned[i],
            Location::Today(s, i) => &self.spaces[s].tabs[i],
        })
    }

    pub fn tab_mut(&mut self, id: TabId) -> Option<&mut Tab> {
        Some(match self.locate(id)? {
            Location::Favorite(i) => &mut self.favorites[i],
            Location::Pinned(s, i) => &mut self.spaces[s].pinned[i],
            Location::Today(s, i) => &mut self.spaces[s].tabs[i],
        })
    }

    /// The tab shown in the active space, if any.
    pub fn active_tab(&self) -> Option<TabId> {
        self.space().active.filter(|id| self.locate(*id).is_some())
    }

    /// Removes a tab from wherever it lives and returns it.
    pub fn take(&mut self, id: TabId) -> Option<Tab> {
        Some(match self.locate(id)? {
            Location::Favorite(i) => self.favorites.remove(i),
            Location::Pinned(s, i) => self.spaces[s].pinned.remove(i),
            Location::Today(s, i) => self.spaces[s].tabs.remove(i),
        })
    }

    /// Moves a tab into `section` of the space at `space` (ignored for
    /// favorites, which are shared by all spaces) at `index`.
    pub fn move_tab(&mut self, id: TabId, section: Section, space: usize, index: usize) {
        let Some(mut tab) = self.take(id) else {
            return;
        };
        tab.folder = None;
        match section {
            Section::Favorites | Section::Pinned => {
                tab.home_url.get_or_insert_with(|| tab.url.clone());
            }
            Section::Today => tab.home_url = None,
        }
        let list = match section {
            Section::Favorites => &mut self.favorites,
            Section::Pinned => &mut self.spaces[space].pinned,
            Section::Today => &mut self.spaces[space].tabs,
        };
        let index = index.min(list.len());
        list.insert(index, tab);
        self.spaces.iter_mut().for_each(Space::prune_splits);
    }

    pub fn archive(&mut self, tab: &Tab) {
        if tab.url.is_empty() || tab.url.starts_with("circle:") {
            return;
        }
        self.archive.retain(|a| a.url != tab.url);
        self.archive.insert(
            0,
            Archived {
                url: tab.url.clone(),
                title: tab.title.clone(),
                favicon: tab.favicon.clone(),
                closed_at: now(),
            },
        );
        self.archive.truncate(ARCHIVE_LIMIT);
    }

    /// Archives "today" tabs that have not been used for a while, like Arc.
    /// Returns the ids that were removed.
    pub fn auto_archive(&mut self, keep: &[TabId]) -> Vec<TabId> {
        if self.archive_after_hours == 0 {
            return Vec::new();
        }
        let cutoff = now().saturating_sub(self.archive_after_hours * 3600);
        let mut removed = Vec::new();
        for si in 0..self.spaces.len() {
            if self.spaces[si].private {
                continue;
            }
            let (stale, fresh): (Vec<Tab>, Vec<Tab>) = std::mem::take(&mut self.spaces[si].tabs)
                .into_iter()
                .partition(|t| t.last_active < cutoff && !keep.contains(&t.id));
            self.spaces[si].tabs = fresh;
            for tab in stale {
                self.archive(&tab);
                removed.push(tab.id);
            }
        }
        removed
    }

    /// The URL to load for user input: either a URL or a search query.
    pub fn resolve_input(&self, input: &str) -> String {
        let input = input.trim();
        if input.is_empty() {
            return START_URL.to_owned();
        }
        // Script addresses would run in whatever page is showing (tricks
        // that ask people to paste one); they're searched for instead.
        let scheme = input
            .split(':')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if input.contains(':') && matches!(scheme.as_str(), "javascript" | "vbscript") {
            return self.search_url.replace(
                "%s",
                &url::form_urlencoded::byte_serialize(input.as_bytes()).collect::<String>(),
            );
        }
        let has_scheme = input.contains("://")
            || [
                "about:",
                "data:",
                "file:",
                "circle:",
                "view-source:",
                "chrome:",
            ]
            .iter()
            .any(|p| input.starts_with(p));
        // Circle's own pages go by the short address the sidebar shows.
        if let Some(page) = input.strip_prefix("circle://")
            && let page = page.trim_end_matches('/')
            && ["history", "stats", "settings", "extensions", "bugreport"].contains(&page)
        {
            return format!("circle://ui/{page}.html");
        }
        if has_scheme {
            return input.to_owned();
        }
        let looks_like_host = !input.contains(' ')
            && (input.starts_with("localhost")
                || input
                    .split(['/', ':'])
                    .next()
                    .is_some_and(|host| host.contains('.') && !host.ends_with('.')));
        if looks_like_host {
            let candidate = format!("https://{input}");
            if url::Url::parse(&candidate).is_ok() {
                return if input.starts_with("localhost") || input.starts_with("127.") {
                    format!("http://{input}")
                } else {
                    candidate
                };
            }
        }
        let query: String = url::form_urlencoded::byte_serialize(input.as_bytes()).collect();
        self.search_url.replace("%s", &query)
    }
}

/// An import on its way into the sidebar.
struct Bringing {
    /// Addresses that are there already.
    known: std::collections::HashSet<String>,
    /// How many more tabs may be pinned.
    room: usize,
    tabs: Vec<TabId>,
    folders: Vec<u64>,
    rest: Vec<crate::import::Page>,
}

impl Bringing {
    fn pin(&mut self, session: &mut Session, page: crate::import::Page) -> Option<Tab> {
        if !self.known.insert(page.url.clone()) {
            return None;
        }
        if self.room == 0 {
            self.rest.push(page);
            return None;
        }
        self.room -= 1;
        let mut tab = session.new_tab(&page.url);
        tab.title = page.title;
        tab.favicon = page.favicon;
        tab.home_url = Some(page.url);
        self.tabs.push(tab.id);
        Some(tab)
    }

    fn items(
        &mut self,
        session: &mut Session,
        space: usize,
        folder: Option<u64>,
        items: Vec<crate::import::Item>,
    ) {
        for item in items {
            match item {
                crate::import::Item::Page(page) => {
                    if let Some(mut tab) = self.pin(session, page) {
                        tab.folder = folder;
                        session.spaces[space].pinned.push(tab);
                    }
                }
                crate::import::Item::Folder(name, items) => {
                    let name = if name.is_empty() { "Folder" } else { &name };
                    let id = session.add_folder(space, name, folder);
                    let before = self.tabs.len();
                    self.items(session, space, Some(id), items);
                    let folders = &mut session.spaces[space].folders;
                    if self.tabs.len() == before {
                        // Nothing new was in it.
                        folders.retain(|f| f.id != id);
                        continue;
                    }
                    if let Some(f) = folders.iter_mut().find(|f| f.id == id) {
                        f.collapsed = true;
                    }
                    self.folders.push(id);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleared_tabs_come_back_in_their_places() {
        let mut s = Session::default();
        let urls = [
            "https://a.example/",
            "https://b.example/",
            "https://c.example/",
        ];
        s.spaces[0].tabs = urls.iter().map(|u| s.new_tab(u)).collect();
        let all: Vec<(usize, Tab)> = s.spaces[0].tabs.iter().cloned().enumerate().collect();
        // One refused to close, and a new one opened meanwhile.
        for id in [all[0].1.id, all[2].1.id] {
            let tab = s.take(id).unwrap();
            s.archive(&tab);
        }
        let space = s.spaces[0].id;
        s.put_back(Removed::Tabs { space, tabs: all });
        let now: Vec<&str> = s.spaces[0].tabs.iter().map(|t| t.url.as_str()).collect();
        assert_eq!(now, urls);
        assert!(s.archive.is_empty());
    }

    #[test]
    fn a_deleted_space_comes_back_whole() {
        let mut s = Session::default();
        let work = s.add_space("Work");
        let play = s.add_space("Play");
        let mut pinned = s.new_tab("https://pin.example/");
        pinned.folder = Some(77);
        s.spaces[work].pinned.push(pinned.clone());
        s.spaces[work].folders.push(Folder {
            id: 77,
            name: "Docs".into(),
            collapsed: false,
            parent: None,
        });
        s.active_space = play;
        let space = s.spaces.remove(work);
        s.active_space -= 1;
        s.archive(&pinned);
        s.put_back(Removed::Space {
            index: work,
            space: Box::new(space),
        });
        assert_eq!(s.spaces[work].name, "Work");
        assert_eq!(s.spaces[work].pinned[0].folder, Some(77));
        assert_eq!(s.space().name, "Play");
        assert!(s.archive.is_empty());
    }

    #[test]
    fn a_deleted_folder_comes_back_with_what_was_in_it() {
        let mut s = Session::default();
        let folder = |id, parent| Folder {
            id,
            name: format!("{id}"),
            collapsed: false,
            parent,
        };
        s.spaces[0].folders = vec![folder(70, None), folder(71, Some(70)), folder(72, None)];
        let mut tab = s.new_tab("https://a.example/");
        tab.folder = Some(70);
        let loose = s.new_tab("https://b.example/");
        s.spaces[0].pinned = vec![tab, loose];
        let removed = s.delete_folder(70).unwrap();
        assert_eq!(s.spaces[0].folders[0].parent, None);
        assert_eq!(s.spaces[0].pinned[0].folder, None);
        s.put_back(removed);
        assert_eq!(s.spaces[0].folders[0].id, 70);
        assert_eq!(s.spaces[0].folders[1].parent, Some(70));
        assert_eq!(s.spaces[0].pinned[0].folder, Some(70));
        assert_eq!(s.spaces[0].pinned[1].folder, None);
    }

    #[test]
    fn script_addresses_are_searched_not_run() {
        let s = Session::default();
        for input in [
            "javascript:alert(1)",
            "JavaScript://%0aalert(1)",
            " javascript:void(0)",
        ] {
            let url = s.resolve_input(input);
            assert!(
                url.starts_with(&s.search_url[..s.search_url.find("%s").unwrap()]),
                "{input} → {url}"
            );
        }
    }

    #[test]
    fn resolves_urls_and_searches() {
        let s = Session::default();
        assert_eq!(s.resolve_input("example.com"), "https://example.com");
        assert_eq!(
            s.resolve_input("example.com/a b"),
            s.search_url.replace("%s", "example.com%2Fa+b")
        );
        assert_eq!(s.resolve_input("localhost:3000"), "http://localhost:3000");
        assert_eq!(s.resolve_input("https://x.y/z"), "https://x.y/z");
        for input in ["circle://extensions", "circle://extensions/"] {
            assert_eq!(s.resolve_input(input), "circle://ui/extensions.html");
        }
        assert_eq!(
            s.resolve_input("circle://ui/history.html?clear"),
            "circle://ui/history.html?clear"
        );
        assert!(
            s.resolve_input("rust ownership")
                .contains("q=rust+ownership")
        );
    }

    #[test]
    fn moving_between_sections_sets_home_url() {
        let mut s = Session::default();
        let id = s.spaces[0].tabs[0].id;
        s.move_tab(id, Section::Pinned, 0, 0);
        assert_eq!(s.locate(id), Some(Location::Pinned(0, 0)));
        assert_eq!(s.tab(id).unwrap().home_url.as_deref(), Some(START_URL));
        s.move_tab(id, Section::Favorites, 0, 0);
        assert_eq!(s.locate(id), Some(Location::Favorite(0)));
        s.move_tab(id, Section::Today, 0, 5);
        assert_eq!(s.locate(id), Some(Location::Today(0, 0)));
        assert_eq!(s.tab(id).unwrap().home_url, None);
    }

    #[test]
    fn folders_group_pinned_tabs() {
        let mut s = Session::default();
        let today = s.spaces[0].tabs[0].id;
        let folder = s.add_folder(0, "Work", None);
        s.move_to_folder(today, Some(folder));
        // A today tab moved into a folder becomes pinned.
        assert_eq!(s.locate(today), Some(Location::Pinned(0, 0)));
        assert_eq!(s.tab(today).unwrap().folder, Some(folder));
        // Folder tabs come first in display order.
        let loose = s.new_tab("https://loose.example/");
        let loose_id = loose.id;
        s.spaces[0].pinned.insert(0, loose);
        let order: Vec<_> = s.spaces[0]
            .pinned_in_display_order()
            .iter()
            .map(|t| t.id)
            .collect();
        assert_eq!(order, vec![today, loose_id]);
        // Moving to a section leaves the folder; deleting keeps the tabs.
        s.move_tab(today, Section::Pinned, 0, 0);
        assert_eq!(s.tab(today).unwrap().folder, None);
        s.move_to_folder(today, Some(folder));
        s.delete_folder(folder);
        assert!(s.spaces[0].folders.is_empty());
        assert_eq!(s.tab(today).unwrap().folder, None);
        assert!(s.locate(today).is_some());
    }

    #[test]
    fn folders_nest() {
        let mut s = Session::default();
        let outer = s.add_folder(0, "Payments", None);
        let staging = s.add_folder(0, "Staging", Some(outer));
        let production = s.add_folder(0, "Production", Some(outer));
        let mut pin = |folder| {
            let tab = s.new_tab("https://a.example/");
            let id = tab.id;
            s.spaces[0].pinned.push(tab);
            s.move_to_folder(id, Some(folder));
            id
        };
        let (own, deep) = (pin(outer), pin(staging));
        let order = |s: &Session| -> Vec<_> {
            s.spaces[0]
                .pinned_in_display_order()
                .iter()
                .map(|t| t.id)
                .collect()
        };
        // Subfolders come before a folder's own tabs.
        assert_eq!(order(&s), vec![deep, own]);
        assert_eq!(s.spaces[0].folder_path(staging), "Payments › Staging");

        // Never inside itself, directly or further down.
        s.move_folder(outer, Some(outer), None);
        s.move_folder(outer, Some(staging), None);
        assert_eq!(s.spaces[0].folders[0].parent, None);

        // Reordering among siblings, and out to the top level.
        s.move_folder(production, Some(outer), Some(staging));
        let ids: Vec<_> = s.spaces[0].folders.iter().map(|f| f.id).collect();
        assert_eq!(ids, vec![outer, production, staging]);
        s.move_folder(production, None, None);
        assert_eq!(s.spaces[0].folder_path(production), "Production");

        // Deleting a middle folder moves its contents up one level.
        s.move_folder(production, Some(staging), None);
        s.delete_folder(staging);
        assert_eq!(s.tab(deep).unwrap().folder, Some(outer));
        assert_eq!(s.spaces[0].folder_path(production), "Payments › Production");
    }

    #[test]
    fn damaged_folder_parents_are_repaired() {
        let mut s = Session::default();
        let a = s.add_folder(0, "A", None);
        let b = s.add_folder(0, "B", Some(a));
        let c = s.add_folder(0, "C", None);
        s.spaces[0].folders[0].parent = Some(b); // a loop
        s.spaces[0].folders[2].parent = Some(9999);
        s.spaces[0].repair();
        let mut shown: Vec<_> = s.spaces[0]
            .folders_inside_out()
            .iter()
            .map(|f| f.id)
            .collect();
        shown.sort();
        assert_eq!(shown, vec![a, b, c]);
    }

    #[test]
    fn pinned_splits_are_remembered() {
        let mut s = Session::default();
        let ids: Vec<_> = (0..3)
            .map(|_| {
                let tab = s.new_tab("https://a.example/");
                let id = tab.id;
                s.spaces[0].tabs.push(tab);
                id
            })
            .collect();
        // Only pinned tabs.
        s.save_split(ids[0], ids[1], false, EVEN_SHARE);
        assert_eq!(s.split_of(ids[0]), None);
        for id in &ids {
            s.move_tab(*id, Section::Pinned, 0, 99);
        }
        s.save_split(ids[0], ids[1], true, 366);
        let split = s.split_of(ids[1]).unwrap();
        assert_eq!(
            (split.first, split.second, split.stacked, split.share),
            (ids[0], ids[1], true, 366)
        );
        // It survives saving, and moving a tab around the pinned list.
        let mut s: Session = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        s.move_tab(ids[0], Section::Pinned, 0, 2);
        assert_eq!(s.split_of(ids[0]), Some(split));
        // The two sit together, in order, wherever either is moved.
        let folder = s.add_folder(0, "Work", None);
        s.move_to_folder(ids[1], Some(folder));
        s.gather_split(ids[1]);
        assert_eq!(s.tab(ids[0]).unwrap().folder, Some(folder));
        let at = |s: &Session, id| s.spaces[0].pinned.iter().position(|t| t.id == id).unwrap();
        assert_eq!(at(&s, ids[0]) + 1, at(&s, ids[1]));
        // A tab is in one split at a time; unpinning ends it.
        s.save_split(ids[1], ids[2], false, EVEN_SHARE);
        assert_eq!(s.split_of(ids[0]), None);
        s.move_tab(ids[2], Section::Today, 0, 0);
        assert_eq!(s.split_of(ids[1]), None);
    }

    #[test]
    fn short_google_addresses_become_direct() {
        let mut s = Session::default();
        let mut tab = s.new_tab("https://workspace.google.com/intl/en-US/gmail/");
        tab.home_url = Some("https://gmail.com".into());
        s.favorites.push(tab);
        s.use_direct_urls();
        let direct = "https://mail.google.com/mail/u/0/";
        assert_eq!(s.favorites[0].url, direct);
        assert_eq!(s.favorites[0].home_url.as_deref(), Some(direct));
    }

    #[test]
    fn custom_titles_override_page_titles() {
        let mut s = Session::default();
        let id = s.spaces[0].tabs[0].id;
        s.tab_mut(id).unwrap().title = "Page".into();
        assert_eq!(s.tab(id).unwrap().display_title(), "Page");
        s.tab_mut(id).unwrap().custom_title = Some("Mine".into());
        assert_eq!(s.tab(id).unwrap().display_title(), "Mine");
    }

    #[test]
    fn auto_archive_keeps_recent_and_kept_tabs() {
        let mut s = Session::default();
        let old = s.new_tab("https://old.example/");
        let kept = s.new_tab("https://kept.example/");
        let (old_id, kept_id) = (old.id, kept.id);
        s.spaces[0].tabs.push(Tab {
            last_active: 1,
            ..old
        });
        s.spaces[0].tabs.push(Tab {
            last_active: 1,
            ..kept
        });
        let removed = s.auto_archive(&[kept_id]);
        assert_eq!(removed, vec![old_id]);
        assert_eq!(s.archive[0].url, "https://old.example/");
        assert!(s.locate(kept_id).is_some());
    }

    #[test]
    fn private_spaces_are_never_saved() {
        let mut s = Session::default();
        let index = s.add_space("Private");
        s.spaces[index].private = true;
        s.active_space = index;
        let tab = s.new_tab("https://secret.example/");
        let id = tab.id;
        s.spaces[index].tabs.push(tab);
        assert!(s.is_private_tab(id));
        let saved = s.without_private();
        assert!(saved.spaces.iter().all(|sp| !sp.private));
        assert!(saved.all_tabs().all(|t| t.id != id));
        assert_eq!(saved.active_space, 0);
        let text = serde_json::to_string(&saved).unwrap();
        assert!(!text.contains("secret.example"));
    }

    #[test]
    fn what_another_browser_had_comes_in_and_goes_out_again() {
        use crate::import::{Item, Page, Place};
        let page = |url: &str| Page {
            url: url.into(),
            title: url.into(),
            ..Default::default()
        };
        let mut s = Session::default();
        s.spaces[0].tabs.clear();
        s.spaces[0].active = None;
        let before = serde_json::to_value(&s.spaces).unwrap();
        let bar: Vec<Item> = (0..6)
            .map(|n| Item::Page(page(&format!("https://{n}.example/"))))
            .chain([
                Item::Folder(
                    "Docs".into(),
                    vec![Item::Page(page("https://doc.example/"))],
                ),
                Item::Folder(
                    "Same".into(),
                    vec![Item::Page(page("https://doc.example/"))],
                ),
            ])
            .collect();
        let many = (0..200)
            .map(|n| Item::Page(page(&format!("https://old.example/{n}"))))
            .collect();
        let place = Place {
            items: bar,
            others: many,
            tabs: vec![page("https://0.example/"), page("https://open.example/")],
            ..Default::default()
        };
        let placed = s.bring(0, "Chrome", vec![place.clone()]);
        assert_eq!((placed.favorites, placed.tabs, placed.folders), (4, 1, 2));
        assert_eq!(placed.favorites + placed.pinned, MAX_BROUGHT);
        assert_eq!(placed.rest.len(), 207 - MAX_BROUGHT);
        assert!(s.spaces[0].pinned.iter().all(|t| t.home_url.is_some()));

        // A second time there is little left to bring, and it stays together.
        let again = s.bring(0, "Chrome", vec![place]);
        assert_eq!((again.favorites, again.tabs), (0, 0));
        assert_eq!(again.pinned, 207 - MAX_BROUGHT);
        assert!(s.spaces[0].folders.iter().any(|f| f.name == "From Chrome"));

        s.put_back(again.removed);
        s.put_back(placed.removed);
        assert_eq!(serde_json::to_value(&s.spaces).unwrap(), before);
        assert!(s.favorites.is_empty());
    }

    #[test]
    fn spaces_of_another_browser_become_spaces() {
        use crate::import::{Page, Place};
        let place = |name: &str, url: &str| Place {
            name: Some(name.into()),
            icon: "🌱".into(),
            tabs: vec![Page {
                url: url.into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut s = Session::default();
        let mut empty = place("Empty", "");
        empty.tabs.clear();
        let placed = s.bring(
            0,
            "Arc",
            vec![
                place("Home", "https://a.example/"),
                place("Work", "https://b.example/"),
                empty,
            ],
        );
        let names = |s: &Session| s.spaces.iter().map(|s| s.name.clone()).collect::<Vec<_>>();
        assert_eq!(names(&s), ["Home", "Work"]);
        assert_eq!(placed.spaces, 1);
        s.put_back(placed.removed);
        assert_eq!(names(&s), ["Personal"]);
        assert_eq!(s.spaces[0].tabs.len(), 1);
    }
}
