//! What a tab shows when its page didn't open or stopped working
//! (`ui/trouble.html`), over Chromium's own error page.

use super::*;

/// Why a tab has no page.
pub(super) struct Trouble {
    /// Chromium's name for it, such as `ERR_NAME_NOT_RESOLVED`, or
    /// `CRASHED`.
    code: String,
    url: String,
    /// The address the person probably meant.
    meant: Option<String>,
    /// Made once the tab is on screen.
    view: Option<BrowserView>,
    ready: bool,
}

/// Failures Chromium's own page is better at: it explains a certificate and
/// knows whether the person may go on.
fn left_to_chromium(code: &str) -> bool {
    code.starts_with("ERR_CERT") || code == "ERR_ABORTED"
}

impl Controller {
    pub(super) fn page_failed(&mut self, id: TabId, code: String, url: String) {
        if left_to_chromium(&code) || !self.live.contains_key(&id) {
            return;
        }
        // An address that leads nowhere isn't one to offer later.
        if code.starts_with("ERR_NAME") {
            crate::history::forget_failed(&url, now());
        }
        // Private tabs neither add to the history nor show what's in it.
        let meant = (code.starts_with("ERR_NAME") && !self.session.is_private_tab(id))
            .then(|| near_address(&url))
            .flatten();
        match self.troubles.get_mut(&id) {
            Some(trouble) => {
                trouble.meant = meant;
                trouble.code = code;
                trouble.url = url;
            }
            None => {
                self.troubles.insert(
                    id,
                    Trouble {
                        code,
                        url,
                        meant,
                        view: None,
                        ready: false,
                    },
                );
            }
        }
        if self.shown_tabs().contains(&id) {
            self.layout_tabs();
            if self.palette_mode.is_none() && self.session.active_tab() == Some(id) {
                self.focus_active_page();
            }
        }
        self.push_troubles();
    }

    /// A page arrived after all.
    pub(super) fn page_arrived(&mut self, id: TabId) {
        if !self.troubles.contains_key(&id) {
            return;
        }
        let focus = self.session.active_tab() == Some(id) && self.palette_mode.is_none();
        self.drop_trouble(id);
        self.layout_tabs();
        if focus {
            self.focus_active_page();
        }
    }

    pub(super) fn drop_trouble(&mut self, id: TabId) {
        if let Some(view) = self.troubles.remove(&id).and_then(|t| t.view) {
            view.set_visible(0);
            self.close_page(view);
        }
    }

    /// Makes the pages for the tabs on screen that need one.
    pub(super) fn make_troubles(&mut self, shown: &[TabId]) {
        for id in shown {
            let color = self.background();
            let Some(trouble) = self.troubles.get_mut(id).filter(|t| t.view.is_none()) else {
                continue;
            };
            let url = format!("circle://ui/trouble.html?{id}");
            let view = views::create_browser_view(Role::Trouble(*id), &url, color);
            view.set_visible(0);
            self.pages.add_child_view(Some(&mut View::from(&view)));
            trouble.view = Some(view);
        }
    }

    /// The page over a tab's, unless Focus covers both.
    pub(super) fn trouble_view(&self, id: TabId) -> Option<&BrowserView> {
        self.troubles.get(&id)?.view.as_ref()
    }

    pub(super) fn show_troubles(&self, shown: &[TabId]) {
        for (id, trouble) in &self.troubles {
            if let Some(view) = &trouble.view {
                let visible = shown.contains(id) && !self.guards.contains_key(id);
                view.set_visible(visible as c_int);
            }
        }
    }

    pub(super) fn trouble_ready(&mut self, id: TabId) {
        if let Some(trouble) = self.troubles.get_mut(&id) {
            trouble.ready = true;
        }
        self.push_troubles();
    }

