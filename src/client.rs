//! CEF client handlers. Each browser gets a client tagged with its [`Role`] so
//! events can be attributed to a tab (or to the UI) without lookups.

use crate::{
    controller::{self, Action, Cmd, DownloadInfo, PermissionCallback, PermissionRequest},
    keys,
    model::{DevToolsDock, TabId},
    scheme,
};
use cef::*;
use std::{cell::RefCell, os::raw::c_int, path::PathBuf};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Tab(TabId),
    Sidebar,
    Palette,
    /// A script-opened popup window (OAuth flows and the like).
    Popup,
    /// Developer tools docked in the window, inspecting a tab.
    DevTools(TabId),
    /// The sidebar shown over the page when the pointer reaches the left
    /// edge while the real sidebar is collapsed.
    Peek,
    /// The hidden page that encodes video recordings.
    Recorder,
    /// The splash shown in the page area when the space has no open tab.
    Start,
    /// Recording controls floating over the page while the sidebar is hidden.
    RecBar,
    /// The drag handle in the gap between the pages and docked DevTools.
    Splitter,
    /// The Network tool, docked next to the pages; it inspects the active tab.
    Network,
    /// Password suggestions under a login field, or the save prompt.
    Autofill,
    /// The card for dropping a dragged tab into split view.
    SplitDrop,
    /// The bar above a page in split view.
    SplitHead,
    /// The card on Chrome Web Store pages that adds extensions to Circle.
    ExtCard,
    /// The card over a page that asks for a permission.
    Ask,
    /// An extension's popup, opened from its button in the sidebar.
    ExtPopup,
    /// Covers a tab whose site is off limits right now.
    Guard(TabId),
    /// Says why a tab's page didn't open.
    Trouble(TabId),
    /// A Chrome window an extension opened (`chrome.windows.create`); its
    /// page moves to a Circle tab and the window closes.
    Stray,
}

/// Prefix of the console messages the docked DevTools' resize grip sends.
const DEVTOOLS_GRIP: &str = "__circle_devtools_grip__:";

/// Phases of dragging the docked DevTools' resize grip.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum GripDrag {
    Start,
    Move(i32, i32),
    End,
}

fn parse_grip(message: &str) -> Option<GripDrag> {
    let rest = message.strip_prefix(DEVTOOLS_GRIP)?;
    let mut parts = rest.split(':');
    match parts.next()? {
        "start" => Some(GripDrag::Start),
        "end" => Some(GripDrag::End),
        "move" => {
            let dx = parts.next()?.parse().ok()?;
            let dy = parts.next()?.parse().ok()?;
            Some(GripDrag::Move(dx, dy))
        }
        _ => None,
    }
}

/// The docked DevTools' toolbar buttons: dock to the other side, or close.
fn parse_devtools_button(message: &str) -> Option<Action> {
    match message.strip_prefix(DEVTOOLS_GRIP)? {
        "dock:right" => Some(Action::DockDevTools(DevToolsDock::Right)),
        "dock:bottom" => Some(Action::DockDevTools(DevToolsDock::Bottom)),
        "close" => Some(Action::DevTools),
        _ => None,
    }
}

/// A thin strip along the docked DevTools' inner edge; dragging it reports
/// the distance moved through the console (see `parse_grip`). Also adds
/// buttons to DevTools' toolbar to dock it to the other side or close it.
pub const DEVTOOLS_GRIP_JS: &str = r#"(side) => {
  const say = (text) => console.debug("__circle_devtools_grip__:" + text);
  let grip = window.__circleGrip;
  if (!grip) {
    grip = window.__circleGrip = document.createElement("div");
    let start = null;
    grip.addEventListener("pointerdown", (e) => {
      start = [e.screenX, e.screenY];
      grip.setPointerCapture(e.pointerId);
      e.preventDefault();
      say("start");
    });
    grip.addEventListener("pointermove", (e) => {
      if (start) say("move:" + Math.round(e.screenX - start[0]) + ":" + Math.round(e.screenY - start[1]));
    });
    const end = () => { if (start) say("end"); start = null; };
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
    document.documentElement.appendChild(grip);
  }
  const right = side === "right";
  grip.style.cssText = "position:fixed;z-index:2147483647;background:transparent;" +
    (right ? "left:0;top:0;bottom:0;width:6px;cursor:col-resize;" : "left:0;right:0;top:0;height:6px;cursor:row-resize;");

  // DevTools' toolbar renders after load, inside shadow roots.
  const toolbar = () => {
    const pane = document.querySelector(".main-tabbed-pane");
    return pane && pane.shadowRoot && pane.shadowRoot.querySelector(".tabbed-pane-right-toolbar");
  };
  const icon = (path) => '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + "</svg>";
  const button = (label, svg, message) => {
    const b = document.createElement("button");
    b.title = label;
    b.setAttribute("aria-label", label);
    b.innerHTML = svg;
    b.style.cssText = "width:26px;height:26px;margin:0 1px;padding:0;display:inline-grid;place-items:center;border:0;border-radius:4px;" +
      "background:transparent;color:var(--icon-default, var(--sys-color-on-surface-subtle, #888));cursor:pointer;";
    b.onmouseenter = () => (b.style.background = "var(--sys-color-state-hover-on-subtle, rgba(128,128,128,.18))");
    b.onmouseleave = () => (b.style.background = "transparent");
    b.onclick = () => say(message);
    return b;
  };
  const addButtons = (tries) => {
    const bar = toolbar();
    if (!bar) {
      if (tries > 0) setTimeout(() => addButtons(tries - 1), 250);
      return;
    }
    bar.querySelector(".circle-dock")?.remove();
    const box = document.createElement("span");
    box.className = "circle-dock";
    box.style.cssText = "display:inline-flex;align-items:center;";
    const frame = '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/>';
    box.append(
      right
        ? button("Dock to bottom", icon(frame + '<path d="M2.5 9.5h11"/>'), "dock:bottom")
        : button("Dock to right", icon(frame + '<path d="M9.5 3v10"/>'), "dock:right"),
      button("Close developer tools", icon('<path d="M4 4l8 8M12 4l-8 8"/>'), "close"),
    );
    bar.append(box);
  };
  addButtons(40);
}"#;

