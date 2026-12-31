use super::*;
use serde_json::json;

fn page(url: &str, title: &str) -> Item {
    Item::Page(Page {
        url: url.into(),
        title: title.into(),
        ..Default::default()
    })
}

fn folder(name: &str) -> PathBuf {
    let dir =
        std::env::temp_dir().join(format!("circle-import-test-{name}-{}", std::process::id()));
    fs::remove_dir_all(&dir).ok();
    fs::create_dir_all(&dir).unwrap();
    dir
}

/// A command in a session file.
fn command(id: u8, data: &[u8]) -> Vec<u8> {
    let mut out = ((data.len() + 1) as u16).to_le_bytes().to_vec();
    out.push(id);
    out.extend(data);
    out
}

fn ints(numbers: &[i32]) -> Vec<u8> {
    numbers.iter().flat_map(|n| n.to_le_bytes()).collect()
}

fn navigation(tab: i32, index: i32, url: &str, title: &str) -> Vec<u8> {
    let mut data = ints(&[0, tab, index, url.len() as i32]);
    data.extend(url.as_bytes());
    data.resize(data.len().next_multiple_of(4), 0);
    let letters: Vec<u16> = title.encode_utf16().collect();
    data.extend((letters.len() as i32).to_le_bytes());
    data.extend(letters.iter().flat_map(|l| l.to_le_bytes()));
    data.resize(data.len().next_multiple_of(4), 0);
    command(6, &data)
}

#[test]
fn reads_the_tabs_left_open_in_chrome() {
    let mut file = b"SNSS\x03\0\0\0".to_vec();
    for part in [
        command(0, &ints(&[1, 10])),
        command(0, &ints(&[1, 11])),
        command(0, &ints(&[2, 12])),
        command(2, &ints(&[10, 1])),
        command(2, &ints(&[11, 0])),
        navigation(10, 0, "https://a.example/", "Старт"),
        navigation(10, 1, "https://a.example/next", "Next"),
        command(7, &ints(&[10, 0])),
        navigation(11, 0, "https://b.example/", "B"),
        navigation(12, 0, "https://closed.example/", "In a closed window"),
        navigation(13, 0, "https://gone.example/", "Closed"),
        navigation(14, 0, "chrome://newtab/", "New tab"),
        command(16, &ints(&[13, 0, 0, 0])),
        command(17, &ints(&[2, 0, 0, 0])),
    ] {
        file.extend(part);
    }
    let tabs = session_tabs(&file);
    let seen: Vec<_> = tabs.iter().map(|t| (&*t.url, &*t.title)).collect();
    assert_eq!(
        seen,
        [("https://b.example/", "B"), ("https://a.example/", "Старт")]
    );
    // Cut short or damaged, it gives what it can and never panics.
    for end in 0..file.len() {
        session_tabs(&file[..end]);
        let mut odd = file.clone();
        odd[end] ^= 0xff;
        session_tabs(&odd);
    }
}

