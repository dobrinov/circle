# Changelog

All notable changes to Circle. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/). Add entries under **Unreleased**
as you go; `cargo xtask release <version>` turns them into a release.

## [Unreleased]

## [0.10.1] - 2027-01-02

### Fixed

- Extensions keep what you allowed them while using them, such as access to another site.
  Circle forgot it every time it started, and they had to ask again.
- On macOS, Circle no longer leaves a copy of itself behind, hundreds of megabytes each,
  when it crashes or is forced to quit. Copies left by earlier versions are removed the next
  time it starts.
- The card that says what an agent is doing no longer says that it is about to do
  something it has just done.

## [0.10.0] - 2026-12-31

### Changed

- See what an agent is doing: a card on the page says what it does now, what it did last
  and how long it has been at work. It stays in place, moves out of the way of what the
  agent uses, and turns see-through under your pointer. Claude Code's own words show there
  too when you gave it the task in Circle.
- An agent's pointer shows only where the agent clicks and types, and what it uses gets an
  outline. It no longer wanders around the page.
- The sidebar says what the agent did last, also while you're in another tab.

### Fixed

- Agents click the right place on pages that scroll smoothly.
- What an agent does also shows on sites with strict security rules, and on top of a page's
  dialogs.

## [0.9.0] - 2026-12-31

### Added

- Ask about something in the middle of a code review: write it on a line and press
  **Ask now**. The agent answers right there, and you go on reviewing.

### Fixed

- Signing in with Google, Apple or anything else that opens its own window works again.
  The window stayed blank, and the page that opened it froze.
- In a code review, the cursor turns into a hand over the **+** that adds a comment.

## [0.8.0] - 2026-12-31

### Highlights

- **Bring your things.** Bookmarks, history and open tabs from Chrome, Arc, Firefox, Safari and more.
- **A warm welcome.** A new install helps you set up in about a minute, and every step can be skipped.
- **Undo.** Closed today's tabs, or deleted a space or folder? One click brings it back.
- **A quieter sidebar.** One notice at a time, the one that needs you first.
- **Questions where you look.** A page that wants your camera or location asks on the page.
- **Clearer work with agents.** A roomier place to give a task, and an agent that needs you stands out.

### Added

- Bring your things from another browser: Chrome, Arc, Edge, Brave, Vivaldi, Firefox,
  or a file Safari or any other browser exported. Bookmarks become favorites and pinned
  tabs, folders stay folders, Arc's spaces become spaces, and the command bar knows the
  sites in your history. Nothing changes in the other browser, passwords and cookies
  aren't read, and Undo takes the tabs out again. Settings › Everyday has it at any time.
- A welcome for new installs: bring your things, name your first space, try `⌘K`, and
  choose whether links from other apps and AI agents may use Circle. Three first tips in
  the sidebar tick themselves off as you do them.
- Open links in Circle, in Settings › Everyday: makes Circle your default browser.
- When a page doesn't open or stops working, Circle says why in plain words. A mistyped
  address gets a button to the site you probably meant, from your own history, and a
  page that failed because you were offline opens when you're back.
- A download that didn't finish has a Try again button, and says when you canceled it
  yourself. Downloads that failed before they started are listed too.
- Close the others, in the menu of a tab under Today, with Undo.
- Undo for clearing today's tabs and for deleting a space or a folder, in the sidebar
  for a few seconds and in the command bar after that. Pages load again when you open them.
- Allow a site to use something only this time: until you close its tab or leave the site.
- Sites you blocked are listed in Settings › Privacy › What sites may use. Forget one
  there, reload its page, and it can ask again.
- A dot marks tabs whose page has a question for you.
- The card under the padlock shows what the site may use, with a button to make it ask
  again, and the page's size. Pages without a secure connection have it too.
- In split view, each page has a bar with its title and buttons to swap the sides,
  show only that page, or close that side. A line marks the page you're on.

### Changed