thread_local! {
    /// Every live browser, used to drive an orderly shutdown.
    static BROWSERS: RefCell<Vec<(Role, Browser)>> = const { RefCell::new(Vec::new()) };
}

pub fn live_browsers() -> Vec<(Role, Browser)> {
    BROWSERS.with(|b| b.borrow().clone())
}

pub fn new_client(role: Role) -> Client {
    CircleClient::new(role)
}

fn string(value: Option<&CefString>) -> String {
    value.map(CefString::to_string).unwrap_or_default()
}

wrap_client! {
    struct CircleClient {
        role: Role,
    }

    impl Client {
        fn display_handler(&self) -> Option<DisplayHandler> {
            Some(CircleDisplayHandler::new(self.role))
        }

        fn life_span_handler(&self) -> Option<LifeSpanHandler> {
            Some(CircleLifeSpanHandler::new(self.role))
        }

        fn load_handler(&self) -> Option<LoadHandler> {
            Some(CircleLoadHandler::new(self.role))
        }

        fn keyboard_handler(&self) -> Option<KeyboardHandler> {
            Some(CircleKeyboardHandler::new(self.role))
        }

        fn download_handler(&self) -> Option<DownloadHandler> {
            Some(CircleDownloadHandler::new(self.role))
        }

        fn jsdialog_handler(&self) -> Option<JsdialogHandler> {
            Some(CircleDialogHandler::new(self.role))
        }

        fn find_handler(&self) -> Option<FindHandler> {
            Some(CircleFindHandler::new(self.role))
        }

        fn request_handler(&self) -> Option<RequestHandler> {
            Some(CircleRequestHandler::new(self.role))
        }

        fn permission_handler(&self) -> Option<PermissionHandler> {
            Some(CirclePermissionHandler::new(self.role))
        }

        fn drag_handler(&self) -> Option<DragHandler> {
            Some(CircleDragHandler::new(self.role))
        }

        fn focus_handler(&self) -> Option<FocusHandler> {
            Some(CircleFocusHandler::new(self.role))
        }

        fn context_menu_handler(&self) -> Option<ContextMenuHandler> {
            Some(CircleContextMenuHandler::new(self.role))
        }
    }
}

wrap_focus_handler! {
    struct CircleFocusHandler {
        role: Role,
    }

    impl FocusHandler {
        fn on_got_focus(&self, _browser: Option<&mut Browser>) {
            controller::dispatch(Cmd::Focused(self.role));
        }
    }
}

wrap_display_handler! {
    struct CircleDisplayHandler {
        role: Role,
    }

    impl DisplayHandler {
        fn on_title_change(&self, _browser: Option<&mut Browser>, title: Option<&CefString>) {
            if let Role::Tab(id) = self.role {
                controller::dispatch(Cmd::Title(id, string(title)));
            }
        }

        fn on_address_change(
            &self,
            _browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            url: Option<&CefString>,
        ) {
            let is_main = frame.is_some_and(|f| f.is_main() != 0);
            if let (Role::Tab(id), true) = (self.role, is_main) {
                controller::dispatch(Cmd::Url(id, string(url)));
            }
        }

        fn on_favicon_urlchange(
            &self,
            _browser: Option<&mut Browser>,
            icon_urls: Option<&mut CefStringList>,
        ) {
            let Role::Tab(id) = self.role else {
                return;
            };
            if let Some(url) = controller::first_of(icon_urls) {
                controller::dispatch(Cmd::Favicon(id, url));
            }
        }

        fn on_console_message(
            &self,
            _browser: Option<&mut Browser>,
            level: LogSeverity,
            message: Option<&CefString>,
            source: Option<&CefString>,
            line: c_int,
        ) -> c_int {
            // Page warnings and errors go into a bug report being recorded.
            if matches!(self.role, Role::Tab(_))
                && crate::bugreport::is_recording()
                && (level == LogSeverity::WARNING || level == LogSeverity::ERROR)
            {
                let kind = if level == LogSeverity::ERROR { "console error" } else { "console warning" };
                let source = string(source);
                let place = if source.is_empty() { String::new() } else { format!("{source}:{line}") };
                controller::dispatch(Cmd::BugLog {
                    tab: match self.role { Role::Tab(id) => Some(id), _ => None },
                    kind,
                    text: string(message),
                    url: Some(place),
                });
            }
            let message = string(message);
            // Circle's bridge extension tells each page's Chrome tab id.
            if let Role::Tab(tab) = self.role
                && let Some(id) = message.strip_prefix(crate::extensions::TAB_PING)
            {
                if let Ok(id) = id.trim().parse() {
                    controller::dispatch(Cmd::ExtTabId(tab, id));
                }
                return 1;
            }
            // A page's password helper has news (fetched from its world).
            if let Role::Tab(tab) = self.role
                && message == crate::passwords::PING
            {
                controller::dispatch(Cmd::PasswordsPing(tab));
                return 1;
            }
            let Role::DevTools(tab) = self.role else {
                return 0;
            };
            if let Some(action) = parse_devtools_button(&message) {
                controller::dispatch(Cmd::Action(action));
                return 1;
            }
            match parse_grip(&message) {
                Some(drag) => {
                    controller::dispatch(Cmd::DevToolsGrip(tab, drag));
                    1
                }
                None => 0,
            }
        }

        fn on_auto_resize(&self, browser: Option<&mut Browser>, new_size: Option<&Size>) -> c_int {
            match (self.role, browser, new_size) {
                (Role::ExtPopup, Some(browser), Some(size)) => {
                    controller::dispatch(Cmd::ExtPopupSize(browser.identifier(), size.width, size.height));
                    1
                }
                _ => 0,
            }
        }

        fn on_fullscreen_mode_change(&self, _browser: Option<&mut Browser>, fullscreen: c_int) {
            if let Role::Tab(id) = self.role {
                controller::dispatch(Cmd::Fullscreen(id, fullscreen != 0));
            }
        }
    }
}

