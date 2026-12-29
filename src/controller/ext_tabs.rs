//! `chrome.tabs` for extensions: what their background scripts and pages ask
//! for, by way of `ui/ext-shim.js` and Circle's bridge extension.
//!
//! Extensions see the open tabs of all spaces as one window, and nothing of
//! fap mode. Tabs go by their DevTools target here; the bridge turns those
//! into Chrome's tab ids.

use super::*;
use crate::{engine, extensions::Manifest, remote};
use std::collections::HashSet;

#[derive(Default)]
pub(super) struct ExtTabs {
    targets: HashMap<TabId, String>,
    /// Tabs whose target Circle has asked for.
    asked: HashSet<TabId>,
    /// Calls waiting for targets.
    waiting: Vec<Value>,
    /// Calls to open a tab, to answer once the tab has a target.
    opening: HashMap<TabId, Value>,
    /// The extensions listening to each tab event.
    listeners: HashMap<String, HashSet<String>>,
    /// The tabs as extensions last heard of them.
    told: Vec<(TabId, Value)>,
}

impl Controller {
    /// Tabs extensions may know about: those with a page, outside fap mode.
    fn extension_tabs(&self) -> Vec<TabId> {
        let all = self.session.favorites.iter().chain(
            self.session
                .spaces
                .iter()
                .filter(|s| !s.private)
                .flat_map(|s| s.pinned.iter().chain(&s.tabs)),
        );
        all.map(|t| t.id)
            .filter(|id| self.live.contains_key(id))
            .collect()
    }

    /// Asks for the targets Circle doesn't know yet. Returns whether it has
    /// them all.
    fn ask_for_targets(&mut self) -> bool {
        let mut ready = true;
        for id in self.extension_tabs() {
            if self.ext_tabs.targets.contains_key(&id) {
                continue;
            }
            // One without a browser yet is asked when it gets one.
            if let Some(browser) = self.live.get(&id).and_then(|l| l.view.browser()) {
                ready = false;
                self.ask_for_target(id, &browser);
            }
        }
        ready
    }

    fn ask_for_target(&mut self, id: TabId, browser: &Browser) {
        if self.ext_tabs.asked.insert(id) {
            remote::command(browser, "Target.getTargetInfo", json!({}), move |result| {
                let target = result
                    .ok()
                    .and_then(|r| r["targetInfo"]["targetId"].as_str().map(str::to_owned));
                dispatch(Cmd::ExtTarget(id, target));
            });
        }
    }

    pub(super) fn extension_tab_created(&mut self, id: TabId, browser: &Browser) {
        let wanted = self.ext_tabs.opening.contains_key(&id) || self.extensions_listen();
        if wanted && !self.session.is_private_tab(id) && !self.ext_tabs.targets.contains_key(&id) {
            self.ask_for_target(id, browser);
        }
    }

    pub(super) fn extension_target(&mut self, id: TabId, target: Option<String>) {
        // The tab may have closed in the meantime.
        if self.ext_tabs.asked.remove(&id)
            && let Some(target) = target
        {
            self.ext_tabs.targets.insert(id, target);
        }
        if let Some(call) = self.ext_tabs.opening.remove(&id) {
            self.answer_with_tab(&call, id);
        }
        self.retry_extension_calls();
    }

    pub(super) fn extension_tab_gone(&mut self, id: TabId) {
        // Its target stays until extensions have been told.
        if !self.ext_tabs.told.iter().any(|(tab, _)| *tab == id) {
            self.ext_tabs.targets.remove(&id);
        }
        self.ext_tabs.asked.remove(&id);
        if let Some(call) = self.ext_tabs.opening.remove(&id) {
            answer(&call, Err("The tab was closed.".into()));
        }
        self.retry_extension_calls();
    }

    fn retry_extension_calls(&mut self) {
        if self.ext_tabs.asked.is_empty() {
            for call in std::mem::take(&mut self.ext_tabs.waiting) {
                self.extension_call(call);
            }
        }
    }

