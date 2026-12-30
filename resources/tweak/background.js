// Service worker: keeps the WebSocket to the local bridge, stores comments,
// and relays agent events to the tabs.
const BRIDGE_URL = "ws://127.0.0.1:47321";
// Circle comes with a copy of Tweak, which has this ID.
const IN_CIRCLE = chrome.runtime.id === "jaheaecaindbjfpifhkofhblphhilanm";

let ws = null;
let connected = false;
let bridgeInfo = null; // {agent, version} from the bridge's hello
let retryMs = 1000;
let nextId = 1;
const pending = new Map(); // request id -> {resolve, timer}

// ---- storage ---------------------------------------------------------------

async function loadComments() {
  const { comments = {} } = await chrome.storage.local.get("comments");
  return comments;
}
async function saveComments(comments) {
  await chrome.storage.local.set({ comments });
}
async function updateComment(id, patch) {
  const comments = await loadComments();
  if (!comments[id]) return null;
  comments[id] = { ...comments[id], ...patch, updatedAt: Date.now() };
  await saveComments(comments);
  notifyTabs({ type: "comment", comment: comments[id] });
  return comments[id];
}

export function pageKey(url) {
  try {
    const u = new URL(url);
    return u.origin + u.pathname + u.search;
  } catch {
    return url;
  }
}

// ---- before/after images ---------------------------------------------------
// Kept under their own keys so the comment list stays small.

const imgKey = (id, which) => `img:${id}:${which}`;

async function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

const MAX_IMAGE_WIDTH = 1600;

// Screenshots the visible tab and crops it to the element's box (CSS px × devicePixelRatio).
async function captureTab(windowId) {
  try {
    return await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
  } catch {
    // Chrome allows about two captures a second; try once more.
    await new Promise((r) => setTimeout(r, 600));
    return chrome.tabs.captureVisibleTab(windowId, { format: "png" });
  }
}

async function captureElement(windowId, rect, dpr) {
  const shot = await captureTab(windowId);
  const bitmap = await createImageBitmap(await (await fetch(shot)).blob());
  const sx = Math.max(0, Math.round(rect.x * dpr));
  const sy = Math.max(0, Math.round(rect.y * dpr));
  const sw = Math.min(bitmap.width - sx, Math.round(rect.width * dpr));
  const sh = Math.min(bitmap.height - sy, Math.round(rect.height * dpr));
  if (sw < 2 || sh < 2) return null;
  const scale = Math.min(1, MAX_IMAGE_WIDTH / sw);
  const canvas = new OffscreenCanvas(Math.round(sw * scale), Math.round(sh * scale));
  canvas.getContext("2d").drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return blobToDataUrl(await canvas.convertToBlob({ type: "image/png" }));
}

// ---- tabs ------------------------------------------------------------------

async function notifyTabs(msg) {
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) chrome.tabs.sendMessage(tab.id, msg).catch(() => {});
}

// ---- bridge ----------------------------------------------------------------

function connect() {
  if (ws && ws.readyState <= WebSocket.OPEN) return; // already connecting or connected
  try {
    ws = new WebSocket(BRIDGE_URL);
  } catch {
    scheduleReconnect();
    return;
  }
  ws.onopen = () => {
    retryMs = 1000;
  };
  ws.onmessage = (e) => onBridgeMessage(JSON.parse(e.data));
  ws.onclose = () => {
    if (connected) notifyTabs({ type: "bridge", connected: false });
    connected = false;
    ws = null;
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.resolve({ type: "error", message: "Bridge disconnected." });
    }
    pending.clear();
    scheduleReconnect();
  };
  ws.onerror = () => {};
}

function scheduleReconnect() {
  setTimeout(connect, retryMs);
  retryMs = Math.min(retryMs * 2, 15000);
}

function request(msg, timeoutMs = 10000) {
  return new Promise((resolve) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return resolve({ type: "error", message: "Bridge not connected." });
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ type: "error", message: "Bridge did not answer." });
    }, timeoutMs);
    pending.set(id, { resolve, timer });
    ws.send(JSON.stringify({ ...msg, id }));
  });
}