wrap_jsdialog_handler! {
    struct CircleDialogHandler {
        role: Role,
    }

    impl JsdialogHandler {
        /// A page wants to ask whether to leave it. Chromium shows the
        /// question, over the tab it is about.
        fn on_before_unload_dialog(
            &self,
            browser: Option<&mut Browser>,
            _message_text: Option<&CefString>,
            _is_reload: c_int,
            callback: Option<&mut JsdialogCallback>,
        ) -> c_int {
            // It is closing whatever the answer, so there's nothing to ask.
            if let (Some(browser), Some(callback)) = (browser, callback)
                && controller::is_page_closing(browser.identifier())
            {
                callback.cont(1, None);
                return 1;
            }
            if let Role::Tab(id) = self.role {
                controller::dispatch(Cmd::PageAsks(id));
            }
            0
        }
    }
}

wrap_life_span_handler! {
    struct CircleLifeSpanHandler {
        role: Role,
    }

    impl LifeSpanHandler {
        fn on_before_popup(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            _popup_id: c_int,
            target_url: Option<&CefString>,
            _target_frame_name: Option<&CefString>,
            target_disposition: WindowOpenDisposition,
            user_gesture: c_int,
            _popup_features: Option<&PopupFeatures>,
            _window_info: Option<&mut WindowInfo>,
            client: Option<&mut Option<Client>>,
            _settings: Option<&mut BrowserSettings>,
            _extra_info: Option<&mut Option<DictionaryValue>>,
            _no_javascript_access: Option<&mut c_int>,
        ) -> c_int {
            let url = string(target_url);
            // Pop-up blocking: pages open tabs and windows only when clicked.
            if user_gesture == 0 && matches!(self.role, Role::Tab(_) | Role::Popup) {
                return 1;
            }
            let opener = match self.role {
                Role::Tab(id) => Some(id),
                _ => None,
            };
            // Real popups (window.open with features, e.g. sign-in flows) keep
            // their opener and get their own small window.
            if matches!(self.role, Role::Tab(_) | Role::Popup)
                && target_disposition == WindowOpenDisposition::NEW_POPUP
            {
                if let Some(client) = client {
                    *client = Some(new_client(Role::Popup));
                }
                return 0;
            }
            let background = target_disposition == WindowOpenDisposition::NEW_BACKGROUND_TAB;
            controller::dispatch(Cmd::OpenUrl { url, background, opener });
            1
        }

        fn on_after_created(&self, browser: Option<&mut Browser>) {
            let Some(browser) = browser.cloned() else {
                return;
            };
            if matches!(
                self.role,
                Role::Sidebar
                    | Role::Palette
                    | Role::Peek
                    | Role::Recorder
                    | Role::Start
                    | Role::Guard(_)
                    | Role::Trouble(_)
                    | Role::RecBar
                    | Role::Splitter
                    | Role::Autofill
                    | Role::SplitDrop
                    | Role::SplitHead
                    | Role::ExtCard
                    | Role::Ask
                    | Role::Network
            ) {
                scheme::allow_browser(browser.identifier());
            }
            BROWSERS.with(|b| b.borrow_mut().push((self.role, browser.clone())));
            if matches!(self.role, Role::Tab(_) | Role::Palette | Role::ExtPopup) {
                controller::dispatch(Cmd::BrowserCreated(self.role, browser));
            }
        }

        /// Returning false here makes CEF close the browser's top-level
        /// window too. Circle's main window hosts many browsers, so closing a
        /// tab or a docked panel must not close it: Circle removes the view
        /// itself. Popups own their window, and during shutdown the main
        /// window is closing anyway.
        fn do_close(&self, browser: Option<&mut Browser>) -> c_int {
            let id = browser.map(|b| b.identifier());
            let quitting = id.is_some_and(controller::page_agreed);
            if let (Role::Tab(_) | Role::Guard(_) | Role::Trouble(_) | Role::ExtPopup, Some(id), false) =
                (self.role, id, quitting)
            {
                // Later, as releasing the view destroys the browser that is
                // calling this.
                crate::remote::run_on_ui(move || controller::dispatch(Cmd::PageUnloaded(id)));
            }
            match self.role {
                Role::Popup | Role::Stray => 0,
                _ => (!controller::is_window_closing()) as c_int,
            }
        }

        fn on_before_close(&self, browser: Option<&mut Browser>) {
            let Some(browser) = browser else {
                return;
            };
            let id = browser.identifier();
            scheme::forget_browser(id);
            crate::remote::forget_browser(id);
            if self.role == Role::ExtPopup {
                controller::dispatch(Cmd::ExtPopupClosed(id));
            }
            BROWSERS.with(|b| b.borrow_mut().retain(|(_, b)| b.identifier() != id));
            controller::page_agreed(id);
            controller::on_browser_closed();
        }
    }
}