#[test]
fn reads_a_chrome_profile_in_use() {
    let home = folder("chrome");
    let root = home.join("Google/Chrome");
    let dir = root.join("Default");
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        root.join("Local State"),
        json!({"profile": {"info_cache": {"Default": {"name": "Me"}, "../..": {"name": "No"}}}})
            .to_string(),
    )
    .unwrap();
    fs::write(
        dir.join("Bookmarks"),
        json!({"roots": {
            "bookmark_bar": {"type": "folder", "children": [
                {"type": "url", "name": "Mail", "url": "https://mail.example/", "date_added": "13300000000000000"},
                {"type": "url", "name": "Trick", "url": "javascript:alert(1)"},
                {"type": "folder", "name": "Work", "children": [
                    {"type": "url", "name": "Board", "url": "https://board.example/"}]}]},
            "other": {"type": "folder", "children": [
                {"type": "url", "name": "Soup", "url": "https://soup.example/"}]}}})
        .to_string(),
    )
    .unwrap();
    let db = Connection::open(dir.join("History")).unwrap();
    db.execute_batch(
        "PRAGMA locking_mode = EXCLUSIVE;
         CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT, hidden INTEGER);
         CREATE TABLE visits (id INTEGER PRIMARY KEY, url INTEGER, visit_time INTEGER, transition INTEGER);
         INSERT INTO urls VALUES (1, 'https://news.example/', 'News', 0), (2, 'https://frame.example/', '', 0);
         INSERT INTO visits VALUES (1, 1, 13400000000000000, 805306368), (2, 1, 13400000100000000, 805306369),
           (3, 2, 13400000200000000, 805306371), (4, 2, 13400000300000000, 1);",
    )
    .unwrap();
    let place = chromium_bookmarks(&read_json(&dir.join("Bookmarks")).unwrap());
    let Item::Page(mail) = &place.0[0] else {
        panic!("a page first")
    };
    assert_eq!((&*mail.title, mail.added), ("Mail", 1_655_526_400));
    assert_eq!(
        place.0[1],
        Item::Folder("Work".into(), vec![page("https://board.example/", "Board")])
    );
    assert_eq!(place.1, [page("https://soup.example/", "Soup")]);

    let profiles = chromium_profiles(&root);
    assert_eq!(profiles, [(dir.clone(), "Me".to_owned())]);
    // The browser still holds its database open.
    let visits = chromium_history(&Copies::new().unwrap(), &dir).unwrap();
    let seen: Vec<_> = visits.iter().map(|v| (&*v.url, v.at)).collect();
    assert_eq!(
        seen,
        [
            ("https://news.example/", 1_755_526_500),
            ("https://news.example/", 1_755_526_400)
        ]
    );
    drop(db);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn reads_firefox() {
    let dir = folder("firefox");
    let db = Connection::open(dir.join("places.sqlite")).unwrap();
    db.execute_batch(
        "PRAGMA journal_mode = WAL;
         CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT, hidden INTEGER);
         CREATE TABLE moz_historyvisits (id INTEGER PRIMARY KEY, place_id INTEGER, visit_date INTEGER, visit_type INTEGER);
         CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER, title TEXT, dateAdded INTEGER, guid TEXT);
         INSERT INTO moz_places VALUES (1, 'https://mdn.example/', 'MDN', 0), (2, 'place:sort=8', '', 0);
         INSERT INTO moz_historyvisits VALUES (1, 1, 1700000000000000, 1), (2, 1, 1700000001000000, 4);
         INSERT INTO moz_bookmarks VALUES (3, 2, NULL, 1, 0, 'toolbar', 0, 'toolbar_____'),
           (4, 2, NULL, 3, 1, 'Docs', 0, 'x'), (5, 1, 1, 4, 0, NULL, 1600000000000000, 'y'), (6, 1, 2, 3, 0, 'Most visited', 0, 'z');",
    )
    .unwrap();
    // Only in the log beside the database until Firefox closes.
    assert!(dir.join("places.sqlite-wal").exists());
    let source = Source {
        id: "firefox:x".into(),
        name: "Firefox",
        profile: None,
        bookmarks: true,
        history: true,
        tabs: false,
        file: false,
        kind: Kind::Firefox(dir.clone()),
    };
    let wanted = Wanted {
        bookmarks: true,
        history: true,
        tabs: true,
    };
    let brought = read_source(&source, wanted).unwrap();
    let mut mdn = page("https://mdn.example/", "MDN");
    if let Item::Page(page) = &mut mdn {
        page.added = 1_600_000_000;
    }
    assert_eq!(
        brought.places[0].items,
        [Item::Folder("Docs".into(), vec![mdn])]
    );
    assert_eq!(brought.visits.len(), 1);
    assert_eq!(brought.visits[0].at, 1_700_000_000);
    drop(db);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn unpacks_firefox_sessions() {
    // "abcabcabcabcX": three letters, nine repeated from three back, one more.
    let block = [&[0x35][..], b"abc", &[3, 0, 0x10], b"X"].concat();
    let file = [b"mozLz40\0", &13u32.to_le_bytes()[..], &block].concat();
    assert_eq!(mozlz4(&file).unwrap(), b"abcabcabcabcX");
    for end in 0..file.len() {
        assert!(mozlz4(&file[..end]).is_none());
    }
    // A long run: 15 + 255 + 10 letters.
    let long = vec![b'z'; 280];
    let file = [
        b"mozLz40\0",
        &280u32.to_le_bytes()[..],
        &[0xf0, 255, 10],
        &long,
    ]
    .concat();
    assert_eq!(mozlz4(&file).unwrap(), long);
}

