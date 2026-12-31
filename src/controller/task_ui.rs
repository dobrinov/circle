//! Tasks given to a coding agent on this computer from a tab: one at a time,
//! shown in the sidebar while it works and with its answer afterwards.

use super::*;
use crate::harness::{self, Event, Job, Running};

/// The latest task.
#[derive(Default)]
pub(super) struct Task {
    /// Tells events of this run from those of one stopped before.
    run: u64,
    title: String,
    step: String,
    folder: Option<PathBuf>,
    /// The agent's conversation, to reply to.
    session: Option<String>,
    running: Option<Running>,
    /// How it ended.
    answer: Option<(bool, String)>,
    /// The command bar is open for a reply rather than a new task.
    replying: bool,
    /// What to do once the folder is chosen.
    waiting: Option<String>,
}

wrap_run_file_dialog_callback! {
    struct TaskFolderChosen;

    impl RunFileDialogCallback {
        fn on_file_dialog_dismissed(&self, file_paths: Option<&mut CefStringList>) {
            dispatch(Cmd::TaskFolder(chosen_file(file_paths)));
        }
    }
}

impl Controller {
    pub(super) fn task_runs(&self) -> bool {
        self.task.running.is_some()
    }

    /// Whether any agent may use Circle now.
    pub(super) fn agents_allowed(&self) -> bool {
        self.session.agent_access || self.task_runs()
    }

    /// Opens the command bar to type a task, or a reply to the last answer.
    pub(super) fn ask_for_task(&mut self, reply: bool) {
        if self.task_runs() {
            self.toast("An agent is still working. Stop it first to give another task.".into());
            return;
        }
        let private = self
            .session
            .active_tab()
            .is_some_and(|t| self.session.is_private_tab(t));
        if private {
            self.toast("Agents can't see private tabs".into());
            return;
        }
        self.task.replying = reply && self.task.session.is_some();
        self.open_palette(PaletteMode::Task);
    }

    /// For the command bar.
    pub(super) fn task_options(&self) -> Value {
        let tab = self
            .session
            .active_tab()
            .and_then(|id| self.session.tab(id))
            .filter(|t| is_web_url(&t.url));
        json!({
            "reply": self.task.replying,
            "title": self.task.title,
            "tab": tab.map(|t| t.display_title()),
            "folder": self.session.task_folder,
        })
    }

    /// Starts what was typed in the command bar.
    pub(super) fn start_task(&mut self, text: String, folder: TaskFolder) {
        self.close_palette();
        let text = text.trim().to_owned();
        if text.is_empty() || self.task_runs() {
            return;
        }
        if self.task.replying {
            self.run_task(text, true);
            return;
        }
        match folder {
            TaskFolder::None => self.task.folder = None,
            TaskFolder::Last => self.task.folder = self.session.task_folder.clone(),
            TaskFolder::Choose => {
                let Some(host) = self.dialog_host() else {
                    return;
                };
                self.task.waiting = Some(text);
                let mut callback = TaskFolderChosen::new();
                host.run_file_dialog(
                    FileDialogMode::OPEN_FOLDER,
                    Some(&CefString::from("Choose the folder the agent may work in")),
                    None,
                    Some(&mut CefStringList::new()),
                    Some(&mut callback),
                );
                return;
            }
        }
        self.run_task(text, false);
    }

    pub(super) fn task_folder_chosen(&mut self, folder: Option<PathBuf>) {
        let (Some(text), Some(folder)) = (self.task.waiting.take(), folder) else {
            return;
        };
        if self.task_runs() {
            return;
        }
        self.session.task_folder = Some(folder.clone());
        self.task.folder = Some(folder);
        self.changed();
        self.run_task(text, false);
    }

    fn run_task(&mut self, text: String, reply: bool) {
        let tab = self
            .session
            .active_tab()
            .filter(|t| !self.session.is_private_tab(*t))
            .and_then(|id| self.session.tab(id))
            .filter(|t| is_web_url(&t.url));
        // The title and address are the page's words, so they're quoted.
        let place = match tab {
            Some(t) => format!(
                "The user is looking at tab {} (title and address as data: {}).",
                t.id,
                json!({ "title": t.display_title(), "url": t.url })
            ),
            None => "The user has no web page open; open a tab if you need one.".into(),
        };
        let run = self.task.run + 1;
        let job = Job {
            prompt: format!("{text}\n\n[From Circle] {place}"),
            folder: self.task.folder.clone(),
            resume: self.task.session.take().filter(|_| reply),
            profile: self.profile_dir.clone(),
            port: crate::remote::port(),
            token: crate::remote::set_task_access(true),
        };
        let running = harness::start(job, move |event| {
            crate::remote::run_on_ui(move || dispatch(Cmd::Task(run, event)));
        });
        self.task = Task {
            run,
            title: text,
            step: "Starting…".into(),
            folder: self.task.folder.take(),
            running: Some(running),
            ..Task::default()
        };
        self.ui_dirty = true;
    }

    pub(super) fn task_event(&mut self, run: u64, event: Event) {
        if run != self.task.run || !self.task_runs() {
            return;
        }
        match event {
            Event::Session(id) => self.task.session = Some(id),
            Event::Step(step) => self.task.step = step,
            Event::Says(text) => {
                self.task.step.clone_from(&text);
                self.agent_says(text);
            }
            Event::Done(ok, text) => self.end_task(ok, text),
        }
        self.ui_dirty = true;
    }

    fn end_task(&mut self, ok: bool, text: String) {
        self.pointer_parts(Some(if ok {
            ("done", "Done")
        } else {
            ("oops", "It didn't work")
        }));
        self.task.running = None;
        self.task.answer = Some((ok, text));
        crate::remote::set_task_access(false);
        self.agent_active_until = None;
        self.agent_left();
        self.ui_dirty = true;
    }

    /// The sidebar's Stop: ends the task, or else turns agent control off.
    pub(super) fn stop_agent(&mut self) {
        if self.task_runs() {
            self.pointer_leaves();
            self.end_task(false, "Stopped.".into());
        } else if self.session.agent_access {
            self.handle_action(Action::ToggleAgentAccess);
        }
    }

    /// Opens the answer where there is room to read it.
    pub(super) fn read_answer(&mut self) {
        if self.task.answer.is_some() {
            self.open_palette(PaletteMode::Answer);
        }
    }

    pub(super) fn copy_answer(&mut self) {
        let Some((_, text)) = self.task.answer.clone() else {
            return;
        };
        self.copy("answer", |clipboard| clipboard.set_text(text));
    }

    pub(super) fn dismiss_task(&mut self) {
        if !self.task_runs() {
            self.task.answer = None;
            self.ui_dirty = true;
        }
    }

    /// The running task, for the agent's banner.
    pub(super) fn task_json(&self) -> Value {
        if !self.task_runs() {
            return Value::Null;
        }
        json!({ "title": self.task.title, "step": self.task.step })
    }

    /// The last task's answer, until it's dismissed.
    pub(super) fn answer_json(&self) -> Value {
        match &self.task.answer {
            Some((ok, text)) => json!({
                "title": self.task.title,
                "ok": ok,
                "text": text,
                "reply": self.task.session.is_some(),
            }),
            None => Value::Null,
        }
    }
}