wrap_request_handler! {
    struct CircleRequestHandler {
        role: Role,
    }

    impl RequestHandler {
        /// Circle's own views (sidebar, command bar, splash, …) only ever
        /// show Circle's pages: a link dropped on them, or anything else,
        /// can't navigate them to a website, which would then receive the
        /// state Circle pushes there and could pass for Circle's UI.
        fn on_before_browse(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            user_gesture: c_int,
            _is_redirect: c_int,
        ) -> c_int {
            let url = request.as_ref().map(|r| CefString::from(&r.url()).to_string()).unwrap_or_default();
            // Links for other apps never load, so the page stays as it is.
            if matches!(self.role, Role::Tab(_) | Role::Popup) && crate::external::scheme(&url).is_some() {
                let address = |frame: &Frame| origin_of(Some(&CefString::from(&frame.url())));
                let page = browser.and_then(|b| b.main_frame()).map(|f| address(&f)).unwrap_or_default();
                // A frame just made for the link has no address: it's the page's.
                let origin = frame
                    .map(|f| address(f))
                    .filter(|origin| controller::is_web_origin(origin))
                    .unwrap_or_else(|| page.clone());
                let clicked = user_gesture != 0;
                // Ads and other embedded sites can't ask by themselves.
                if clicked || origin == page {
                    controller::dispatch(Cmd::OpenExternal {
                        url,
                        tab: match self.role { Role::Tab(id) => Some(id), _ => None },
                        origin,
                        clicked,
                    });
                }
                return 1;
            }
            match self.role {
                // An extension's popup shows only extension pages.
                Role::ExtPopup => {
                    return (url != "about:blank" && !url.starts_with("chrome-extension://")) as c_int;
                }
                // Circle has no Chrome windows: open the page in a tab.
                Role::Stray => {
                    if !url.is_empty() && url != "about:blank" && !url.starts_with("chrome://newtab") {
                        controller::dispatch(Cmd::OpenUrl { url, background: false, opener: None });
                    }
                    if let Some(host) = browser.and_then(|b| b.host()) {
                        host.close_browser(1);
                    }
                    return 1;
                }
                _ => {}
            }
            let ui = matches!(
                self.role,
                Role::Sidebar
                    | Role::Palette
                    | Role::Peek
                    | Role::Recorder
                    | Role::Start
                    | Role::Guard(_)
                    | Role::Trouble(_)
                    | Role::RecBar
                    | Role::Splitter
                    | Role::Autofill
                    | Role::SplitDrop
                    | Role::SplitHead
                    | Role::ExtCard
                    | Role::Ask
                    | Role::Network
            );
            (ui && !url.starts_with("circle://ui/")) as c_int
        }

        fn on_render_process_terminated(
            &self,
            browser: Option<&mut Browser>,
            _status: TerminationStatus,
            error_code: c_int,
            error_string: Option<&CefString>,
        ) {
            let url = browser
                .and_then(|b| b.main_frame())
                .map(|f| CefString::from(&f.url()).to_string());
            if let Role::Tab(id) = self.role {
                let url = url.clone().unwrap_or_default();
                controller::dispatch(Cmd::PageFailed(id, "CRASHED".to_owned(), url));
            }
            if matches!(self.role, Role::Tab(_)) && crate::bugreport::is_recording() {
                controller::dispatch(Cmd::BugLog {
                    tab: match self.role { Role::Tab(id) => Some(id), _ => None },
                    kind: "page crashed",
                    text: format!("{} (code {error_code})", string(error_string)),
                    url,
                });
            }
        }
    }
}

wrap_load_handler! {
    struct CircleLoadHandler {
        role: Role,
    }

    impl LoadHandler {
        /// For pages that arrived; error pages don't get here.
        fn on_load_start(
            &self,
            _browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            _transition: TransitionType,
        ) {
            if let (Role::Tab(tab), true) = (self.role, frame.is_some_and(|f| f.is_main() != 0)) {
                controller::dispatch(Cmd::PageArrived(tab));
            }
        }

        fn on_load_end(&self, _browser: Option<&mut Browser>, frame: Option<&mut Frame>, _status: c_int) {
            let is_main = frame.is_some_and(|f| f.is_main() != 0);
            match (self.role, is_main) {
                (Role::DevTools(tab), true) => controller::dispatch(Cmd::DevToolsLoaded(tab)),
                (Role::Tab(tab), true) => controller::dispatch(Cmd::PageLoaded(tab)),
                _ => {}
            }
        }

        fn on_load_error(
            &self,
            _browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            _error_code: Errorcode,
            error_text: Option<&CefString>,
            failed_url: Option<&CefString>,
        ) {
            let text = string(error_text);
            let main = frame.is_some_and(|f| f.is_main() != 0);
            if let (Role::Tab(id), true) = (self.role, main) {
                controller::dispatch(Cmd::PageFailed(id, text.clone(), string(failed_url)));
            }
            // ERR_ABORTED is a navigation replaced by another, not a failure.
            if matches!(self.role, Role::Tab(_)) && crate::bugreport::is_recording() && text != "ERR_ABORTED" {
                controller::dispatch(Cmd::BugLog {
                    tab: match self.role { Role::Tab(id) => Some(id), _ => None },
                    kind: if main { "load failed" } else { "frame load failed" },
                    text,
                    url: Some(string(failed_url)),
                });
            }
        }

        fn on_loading_state_change(
            &self,
            _browser: Option<&mut Browser>,
            is_loading: c_int,
            can_go_back: c_int,
            can_go_forward: c_int,
        ) {
            if let Role::Tab(id) = self.role {
                controller::dispatch(Cmd::Loading {
                    id,
                    loading: is_loading != 0,
                    back: can_go_back != 0,
                    forward: can_go_forward != 0,
                });
            }
        }
    }
}

