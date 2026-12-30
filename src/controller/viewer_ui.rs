//! JSON and Markdown files: Chromium shows them as plain text, over which
//! `ui/viewer.js` puts a tree and table, or the formatted page.

use cef::{ImplBrowserView, ImplView};
use serde_json::Value;

use super::{Action, Cmd, Controller, PaletteMode, dispatch, in_world};
use crate::model::TabId;

const WORLD: &str = "circle-viewer";
const MARKED_JS: &str = include_str!("../../ui/vendor/marked.js");
const VIEWER_JS: &str = include_str!("../../ui/viewer.js");
/// What kind of file a page is, if one of these. Only a file has nothing but
/// Chromium's `<pre>` in it. Servers often call both kinds plain text.
const KIND_JS: &str = r#"(() => {
  const type = document.contentType, path = location.pathname.toLowerCase();
  if (type === "text/html" || document.body?.firstElementChild?.localName !== "pre") return "";
  if (/^(application|text)\/(json|([\w.-]+\+)json)$/.test(type)) return "json";
  if (/^text\/(x-)?markdown$/.test(type)) return "md";
  if (type !== "text/plain") return "";
  return /\.(json|geojson|webmanifest)$/.test(path) ? "json" : /\.(md|markdown|mdown|mkd)$/.test(path) ? "md" : "";
})()"#;

/// The script that puts the viewer over a file.
fn viewer_js(kind: &str, hue: u16) -> String {
    let parser = if kind == "md" { MARKED_JS } else { "" };
    // The comment on top isn't part of the function.
    let viewer = VIEWER_JS.find("\n(kind").map_or("", |i| &VIEWER_JS[i..]);
    format!("{parser}\n;({viewer})('{kind}', {hue})")
}

impl Controller {
    /// Shows a tab's page nicely if it's a file of a known kind.
    pub(super) fn view_file(&mut self, tab: TabId) {
        let Some(live) = self.live.get_mut(&tab) else {
            return;
        };
        live.viewer = false;
        let web = self.session.tab(tab).is_some_and(|t| {
            ["http://", "https://", "file://"]
                .iter()
                .any(|scheme| t.url.starts_with(scheme))
        });
        let browser = self.live.get(&tab).and_then(|l| l.view.browser());
        let (Some(browser), true) = (browser, web && self.session.file_viewers) else {
            return;
        };
        let hue = self.session.space().hue;
        let again = browser.clone();
        in_world(&browser, WORLD, KIND_JS.to_owned(), move |kind| {
            let kind = match &kind {
                Some((Value::String(kind), _)) if kind == "json" => "json",
                Some((Value::String(kind), _)) if kind == "md" => "md",
                _ => return,
            };
            in_world(&again, WORLD, viewer_js(kind, hue), move |shown| {
                if matches!(shown, Some((Value::Bool(true), _))) {
                    dispatch(Cmd::FileShown(tab, true));
                }
            });
        });
    }

    pub(super) fn file_shown(&mut self, tab: TabId, shown: bool) {
        if let Some(live) = self.live.get_mut(&tab) {
            live.viewer = shown;
        }
    }

    /// Find in Page goes to the viewer's own search, which also finds what
    /// isn't in view. Says whether there is one.
    pub(super) fn find_in_file(&mut self) -> bool {
        let Some(tab) = self.session.active_tab() else {
            return false;
        };
        let Some(live) = self.live.get(&tab).filter(|l| l.viewer) else {
            return false;
        };
        let Some(browser) = live.view.browser() else {
            return false;
        };
        live.view.request_focus();
        let find = "window.__circleViewer ? __circleViewer.find() : false".to_owned();
        in_world(&browser, WORLD, find, move |found| {
            if !matches!(found, Some((Value::Bool(true), _))) {
                // The page was replaced since.
                dispatch(Cmd::FileShown(tab, false));
                dispatch(Cmd::Action(Action::OpenPalette(PaletteMode::Find)));
            }
        });
        true
    }
}
