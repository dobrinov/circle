//! The CEF application object, shared by the browser and all sub-processes.

use crate::{controller, scheme};
use cef::*;
use std::{os::raw::c_int, path::PathBuf};

/// Command-line arguments that look like something to open.
pub fn urls_from_args(args: impl IntoIterator<Item = String>) -> Vec<String> {
    args.into_iter()
        .filter(|arg| !arg.starts_with('-'))
        .filter_map(|arg| {
            let path = std::path::Path::new(&arg);
            if arg.contains("://") || arg.starts_with("about:") {
                Some(arg)
            } else if path.exists() {
                std::fs::canonicalize(path)
                    .ok()
                    .and_then(|p| url::Url::from_file_path(p).ok())
                    .map(|u| u.to_string())
            } else {
                None
            }
        })
        .collect()
}

/// Adds to a comma-separated list of features; a switch given twice would only
/// count once.
fn add_feature(list: &str, feature: &str) -> String {
    if list.is_empty() {
        feature.into()
    } else {
        format!("{list},{feature}")
    }
}

wrap_app! {
    pub struct CircleApp {
        profile_dir: PathBuf,
        initial_urls: Vec<String>,
    }

    impl App {
        fn on_before_command_line_processing(
            &self,
            process_type: Option<&CefString>,
            command_line: Option<&mut CommandLine>,
        ) {
            let is_browser = process_type.is_none_or(|t| t.to_string().is_empty());
            let mut command_line = command_line;
            if let (true, Some(command_line)) = (is_browser, command_line.as_deref_mut()) {
                for (name, value) in crate::engine::switches() {
                    let name = CefString::from(name.as_str());
                    match value {
                        Some(value) => command_line
                            .append_switch_with_value(Some(&name), Some(&CefString::from(value.as_str()))),
                        None => command_line.append_switch(Some(&name)),
                    }
                }
                // Chromium takes the engine pipe for a robot at the wheel and
                // has every page told so (`navigator.webdriver`), which gets
                // people stuck on "are you human?" checks. Tabs that an AI
                // agent drives still say so: see `mark_automated`.
                command_line.append_switch_with_value(
                    Some(&CefString::from("disable-blink-features")),
                    Some(&CefString::from("AutomationControlled")),
                );
                // On macOS Chromium runs with a copy of the whole app beside
                // it, in case the app is replaced meanwhile, and removes it
                // only on a normal exit: after a crash or a `kill` hundreds of
                // megabytes stay behind. Circle's updates wait until it quits,
                // so it doesn't need one. See `mac::remove_app_copies`.
                if cfg!(target_os = "macos") {
                    let name = CefString::from("disable-features");
                    let others = CefString::from(&command_line.switch_value(Some(&name))).to_string();
                    let all = add_feature(&others, "MacAppCodeSignClone");
                    command_line.append_switch_with_value(Some(&name), Some(&CefString::from(all.as_str())));
                }
            }
            // Every debug rebuild changes the ad-hoc code signature, which would
            // make macOS ask for keychain access on each run. Release builds
            // keep using the real keychain to encrypt cookies.
            if let (true, true, Some(command_line)) =
                (cfg!(all(debug_assertions, target_os = "macos")), is_browser, command_line)
            {
                command_line.append_switch(Some(&CefString::from("use-mock-keychain")));
            }
        }

        fn on_register_custom_schemes(&self, registrar: Option<&mut SchemeRegistrar>) {
            if let Some(registrar) = registrar {
                scheme::register_custom_scheme(registrar);
            }
        }

        fn render_process_handler(&self) -> Option<RenderProcessHandler> {
            Some(CircleRenderProcessHandler::new())
        }

        fn browser_process_handler(&self) -> Option<BrowserProcessHandler> {
            Some(CircleBrowserProcessHandler::new(
                self.profile_dir.clone(),
                self.initial_urls.clone(),
            ))
        }
    }
}

wrap_render_process_handler! {
    struct CircleRenderProcessHandler;

    impl RenderProcessHandler {
        /// Extensions' own pages get the same `chrome.tabs` as their
        /// background scripts.
        fn on_context_created(
            &self,
            _browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            context: Option<&mut V8Context>,
        ) {
            let (Some(frame), Some(context)) = (frame, context) else {
                return;
            };
            let url = CefString::from(&frame.url()).to_string();
            if let Some(shim) = crate::engine::extension_shim(&url) {
                let code = CefString::from(shim.as_str());
                // CEF wants somewhere to put both, or runs nothing.
                let (mut value, mut exception) = (None, None);
                context.eval(
                    Some(&code),
                    Some(&CefString::from("circle://ui/ext-shim.js")),
                    1,
                    Some(&mut value),
                    Some(&mut exception),
                );
            }
        }
    }
}

wrap_browser_process_handler! {
    struct CircleBrowserProcessHandler {
        profile_dir: PathBuf,
        initial_urls: Vec<String>,
    }

    impl BrowserProcessHandler {
        fn on_context_initialized(&self) {
            scheme::register_handler_factory();
            controller::start(&self.profile_dir, self.initial_urls.clone());
        }

        /// Chrome-style windows only come from Chromium itself, e.g. an
        /// extension calling `chrome.windows.create`: their pages move to
        /// Circle tabs.
        fn default_client(&self) -> Option<Client> {
            Some(crate::client::new_client(crate::client::Role::Stray))
        }

        /// A second launch (e.g. clicking a link with Circle as the default
        /// browser) is forwarded here instead of starting a new instance.
        fn on_already_running_app_relaunch(
            &self,
            command_line: Option<&mut CommandLine>,
            _current_directory: Option<&CefString>,
        ) -> c_int {
            let mut args = CefStringList::new();
            if let Some(command_line) = command_line {
                command_line.arguments(Some(&mut args));
            }
            controller::dispatch(controller::Cmd::OpenUrls(urls_from_args(args)));
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn features_add_up() {
        assert_eq!(add_feature("", "B"), "B");
        assert_eq!(add_feature("A", "B"), "A,B");
    }
}