wrap_keyboard_handler! {
    struct CircleKeyboardHandler {
        role: Role,
    }

    impl KeyboardHandler {
        // The native event's type differs per platform, hence three versions.
        #[cfg(target_os = "macos")]
        fn on_pre_key_event(
            &self,
            _browser: Option<&mut Browser>,
            event: Option<&KeyEvent>,
            os_event: *mut u8,
            _is_keyboard_shortcut: Option<&mut c_int>,
        ) -> c_int {
            match shortcut_action(self.role, event) {
                Some(action) => {
                    crate::mac::note_handled_key_event(os_event, action);
                    controller::dispatch(Cmd::Action(action));
                    1
                }
                None => 0,
            }
        }

        #[cfg(target_os = "linux")]
        fn on_pre_key_event(
            &self,
            _browser: Option<&mut Browser>,
            event: Option<&KeyEvent>,
            _os_event: Option<&mut cef::sys::XEvent>,
            _is_keyboard_shortcut: Option<&mut c_int>,
        ) -> c_int {
            run_shortcut(self.role, event)
        }

        #[cfg(target_os = "windows")]
        fn on_pre_key_event(
            &self,
            _browser: Option<&mut Browser>,
            event: Option<&KeyEvent>,
            _os_event: Option<&mut cef::sys::MSG>,
            _is_keyboard_shortcut: Option<&mut c_int>,
        ) -> c_int {
            run_shortcut(self.role, event)
        }
    }
}

/// The Circle action a key press triggers in a browser with `role`.
fn shortcut_action(role: Role, event: Option<&KeyEvent>) -> Option<Action> {
    match role {
        Role::Popup | Role::Stray => None,
        // Escape closes an extension's popup (like clicking elsewhere).
        Role::ExtPopup => event
            .filter(|e| e.windows_key_code == 27 && e.type_ == KeyEventType::RAWKEYDOWN)
            .map(|_| Action::CloseExtensionPopup)
            .or_else(|| event.and_then(keys::action_for)),
        // DevTools has its own shortcuts; only keep the one that closes it.
        Role::DevTools(_) => event
            .and_then(keys::action_for)
            .filter(|a| *a == Action::DevTools),
        _ => event.and_then(keys::action_for),
    }
}

/// Runs the shortcut for a key press, if any; 1 when handled.
#[cfg(not(target_os = "macos"))]
fn run_shortcut(role: Role, event: Option<&KeyEvent>) -> c_int {
    match shortcut_action(role, event) {
        Some(action) => {
            controller::dispatch(Cmd::Action(action));
            1
        }
        None => 0,
    }
}

/// File types that run code when opened.
fn is_dangerous_download(name: &str) -> bool {
    const DANGEROUS: &[&str] = &[
        "app",
        "command",
        "tool",
        "terminal",
        "pkg",
        "mpkg",
        "dmg",
        "workflow",
        "scpt",
        "scptd",
        "applescript",
        "jar",
        "sh",
        "bash",
        "zsh",
        "csh",
        "ksh",
        "py",
        "pl",
        "rb",
        "php",
        "desktop",
        "appimage",
        "run",
        "deb",
        "rpm",
        "exe",
        "msi",
        "msix",
        "appx",
        "bat",
        "cmd",
        "com",
        "scr",
        "pif",
        "ps1",
        "psm1",
        "vbs",
        "vbe",
        "js",
        "jse",
        "wsf",
        "wsh",
        "hta",
        "lnk",
        "reg",
        "cpl",
        "inf",
        "url",
        "webloc",
        "dll",
        "msc",
        "jnlp",
    ];
    std::path::Path::new(name)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .is_some_and(|e| DANGEROUS.contains(&e.as_str()))
}

/// Downloads each browser started recently, to throttle floods.
static RECENT_DOWNLOADS: std::sync::Mutex<Vec<(i32, std::time::Instant)>> =
    std::sync::Mutex::new(Vec::new());

fn allow_download(browser: i32) -> bool {
    const WINDOW: std::time::Duration = std::time::Duration::from_secs(10);
    const MAX: usize = 5;
    let now = std::time::Instant::now();
    let mut recent = RECENT_DOWNLOADS.lock().unwrap();
    recent.retain(|(_, at)| now.duration_since(*at) < WINDOW);
    if recent.iter().filter(|(b, _)| *b == browser).count() >= MAX {
        return false;
    }
    recent.push((browser, now));
    true
}

