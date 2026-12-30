//! The bars above the two pages of a split view (`ui/splithead.html`): each
//! page's title, and buttons to swap the sides, see one page only or close a
//! side.

use super::*;

const HEAD_URLS: [&str; 2] = [
    "circle://ui/splithead.html?0",
    "circle://ui/splithead.html?1",
];
/// How tall a bar is; the page starts right below it.
pub(super) const HEAD: c_int = 36;

#[derive(Default)]
pub(super) struct SplitHead {
    view: Option<BrowserView>,
    overlay: Option<OverlayController>,
    ready: bool,
}

impl Controller {
    /// The room the bars take above each page: none without a split view, or
    /// while a page fills the screen.
    pub(super) fn head_height(&self) -> c_int {
        if self.split.is_some() && !self.fullscreen {
            HEAD
        } else {
            0
        }
    }

    pub(super) fn make_split_heads(&mut self) {
        if self.split.is_none() || self.split_heads[0].view.is_some() {
            return;
        }
        let Some(window) = &self.window else {
            return;
        };
        let color = self.background();
        for (head, url) in self.split_heads.iter_mut().zip(HEAD_URLS) {
            let view = views::create_browser_view(Role::SplitHead, url, color);
            // A click on it leaves the keyboard with the page.
            let overlay =
                window.add_overlay_view(Some(&mut View::from(&view)), DockingMode::CUSTOM, 0);
            if let Some(overlay) = &overlay {
                overlay.set_visible(0);
            }
            head.view = Some(view);
            head.overlay = overlay;
        }
    }

    pub(super) fn split_head_ready(&mut self, index: usize) {
        if let Some(head) = self.split_heads.get_mut(index) {
            head.ready = true;
        }
        self.push_split_heads();
        self.place_split_heads();
    }

    /// The pages with a bar, from the left (or top).
    fn headed_tabs(&self) -> Vec<TabId> {
        if self.head_height() == 0 {
            return Vec::new();
        }
        self.shown_tabs()
    }

    pub(super) fn push_split_heads(&self) {
        let active = self.session.active_tab();
        for (head, id) in self.split_heads.iter().zip(self.headed_tabs()) {
            let (Some(view), true, Some(tab)) = (&head.view, head.ready, self.session.tab(id))
            else {
                continue;
            };
            let state = json!({
                "tab": self.tab_json(tab),
                "active": active == Some(id),
                "alone": self.folded().is_some(),
                "stacked": self.split_stacked,
                "hue": self.session.space().hue,
                "private": self.session.space().private,
            });
            run_js(view, &format!("window.circle&&circle.render({state})"));
        }
    }

    pub(super) fn place_split_heads(&self) {
        let covered = self
            .palette_mode
            .is_some_and(|mode| mode != PaletteMode::Find);
        let tabs = if covered {
            Vec::new()
        } else {
            self.headed_tabs()
        };
        let (content, pages) = (self.content.bounds(), self.pages.bounds());
        let mut raised = false;
        for (index, head) in self.split_heads.iter().enumerate() {
            let Some(overlay) = &head.overlay else {
                continue;
            };
            let page = tabs
                .get(index)
                .filter(|_| head.ready)
                .and_then(|id| self.pane(*id))
                .map(|view| view.bounds())
                .filter(|page| page.width > 0 && page.height > 0);
            let Some(page) = page else {
                overlay.set_visible(0);
                continue;
            };
            overlay.set_bounds(Some(&Rect {
                x: content.x + pages.x + page.x,
                y: content.y + pages.y + page.y - HEAD,
                width: page.width,
                height: HEAD,
            }));
            raised |= overlay.is_visible() == 0;
            show_overlay(overlay);
            #[cfg(target_os = "macos")]
            if let Some(browser) = head.view.as_ref().and_then(|view| view.browser()) {
                crate::mac::round_browser_window_top(&browser, PAGE_RADIUS);
            }
        }
        // Showing a bar raises it, but the open sidebar goes above it.
        if raised
            && self.peek_open
            && let Some(peek) = &self.peek_overlay
        {
            peek.set_visible(1);
        }
    }

    /// The two pages of a split view trade places, each keeping its size.
    pub(super) fn swap_split(&mut self) {
        let Some((first, second)) = self.split else {
            return;
        };
        self.split = Some((second, first));
        self.split_share = 1000 - self.split_share.min(1000);
        self.remember_split();
        self.layout_tabs();
        self.changed();
    }

    /// Ends the split view with the page next to `id` on screen. The tab
    /// stays in the sidebar.
    pub(super) fn leave_split(&mut self, id: TabId) {
        let Some((a, b)) = self.split.filter(|(a, b)| *a == id || *b == id) else {
            return;
        };
        self.unsplit(id);
        self.activate(if a == id { b } else { a });
    }

    /// Everything Circle shows in windows of its own over the main one.
    #[cfg(target_os = "macos")]
    pub(super) fn hide_overlays_from_capture(&self) {
        let hidden = self.session.space().private;
        let pairs = [
            &self.recbar,
            &self.split_drop,
            &self.splitter,
            &self.autofill,
            &self.ext_card,
            &self.ask,
            &self.split_grip,
        ];
        let views = pairs
            .into_iter()
            .flatten()
            .map(|(view, _)| view)
            .chain([&self.palette, &self.peek])
            .chain(self.split_heads.iter().filter_map(|h| h.view.as_ref()));
        for browser in views.filter_map(|view| view.browser()) {
            crate::mac::set_overlay_capture_hidden(&browser, hidden);
        }
    }
}