- Giving an agent a task (`⌘J`) has room to write, and asks what it may use: this
  browser, or a folder too. `⌘↩` starts it. What you typed is kept if you close it.
- An agent that needs you stands out in color in the sidebar. Put a review off with
  Later: the agent waits, one click away. Click the card to go to the agent's tab.
- An agent's answer opens in a window with room to read it, with links you can click.
- In a review, Approve and Ask for changes are right at the top. Tick what to show, or
  press Only for one kind of files. Filters without files in the review stay out of the
  way; change them all under Edit filters.
- The page you see with no tab open offers the tabs you closed last.
- Stats & Focus is now Focus: how long you spent today or this week, how that compares,
  where it went, and your quiet hours in a sentence each. Press a day to see it; the
  hours, badges and what is kept are one step further.
- Shorter menus on tabs, folders and spaces. Moving to a folder or a space is one step
  inside, and the menu of the page you're on shows the shortcuts.
- Fap mode starts with what it forgets and what others may still see.
- Find in page opens over the page it searches in split view.
- The sidebar shows one notice at a time, the one that needs you first, with the
  others one click away.
- Permission questions appear on the page that asks, not in the sidebar. They no
  longer open a hidden sidebar.
- "What's new" starts with the highlights.
- `⌘K` and `⌘T` open the same command bar, with tabs, sites, searches and commands.
  A command you name comes before searching the web, and shows its shortcut.
  Commands that close or erase something are never first.
- Settings has five parts instead of eleven: Everyday, Privacy, AI agents, Tools and
  Help. Passwords, site permissions and shortcuts are one step inside them.

### Fixed

- Forgetting a site's permissions in Settings only cleared Circle's list: the site
  kept its access to notifications, your location and the clipboard. Now it has to ask again.
- History, code reviews and bug reports use your space's color.
- On macOS, the command bar and the sidebar over the page now stay out of screen
  recordings and screen sharing in fap mode, like the rest of the window.
- Addresses that don't exist are no longer suggested from your history.
- In dark mode, buttons in your space's color, warnings in red and the sidebar's menus
  are easier to read.
- Links in "What's new" showed as raw text.

## [0.7.0] - 2026-12-30

### Added

- Review an AI agent's code changes in Circle. When an agent asks for a review, the
  changes open in a tab, side by side or in one column. Comment on lines or whole
  files, then approve or ask for changes: your comments go straight back to the
  agent, and its answers and new version appear in the same tab.
- Filters in a review show only some files, such as the database and the API, or
  hide others, such as tests. The ready-made ones know the common frameworks,
  databases and API formats; change them or make your own. The agent hears which
  files you didn't see.

### Changed

- The pointer that shows what an AI agent is doing is simpler: one flat, dark shape
  instead of shiny figures in 3D.

## [0.6.0] - 2026-12-30

### Added

- JSON and Markdown files open formatted, from the web and from your computer.
  JSON shows as a tree or, for lists, a table you can sort; Markdown as a page with an
  outline, or side by side with its source. Both have search (⌘F) and a Raw
  view of the file as it is. You can turn it off in Settings.
- Put an agent on hold (**Hold** in the sidebar, or the command bar) to do
  something yourself, for as long as you need. When you press Continue, it hears what
  you did in its tabs, checks those pages and goes on from there.
