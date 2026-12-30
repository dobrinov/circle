//! The card that asks for a permission, over the corner of the page that wants
//! it (`ui/ask.html`).

use super::*;

const ASK_URL: &str = "circle://ui/ask.html";

impl Controller {
    /// The question to show: the first one of a page that is on screen. The
    /// others wait until their tab is; the sidebar marks it.
    fn asked_now(&self) -> Option<&Prompt> {
        let shown = self.shown_tabs();
        self.prompts
            .iter()
            .find(|p| shown.contains(&p.request.tab) && !self.guards.contains_key(&p.request.tab))
    }

    pub(super) fn push_ask(&mut self) {
        let asked = self.asked_now().map(|p| {
            json!({
                "id": p.id,
                "origin": p.request.origin,
                "kinds": p.request.describe(),
                "app": p.request.app(),
                "remember": p.request.can_remember()
                    && !self.session.is_private_tab(p.request.tab),
                "hue": self.session.space().hue,
            })
        });
        if asked.is_some() && self.ask.is_none() {
            let Some(window) = &self.window else {
                return;
            };
            let view = views::create_browser_view(Role::Ask, ASK_URL, self.background());
            // It never takes the keyboard: typing on the page mustn't answer.
            let overlay =
                window.add_overlay_view(Some(&mut View::from(&view)), DockingMode::CUSTOM, 0);
            if let Some(overlay) = &overlay {
                overlay.set_visible(0);
            }
            self.ask = Some((view, overlay));
        }
        if let (Some((view, _)), true) = (&self.ask, self.ask_ready) {
            let state = asked.unwrap_or(Value::Null);
            run_js(view, &format!("window.circle&&circle.render({state})"));
        }
    }

    pub(super) fn place_ask(&self) {
        let Some((_, Some(overlay))) = &self.ask else {
            return;
        };
        let covered = self
            .palette_mode
            .is_some_and(|mode| mode != PaletteMode::Find);
        let page = self
            .asked_now()
            .filter(|_| self.ask_ready && !covered)
            .and_then(|p| self.live.get(&p.request.tab));
        let Some(page) = page else {
            overlay.set_visible(0);
            return;
        };
        let (width, height) = self.ask_size;
        let (area, pages, page) = (
            self.content.bounds(),
            self.pages.bounds(),
            page.view.bounds(),
        );
        overlay.set_bounds(Some(&Rect {
            x: area.x + pages.x + page.x + GAP,
            y: area.y + pages.y + page.y + GAP,
            width,
            height,
        }));
        overlay.set_visible(1);
        #[cfg(target_os = "macos")]
        if let Some((view, _)) = &self.ask
            && let Some(browser) = view.browser()
        {
            crate::mac::round_browser_window(&browser, 12.0, crate::mac::ALL_CORNERS);
        }
    }

    /// Remembers an answer. Chromium keeps its own record of what isn't
    /// about media or apps, and doesn't ask again while it has one.
    pub(super) fn note_answer(&mut self, request: &PermissionRequest, allow: bool, once: bool) {
        if self.session.is_private_tab(request.tab) || !request.can_remember() {
            return;
        }
        let key = request.grant_key();
        let chromium = matches!(request.callback, PermissionCallback::Prompt(_));
        if allow && once {
            if chromium {
                self.session.visits.push(crate::model::Visit {
                    tab: request.tab,
                    origin: request.origin.clone(),
                    mask: request.mask,
                });
            }
        } else if allow {
            *self.session.grants.entry(key).or_default() |= request.mask;
        } else if chromium {
            *self.session.blocked.entry(key).or_default() |= request.mask;
        }
        self.changed();
    }

    /// Settings: the site has to ask again.
    pub(super) fn forget_answer(&mut self, key: &str) {
        self.session.grants.remove(key);
        self.session.blocked.remove(key);
        if let Some(origin) = key.strip_prefix("prompt:") {
            reset_permissions(origin, u32::MAX);
        }
    }

    /// Takes back what was allowed for one visit, where that has ended: the
    /// tab is closed or on another site.
    pub(super) fn end_visits(&mut self) {
        let session = &mut self.session;
        let over: Vec<_> = std::mem::take(&mut session.visits)
            .into_iter()
            .filter_map(|visit| {
                let here = self.live.contains_key(&visit.tab)
                    && session
                        .tab(visit.tab)
                        .is_some_and(|t| web_origin(&t.url) == visit.origin);
                if here {
                    session.visits.push(visit);
                    return None;
                }
                Some(visit)
            })
            .collect();
        for visit in over {
            let kept = self
                .session
                .grants
                .get(&format!("prompt:{}", visit.origin))
                .copied()
                .unwrap_or(0);
            reset_permissions(&visit.origin, visit.mask & !kept);
            self.changed();
        }
    }
}

/// Makes Chromium forget its answer for the permissions in `mask`.
fn reset_permissions(origin: &str, mask: u32) {
    use sys::cef_content_setting_types_t::*;
    use sys::cef_permission_request_types_t::*;
    let Some(context) = request_context_get_global_context() else {
        return;
    };
    let site = CefString::from(origin);
    for (bit, kind) in [
        (
            CEF_PERMISSION_TYPE_CAMERA_STREAM as u32,
            CEF_CONTENT_SETTING_TYPE_MEDIASTREAM_CAMERA,
        ),
        (
            CEF_PERMISSION_TYPE_MIC_STREAM as u32,
            CEF_CONTENT_SETTING_TYPE_MEDIASTREAM_MIC,
        ),
        (LOCATION, CEF_CONTENT_SETTING_TYPE_GEOLOCATION),
        (
            CEF_PERMISSION_TYPE_NOTIFICATIONS as u32,
            CEF_CONTENT_SETTING_TYPE_NOTIFICATIONS,
        ),
        (
            CEF_PERMISSION_TYPE_CLIPBOARD as u32,
            CEF_CONTENT_SETTING_TYPE_CLIPBOARD_READ_WRITE,
        ),
        (
            CEF_PERMISSION_TYPE_MIDI_SYSEX as u32,
            CEF_CONTENT_SETTING_TYPE_MIDI_SYSEX,
        ),
        (
            CEF_PERMISSION_TYPE_MULTIPLE_DOWNLOADS as u32,
            CEF_CONTENT_SETTING_TYPE_AUTOMATIC_DOWNLOADS,
        ),
        (
            CEF_PERMISSION_TYPE_STORAGE_ACCESS as u32,
            CEF_CONTENT_SETTING_TYPE_STORAGE_ACCESS,
        ),
        (
            CEF_PERMISSION_TYPE_WINDOW_MANAGEMENT as u32,
            CEF_CONTENT_SETTING_TYPE_WINDOW_MANAGEMENT,
        ),
    ] {
        if mask & bit != 0 {
            context.set_content_setting(
                Some(&site),
                Some(&site),
                kind.into(),
                sys::cef_content_setting_values_t::CEF_CONTENT_SETTING_VALUE_DEFAULT.into(),
            );
        }
    }
}