    pub(super) fn extension_call(&mut self, call: Value) {
        let args = &call["args"];
        let ext = call["ext"].as_str().unwrap_or("").to_owned();
        let name = call["call"].as_str().unwrap_or("");
        if !self.ext.get(&ext).is_some_and(|e| e.enabled) {
            return answer(&call, Err("No current window".into()));
        }
        match name {
            "window" => {
                let bounds = self.window.as_ref().map(|w| w.bounds()).unwrap_or_default();
                let window = json!({
                    "id": WINDOW_ID,
                    "focused": self.window.as_ref().is_some_and(|w| w.is_active() != 0),
                    "incognito": false,
                    "alwaysOnTop": false,
                    "type": "normal",
                    "state": "normal",
                    "left": bounds.x,
                    "top": bounds.y,
                    "width": bounds.width,
                    "height": bounds.height,
                });
                return answer(&call, Ok(window));
            }
            "listen" => {
                if !self.extensions_listen() {
                    self.ask_for_targets();
                    self.ext_tabs.told = self.tabs_to_tell();
                }
                let event = args["event"].as_str().unwrap_or("").to_owned();
                self.ext_tabs
                    .listeners
                    .entry(event)
                    .or_default()
                    .insert(ext);
                return answer(&call, Ok(Value::Null));
            }
            "create" => return self.open_for_extension(call),
            _ => {}
        }
        if !self.ask_for_targets() {
            self.ext_tabs.waiting.push(call);
            return;
        }
        if name == "query" {
            let manifest = self.manifest_of(&ext);
            let tabs: Vec<Value> = self
                .extension_tabs()
                .into_iter()
                .filter_map(|id| Some(shown_to(&manifest, self.extension_tab_json(id)?)))
                .collect();
            return answer(&call, Ok(json!(tabs)));
        }
        let Some(id) = self.tab_with_target(&args["target"]) else {
            return answer(&call, Err(format!("No tab with id: {}.", args["id"])));
        };
        match name {
            "update" => {
                if let Some(url) = args["url"].as_str() {
                    if let Err(err) = may_open(url) {
                        return answer(&call, Err(err));
                    }
                    self.navigate(id, url);
                }
                if args["active"] == true && self.session.active_tab() != Some(id) {
                    self.activate(id);
                }
                self.answer_with_tab(&call, id);
            }
            "remove" => {
                self.ask_to_close(id);
                answer(&call, Ok(Value::Null));
            }
            _ => answer(&call, Err("Circle doesn't support this.".into())),
        }
    }

    fn open_for_extension(&mut self, call: Value) {
        let args = &call["args"];
        let url = args["url"].as_str().unwrap_or("about:blank").to_owned();
        if let Err(err) = may_open(&url) {
            return answer(&call, Err(err));
        }
        let foreground = args["active"] != false;
        let opener = self.tab_with_target(&args["opener"]);
        let id = if opener.is_none() && self.session.space().private {
            let space = self
                .session
                .space_index(self.last_normal_space)
                .unwrap_or(0);
            self.open_tab_in(space, &url, foreground, None)
        } else {
            self.open_tab(&url, foreground, opener)
        };
        self.ext_tabs.opening.insert(id, call);
        if let Some(browser) = self.live.get(&id).and_then(|l| l.view.browser()) {
            self.ask_for_target(id, &browser);
        }
    }

    fn answer_with_tab(&self, call: &Value, id: TabId) {
        let manifest = self.manifest_of(call["ext"].as_str().unwrap_or(""));
        let tab = self.extension_tab_json(id);
        answer(
            call,
            tab.map(|tab| shown_to(&manifest, tab))
                .ok_or_else(|| "The tab was closed.".into()),
        );
    }

    fn tab_with_target(&self, target: &Value) -> Option<TabId> {
        let target = target.as_str()?;
        self.ext_tabs
            .targets
            .iter()
            .find(|(id, t)| *t == target && self.live.contains_key(id))
            .map(|(id, _)| *id)
    }

    fn manifest_of(&self, ext: &str) -> Manifest {
        self.ext
            .get(ext)
            .and_then(|e| Manifest::read(&e.path).ok())
            .unwrap_or_default()
    }

    /// Chrome's `tabs.Tab`, with a target for an id.
    fn extension_tab_json(&self, id: TabId) -> Option<Value> {
        let target = self.ext_tabs.targets.get(&id)?;
        let tab = self.session.tab(id)?;
        let live = self.live.get(&id)?;
        let index = self.extension_tabs().iter().position(|t| *t == id)?;
        let active = self.session.active_tab() == Some(id);
        let pinned = !matches!(self.session.locate(id), Some(Location::Today(..)));
        let bounds = live.view.bounds();
        let mut json = json!({
            "target": target,
            "url": tab.url,
            "title": tab.title,
            "favIconUrl": tab.favicon,
            "active": active,
            "highlighted": active,
            "selected": active,
            "pinned": pinned,
            "index": index,
            "status": if live.loading { "loading" } else { "complete" },
            "windowId": WINDOW_ID,
            "incognito": false,
            "audible": false,
            "mutedInfo": { "muted": false },
            "autoDiscardable": true,
            "discarded": false,
            "frozen": false,
            "groupId": -1,
            "lastAccessed": tab.last_active * 1000,
            "width": bounds.width,
            "height": bounds.height,
        });
        if tab.favicon.is_none()
            && let Some(json) = json.as_object_mut()
        {
            json.remove("favIconUrl");
        }
        Some(json)
    }