    pub(super) fn push_troubles(&self) {
        for (id, trouble) in self.troubles.iter().filter(|(_, t)| t.ready) {
            let Some(view) = &trouble.view else {
                continue;
            };
            let private = self.session.is_private_tab(*id);
            let lost = trouble.code.starts_with("ERR_NAME");
            let state = json!({
                "tab": id,
                "hue": self.session.space().hue,
                "private": private,
                "code": trouble.code,
                "url": trouble.url,
                "local": is_local_url(&trouble.url),
                "loading": self.live.get(id).is_some_and(|l| l.loading),
                "meant": trouble.meant,
                "can_search": lost,
            });
            run_js(
                view,
                &format!("window.circle&&circle.render&&circle.render({state})"),
            );
        }
    }

    pub(super) fn trouble_retry(&mut self, id: TabId) {
        if self.troubles.contains_key(&id) {
            self.with_browser(Some(id), |b| b.reload());
        }
    }

    /// Goes to the address the person probably meant.
    pub(super) fn trouble_meant(&mut self, id: TabId) {
        if let Some(url) = self.troubles.get(&id).and_then(|t| t.meant.clone()) {
            self.navigate(id, &url);
        }
    }

    pub(super) fn trouble_search(&mut self, id: TabId) {
        let Some(host) = self
            .troubles
            .get(&id)
            .and_then(|trouble| host_of(&trouble.url))
        else {
            return;
        };
        let query: String =
            url::form_urlencoded::byte_serialize(host.trim_start_matches("www.").as_bytes())
                .collect();
        let url = self.session.search_url.replace("%s", &query);
        self.navigate(id, &url);
    }
}

fn host_of(url: &str) -> Option<String> {
    url::Url::parse(url).ok()?.host_str().map(str::to_owned)
}

/// The same address on the site the person has been to whose name is nearest.
fn near_address(url: &str) -> Option<String> {
    let mut address = url::Url::parse(url).ok()?;
    let host = address.host_str()?.to_owned();
    let sites = crate::history::hosts();
    let near = nearest(&host, &sites)?;
    address.set_host(Some(near)).ok()?;
    Some(address.into())
}

/// One or two slips away, and no more than one in a short name. `sites` has
/// the most visited first.
fn nearest<'a>(host: &str, sites: &'a [String]) -> Option<&'a str> {
    let bare = |s: &'a str| s.trim_start_matches("www.");
    let host = host.trim_start_matches("www.");
    let most = if host.len() < 9 { 1 } else { 2 };
    sites
        .iter()
        .filter(|site| bare(site) != host)
        .map(|site| (slips(host, bare(site)), site.as_str()))
        .filter(|(n, _)| *n <= most)
        .min_by_key(|(n, _)| *n)
        .map(|(_, site)| site)
}

/// How many letters were missed, added, changed or swapped with the next.
fn slips(a: &str, b: &str) -> usize {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    if a.len().abs_diff(b.len()) > 2 {
        return usize::MAX;
    }
    let mut rows = vec![vec![0; b.len() + 1]; a.len() + 1];
    for (i, row) in rows.iter_mut().enumerate() {
        row[0] = i;
    }
    for (j, cell) in rows[0].iter_mut().enumerate() {
        *cell = j;
    }
    for i in 1..=a.len() {
        for j in 1..=b.len() {
            let mut n = (rows[i - 1][j - 1] + usize::from(a[i - 1] != b[j - 1]))
                .min(rows[i - 1][j] + 1)
                .min(rows[i][j - 1] + 1);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                n = n.min(rows[i - 2][j - 2] + 1);
            }
            rows[i][j] = n;
        }
    }
    rows[a.len()][b.len()]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_site_that_was_meant() {
        let sites = ["github.com", "www.trains.example", "x.com", "news.example"]
            .map(str::to_owned)
            .to_vec();
        assert_eq!(nearest("gihtub.com", &sites), Some("github.com"));
        assert_eq!(nearest("githb.co", &sites), None);
        assert_eq!(
            nearest("trains.exmaple", &sites),
            Some("www.trains.example")
        );
        // Another site altogether, or the very same one.
        assert_eq!(nearest("gitlab.org", &sites), None);
        assert_eq!(nearest("github.com", &sites), None);
        assert_eq!(nearest("y.org", &sites), None);
    }
}