/// Marks a finished download as coming from the internet (macOS
/// quarantine, Windows Mark of the Web), unless Chromium already did, so
/// the system checks it before it first runs.
fn mark_downloaded(path: &std::path::Path, url: &str) {
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::ffi::OsStrExt;
        let Ok(file) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
            return;
        };
        let name = c"com.apple.quarantine";
        // SAFETY: both strings are NUL-terminated and outlive the calls.
        let present =
            unsafe { libc::getxattr(file.as_ptr(), name.as_ptr(), std::ptr::null_mut(), 0, 0, 0) }
                >= 0;
        if !present {
            let seconds = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_secs());
            let value = format!("0081;{seconds:08x};Circle;");
            unsafe {
                libc::setxattr(
                    file.as_ptr(),
                    name.as_ptr(),
                    value.as_ptr().cast(),
                    value.len(),
                    0,
                    0,
                );
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        let mut stream = path.as_os_str().to_owned();
        stream.push(":Zone.Identifier");
        let stream = std::path::PathBuf::from(stream);
        if !stream.exists() {
            let host = url::Url::parse(url)
                .map(|u| u.origin().ascii_serialization())
                .unwrap_or_default();
            let _ = std::fs::write(
                stream,
                format!("[ZoneTransfer]\r\nZoneId=3\r\nHostUrl={host}\r\n"),
            );
        }
    }
    let _ = (path, url);
}

fn unique_download_path(dir: PathBuf, name: &str) -> PathBuf {
    let name = if name.trim().is_empty() {
        "download"
    } else {
        name
    };
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let path = std::path::Path::new(name);
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    let ext = path.extension().and_then(|s| s.to_str());
    (1..)
        .map(|n| match ext {
            Some(ext) => dir.join(format!("{stem} ({n}).{ext}")),
            None => dir.join(format!("{stem} ({n})")),
        })
        .find(|p| !p.exists())
        .unwrap()
}

wrap_download_handler! {
    struct CircleDownloadHandler {
        role: Role,
    }

    impl DownloadHandler {
        /// The C++ default allows downloads; the Rust default would block them.
        /// A page may start a few downloads at a time, not a flood.
        fn can_download(
            &self,
            browser: Option<&mut Browser>,
            _url: Option<&CefString>,
            _request_method: Option<&CefString>,
        ) -> c_int {
            let Some(browser) = browser else {
                return 1;
            };
            allow_download(browser.identifier()) as c_int
        }

        fn on_before_download(
            &self,
            _browser: Option<&mut Browser>,
            _download_item: Option<&mut DownloadItem>,
            suggested_name: Option<&CefString>,
            callback: Option<&mut BeforeDownloadCallback>,
        ) -> c_int {
            let Some(callback) = callback else {
                return 0;
            };
            let dir = crate::downloads_dir();
            let name = string(suggested_name);
            let path = unique_download_path(dir, &name);
            // Files that run when opened are saved only once the person
            // confirms them in the save dialog.
            let confirm = is_dangerous_download(&name);
            callback.cont(Some(&CefString::from(path.to_string_lossy().as_ref())), confirm as c_int);
            1
        }

        fn on_download_updated(
            &self,
            _browser: Option<&mut Browser>,
            item: Option<&mut DownloadItem>,
            _callback: Option<&mut DownloadItemCallback>,
        ) {
            let Some(item) = item else {
                return;
            };
            let path = CefString::from(&item.full_path()).to_string();
            let canceled = item.is_canceled() != 0;
            let interrupted = item.is_interrupted() != 0;
            let url = CefString::from(&item.original_url()).to_string();
            // Without a path yet it isn't one to show, unless it never got one.
            if path.is_empty() && !interrupted {
                return;
            }
            let name = std::path::Path::new(&path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| {
                    let page = url::Url::parse(&url).ok();
                    let last = page.as_ref().and_then(|u| u.path_segments()?.next_back());
                    last.filter(|n| !n.is_empty()).unwrap_or("File").to_owned()
                });
            if item.is_complete() != 0 {
                mark_downloaded(
                    std::path::Path::new(&path),
                    &CefString::from(&item.url()).to_string(),
                );
            }
            controller::dispatch(Cmd::Download(DownloadInfo {
                id: item.id(),
                at: 0,
                name,
                path,
                percent: item.percent_complete(),
                complete: item.is_complete() != 0,
                failed: canceled || interrupted,
                canceled,
                url,
                tab: match self.role {
                    Role::Tab(id) => Some(id),
                    _ => None,
                },
                retry: false,
                private: false,
            }));
        }
    }
}

wrap_find_handler! {
    struct CircleFindHandler {
        role: Role,
    }

    impl FindHandler {
        fn on_find_result(
            &self,
            _browser: Option<&mut Browser>,
            _identifier: c_int,
            count: c_int,
            _selection_rect: Option<&Rect>,
            active_match_ordinal: c_int,
            final_update: c_int,
        ) {
            controller::dispatch(Cmd::FindResult { count, active: active_match_ordinal, done: final_update != 0 });
        }
    }
}

wrap_download_image_callback! {
    struct CopyImageCallback {}

    impl DownloadImageCallback {
        fn on_download_image_finished(
            &self,
            _image_url: Option<&CefString>,
            _http_status_code: c_int,
            image: Option<&mut Image>,
        ) {
            controller::dispatch(Cmd::ImageToCopy(image.and_then(|image| copied_image(image))));
        }
    }
}

/// An image to put on the clipboard. macOS takes a PNG as it is, which keeps
/// its colors exact; elsewhere it's the pixels (RGBA).
pub struct CopiedImage {
    pub width: usize,
    pub height: usize,
    pub bytes: Vec<u8>,
}

