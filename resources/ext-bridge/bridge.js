// A page asks which tab it is in.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message === "tab" && sender.tab) reply(sender.tab.id);
});

// Other extensions ask for tabs (see ui/ext-shim.js). Circle, which holds a
// DevTools session to this worker, gets the question through `circleCall` and
// answers with `circleReply`. It knows tabs by their DevTools target, and
// extensions by Chrome's tab id: this translates.
const waiting = new Map();
let last = 0;
const tabOf = new Map();
const targetOf = new Map();

const refresh = async () => {
  for (const { id, tabId } of await chrome.debugger.getTargets()) {
    if (tabId === undefined || tabOf.has(id)) continue;
    tabOf.set(id, tabId);
    targetOf.set(tabId, id);
  }
};
const known = async (map, key) => {
  if (!map.has(key)) await refresh();
  return map.get(key);
};
// Chrome doesn't tell the id of a tab that shows an extension's page, so such
// a tab gets one of ours, well away from Chrome's.
let ours = 2 ** 31 - 1e8;
const idOf = async (target) => {
  const id = await known(tabOf, target);
  if (id !== undefined) return id;
  const own = ours++;
  tabOf.set(target, own);
  targetOf.set(own, target);
  return own;
};
const chromeTab = async ({ target, ...tab }) => {
  return { ...tab, id: await idOf(target) };
};

// Circle adds `circleCall` as this worker starts.
const connected = async () => {
  for (let tries = 0; typeof circleCall !== "function"; tries++) {
    if (tries === 50) throw new Error("No current window");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};
const circle = async (ext, call, args) => {
  await connected();
  return new Promise((resolve, reject) => {
    const n = ++last;
    waiting.set(n, { resolve, reject });
    circleCall(JSON.stringify({ n, ext, call, args }));
  });
};
globalThis.circleReply = (n, { result, error }) => {
  const { resolve, reject } = waiting.get(n) || {};
  waiting.delete(n);
  if (error) reject?.(new Error(error));
  else resolve?.(result);
};

const target = async (id) => {
  const found = typeof id === "number" ? await known(targetOf, id) : undefined;
  if (!found) throw new Error(`No tab with id: ${id}.`);
  return found;
};
const calls = {
  async query(ext) {
    return Promise.all((await circle(ext, "query", {})).map(chromeTab));
  },
  async get(ext, { id }) {
    const wanted = await target(id);
    const tab = (await circle(ext, "query", {})).find((t) => t.target === wanted);
    if (!tab) throw new Error(`No tab with id: ${id}.`);
    return chromeTab(tab);
  },
  async create(ext, { url, active, opener }) {
    const from = typeof opener === "number" ? await target(opener) : undefined;
    return chromeTab(await circle(ext, "create", { url, active, opener: from }));
  },
  async update(ext, { id, url, active }) {
    return chromeTab(await circle(ext, "update", { id, target: await target(id), url, active }));
  },
  async remove(ext, { ids }) {
    for (const id of ids) await circle(ext, "remove", { id, target: await target(id) });
  },
  window: (ext) => circle(ext, "window", {}),
  async listen(ext, { event }) {
    await circle(ext, "listen", { event });
    const key = `${ext} ${event}`;
    await chrome.storage.local.set({ [key]: true });
  },
};
// Chrome remembers which events a background script listens to and wakes it
// for them, also after a restart, when it hasn't run yet to say so again.
chrome.storage.local.get().then((remembered) => {
  for (const key of Object.keys(remembered)) {
    const [ext, event] = key.split(" ");
    circle(ext, "listen", { event }).catch(() => chrome.storage.local.remove(key));
  }
});
chrome.runtime.onMessageExternal.addListener((message, sender, reply) => {
  const call = sender.id && Object.hasOwn(calls, message?.circle) && calls[message.circle];
  if (!call) return;
  call(sender.id, message.args || {}).then(
    (result) => reply({ result }),
    (error) => reply({ error: error.message }),
  );
  return true;
});

// Something happened to a tab: tell the extensions that asked to know. One at
// a time, so that they hear of things in order.
let queue = Promise.resolve();
globalThis.circleEvent = (event, items) => {
  queue = queue
    .then(async () => {
      for (const { ext, tab, change } of items) {
        const id = await idOf(tab.target);
        const args = {
          onCreated: async () => [await chromeTab(tab)],
          onUpdated: async () => [id, change, await chromeTab(tab)],
          onActivated: async () => [{ tabId: id, windowId: tab.windowId }],
          onRemoved: async () => [id, { windowId: tab.windowId, isWindowClosing: false }],
        }[event];
        chrome.runtime.sendMessage(ext, { circleEvent: event, args: await args() }).catch(() => {});
      }
      if (event === "onRemoved") {
        for (const { tab } of items) {
          targetOf.delete(tabOf.get(tab.target));
          tabOf.delete(tab.target);
        }
      }
    })
    .catch((error) => console.error(error));
};
