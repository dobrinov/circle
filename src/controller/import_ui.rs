//! Bringing things from other browsers (see `import.rs`), from Settings and
//! the welcome.

use super::*;
use crate::import::{self, Brought, Wanted};

/// How the last import goes or went, for the pages that show it.
#[derive(Default)]
pub(super) struct Import {
    busy: bool,
    result: Option<Result<Value, String>>,
    /// The file it came from: Safari's also holds passwords.
    file: Option<PathBuf>,
    delete_error: Option<String>,
    /// What to take from the file being chosen.
    wanted: Wanted,
}

wrap_run_file_dialog_callback! {
    struct BookmarksChosen;

    impl RunFileDialogCallback {
        fn on_file_dialog_dismissed(&self, file_paths: Option<&mut CefStringList>) {
            if let Some(path) = chosen_file(file_paths) {
                dispatch(Cmd::BookmarksFileChosen(path));
            }
        }
    }
}

impl Controller {
    pub(super) fn import_json(&self) -> Value {
        let import = &self.import;
        json!({
            "busy": import.busy,
            "done": import.result.as_ref().and_then(|r| r.as_ref().ok()),
            "error": import.result.as_ref().and_then(|r| r.as_ref().err()),
            "file": import.file.as_ref()
                .and_then(|f| f.file_name())
                .map(|n| n.to_string_lossy()),
            "secrets": import.file.as_ref()
                .is_some_and(|f| f.extension().is_some_and(|e| e.eq_ignore_ascii_case("zip"))),
            "delete_error": import.delete_error,
        })
    }

    pub(super) fn start_import(&mut self, source: String, wanted: Wanted) {
        if self.import.busy {
            return;
        }
        self.run_import(None, move || import::read(&source, wanted));
    }

    /// Asks for a file another browser exported.
    pub(super) fn choose_bookmarks_file(&mut self, wanted: Wanted) {
        let Some(host) = self.dialog_host().filter(|_| !self.import.busy) else {
            return;
        };
        self.import.wanted = wanted;
        let mut filters = CefStringList::new();
        filters.append(".zip");
        filters.append(".html");
        filters.append(".htm");
        let mut callback = BookmarksChosen::new();
        host.run_file_dialog(
            FileDialogMode::OPEN,
            Some(&CefString::from("Choose the file you exported")),
            None,
            Some(&mut filters),
            Some(&mut callback),
        );
    }

    pub(super) fn import_bookmarks_file(&mut self, file: PathBuf) {
        let wanted = self.import.wanted;
        let path = file.clone();
        self.run_import(Some(file), move || import::read_file(&path, wanted));
    }

    fn run_import(
        &mut self,
        file: Option<PathBuf>,
        read: impl FnOnce() -> Result<Brought, String> + Send + 'static,
    ) {
        self.import = Import {
            busy: true,
            file,
            ..Default::default()
        };
        self.ui_dirty = true;
        self.push_settings();
        // Years of history take a moment to read.
        std::thread::spawn(move || {
            let brought = read();
            crate::remote::run_on_ui(move || dispatch(Cmd::Imported(brought)));
        });
    }

    pub(super) fn imported(&mut self, brought: Result<Brought, String>) {
        self.import.busy = false;
        self.import.result = Some(brought.map(|brought| {
            // Never into fap mode, which would forget them.
            let active = self.session.active_space;
            let space = if self.session.spaces[active].private {
                let open = self.session.spaces.iter().position(|s| !s.private);
                open.unwrap_or_else(|| self.session.add_space("Personal"))
            } else {
                active
            };
            let from = brought.from;
            let placed = self.session.bring(space, &from, brought.places);
            let history = brought.visits.len();
            let rest = placed.rest.iter().map(|page| crate::history::Visit {
                url: page.url.clone(),
                title: page.title.clone(),
                at: if page.added > 0 { page.added } else { now() },
            });
            crate::history::merge(brought.visits, rest.collect());
            let something = placed.favorites + placed.pinned + placed.tabs > 0;
            let done = json!({
                "from": from,
                "favorites": placed.favorites,
                "pinned": placed.pinned,
                "folders": placed.folders,
                "spaces": placed.spaces,
                "tabs": placed.tabs,
                "rest": placed.rest.len(),
                "history": history,
            });
            if something {
                self.offer_undo(format!("Brought in from {from}"), placed.removed);
            }
            done
        }));
        self.changed();
        self.ui_dirty = true;
        self.push_settings();
    }

    /// What the last import brought is out again.
    pub(super) fn import_undone(&mut self) {
        if !self.import.busy {
            self.import.result = None;
        }
    }

    /// Ends an import, deleting its file if asked.
    pub(super) fn finish_import(&mut self, delete: bool) {
        if delete
            && let Some(file) = &self.import.file
            && let Err(error) = std::fs::remove_file(file)
            && error.kind() != std::io::ErrorKind::NotFound
        {
            self.import.delete_error = Some(error.to_string());
        } else {
            self.import = Import::default();
        }
        self.ui_dirty = true;
        self.push_settings();
    }

    // ----- the welcome -----------------------------------------------------------

    pub(super) fn welcome_json(&self) -> Value {
        json!(self.session.welcome.map(|step| json!({
            "step": step,
            "import": self.import_json(),
            "default_browser": self.default_browser,
        })))
    }

    /// Goes to a step of the welcome, or ends it (`None`).
    pub(super) fn welcome_step(&mut self, step: Option<u8>, tried: bool) {
        let was = self.session.welcome;
        if was.is_none() {
            return;
        }
        self.session.welcome = step.map(|s| s.min(4));
        if step.is_none() {
            self.session.tips = Some(tried as u8);
            if !self.import.busy {
                self.import = Import::default();
            }
        }
        if step == Some(4) {
            self.check_default_browser(1);
        }
        self.changed();
    }

    /// Ticks off one of the sidebar's first tips.
    pub(super) fn tip_done(&mut self, tip: u8) {
        if let Some(done) = &mut self.session.tips {
            *done |= 1 << tip;
        }
    }

    /// Looks up to `times` times, a second apart, until links open in Circle.
    pub(super) fn check_default_browser(&self, times: u32) {
        std::thread::spawn(move || {
            for i in 0..times {
                if i > 0 {
                    std::thread::sleep(std::time::Duration::from_secs(1));
                }
                let is = crate::default_browser::is_default();
                crate::remote::run_on_ui(move || dispatch(Cmd::DefaultBrowser(is)));
                if is != Some(false) {
                    break;
                }
            }
        });
    }

    pub(super) fn become_default_browser(&mut self) {
        crate::default_browser::request();
        // The person answers in a window of the system's.
        self.check_default_browser(60);
    }
}