async function onBridgeMessage(msg) {
  if (msg.replyTo && pending.has(msg.replyTo)) {
    const p = pending.get(msg.replyTo);
    pending.delete(msg.replyTo);
    clearTimeout(p.timer);
    p.resolve(msg);
    return;
  }
  switch (msg.type) {
    case "reload": // dev: the bridge saw the extension's files change
      chrome.runtime.reload();
      return;
    case "hello":
      connected = true;
      bridgeInfo = { agent: msg.agent, version: msg.version };
      if (IN_CIRCLE) ws.send(JSON.stringify({ type: "browserHello", browser: "circle" }));
      notifyTabs({ type: "bridge", connected: true });
      sendQueued();
      break;
    case "inspect": {
      const result = await inspectPage(msg).catch((err) => ({ found: false, reason: err.message }));
      ws?.send(JSON.stringify({ type: "inspectResult", requestId: msg.requestId, ...result }));
      break;
    }
    case "resolved": {
      // Done with in the Mac app, or taken back there.
      const c = (await loadComments())[msg.commentId];
      if (!c || ["draft", "queued"].includes(c.status)) break;
      if (msg.resolved) await updateComment(c.id, { status: "resolved", resolvedAt: Date.now() });
      else if (c.status === "resolved") await updateComment(c.id, { status: c.mode === "ask" ? "answered" : "done", resolvedAt: null });
      break;
    }
    case "ping":
      ws?.send(JSON.stringify({ type: "pong" }));
      break;
    case "progress":
      await updateComment(msg.commentId, { status: "working", progress: { text: msg.text, step: msg.step, elapsed: msg.elapsed } });
      break;
    case "done": {
      const c = (await loadComments())[msg.commentId];
      if (c?.mode === "ask") {
        // Answers stay open until the user resolves them or asks a follow-up.
        await updateComment(msg.commentId, { status: "answered", answer: msg.answer || msg.summary, summary: msg.summary, progress: null });
        break;
      }
      const { autoResolve = true } = await chrome.storage.local.get("autoResolve");
      await updateComment(msg.commentId, {
        status: autoResolve ? "resolved" : "done",
        summary: msg.summary,
        files: msg.files,
        resolvedAt: Date.now(),
        progress: null,
      });
      if (c && autoResolve) tellResolved(msg.commentId);
      break;
    }
    case "failed":
      await updateComment(msg.commentId, { status: "failed", reason: msg.reason, progress: null });
      break;
  }
}

// Done with a comment: the Mac app moves it to its history too.
function tellResolved(commentId) {
  if (connected) ws.send(JSON.stringify({ type: "resolved", commentId }));
}

// The Mac app points at something on the screen and asks what it is. Only a page that
// is showing answers (see inspect.js), and only the one the app means.
async function inspectPage(msg) {
  const address = (url) => (url || "").split("#")[0];
  const tabs = (await chrome.tabs.query({})).filter((t) => (msg.url ? address(t.url) === address(msg.url) : t.active));
  tabs.sort((a, b) => Number(b.active) - Number(a.active));
  let result = { found: false, reason: "no page" };
  for (const tab of tabs.slice(0, 5)) {
    const target = { tabId: tab.id };
    await chrome.scripting.executeScript({ target, world: "MAIN", files: ["inspect.js"] });
    const [answer] = await chrome.scripting.executeScript({ target, world: "MAIN", func: lookAt, args: [{ rect: msg.rect, page: msg.page || null, area: msg.area }] });
    if (answer?.result) result = answer.result;
    if (result.found) break;
  }
  return result;
}

// Runs in the page. The app knows where the page is on the screen; its size there tells the zoom.
function lookAt({ rect, page, area }) {
  const scale = page?.width ? innerWidth / page.width : 1;
  const origin = page || { x: screenX + (outerWidth - innerWidth) / 2, y: screenY + (outerHeight - innerHeight) };
  try {
    return window.__tweakInspect({ rect, area }, (x, y) => ({ x: (x - origin.x) * scale, y: (y - origin.y) * scale }));
  } finally {
    if (!window.__tweakHelper) delete window.__tweakInspect;
  }
}

// Sends every queued comment, grouped by page, once the bridge is back.
async function sendQueued() {
  const comments = await loadComments();
  const byPage = new Map();
  for (const c of Object.values(comments)) {
    if (c.status !== "queued") continue;
    if (!byPage.has(c.pageUrl)) byPage.set(c.pageUrl, []);
    byPage.get(c.pageUrl).push(c);
  }
  for (const [url, list] of byPage) await sendBatch(url, list);
}

async function noProjectFor(url) {
  const { noProject = {} } = await chrome.storage.local.get("noProject");
  try {
    return Boolean(noProject[new URL(url).origin]);
  } catch {
    return false;
  }
}

async function detectProject(url) {
  if (!connected) return null;
  const project = (await request({ type: "resolveProject", url })).project || null;
  if (project) await rememberProject(project, url);
  return project;
}

async function projectFor(url) {
  if (await noProjectFor(url)) return null;
  return detectProject(url);
}