- [Tweak](https://dobrinov.github.io/tools/tweak/) comes with Circle: point at
  anything on a page and ask Claude Code about it, or have it changed (⌥⇧C, or
  the puzzle button). It works together with the Tweak app, which also sees
  what you point at in Circle. Turn it off at `circle://extensions`.
- AI agents notice when you step in. If you click or type on the page an agent is
  using, it waits until you're done, then hears what you did (not what you typed)
  and goes on from there, or leaves you the tab if you took it elsewhere.
- Tabs an agent is using have an “AI” badge in the sidebar.
- Give an agent a task from a tab: press ⌘J (Ctrl+J elsewhere), or right-click
  the page, and say what you want done. Claude Code on your computer does it in
  that tab while the sidebar shows its steps, then its answer, which you can
  reply to. It only has the browser, unless you choose a folder where it may
  change files. Works without turning on agent control.
- A big pointer shows what an AI agent is doing, turning into something else for
  each thing: an arrow on its way, a hand to click, a text cursor to type, a
  magnifier to read, a camera for screenshots, an hourglass while it waits for
  you, a check mark when done, a question mark when stuck. It moves out of your
  way and never takes a click. You can turn it off in Settings.

### Changed

- You and an AI agent can work at the same time in different tabs. It clicks,
  types and takes screenshots in its own without bringing it to the front, unless
  you're watching it work.

### Fixed

- macOS: VoiceOver, and apps that read other apps' windows, found nothing in
  web pages. Pages in fap mode are only described to VoiceOver.
- Agents wait for a page from a slow server, instead of reading the one before it.

## [0.4.2] - 2026-12-29

### Added

- Extensions' background scripts and own pages can use Circle's tabs: open,
  find, change and close them, send them messages and hear about changes.

### Changed

- ⌘[ and ⌘] (Ctrl elsewhere) go to the previous and next tab. Back and Forward
  moved to ⌘⇧[ and ⌘⇧].

### Fixed

- macOS: ⌘1 to ⌘9 did nothing while no page had the keyboard. They, and the
  other keys for switching tabs, are now in the Window menu too.
- After an extension was updated, its old background script kept running until
  you reloaded the extension.

## [0.4.1] - 2026-12-29

### Changed

- macOS: double-clicking the window's frame, or an empty part of the sidebar,
  makes the window as large as the screen allows instead of going full screen.
  Double-click again to go back to the size before.

### Fixed

- macOS: Circle crashed if you chose Cancel when a page asked whether to leave
  or reload it, such as one with text you hadn't sent yet.
- Closing a tab whose page asks whether to leave now waits for your answer. The
  tab used to close even if you chose Cancel.
- An extension that restarts itself, as some do to update, was switched off until
  Circle restarted, and reloading it didn't help.

## [0.4.0] - 2026-12-29

### Added

- Stats & Focus (`circle://stats`, or from the View menu, Spotlight and
  Settings): how long you spend on which websites, by day, week and month,
  with a little help from Orbit. Kept only on your computer, never for fap
  mode, and you can turn it off or clear it.
- Off-limits hours: pick the hours you work (or sleep) and the sites to stay
  away from, or how many minutes they get. Circle covers those sites, keeps
  the page underneath as it was, and gives you a five-minute break if you
  really want one.

### Changed

- macOS: double-click the frame around the page, or an empty part of the
  sidebar, for full screen, and again to go back to the size before. The thin
  outer edge ignored double-clicks, and the rest only zoomed the window.

### Fixed

- Removing an extension: the button that asks again no longer pushes the
  on/off switch out of its card.

## [0.3.5] - 2026-12-29

### Fixed

- macOS: with the sidebar collapsed, it folded away while you were still
  pointing at it if you had last clicked in a page, so you couldn't reach the
  address bar.

## [0.3.4] - 2026-12-28

### Added

- `circle://extensions`: a page to see and manage your extensions, with the
  details of each one. It replaces the Extensions section in Settings.
- Reload an extension, from that page or by right-clicking its icon. It keeps
  the extension's data, and starts a waiting update without a restart.
- Circle's own pages open by their short address, such as `circle://history`.

### Changed

- Extensions no longer add buttons next to the address bar. The puzzle button
  shows all their icons, and *Manage Extensions*. Right-click an icon for more.

## [0.3.3] - 2026-12-28

### Added

- AI agents can ask for a shorter list of a page's buttons and links: only
  what's on screen, only what matches a text, or up to a number.

### Changed

- Clicking the address in the sidebar edits it right there instead of opening
  the command bar. `⌘L` still opens the command bar.

### Fixed

- AI agents were told to turn agent control on again when Circle was only
  closed, weren't told when a page had more buttons and links than listed, and
  got no name for links around an image. A password filled in on a page no
  longer shows up in that list.

## [0.3.2] - 2026-12-28

### Added

- The extensions button is always next to the address bar, and its menu does
  everything: open, pin, turn on or off, options, remove, get more, or load an
  unpacked one. Right-click a pinned extension for its own menu.
- *Check for Updates…* and *Extensions…* in the Circle menu, and both as
  commands in Spotlight, so they are easier to find than in Settings.

### Fixed

- *Load unpacked* crashed Circle.
- Importing passwords from another password manager's file did nothing.
- Most sites showed a letter instead of their icon.
- The "Restart to finish updating" card disappeared if a later check for
  updates failed, for example while offline.

## [0.3.1] - 2026-12-26

### Fixed

- Links that open another app, such as Slack, Zoom or your email app, showed
  "This site can't be reached". Circle now asks if the site may open the app,
  and remembers it for that site if you allow it. Email links open right away.

## [0.3.0] - 2026-12-25

### Added

- Videos on Facebook and other sites that only offer H.264 play on Macs with
  Apple Silicon, using macOS's own decoders.

## [0.2.2] - 2026-12-25

### Added

- Right-click an image for *Copy Image* and *Copy Image URL*.
- Collapse one side of a split view to see more of the other: press `⌘⇧\`
  (`Ctrl+Shift+\` on Windows and Linux) or drag the gap to the edge. The same
  shortcut, or the small handle left at the edge, brings it back.
- Click the padlock in the address bar to see who a site's certificate was
  issued to and by, how long it's valid and how the connection is encrypted. On
  macOS, *Show certificate* opens the system's window with all its details.

### Changed

- The sidebar slides out and back when it peeks over the page, instead of
  appearing at once, and `⌘S` moves it more evenly.

### Fixed

- Find in Page goes to the first match as you type, instead of only counting
  the matches until you press Enter.
- The striped frame around local sites had a notch at the window's edge where
  two pages in split view meet, and darker stripes between them.
- Resizing the pages in split view often did nothing on macOS while the sidebar
  was hidden.
- With an extension installed, Circle crashed when a link from another app
  started it.
- Websites never got your location on macOS, even after you allowed it: Circle
  didn't ask macOS for access. It does now, and says so if macOS refuses.
- Clicking the address in the sidebar that peeks out while it's collapsed, then
  typing: the command bar closed or stopped taking keys as the sidebar folded
  away.

## [0.2.1] - 2026-12-23

### Added

- Import passwords from Apple's Passwords app, Chrome and other password
  managers: Settings › Passwords takes the CSV file they export. Passwords
  already saved in Circle stay as they are, and you can delete the file, which
  isn't encrypted, right after.
- Starting a download is easy to notice: a file drops into the downloads button
  and its card lights up, then says when the file is saved, with a button to
  show it. If the sidebar is hidden, it peeks out for a moment.
- Drag finished downloads out of the downloads list, or off their card in the
  sidebar, to Finder, another app or a page's upload field (macOS). The file is
  copied; the one in Downloads stays.

### Changed

- Spotlight puts sites and pages from your history first: type the start of a
  site's name, or words from a page's title or address, and Enter goes there
  rather than searching the web. Sites you use often and lately come first, and
  the search is still in the list.

### Fixed

- Closed tabs kept running in the background, so a video could go on playing
  and pages kept using memory until Circle quit. Quitting then ended in a crash
  report.
- In DevTools, everything inside a right-click submenu did nothing: *Copy* ›
  *Copy outerHTML*, *Copy selector* or *Copy styles*, *Force state*, *Break on*
  and more.

## [0.2.0] - 2026-12-23

### Security

- Updated the libraries that check and unpack extensions, read web addresses
  and handle encrypted data, which had known vulnerabilities.

### Added

- Folders can go inside folders: drag one onto another, or right-click it for
  *New Folder Inside* and *Move to Folder*. Deleting a folder moves what's in
  it up one level.
- Pinned tabs remember their split view. Put two side by side and opening
  either one opens both, also after a restart, until you separate them. The
  sidebar shows the two as one item, laid out the way they open.
- Drag the sidebar's edge to make it wider or narrower; double-click it for the
  usual width.
- Drag the gap between two pages in split view to resize them; double-click it
  for equal halves. Pinned pairs keep their sizes.
- Gmail and Google Calendar favorites show your unread count and next meeting.
  Point at one for the latest messages or upcoming events. Circle reads them
  with the Google sign-in in your tabs and keeps them on your computer.
- A Network tool (⌥⌘E, or Ctrl+Shift+E), next to the page and separate from
  DevTools. It tells GraphQL, REST and live connections apart: GraphQL shows
  operation names, formatted queries, variables, and errors even when the
  status is 200; REST groups calls into routes with their ids pulled out and
  marks what changed since the last call; WebSockets and server-sent events
  show their messages by protocol, fold heartbeats away and compare each
  update with the last. Any call can be edited and replayed from the tab,
  with the tab's cookies, and compared with the original.
- A built-in password manager. After you sign in, Circle offers to save the
  password; on the next visit it suggests your saved logins under the field
  and fills the one you pick. Passwords are encrypted on your computer with a
  key in the macOS Keychain or the Windows credential store, and showing or
  copying one asks for Touch ID or Windows Hello. Settings › Passwords lists,
  searches and deletes them, and turns Circle's manager off for people who
  use 1Password, Bitwarden or another one. Nothing is saved or offered in
  fap mode.
- Chrome extensions. On an extension's Chrome Web Store page, Circle shows
  an “Add to Circle” card: it downloads the extension, checks both the
  developer's and the store's signatures, and lists what it will be able to
  do before installing. Pinned extensions get a button next to the address
  bar, with the rest under a puzzle button; clicking one opens its popup.
  Settings › Extensions turns them on and off, pins them, opens their
  options, removes them and loads unpacked ones for developers. Store
  extensions update daily. Extensions don't run in fap mode.
- Split view by dragging: drag a tab from the sidebar and drop it on a half
  of the card over the page. Tabs in split view have a button (and a menu
  item) to separate them again.
- Duplicate the current tab with ⇧⌘D (Ctrl+Shift+D), or from Spotlight.

### Changed

- Larger, darker text in the sidebar, and favorites that fill its width.
- The macOS disk image opens to a styled window: drag Circle onto
  Applications, with an arrow showing where.

### Fixed

- Gmail and Calendar favorites could get stuck on Google's advert pages when
  signed out; they now go to the sign-in.
- Websites were told that Circle is driven by a robot, so checks such as
  Cloudflare's could refuse to let you in. Now only tabs an AI agent is using
  say so.
- In split view, the pages could appear in the opposite order to the one you
  dropped them in.
- The stripes around pages from a dev server slid along when the sidebar opened
  or closed.
- Favicons in the sidebar blinked while it opened or closed.
- With no tab open, resizing the window left the old frame drawn across the
  start page.

## [0.1.3] - 2026-10-27

### Changed

- The update card in the sidebar is easier to read, on any space colour.
  With automatic updates off, it offers *Update* instead of a download.

### Fixed

- Circle couldn't update itself on a Mac account that isn't an
  administrator (it offered a download instead). It now updates the app in
  place.

## [0.1.2] - 2026-10-27

### Security

- Updates install on macOS only if they're signed by Circle's developer and
  notarized; the updater no longer bypasses Gatekeeper. Downloads are HTTPS
  only, and a downloaded update is rechecked before it installs.
- Agents can only open and drive web pages (not local files or Circle's own
  pages), can never reach fap-mode tabs, and can't use browser-wide CDP
  commands. Turning agent control off disconnects them, and each time it's
  turned on there's a new token.
- Circle's own views can't be navigated to a website (e.g. by dropping a
  link on the sidebar), and its pages run only their own scripts.
- Cookies on macOS are encrypted with Circle's own keychain key instead of
  the one all Chromium-based apps share. *You'll be signed out of websites
  once after updating.*
- Files that run when opened (`.app`, `.pkg`, `.command`, `.exe`, scripts…)
  are saved only after you confirm them, pages can't flood Downloads, and
  pop-ups need a click.
- Fap mode: tabs opened from it stay in it, what you allowed outside it
  doesn't apply inside, nothing from it reaches bug reports or history, and
  windows it opens are hidden from screen capture too.
- `javascript:` addresses are searched for instead of run, and the search
  engine must be an http(s) address.
- Bug reports go to GitHub through the clipboard, not the address bar.
- Tighter macOS entitlements, matching Chrome's.

### Added

- *What's new*: after an update, Circle shows the release notes of the new
  version once (and again from Help › What's New in Circle).
- Recordings can show the pointer, clicks and the keys you press (passwords
  as dots), switchable per recording and in Settings › Recording.
- While the sidebar is hidden, recording controls float over the page instead
  of opening the sidebar. They never appear in the recording.
- Docked developer tools have buttons to switch between the right and the
  bottom and to close them, and resize from anywhere along the gap next to
  the page.

### Changed

- A new app icon: a ring flowing from blue to teal to green, matching
  the other products on dobrinov.github.io.
- New spaces start in the logo's blue (then teal and green).

### Fixed

- Quitting Circle (⌘Q) could crash on the way out and leave a crash report.
- The Video/GIF switch in the sidebar's recording controls was squashed.

## [0.1.1] - 2026-10-23

### Added

- Automatic updates: new versions download in the background, are verified
  against the release checksums and install on quit or with *Restart*.
- A splash screen when a space has no open tab: a varied greeting and a
  motivational line, a ⌘K hint and artwork in the space's colours.

- Settings open as a panel over the blurred page (`⌘,`), with section
  navigation, search, theme previews and a *Blur behind Spotlight* switch.

### Changed

- A design pass over the sidebar: shorter tab titles (`owner/repo` on GitHub),
  the address shows the host with a muted path, *Pinned* and *Today* labels
  (with *Clear*), and one status tray above the space switcher for
  recording, downloads, updates, bug reports and agent control.
- The splash screen hints at everyday shortcuts.
- Private browsing is now called fap mode 🙈.
- Linux packages are stripped of debug symbols, so they are much smaller.

### Fixed

- Collapsing the sidebar no longer squares off the window's left corners.

## [0.1.0] - 2026-10-23

The first release.

### Added

- Sidebar-first window: back/forward/reload and the address in the sidebar,
  which animates away (`⌘S`) and peeks back from the left edge.
- Spaces with their own colour, favorites, pinned tabs, folders and
  renameable tabs; unpinned tabs archive themselves after a while.
- Spotlight (`⌘K`) for open tabs, history, sites and web search, and a
  command bar for everything else.
- Split view, side by side or stacked; find in page; a downloads panel; site
  permission prompts.
- `--window-size=WIDTHxHEIGHT` to open the window at an exact size.
- Developer tools docked right, bottom or in a window.
- History with search, and Clear Browsing Data.
- Settings (`⌘,`): theme, search engine, tab archiving, site permissions,
  DevTools position and agent access.
- Light, dark and system appearance.
- Local dev servers marked with a DEV badge (and a striped frame on macOS).
- Recording the page as an MP4 video or a GIF into Downloads.
- A private space (⇧⌘N): a memory-only session that leaves no trace, hidden
  from screen capture on macOS, ended at once with ⇧⌘.
- Bug reports: a short interview, a recorded log of what happens while you
  reproduce the problem, and ready-to-post GitHub issue text.
- AI agent control through a bundled MCP server (`circle-mcp`), off by
  default.
- Installers for macOS (`.dmg`), Windows (installer and `.zip`) and Linux
  (`.deb` and `.tar.gz`); x86_64 and arm64 except Windows (x86_64).