fn copied_image(image: &Image) -> Option<CopiedImage> {
    let (mut width, mut height) = (0, 0);
    #[cfg(target_os = "macos")]
    let data = image.as_png(1.0, 1, Some(&mut width), Some(&mut height))?;
    #[cfg(not(target_os = "macos"))]
    let data = image.as_bitmap(
        1.0,
        sys::cef_color_type_t::CEF_COLOR_TYPE_RGBA_8888.into(),
        sys::cef_alpha_type_t::CEF_ALPHA_TYPE_POSTMULTIPLIED.into(),
        Some(&mut width),
        Some(&mut height),
    )?;
    let (width, height) = (usize::try_from(width).ok()?, usize::try_from(height).ok()?);
    let mut bytes = vec![0; data.size()];
    data.data(Some(&mut bytes), 0);
    (!bytes.is_empty()).then_some(CopiedImage {
        width,
        height,
        bytes,
    })
}

/// Gets an image of a page, usually from the cache, as Chromium decodes it;
/// `Cmd::ImageToCopy` follows.
pub fn fetch_image_to_copy(host: &BrowserHost, url: &str) {
    host.download_image(
        Some(&CefString::from(url)),
        0,
        0,
        0,
        Some(&mut CopyImageCallback::new()),
    );
}

fn origin_of(url: Option<&CefString>) -> String {
    let url = string(url);
    url::Url::parse(&url)
        .map(|u| u.origin().ascii_serialization())
        .unwrap_or(url)
}

wrap_permission_handler! {
    struct CirclePermissionHandler {
        role: Role,
    }

    impl PermissionHandler {
        fn on_request_media_access_permission(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            requesting_origin: Option<&CefString>,
            requested_permissions: u32,
            callback: Option<&mut MediaAccessCallback>,
        ) -> c_int {
            let (Role::Tab(tab), Some(callback)) = (self.role, callback) else {
                return 0;
            };
            controller::dispatch(Cmd::Permission(PermissionRequest {
                tab,
                cef_prompt_id: None,
                origin: origin_of(requesting_origin),
                mask: requested_permissions,
                media: true,
                callback: PermissionCallback::Media(callback.clone()),
            }));
            1
        }

        fn on_show_permission_prompt(
            &self,
            _browser: Option<&mut Browser>,
            prompt_id: u64,
            requesting_origin: Option<&CefString>,
            requested_permissions: u32,
            callback: Option<&mut PermissionPromptCallback>,
        ) -> c_int {
            let (Role::Tab(tab), Some(callback)) = (self.role, callback) else {
                return 0;
            };
            controller::dispatch(Cmd::Permission(PermissionRequest {
                tab,
                cef_prompt_id: Some(prompt_id),
                origin: origin_of(requesting_origin),
                mask: requested_permissions,
                media: false,
                callback: PermissionCallback::Prompt(callback.clone()),
            }));
            1
        }

        fn on_dismiss_permission_prompt(
            &self,
            _browser: Option<&mut Browser>,
            prompt_id: u64,
            _result: PermissionRequestResult,
        ) {
            controller::dispatch(Cmd::PermissionDismissed(prompt_id));
        }
    }
}

wrap_drag_handler! {
    struct CircleDragHandler {
        role: Role,
    }

    impl DragHandler {
        fn on_draggable_regions_changed(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            regions: Option<&[DraggableRegion]>,
        ) {
            if self.role == Role::Sidebar {
                controller::dispatch(Cmd::DragRegions(regions.unwrap_or_default().to_vec()));
            }
        }
    }
}

/// Our own context menu command ids start here (CEF's MENU_ID_USER_FIRST).
const MENU_INSPECT: c_int = 26500;
const MENU_COPY_IMAGE: c_int = 26501;
const MENU_COPY_IMAGE_URL: c_int = 26502;
const MENU_GIVE_TASK: c_int = 26503;

/// CEF adds this (its MENU_ID_CUSTOM_FIRST) to the ids of a page's own menu
/// items, but not to those in submenus.
const MENU_CUSTOM_FIRST: c_int = 220;
/// DevTools' menu items get ids from here on, up to CEF's MENU_ID_USER_LAST.
const MENU_DEVTOOLS_FIRST: c_int = 27000;
const MENU_DEVTOOLS_LAST: c_int = 28500;

/// The id DevTools gave a menu item, or `None` for one of Chromium's own
/// items (Copy and Paste in a text field, say).
fn devtools_item(command_id: c_int, in_submenu: bool) -> Option<c_int> {
    let item = if in_submenu {
        command_id
    } else {
        command_id - MENU_CUSTOM_FIRST
    };
    (0..=MENU_DEVTOOLS_LAST - MENU_DEVTOOLS_FIRST)
        .contains(&item)
        .then_some(item)
}

/// Gives DevTools' menu items ids that reach `on_context_menu_command`. CEF
/// runs only 220 to 250 itself, so everything in a submenu ("Copy › Copy
/// outerHTML") and the end of a long menu did nothing.
fn renumber_devtools_menu(model: &MenuModel, in_submenu: bool) {
    for index in 0..model.count() {
        if let Some(submenu) = model.sub_menu_at(index) {
            renumber_devtools_menu(&submenu, true);
        } else if model.type_at(index) != MenuItemType::SEPARATOR
            && let Some(item) = devtools_item(model.command_id_at(index), in_submenu)
        {
            model.set_command_id_at(index, MENU_DEVTOOLS_FIRST + item);
        }
    }
}