#[test]
fn reads_arcs_sidebar() {
    let tab = |id: &str, title: Value, url: &str| json!({"id": id, "title": title, "childrenIds": [], "data": {"tab": {"savedTitle": "Saved", "savedURL": url}}});
    let holder = |id: &str, children: Value| json!({"id": id, "childrenIds": children, "data": {"itemContainer": {}}});
    let json = json!({"sidebar": {"containers": [{"global": {}}, {
        "topAppsContainerIDs": [{"default": true}, "top"],
        "spaces": ["s1", {"id": "s1", "title": "Home", "containerIDs": ["unpinned", "u1", "pinned", "p1"],
                          "customInfo": {"iconType": {"emoji_v2": "🏠"}}},
                   "s2", {"id": "s2", "title": "Work", "containerIDs": ["pinned", "p2", "unpinned", "u2"]}],
        "items": ["top", holder("top", json!(["mail"])), "mail", tab("mail", json!("Mail"), "https://mail.example/"),
                  "p1", holder("p1", json!(["f", "split"])),
                  "f", {"id": "f", "title": "Trips", "childrenIds": ["train"], "data": {"list": {}}},
                  "train", tab("train", Value::Null, "https://train.example/"),
                  "split", {"id": "split", "title": null, "childrenIds": ["l", "r"], "data": {"splitView": {}}},
                  "l", tab("l", json!("Left"), "https://left.example/"), "r", tab("r", json!("Right"), "https://right.example/"),
                  "u1", holder("u1", json!(["news", "missing"])), "news", tab("news", json!("News"), "https://news.example/"),
                  "p2", holder("p2", json!([])), "u2", holder("u2", json!([]))]}]}});
    let all = Wanted {
        bookmarks: true,
        history: false,
        tabs: true,
    };
    let places = arc_places(&json, all);
    assert_eq!(places.len(), 2);
    let home = &places[0];
    assert_eq!((home.name.as_deref(), &*home.icon), (Some("Home"), "🏠"));
    assert_eq!(home.favorites[0].title, "Mail");
    assert_eq!(
        home.items,
        [
            Item::Folder(
                "Trips".into(),
                vec![page("https://train.example/", "Saved")]
            ),
            page("https://left.example/", "Left"),
            page("https://right.example/", "Right"),
        ]
    );
    assert_eq!(home.tabs[0].url, "https://news.example/");
    assert_eq!(places[1].name.as_deref(), Some("Work"));
}

#[test]
fn reads_exported_bookmarks() {
    let html = r#"<!DOCTYPE NETSCAPE-Bookmark-file-1><H1>Bookmarks</H1>
        <DL><p><DT><H3 ADD_DATE="1" PERSONAL_TOOLBAR_FOLDER="true">Bar</H3>
        <DL><p><DT><A HREF="https://q.example/?a=1&amp;b=2" ADD_DATE="1600000000" ICON="data:x">Q &amp; A</A>
        <DT><H3>Inner</H3><DL><p><DT><A HREF="https://in.example/">Ин</A></DL><p></DL><p>
        <DT><A HREF="https://loose.example/">Loose</A><DT><A HREF="javascript:x()">No</A></DL><p>"#;
    let (bar, rest) = html_bookmarks(html);
    let Item::Page(first) = &bar[0] else {
        panic!("a page first")
    };
    assert_eq!(
        (&*first.url, &*first.title, first.added),
        ("https://q.example/?a=1&b=2", "Q & A", 1_600_000_000)
    );
    assert_eq!(
        bar[1],
        Item::Folder("Inner".into(), vec![page("https://in.example/", "Ин")])
    );
    assert_eq!(rest, [page("https://loose.example/", "Loose")]);
}

#[test]
fn reads_safaris_export_without_its_passwords() {
    let dir = folder("safari");
    let path = dir.join("Safari Export.zip");
    let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
    let options = zip::write::SimpleFileOptions::default();
    for (name, text) in [
        (
            "Safari/Bookmarks.html",
            "<DL><H3>Favorites</H3><DL><A HREF=\"https://fav.example/\">Fav</A></DL></DL>",
        ),
        (
            "Safari/History.json",
            r#"{"history":[{"url":"https://was.example/","title":"Was","time_usec":1700000000000000}]}"#,
        ),
        ("Safari/Passwords.csv", "secret"),
    ] {
        zip.start_file(name, options).unwrap();
        std::io::Write::write_all(&mut zip, text.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
    let all = Wanted {
        bookmarks: true,
        history: true,
        tabs: false,
    };
    let brought = read_file(&path, all).unwrap();
    assert_eq!(
        brought.places[0].items,
        [page("https://fav.example/", "Fav")]
    );
    assert_eq!(brought.visits[0].at, 1_700_000_000);
    assert!(!format!("{brought:?}").contains("secret"));
    fs::remove_dir_all(dir).unwrap();
}