// Every project Tweak has seen, so Build it can offer them later.
async function rememberProject(project, url) {
  const { projects = {} } = await chrome.storage.local.get("projects");
  const prev = projects[project.folder];
  const appUrl = new URL(url).origin + "/";
  if (prev && prev.url === appUrl && prev.branch === project.branch && Date.now() - prev.seenAt < 60000) return;
  projects[project.folder] = { name: project.name, branch: project.branch, folder: project.folder, url: appUrl, seenAt: Date.now() };
  await chrome.storage.local.set({ projects });
}

const SETTINGS_DEFAULTS = { autoResolve: true, frame: true, saveTo: "Desktop", sendNow: true };
async function getSettings() {
  return { ...SETTINGS_DEFAULTS, ...(await chrome.storage.local.get(Object.keys(SETTINGS_DEFAULTS))) };
}

async function sendBatch(url, list) {
  if (!list.length) return { ok: true, sent: 0 };
  if (!connected) {
    for (const c of list) await updateComment(c.id, { status: "queued" });
    return { ok: true, queued: list.length };
  }
  for (const c of list) await updateComment(c.id, { status: "working", sentAt: Date.now(), reason: null });
  const res = await request({
    type: "sendBatch",
    url,
    noProject: await noProjectFor(url),
    comments: list.map(({ id, text, mode, selector, html, area, pageUrl, thread, reference }) => ({
      id,
      text,
      mode,
      selector,
      html,
      area: area || null,
      url: pageUrl,
      thread: thread || [],
      reference: reference || null,
    })),
  });
  if (res.type === "error") {
    for (const c of list) await updateComment(c.id, { status: "failed", reason: res.message });
    return { ok: false, error: res.message };
  }
  return { ok: true, sent: list.length };
}

// ---- messages from content scripts ----------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender).then(sendResponse);
  return true;
});