/// Whether `browser` shows the DevTools front-end, docked or in a window.
fn is_devtools(browser: Option<&mut Browser>) -> bool {
    browser.and_then(|b| b.main_frame()).is_some_and(|frame| {
        CefString::from(&frame.url())
            .to_string()
            .starts_with("devtools://devtools/")
    })
}

wrap_context_menu_handler! {
    struct CircleContextMenuHandler {
        role: Role,
    }

    impl ContextMenuHandler {
        fn on_before_context_menu(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            params: Option<&mut ContextMenuParams>,
            model: Option<&mut MenuModel>,
        ) {
            if is_devtools(browser) {
                if let Some(model) = model {
                    renumber_devtools_menu(model, false);
                }
                return;
            }
            let (Role::Tab(tab), Some(model)) = (self.role, model) else {
                return;
            };
            if let Some(params) = params
                && *params.media_type().as_ref() == sys::cef_context_menu_media_type_t::CM_MEDIATYPE_IMAGE
                && !string(Some(&CefString::from(&params.source_url()))).is_empty()
            {
                let more = model.count() > 0;
                // A broken image still has an address.
                let mut items = vec![(MENU_COPY_IMAGE_URL, "Copy Image URL")];
                if params.has_image_contents() != 0 {
                    items.insert(0, (MENU_COPY_IMAGE, "Copy Image"));
                }
                for (index, (id, label)) in items.iter().enumerate() {
                    model.insert_item_at(index, *id, Some(&CefString::from(*label)));
                }
                if more {
                    model.insert_separator_at(items.len());
                }
            }
            if model.count() > 0 {
                model.add_separator();
            }
            if !controller::tab_is_private(tab) {
                model.add_item(MENU_GIVE_TASK, Some(&CefString::from("Give an Agent a Task…")));
            }
            model.add_item(MENU_INSPECT, Some(&CefString::from("Inspect Element")));
        }

        fn on_context_menu_command(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            params: Option<&mut ContextMenuParams>,
            command_id: c_int,
            _event_flags: EventFlags,
        ) -> c_int {
            if (MENU_DEVTOOLS_FIRST..=MENU_DEVTOOLS_LAST).contains(&command_id) && is_devtools(browser) {
                // The call Chromium itself makes when an item is chosen.
                let item = command_id - MENU_DEVTOOLS_FIRST;
                let code = format!("DevToolsAPI.contextMenuItemSelected({item})");
                if let Some(frame) = frame {
                    frame.execute_java_script(Some(&CefString::from(code.as_str())), None, 0);
                }
                return 1;
            }
            let (Role::Tab(tab), Some(params)) = (self.role, params) else {
                return 0;
            };
            let image = || string(Some(&CefString::from(&params.source_url())));
            let cmd = match command_id {
                MENU_GIVE_TASK => Cmd::Action(controller::Action::GiveTask),
                MENU_INSPECT => Cmd::Inspect(tab, Point { x: params.xcoord(), y: params.ycoord() }),
                MENU_COPY_IMAGE => Cmd::CopyImage(tab, image()),
                MENU_COPY_IMAGE_URL => Cmd::CopyImageUrl(image()),
                _ => return 0,
            };
            controller::dispatch(cmd);
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn devtools_menu_ids() {
        // "Copy outerHTML" in the Copy submenu, then top-level items, one of
        // them past the 250 CEF stops at.
        assert_eq!(devtools_item(4, true), Some(4));
        assert_eq!(devtools_item(221, false), Some(1));
        assert_eq!(devtools_item(265, false), Some(45));
        // Chromium's own Copy (113), and a separator.
        assert_eq!(devtools_item(113, false), None);
        assert_eq!(devtools_item(-1, true), None);
    }

    #[test]
    fn dangerous_downloads_need_confirming() {
        for name in [
            "Setup.exe",
            "install.COMMAND",
            "x.pkg",
            "run.sh",
            "a.tar.gz.app",
        ] {
            assert!(is_dangerous_download(name), "{name}");
        }
        for name in [
            "report.pdf",
            "photo.jpg",
            "notes.txt",
            "archive.zip",
            "noext",
        ] {
            assert!(!is_dangerous_download(name), "{name}");
        }
    }

    #[test]
    fn download_floods_are_throttled() {
        let browser = -77;
        let allowed = (0..8).filter(|_| allow_download(browser)).count();
        assert_eq!(allowed, 5);
        assert!(allow_download(-78), "other pages aren't affected");
    }

    #[test]
    fn parses_grip_messages() {
        assert_eq!(
            parse_grip("__circle_devtools_grip__:start"),
            Some(GripDrag::Start)
        );
        assert_eq!(
            parse_grip("__circle_devtools_grip__:move:-12:30"),
            Some(GripDrag::Move(-12, 30))
        );
        assert_eq!(
            parse_grip("__circle_devtools_grip__:end"),
            Some(GripDrag::End)
        );
        assert_eq!(parse_grip("hello"), None);
        assert_eq!(
            parse_devtools_button("__circle_devtools_grip__:dock:bottom"),
            Some(Action::DockDevTools(DevToolsDock::Bottom))
        );
        assert_eq!(
            parse_devtools_button("__circle_devtools_grip__:close"),
            Some(Action::DevTools)
        );
        assert_eq!(
            parse_devtools_button("__circle_devtools_grip__:start"),
            None
        );
        assert_eq!(parse_grip("__circle_devtools_grip__:move:x:1"), None);
    }
}
