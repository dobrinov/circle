// Runs in an extension's background script and pages before their own code.
// Circle's tabs aren't in Chrome windows, so Chromium's `chrome.tabs` can't
// open, find or switch them: ask Circle instead, through its bridge
// extension. Calls that take a tab's id and act on its page, such as
// `tabs.sendMessage`, work as they are.
((BRIDGE) => {
  const patch = (chrome) => {
    const { tabs, windows, runtime } = chrome;
    if (!tabs || !runtime?.sendMessage) return;
    const send = runtime.sendMessage.bind(runtime);
    const ask = async (call, args = {}) => {
      let answer;
      for (let tries = 0; ; tries++) {
        try {
          answer = await send(BRIDGE, { circle: call, args });
          break;
        } catch (error) {
          // While Circle starts, the bridge may not be there yet.
          if (tries === 20) throw error;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      if (!answer || answer.error) throw new Error(answer?.error || "No current window");
      return answer.result;
    };

    const replace = (object, name, value) => {
      try {
        object[name] = value;
      } catch {}
      if (object[name] !== value) {
        try {
          Object.defineProperty(object, name, { value, configurable: true, writable: true });
        } catch {}
      }
    };
    // Both styles: a callback last, or a promise. A callback finds what went
    // wrong in `runtime.lastError`, which only Chromium can set: a call that
    // is bound to fail sets it.
    const api = (fn) =>
      function (...args) {
        const callback = typeof args[args.length - 1] === "function" ? args.pop() : null;
        const promise = (async () => fn(...args))();
        if (!callback) return promise;
        promise.then(
          (value) => callback(value),
          () => getTab(NO_TAB, () => callback()),
        );
      };
    const getTab = tabs.get.bind(tabs);
    const NO_TAB = 2 ** 31 - 1;

    // Match patterns: <all_urls>, *://*.example.com/*, https://example.com/path*.
    const glob = (text) =>
      new RegExp("^" + String(text).split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
    const matchesPattern = (pattern, url) => {
      if (pattern === "<all_urls>") return /^(https?|wss?|ftp|file):/.test(url);
      const m = /^(\*|[a-z-]+):\/\/(\*|\*\.[^/*]+|[^/*]+)?(\/.*)$/.exec(pattern);
      if (!m) return false;
      const [, scheme, host = "", path] = m;
      let u;
      try {
        u = new URL(url);
      } catch {
        return false;
      }
      const proto = u.protocol.slice(0, -1);
      if (scheme === "*" ? !["http", "https"].includes(proto) : scheme !== proto) return false;
      if (host && host !== "*") {
        const base = host.startsWith("*.") ? host.slice(2) : null;
        if (base ? u.hostname !== base && !u.hostname.endsWith("." + base) : u.host !== host && u.hostname !== host) return false;
      }
      return glob(path).test(u.pathname + u.search);
    };
    const matches = (tab, query) =>
      Object.entries(query).every(([key, value]) => {
        if (value === undefined || value === null) return true;
        switch (key) {
          case "currentWindow":
          case "lastFocusedWindow":
            return value === true;
          case "windowId":
            return value === tab.windowId || value === (windows?.WINDOW_ID_CURRENT ?? -2);
          case "windowType":
            return value === "normal";
          case "muted":
            return value === tab.mutedInfo.muted;
          case "url":
            return tab.url !== undefined && [value].flat().some((p) => matchesPattern(p, tab.url));
          case "title":
            return tab.title !== undefined && glob(value).test(tab.title);
          case "active":
          case "audible":
          case "autoDiscardable":
          case "discarded":
          case "frozen":
          case "groupId":
          case "highlighted":
          case "index":
          case "pinned":
          case "status":
            return value === tab[key];
          default:
            return true;
        }
      });

    const absolute = (url) => {
      try {
        return new URL(url, runtime.getURL("/")).href;
      } catch {
        throw new Error(`Invalid url: "${url}".`);
      }
    };
    const all = () => ask("query");
    const activeTab = async () => (await all()).find((t) => t.active);
    const create = ({ url, active, selected, openerTabId } = {}) =>
      ask("create", {
        url: url ? absolute(url) : "about:blank",
        active: active ?? selected ?? true,
        opener: openerTabId,
      });
    replace(tabs, "query", api(async (query = {}) => (await all()).filter((t) => matches(t, query))));
    replace(tabs, "get", api((id) => ask("get", { id })));
    replace(tabs, "create", api(create));
    if (globalThis.document) {
      const current = tabs.getCurrent?.bind(tabs);
      replace(tabs, "getCurrent", api(async () =>
        (await all()).find((t) => t.url === location.href) ?? current?.().catch(() => undefined)));
    }
    replace(tabs, "update", api(async (...args) => {
      const id = typeof args[0] === "number" ? args[0] : (await activeTab())?.id;
      const { url, active, selected, highlighted } = args.find((a) => a && typeof a === "object") || {};
      return ask("update", { id, url: url === undefined ? undefined : absolute(url), active: active ?? selected ?? highlighted });
    }));
    replace(tabs, "remove", api(async (ids) => {
      await ask("remove", { ids: [ids].flat() });
    }));

    // Circle has one window, as far as extensions can tell.
    if (windows) {
      const win = async (options) => {
        const w = await ask("window");
        return options?.populate ? { ...w, tabs: await all() } : w;
      };
      const pick = (args) => args.find((a) => a && typeof a === "object");
      replace(windows, "get", api((...args) => win(pick(args))));
      replace(windows, "getCurrent", api(win));
      replace(windows, "getLastFocused", api(win));
      replace(windows, "getAll", api(async (options) => [await win(options)]));
      replace(windows, "update", api(() => win()));
      replace(windows, "create", api(async (data = {}) => {
        const opened = [];
        for (const url of [data.url ?? "about:blank"].flat()) opened.push(await create({ url }));
        return { ...(await win()), tabs: opened };
      }));
    }

    const manifest = runtime.getManifest();
    const options = manifest.options_ui?.page || manifest.options_page;
    if (options) {
      replace(runtime, "openOptionsPage", api(async () => {
        await create({ url: options });
      }));
    }

    // Tab events come as messages from the bridge, which also wake a
    // background script that has gone to sleep.
    const listeners = {};
    let listening = false;
    const external = runtime.onMessageExternal;
    const addExternal = external?.addListener.bind(external);
    const listen = (name) => {
      if (!listening) {
        listening = true;
        addExternal?.((message, sender) => {
          if (sender.id !== BRIDGE || !message?.circleEvent) return;
          for (const fn of [...(listeners[message.circleEvent] || [])]) {
            try {
              fn(...message.args);
            } catch (error) {
              console.error(error);
            }
          }
        });
      }
      ask("listen", { event: name }).catch(() => {});
    };
    for (const name of ["onCreated", "onUpdated", "onRemoved", "onActivated"]) {
      const event = tabs[name];
      if (!event) continue;
      const set = (listeners[name] = new Set());
      replace(event, "addListener", (fn) => {
        set.add(fn);
        listen(name);
      });
      replace(event, "removeListener", (fn) => void set.delete(fn));
      replace(event, "hasListener", (fn) => set.has(fn));
      replace(event, "hasListeners", () => set.size > 0);
    }
    // The extension's own listeners don't get to see those messages.
    if (addExternal) {
      const wrapped = new Map();
      const removeExternal = external.removeListener.bind(external);
      replace(external, "addListener", (fn) => {
        if (wrapped.has(fn)) return;
        const own = (message, sender, reply) => (sender.id === BRIDGE ? undefined : fn(message, sender, reply));
        wrapped.set(fn, own);
        addExternal(own);
      });
      replace(external, "removeListener", (fn) => {
        const own = wrapped.get(fn);
        wrapped.delete(fn);
        if (own) removeExternal(own);
      });
      replace(external, "hasListener", (fn) => wrapped.has(fn));
    }
  };

  // This runs before Chromium has added its functions, which it does to the
  // object it finds here. The first to look at it after that is the extension.
  const done = new WeakSet();
  for (const name of ["chrome", "browser"]) {
    const existing = Object.getOwnPropertyDescriptor(globalThis, name);
    if (existing && !existing.configurable) continue;
    const object = existing?.value ?? {};
    const settle = (value) =>
      Object.defineProperty(globalThis, name, { value, configurable: true, enumerable: true, writable: true });
    Object.defineProperty(globalThis, name, {
      configurable: true,
      enumerable: true,
      get() {
        if (Object.hasOwn(object, "runtime")) {
          settle(object);
          try {
            // Both names lead to the same functions.
            if (!done.has(object.tabs)) {
              done.add(object.tabs);
              patch(object);
            }
          } catch (error) {
            console.warn("Circle couldn't set up chrome.tabs", error);
          }
        }
        return object;
      },
      set: settle,
    });
  }
})