async function handle(msg, sender) {
  switch (msg.type) {
    case "getState": {
      const key = pageKey(msg.url);
      const comments = Object.values(await loadComments()).filter((c) => c.page === key);
      return { connected, project: await projectFor(msg.url), noProject: await noProjectFor(msg.url), comments };
    }
    case "getPopupState": {
      const key = pageKey(msg.url);
      const all = Object.values(await loadComments());
      const open = all.filter((c) => c.page === key && c.status !== "resolved").sort((a, b) => a.createdAt - b.createdAt);
      const resolved = all.filter((c) => c.status === "resolved").sort((a, b) => (b.resolvedAt || 0) - (a.resolvedAt || 0));
      const detected = await detectProject(msg.url);
      const noProject = await noProjectFor(msg.url);
      return { connected, detected, project: noProject ? null : detected, noProject, open, resolved };
    }
    case "setNoProject": {
      const { noProject = {} } = await chrome.storage.local.get("noProject");
      const origin = new URL(msg.url).origin;
      if (msg.value) noProject[origin] = true;
      else delete noProject[origin];
      await chrome.storage.local.set({ noProject });
      notifyTabs({ type: "bridge" });
      return { ok: true };
    }
    case "reply": {
      const c = (await loadComments())[msg.id];
      if (!c) return { ok: false };
      const thread = [...(c.thread || []), { role: "user", text: c.text }];
      if (c.answer) thread.push({ role: "agent", text: c.answer });
      const updated = await updateComment(msg.id, { thread, text: msg.text, answer: null, summary: null });
      return sendBatch(updated.pageUrl, [updated]);
    }
    case "addDraft": {
      const comments = await loadComments();
      const c = { ...msg.comment, page: pageKey(msg.comment.pageUrl), status: "draft", createdAt: Date.now() };
      comments[c.id] = c;
      await saveComments(comments);
      return c;
    }
    case "removeComment": {
      const comments = await loadComments();
      delete comments[msg.id];
      await saveComments(comments);
      await chrome.storage.local.remove([imgKey(msg.id, "before"), imgKey(msg.id, "after")]);
      return { ok: true };
    }
    case "resolve":
      tellResolved(msg.id);
      return updateComment(msg.id, { status: "resolved", resolvedAt: Date.now() });
    case "sendOne":
    case "retry": {
      const c = (await loadComments())[msg.id];
      return c ? sendBatch(c.pageUrl, [c]) : { ok: false };
    }
    case "sendDrafts": {
      const key = pageKey(msg.url);
      const drafts = Object.values(await loadComments()).filter((c) => c.page === key && c.status === "draft");
      return sendBatch(msg.url, drafts);
    }
    case "capture": {
      const comments = await loadComments();
      if (!comments[msg.id] || sender.tab?.windowId == null) return { ok: false };
      const data = await captureElement(sender.tab.windowId, msg.rect, msg.dpr || 1).catch(() => null);
      if (!data) return { ok: false };
      await chrome.storage.local.set({ [imgKey(msg.id, msg.which)]: data });
      await updateComment(msg.id, msg.which === "before" ? { hasBefore: true, beforeRect: msg.rect } : { hasAfter: true, afterRect: msg.rect });
      return { ok: true };
    }
    case "getSettings":
      return { ...(await getSettings()), bridge: connected ? bridgeInfo : null };
    case "setSetting": {
      if (!(msg.key in SETTINGS_DEFAULTS)) return { ok: false };
      await chrome.storage.local.set({ [msg.key]: msg.value });
      return { ok: true };
    }
    case "listProjects": {
      const { projects = {} } = await chrome.storage.local.get("projects");
      return Object.values(projects).sort((a, b) => b.seenAt - a.seenAt);
    }
    case "buildIt": {
      // An Ask answer from any site becomes an Edit draft in one of your projects, with the reference attached.
      const { projects = {} } = await chrome.storage.local.get("projects");
      const project = projects[msg.folder];
      if (!project) return { ok: false, error: "That project isn't known yet. Open its app once with Tweak." };
      const comments = await loadComments();
      const c = {
        id: `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        text: msg.text,
        mode: "edit",
        selector: "body",
        html: "",
        pageUrl: project.url,
        page: pageKey(project.url),
        status: "draft",
        createdAt: Date.now(),
        reference: msg.reference,
      };
      comments[c.id] = c;
      await saveComments(comments);
      await chrome.tabs.create({ url: project.url });
      return { ok: true, id: c.id };
    }
    case "retouch": {
      if (!connected) return { ok: false, error: "Retouch needs your agent. Start the bridge with npm run bridge." };
      const res = await request({ type: "retouch", url: msg.url, html: msg.html, instruction: msg.instruction }, 180000);
      return res.type === "retouched" ? { ok: true, ops: res.ops, summary: res.summary } : { ok: false, error: res.message };
    }
    case "captureViewport": {
      if (sender.tab?.windowId == null) return { ok: false };
      try {
        return { ok: true, data: await captureTab(sender.tab.windowId) };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }
    case "saveShot": {
      const { saveTo } = await getSettings();
      if (connected && saveTo !== "Downloads") {
        const res = await request({ type: "saveScreenshot", name: msg.name, data: msg.data }, 30000);
        if (res.type === "saved") return { ok: true, path: res.path, folder: res.folder, name: res.path.split(/[\\/]/).pop() };
      }
      // No bridge: fall back to the browser's Downloads folder.
      await chrome.downloads.download({ url: msg.data, filename: msg.name, conflictAction: "uniquify" });
      return { ok: true, folder: "Downloads", name: msg.name };
    }
    case "reveal":
      return request({ type: "reveal", path: msg.path });
    case "getImages": {
      const keys = [imgKey(msg.id, "before"), imgKey(msg.id, "after")];
      const got = await chrome.storage.local.get(keys);
      return { before: got[keys[0]] || null, after: got[keys[1]] || null };
    }
    case "pendingAfter": {
      // Edit comments on this page that are finished and still need their "after" picture.
      const key = pageKey(msg.url);
      return Object.values(await loadComments()).filter(
        (c) => c.page === key && c.mode !== "ask" && c.hasBefore && !c.hasAfter && (c.status === "resolved" || c.status === "done"),
      );
    }
    case "reconnect":
      // The welcome page's "Check again": don't wait out the backoff.
      retryMs = 1000;
      connect();
      return { ok: true };
    case "playgroundReset": {
      // Put the practice app back and forget the comments left on it.
      const res = await request({ type: "playgroundReset" }, 20000);
      if (res.type === "error") return { ok: false, error: res.message };
      const comments = await loadComments();
      for (const [id, c] of Object.entries(comments)) if (/^https?:\/\/(127\.0\.0\.1|localhost):47321\/playground/.test(c.pageUrl || "")) delete comments[id];
      await saveComments(comments);
      return { ok: true };
    }
    case "stop":
      await request({ type: "stop", commentId: msg.id });
      return updateComment(msg.id, { status: "failed", reason: "Stopped.", progress: null });
    default:
      return { ok: false, error: "unknown message" };
  }
}

// ---- toggle ----------------------------------------------------------------

async function toggle(tab) {
  if (tab?.id != null) chrome.tabs.sendMessage(tab.id, { type: "toggle" }).catch(() => {});
}
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "toggle-tweak") return;
  toggle(tab || (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]);
});

// After an install, update or reload, put the new content script into tabs that are already open,
// so they don't need a page reload. The new script retires the old one and reopens Tweak if it was open.
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  // Circle comes with Tweak: nobody just installed it.
  if (reason === "install" && !IN_CIRCLE) chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") });
  for (const tab of await chrome.tabs.query({ url: ["http://*/*", "https://*/*", "file://*/*"] })) {
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] }).catch(() => {});
  }
});

connect();