    // ----- events -----------------------------------------------------------

    fn extensions_listen(&self) -> bool {
        !self.ext_tabs.listeners.is_empty()
    }

    fn tabs_to_tell(&self) -> Vec<(TabId, Value)> {
        self.extension_tabs()
            .into_iter()
            .filter_map(|id| Some((id, self.extension_tab_json(id)?)))
            .collect()
    }

    /// Tells the extensions that listen what has changed since last time.
    pub(super) fn tell_extensions(&mut self) {
        if !self.extensions_listen() || is_window_closing() {
            return;
        }
        let tabs = self.tabs_to_tell();
        let before = std::mem::take(&mut self.ext_tabs.told);
        for (id, tab) in &before {
            if !self.live.contains_key(id) {
                self.tell("onRemoved", tab, None);
                self.ext_tabs.targets.remove(id);
            }
        }
        for (id, tab) in &tabs {
            let old = before.iter().find(|(old, _)| old == id).map(|(_, t)| t);
            if old.is_none() {
                self.tell("onCreated", tab, None);
            }
            if tab["active"] == true && old.is_none_or(|old| old["active"] != true) {
                self.tell("onActivated", tab, None);
            }
            let Some(old) = old else { continue };
            let changed: serde_json::Map<String, Value> =
                ["status", "url", "title", "favIconUrl", "pinned"]
                    .into_iter()
                    .filter(|key| old[key] != tab[key])
                    .map(|key| (key.to_owned(), tab[key].clone()))
                    .collect();
            if !changed.is_empty() {
                self.tell("onUpdated", tab, Some(Value::Object(changed)));
            }
        }
        self.ext_tabs.told = tabs;
    }

    fn tell(&self, event: &str, tab: &Value, change: Option<Value>) {
        let Some(listeners) = self.ext_tabs.listeners.get(event) else {
            return;
        };
        let items: Vec<Value> = listeners
            .iter()
            .filter(|ext| self.ext.get(ext).is_some_and(|e| e.enabled))
            .filter_map(|ext| {
                let manifest = self.manifest_of(ext);
                let mut change = change.clone();
                if let Some(Value::Object(change)) = &mut change {
                    if !manifest.sees(tab["url"].as_str().unwrap_or("")) {
                        change.retain(|key, _| !PRIVATE.contains(&key.as_str()));
                    }
                    if change.is_empty() {
                        return None;
                    }
                }
                Some(json!({ "ext": ext, "tab": shown_to(&manifest, tab.clone()), "change": change }))
            })
            .collect();
        if !items.is_empty() {
            engine::tell_bridge(format!("circleEvent({}, {})", json!(event), json!(items)));
        }
    }
}

const WINDOW_ID: i32 = 1;
/// What only extensions with access to a tab's site get to know.
const PRIVATE: [&str; 3] = ["url", "title", "favIconUrl"];

fn answer(call: &Value, result: Result<Value, String>) {
    let reply = match result {
        Ok(result) => json!({ "result": result }),
        Err(error) => json!({ "error": error }),
    };
    engine::tell_bridge(format!("circleReply({}, {reply})", call["n"]));
}

/// The tab without what the extension has no permission to know.
fn shown_to(manifest: &Manifest, mut tab: Value) -> Value {
    if !manifest.sees(tab["url"].as_str().unwrap_or(""))
        && let Some(tab) = tab.as_object_mut()
    {
        for key in PRIVATE {
            tab.remove(key);
        }
    }
    tab
}

/// Whether an extension may open an address: not Circle's own pages, nor
/// code to run in whatever page is open.
fn may_open(url: &str) -> Result<(), String> {
    let allowed = url::Url::parse(url).is_ok_and(|u| {
        matches!(
            u.scheme(),
            "http" | "https" | "chrome-extension" | "about" | "data" | "blob" | "file"
        )
    });
    if allowed {
        Ok(())
    } else {
        Err(format!("Circle doesn't let extensions open {url}"))
    }
}
