// An agent's changes for the person to review: the diff, comments on its
// lines, and the answer that goes back to the agent. What was said is kept by
// Circle (src/review.rs); this page draws it and asks for changes to it.
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = circle.esc;
  const id = new URLSearchParams(location.search).get("id") || "";
  const API = `circle://ui/api/review?id=${encodeURIComponent(id)}`;
  // Longer files start folded.
  const LONG = 1500;
  // With more lines than this in all, files are drawn when they come near.
  const MANY = 6000;

  let state = null;
  let files = [];
  let round = 0;
  let drafts = []; // comments being written
  let nextDraft = 1;
  let ending = null; // the answer being given: "approved" or "changes_requested"
  let split = false;
  const folded = new Map(); // by path, once the person chose
  try { split = localStorage.getItem("review-view") === "two"; } catch {}

  // ----- The patch -----

  const unquote = (name) => {
    name = name.replace(/\t.*$/, "");
    if (!/^".*"$/.test(name)) return name;
    return name.slice(1, -1).replace(/\\([\\"tn])/g, (_, c) => ({ t: "\t", n: "\n" })[c] || c);
  };
  const bare = (name) => unquote(name).replace(/^[ab]\//, "");

  function parse(patch) {
    const files = [];
    let file = null;
    let left = [0, 0]; // lines the current hunk still has, old and new
    let old = 0, now = 0;
    const start = (path) => files.push((file = { path, from: "", tags: [], rows: [], plus: 0, minus: 0 }));
    const lines = patch.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (left[0] > 0 || left[1] > 0) {
        const t = line[0] || " ";
        const s = line.slice(1).replace(/\r$/, "");
        if (t === "+") { file.rows.push({ t, n: now++, s }); file.plus++; left[1]--; }
        else if (t === "-") { file.rows.push({ t, o: old++, s }); file.minus++; left[0]--; }
        else if (t === " ") { file.rows.push({ t, o: old++, n: now++, s }); left[0]--; left[1]--; }
        continue;
      }
      let m;
      if (line.startsWith("diff --git ")) {
        m = / "?b\/(.*?)"?$/.exec(line.slice(line.lastIndexOf(" b/") >= 0 ? line.lastIndexOf(" b/") : 0));
        start(m ? m[1] : line.slice(11));
        file.git = true;
      } else if (line.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ")) {
        const [a, b] = [line.slice(4), lines[++i].slice(4)];
        if (!file?.git || file.rows.length) start("");
        file.path = b.startsWith("/dev/null") ? bare(a) : bare(b);
        if (!file.git && a.startsWith("/dev/null")) file.tags.push("New");
        if (!file.git && b.startsWith("/dev/null")) file.tags.push("Deleted");
      } else if (file && (m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)/.exec(line))) {
        old = +m[1]; now = +m[3];
        left = [+(m[2] ?? 1), +(m[4] ?? 1)];
        file.rows.push({ t: "@", s: m[5], o: old, n: now });
      } else if (!file) continue;
      else if (line.startsWith("new file")) file.tags.push("New");
      else if (line.startsWith("deleted file")) file.tags.push("Deleted");
      else if (line.startsWith("rename from ")) { file.from = unquote(line.slice(12)); file.tags.push("Renamed"); }
      else if (line.startsWith("rename to ")) file.path = unquote(line.slice(10));
      else if (line.startsWith("Binary files ") || line === "GIT binary patch") file.binary = true;
      else if (line.startsWith("new mode ")) file.tags.push("Mode " + line.slice(9));
    }
    return files;
  }

  // ----- Filters: which files to show -----

  // In a filter, "#" starts a remark. Those a person hasn't changed follow
  // this list as it gets better.
  const READY = {
    Database: `# SQL and migrations, any tool
db/
database/
migrations/
migration/
migrate/
seeds/
seeders/
*.sql
*.psql
*.pgsql
*.ddl
*.dbml
# Models: Rails, Django, Laravel, SQLAlchemy, Sequelize, Mongoose
models/
models.py
managers.py
schema.rb
alembic/
alembic.ini
# Prisma, Drizzle, TypeORM, Knex
prisma/
*.prisma
drizzle/
drizzle.config.*
*.entity.*
knexfile.*
ormconfig.*
# Spring, JPA, MyBatis, Liquibase, .NET
entity/
entities/
repository/
repositories/
dao/
*Entity.java
*Entity.kt
*Repository.*
*Dao.*
*Mapper.xml
db.changelog*
*DbContext.cs
# Go, Rust, Elixir
sqlc.*
**/ent/schema/
diesel.toml
schema.rs
.sqlx/
**/priv/repo/
# Cassandra, Neo4j, Firestore, dbt
*.cql
*.cypher
firestore.*
dbt_project.yml
# Not in the interface
!*.tsx
!*.jsx
!*.vue
!*.svelte`,
    API: `# OpenAPI, AsyncAPI, GraphQL, gRPC and others
openapi*
swagger*
*.openapi.*
asyncapi*
*.graphql
*.graphqls
*.gql
*.proto
buf.yaml
*.thrift
*.avsc
*.wsdl
*.raml
*.smithy
*.tsp
*.postman_collection.json
# Any framework
api/
apis/
graphql/
grpc/
rpc/
trpc/
webhooks/
endpoints/
controller/
controllers/
handler/
handlers/
resolvers/
routes/
routers/
routes.*
*Controller.*
*Endpoint.*
*Endpoints.*
*_handler.*
*_handlers.*
# Rails
**/config/routes/
serializers/
*.jbuilder
# Django, Flask, FastAPI
urls.py
views.py
viewsets.py
serializers.py
schemas.py
blueprints/
# Laravel
**/app/Http/
# Express, NestJS
*.router.*
*.resolver.*
*.dto.*
dto/
# Next.js, SvelteKit
route.ts
route.js
+server.*
+page.server.*
# Spring, Go, Rust, Phoenix
*Resource.java
router.go
router.rs
router.ex
# Not in the interface (and Rails' Stimulus controllers)
!**/javascript/
!*.tsx
!*.jsx
!*.vue
!*.svelte`,
    Interface: `components/
views/
pages/
layouts/
templates/
widgets/
ui/
styles/
assets/
**/app/javascript/
**/res/layout/
*.html
*.css
*.scss
*.sass
*.less
*.tsx
*.jsx
*.vue
*.svelte
*.astro
*.erb
*.haml
*.slim
*.heex
*.blade.php
*.twig
*.cshtml
*.razor
*.hbs
*.ejs
*.pug
*.storyboard
*.xib
!*.jbuilder
!**/pages/api/
!views.py`,
    Tests: `test/
tests/
spec/
specs/
__tests__/
__mocks__/
e2e/
cypress/
playwright/
testdata/
fixtures/
*.test.*
*.spec.*
*.cy.*
*_test.*
*_spec.*
test_*.py
conftest.py
*Test.java
*Tests.java
*IT.java
*Test.kt
*Test.php
*Test.cs
*Tests.cs
*Tests.swift
*.feature`,
    Generated: `# Locks
*.lock
*-lock.*
bun.lockb
go.sum
packages.lock.json
# Built, copied or generated
dist/
vendor/
node_modules/
generated/
__generated__/
__snapshots__/
*.snap
*.map
*.min.*
*.generated.*
*.gen.*
*_generated.*
*.pb.go
*_pb2.py
*_pb2_grpc.py
*.g.dart
*.freezed.dart
*.Designer.cs
**/sorbet/rbi/`,
    Infrastructure: `Dockerfile*
*.dockerfile
docker-compose*
compose.yml
compose.yaml
*.tf
*.tfvars
terraform/
k8s/
kubernetes/
helm/
Chart.yaml
ansible/
.github/
.gitlab-ci.yml
.circleci/
Jenkinsfile
Procfile
nginx*
.env*
serverless.yml
fly.toml
vercel.json`,
    Docs: `docs/
doc/
*.md
*.mdx
*.rst
*.adoc
*.txt
!requirements*.txt
!CMakeLists.txt`,
  };
  const ready = (name) => ({ name, ready: name, patterns: READY[name], use: "" });
  let filters = Object.keys(READY).map(ready); // use: "only" shows its files, "hide" hides them
  let managing = false; // the list of filters to change, not what to show
  let editing = null; // { at, name, patterns }
  let shown = new Set(); // paths

  /// "db/" is a folder anywhere, "*.sql" a file's name, "app/api/**" a place
  /// from the top, and "!" before one makes an exception.
  function matcher(patterns) {
    const yes = [], no = [];
    for (let p of patterns.replace(/^\s*#.*$/gm, "").split(/[\s,]+/)) {
      const list = p.startsWith("!") ? no : yes;
      p = p.replace(/^!/, "").replace(/^\.\//, "");
      if (!p) continue;
      const folder = p.endsWith("/");
      const rooted = p.replace(/\/$/, "").includes("/");
      const re = p.replace(/^\/|\/$/g, "").replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (c) => ({ "**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]" })[c] || "\\" + c);
      list.push(new RegExp(`${rooted ? "^" : "(?:^|/)"}${re}${folder ? "/" : "(?:/|$)"}`, "i"));
    }
    return (path) => yes.some((r) => r.test(path)) && !no.some((r) => r.test(path));
  }

  function choose() {
    const pick = (use) => filters.filter((f) => f.use === use).map((f) => matcher(f.patterns));
    const [only, hide] = [pick("only"), pick("hide")];
    shown = new Set(
      files
        .map((f) => f.path)
        .filter((path) => (!only.length || only.some((m) => m(path))) && !hide.some((m) => m(path))
          // What is being talked about stays.
          || state.threads.some((t) => t.file === path && !t.resolved) || drafts.some((d) => d.file === path)),
    );
  }
  const unseen = () => files.filter((f) => !shown.has(f.path)).map((f) => f.path);

  async function filtersFrom(list) {
    const url = "circle://ui/api/review-filters";
    if (!list) {
      const saved = await fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (Array.isArray(saved)) filters = saved.map((f) => (READY[f.ready] && !f.patterns ? { ...f, patterns: READY[f.ready] } : f));
      return;
    }
    filters = list;
    draw();
    await fetch(url, { method: "POST", body: JSON.stringify(list.map((f) => (f.patterns === READY[f.ready] ? { ...f, patterns: "" } : f))) }).catch(() => {});
  }

  const missing = () => Object.keys(READY).filter((name) => !filters.some((f) => f.ready === name));

  function drawFilters() {
    const matches = (patterns) => { const m = matcher(patterns); return files.filter((f) => m(f.path)).length; };
    if (editing) {
      const n = matches(editing.patterns);
      const line = `Matches ${n === 1 ? "1 file" : `${n} files`} here.`;
      // Not drawn again while someone types in it.
      if ($("edit")) { $("matches").textContent = line; $("edit").querySelector(".primary").disabled = !editing.name.trim() || !editing.patterns.trim(); return; }
      $("filters").innerHTML = `<div id="edit"><input id="f-name" placeholder="Name" maxlength="40" aria-label="Filter name" value="${esc(editing.name)}">
        <textarea id="f-patterns" spellcheck="false" aria-label="Patterns" placeholder="db/&#10;*.sql&#10;app/api/**&#10;!*.lock">${esc(editing.patterns)}</textarea>
        <p id="matches">${line}</p><p>One per line. <code>db/</code> is a folder anywhere, <code>*.sql</code> a file name, <code>app/api/**</code> a path from the top. <code>!</code> makes an exception.</p>
        <div class="row">${READY[filters[editing.at]?.ready] ? '<button class="quiet" data-filter="reset" title="Back to how it came with Circle">Reset</button>' : ""}${editing.at >= 0 ? '<button class="quiet" data-filter="delete">Delete</button>' : ""}<span class="grow"></span><button class="button" data-filter="cancel">Cancel</button><button class="button primary" data-filter="save"${editing.name.trim() && editing.patterns.trim() ? "" : " disabled"}>Save</button></div></div>`;
      $("f-name").focus();
      return;
    }
    if (managing) {
      $("filters").innerHTML = `<h2><span>Filters</span><button data-filter="done">Done</button></h2>`
        + filters.map((f, i) => `<button data-at="${i}" data-filter="edit" title="Edit ${esc(f.name)}"><span class="name"><b>${esc(f.name)}</b></span><small>${matches(f.patterns)}</small></button>`).join("")
        + `<button class="more" data-filter="new">New filter</button>`
        + (missing().length ? `<button class="more" data-filter="ready">Bring back ${esc(missing().join(", "))}</button>` : "");
      return;
    }
    const rows = filters.map((f, i) => {
      const n = matches(f.patterns);
      // One without files here says nothing, unless it hides all the others.
      if (!n && f.use !== "only") return "";
      return `<div class="show" data-at="${i}"><label><input type="checkbox" data-filter="flip"${ticked(f) ? " checked" : ""} /><span>${esc(f.name)}</span></label><button data-filter="only" title="Show only these files" aria-label="Show only ${esc(f.name)}">Only</button><small>${n}</small></div>`;
    }).join("");
    const html = `<h2><span>Show</span>${shown.size < files.length ? '<button data-filter="clear">Show all</button>' : ""}</h2>${rows}<button class="more" data-filter="manage">Edit filters</button>`;
    // The box that was just ticked keeps the keyboard.
    const at = document.activeElement?.closest?.("#filters [data-at]")?.dataset.at;
    $("filters").innerHTML = html;
    if (at) $("filters").querySelector(`[data-at="${at}"] input`)?.focus();
  }

  // A tick means its files show. With "only", those are the only ones.
  const onlySome = () => filters.some((f) => f.use === "only");
  const ticked = (f) => (onlySome() ? f.use === "only" : f.use !== "hide");
  function flip(at) {
    const only = onlySome();
    const next = filters.map((f, i) => (i !== at ? f : { ...f, use: only ? (f.use === "only" ? "" : "only") : f.use === "hide" ? "" : "hide" }));
    // The last tick is gone: nothing they match shows.
    if (only && !next.some((f) => f.use === "only")) return next.map((f) => ({ ...f, use: "hide" }));
    return next;
  }

  $("filters").addEventListener("click", (e) => {
    const what = e.target.closest("[data-filter]")?.dataset.filter;
    if (!what) return;
    const at = +(e.target.closest("[data-at]")?.dataset.at ?? -1);
    switch (what) {
      case "flip": filtersFrom(flip(at)); break;
      case "only": filtersFrom(filters.map((f, i) => ({ ...f, use: i === at ? "only" : "" }))); break;
      case "manage": case "done": managing = what === "manage"; drawFilters(); break;
      case "clear": filtersFrom(filters.map((f) => ({ ...f, use: "" }))); break;
      case "ready": editing = null; filtersFrom([...filters, ...missing().map(ready)]); break;
      case "reset": editing.patterns = $("f-patterns").value = READY[filters[editing.at].ready]; drawFilters(); break;
      case "new": editing = { at: -1, name: "", patterns: "" }; drawFilters(); break;
      case "edit": editing = { at, name: filters[at].name, patterns: filters[at].patterns }; drawFilters(); break;
      case "cancel": editing = null; drawFilters(); break;
      case "delete": { const gone = editing.at; editing = null; filtersFrom(filters.filter((_, i) => i !== gone)); break; }
      case "save": {
        const { at, name, patterns } = editing;
        editing = null;
        const next = { name: name.trim(), patterns: patterns.trim() };
        // A new one is made to be used.
        filtersFrom(at < 0 ? [...filters, { ...next, use: "only" }] : filters.map((f, i) => (i === at ? { ...f, ...next } : f)));
      }
    }
  });

  // ----- Colors in the code -----

  const WORDS = new Set("abstract as async await begin bool break case catch char class const continue crate debugger def default defer del delete do done double elif else elsif end ensure enum export extends extern false fi final finally float fn for foreach from func function get global go if impl implements import in include instanceof int interface is lambda let long loop match mod module move mut namespace new nil none not null of or and package pass private protected pub public raise readonly ref require rescue return self set short static string struct super switch template then this throw throws trait true try type typedef typeof undefined union unless unsafe until use using val var virtual void when where while with yield None True False".split(" "));
  const HASH = /\.(py|rb|sh|bash|zsh|ya?ml|toml|conf|r|pl|ex|exs|tf|cmake|mk)$|(^|\/)(Makefile|Dockerfile|Gemfile|Rakefile)$/i;
  const DASH = /\.(sql|lua|hs|elm)$/i;
  const PLAIN = /\.(md|markdown|txt|csv|log|lock)$/i;
  const MARKUP = /\.(html?|xml|svg|vue|erb)$/i;

  function colors(path) {
    if (PLAIN.test(path)) return null;
    const rest = HASH.test(path) ? "#.*" : DASH.test(path) ? "--.*" : MARKUP.test(path) ? "<!--.*?(?:-->|$)" : "\\/\\/.*|\\/\\*.*?(?:\\*\\/|$)";
    return new RegExp(`(${rest})|("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|\`(?:[^\`\\\\]|\\\\.)*\`)|(\\b\\d[\\w.]*)|([A-Za-z_$][\\w$]*)`, "g");
  }

  /// The line as HTML, with the part that changed marked.
  function paint(row, regex, inside) {
    const parts = [];
    let at = 0;
    const text = row.s;
    const put = (cls, s) => s && parts.push([cls, s]);
    if (regex && text.length < 2000) {
      if (inside.on) {
        const end = text.indexOf("*/");
        at = end < 0 ? text.length : end + 2;
        put("c", text.slice(0, at));
        inside.on = end < 0;
      }
      regex.lastIndex = at;
      for (let m; (m = regex.exec(text)); ) {
        const cls = m[1] ? "c" : m[2] ? "s" : m[3] ? "n" : WORDS.has(m[4]) ? "k" : "";
        if (m[1]?.startsWith("/*") && !m[1].endsWith("*/")) inside.on = true;
        put("", text.slice(at, m.index));
        put(cls, m[0]);
        at = regex.lastIndex;
      }
    }
    put("", text.slice(at));
    const [from, to] = row.mark || [0, 0];
    let pos = 0, html = "";
    for (const [cls, s] of parts) {
      const cut = (a, b, marked) => {
        const piece = esc(s.slice(Math.max(0, a - pos), Math.max(0, b - pos)));
        return piece && (marked ? `<mark>${piece}</mark>` : piece);
      };
      const inner = to > from ? cut(pos, from, false) + cut(Math.max(from, pos), to, true) + cut(Math.max(to, pos), pos + s.length, false) : esc(s);
      html += cls ? `<span class="${cls}">${inner}</span>` : inner;
      pos += s.length;
    }
    return html;
  }

  function prepare(file) {
    file.ready = true;
    const rows = file.rows;
    // Lines that were replaced one for one: what is different in them.
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].t !== "-") continue;
      let a = i, b;
      while (rows[a]?.t === "-") a++;
      for (b = a; rows[b]?.t === "+"; ) b++;
      if (b - a === a - i) {
        for (let k = 0; k < a - i; k++) {
          const [x, y] = [rows[i + k], rows[a + k]];
          const most = Math.min(x.s.length, y.s.length);
          let head = 0, tail = 0;
          while (head < most && x.s[head] === y.s[head]) head++;
          while (tail < most - head && x.s.at(-1 - tail) === y.s.at(-1 - tail)) tail++;
          // Whole words.
          const word = /[\w$]/;
          while (head > 0 && word.test(x.s[head - 1]) && (word.test(x.s[head] || "") || word.test(y.s[head] || ""))) head--;
          while (tail > 0 && word.test(x.s.at(-tail)) && (word.test(x.s.at(-1 - tail) || "") || word.test(y.s.at(-1 - tail) || ""))) tail--;
          const same = x.s.slice(0, head).trim().length + x.s.slice(x.s.length - tail).trim().length;
          if (same * 3 < Math.max(x.s.trim().length, y.s.trim().length)) continue;
          x.mark = [head, x.s.length - tail];
          y.mark = [head, y.s.length - tail];
        }
      }
      i = b - 1;
    }
    const regex = colors(file.path);
    const block = !HASH.test(file.path) && !DASH.test(file.path) && !MARKUP.test(file.path);
    let was = { on: false }, is = { on: false };
    for (const row of rows) {
      if (row.t === "@") { was = { on: false }; is = { on: false }; continue; }
      if (row.t === " ") was.on = is.on;
      row.html = paint(row, regex, block ? (row.t === "-" ? was : is) : { on: false });
      if (row.t === " ") was.on = is.on;
    }
  }

  // ----- Where comments are -----

  const number = (row, side) => (side === "old" ? row.o : row.n);
  const has = (row, side) => row.t === " " || row.t === (side === "old" ? "-" : "+");

  /// The rows a comment is about, as they are now: [first, last], or null.
  function locate(file, item) {
    if (!item.lines) return null;
    const rows = file.rows.map((row, i) => [row, i]).filter(([row]) => has(row, item.side));
    const [first, last] = item.lines;
    if (item.round === round) {
      const found = rows.filter(([row]) => number(row, item.side) >= first && number(row, item.side) <= last);
      return found.length ? [found[0][1], found.at(-1)[1]] : null;
    }
    // The code moved: find it again, as near as possible.
    const code = item.code.split("\n");
    if (!item.code.trim()) return null;
    let best = null;
    for (let k = 0; k + code.length <= rows.length; k++) {
      if (!code.every((s, j) => rows[k + j][0].s === s)) continue;
      const off = Math.abs(number(rows[k][0], item.side) - first);
      if (!best || off < best.off) best = { off, at: [rows[k][1], rows[k + code.length - 1][1]] };
    }
    return best && best.at;
  }

  const span = (lines) => (lines[0] === lines[1] ? `line ${lines[0]}` : `lines ${lines[0]}–${lines[1]}`);
  const rich = (text) => esc(text).replace(/`([^`\n]+)`/g, "<code>$1</code>");
  const waiting = (t) => !t.resolved && t.messages.some((m) => !m.agent && (!m.sent || m.asks));

  const editor = (d) => `<div class="thread" data-draft="${d.key}">
      ${d.kind === "new" && d.lines ? `<div class="where">On ${d.side === "old" ? "removed " : ""}${span(d.lines)}</div>` : ""}
      <textarea placeholder="${d.kind === "reply" ? "Reply" : "What should change, or what isn't clear?"}" aria-label="Comment">${esc(d.text)}</textarea>
      <div class="row"><span class="grow"></span><button class="button" data-do="cancel">Cancel</button>${d.kind === "edit" || state.verdict ? "" : `<button class="button" data-do="ask" title="The agent answers here while you go on reviewing (⇧⌘↩)"${d.text.trim() ? "" : " disabled"}>Ask now</button>`}<button class="button primary" data-do="save" title="⌘↩"${d.text.trim() ? "" : " disabled"}>${d.kind === "edit" ? "Save" : d.kind === "reply" ? "Reply" : "Add comment"}</button></div>
    </div>`;

  const status = (m) =>
    m.agent ? ""
    : m.asks ? ` <small>· ${m.sent ? "the agent is on it" : state.listening ? "asking" : "the agent isn't waiting now, tell it that you have a question"}</small>`
    : m.sent ? "" : " <small>· not sent yet</small>";

  function thread(t, lost) {
    const draft = drafts.find((d) => d.thread === t.id);
    if (t.resolved && !draft) return `<div class="thread done" data-thread="${t.id}"><span>Resolved: ${esc(t.messages[0].text)}</span><button class="quiet" data-do="reopen">Reopen</button></div>`;
    const last = t.messages.at(-1);
    const mine = !last.agent && !last.sent;
    const says = t.messages
      .map((m, i) => (draft?.kind === "edit" && i === t.messages.length - 1 ? "" : `<div class="says"><b>${m.agent ? "Agent" : "You"}${status(m)}</b><div>${rich(m.text)}</div></div>`))
      .join("");
    const links = draft ? "" : `<div class="links">${mine ? '<button class="quiet" data-do="edit">Edit</button><button class="quiet" data-do="delete">Delete</button>' : '<button class="quiet" data-do="reply">Reply</button>'}${t.messages.some((m) => m.sent) ? '<button class="quiet" data-do="resolve">Resolve</button>' : ""}</div>`;
    return `<div class="thread" data-thread="${t.id}">${lost && t.lines ? `<div class="where">${state.round > t.round ? "This code has changed since. It was" : "On"} ${span(t.lines)}:</div><pre>${esc(t.code)}</pre>` : ""}${says}${links}</div>${draft ? editor(draft) : ""}`;
  }

  // ----- Drawing -----

  const isShut = (f) => folded.get(f.path) ?? (state.viewed.includes(f.path) || f.rows.length > LONG);
  const CHEVRON = '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M3 1l4 4-4 4"/></svg>';

  const near = new Set(); // paths
  let many = false;
  const watcher = new IntersectionObserver((entries) => {
    const come = entries.filter((e) => e.isIntersecting).map((e) => +e.target.dataset.file).filter((i) => files[i] && !near.has(files[i].path));
    if (!come.length) return;
    keepingFocus(() => {
      for (const i of come) {
        near.add(files[i].path);
        drawFile(i);
      }
    });
  }, { rootMargin: "1500px 0px" });

  function body(file) {
    const after = new Map();
    const top = [];
    const add = (at, html) => (at ? after.set(at[1], (after.get(at[1]) || "") + html) : top.push(html));
    for (const t of state.threads) if (t.file === file.path) { const at = locate(file, t); add(at, thread(t, !at)); }
    for (const d of drafts) if (d.kind === "new" && d.file === file.path) add(locate(file, d), editor(d));
    const head = top.length ? `<div class="talk">${top.join("")}</div>` : "";
    if (isShut(file)) return "";
    if (many && !near.has(file.path)) return `<div style="height:${file.rows.length * 20}px"></div>`;
    if (!file.ready) prepare(file);
    if (file.binary) return `${head}<div class="nothing">A binary file, which can't be shown here.</div>`;
    if (!file.rows.length) return `${head}<div class="nothing">Nothing in it changed.</div>`;

    const cls = { "+": "a", "-": "d", " ": "" };
    const no = (row, i, n) => `<td class="no ${cls[row.t]}" data-i="${i}" data-n="${n ?? ""}"></td>`;
    const code = (row, i) => `<td class="code ${cls[row.t]}" data-i="${i}" data-s="${row.t === "-" ? "−" : row.t}"><button class="plusone" data-i="${i}" aria-label="Comment on this line">+</button>${row.html}</td>`;
    const hunk = (row) => `<tr class="hunk"><td colspan="${split ? 4 : 3}">${row.s ? esc(row.s) : `Line ${row.n || row.o}`}</td></tr>`;
    const talk = (i) => (after.has(i) ? `<tr><td colspan="${split ? 4 : 3}"><div class="talk">${after.get(i)}</div></td></tr>` : "");
    const rows = file.rows;
    let html = "";
    if (!split) {
      rows.forEach((row, i) => {
        html += row.t === "@" ? hunk(row) : `<tr class="line">${no(row, i, row.o)}${no(row, i, row.n)}${code(row, i)}</tr>${talk(i)}`;
      });
      return `${head}<table><colgroup><col class="no"><col class="no"><col></colgroup>${html}</table>`;
    }
    const none = '<td class="no none"></td><td class="none"></td>';
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].t === "@") { html += hunk(rows[i]); continue; }
      if (rows[i].t === " ") {
        html += `<tr class="line">${no(rows[i], i, rows[i].o)}${code(rows[i], i)}${no(rows[i], i, rows[i].n)}${code(rows[i], i)}</tr>${talk(i)}`;
        continue;
      }
      let a = i, b;
      while (rows[a]?.t === "-") a++;
      for (b = a; rows[b]?.t === "+"; ) b++;
      for (let k = 0; k < Math.max(a - i, b - a); k++) {
        const [l, r] = [i + k < a ? i + k : -1, a + k < b ? a + k : -1];
        html += `<tr class="line">${l < 0 ? none : no(rows[l], l, rows[l].o) + code(rows[l], l)}${r < 0 ? none : no(rows[r], r, rows[r].n) + code(rows[r], r)}</tr>${talk(l)}${talk(r)}`;
      }
      i = b - 1;
    }
    return `${head}<table><colgroup><col class="no"><col><col class="no"><col></colgroup>${html}</table>`;
  }

  function fileHtml(file, index) {
    const sums = `${file.plus ? `<span class="plus">+${file.plus}</span>` : ""} ${file.minus ? `<span class="minus">−${file.minus}</span>` : ""}`;
    return `<div class="head"><button class="fold" data-do="fold" aria-expanded="${!isShut(file)}">${CHEVRON}<span class="path" title="${esc(file.path)}">${file.from ? `${esc(file.from)} → ` : ""}${esc(file.path)}</span>${file.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}<span>${sums}</span></button>
      <button class="quiet" data-do="file-comment">Comment</button>
      <label><input type="checkbox" data-do="viewed"${state.viewed.includes(file.path) ? " checked" : ""}> Looked at</label></div>${body(file)}`;
  }

  function drawFile(index) {
    const el = $("diff").children[index];
    el.hidden = !shown.has(files[index].path);
    if (el.hidden) return void (el.innerHTML = "");
    el.classList.toggle("shut", isShut(files[index]));
    el.innerHTML = fileHtml(files[index], index);
  }

  function drawList() {
    const q = $("filter").value.trim().toLowerCase();
    $("files").innerHTML = files
      .map((f, i) => {
        if (!shown.has(f.path) || (q && !f.path.toLowerCase().includes(q))) return "";
        const cut = f.path.lastIndexOf("/");
        const talks = state.threads.filter((t) => t.file === f.path && !t.resolved).length;
        return `<button data-go="${i}" class="${state.viewed.includes(f.path) ? "seen" : ""}" title="${esc(f.path)}"><span class="name"><b>${esc(f.path.slice(cut + 1))}</b>${cut > 0 ? `<small>${esc(f.path.slice(0, cut))}</small>` : ""}</span>${talks ? `<span class="count" title="Comments">${talks}</span>` : ""}<small><span class="plus">${f.plus ? "+" + f.plus : ""}</span> <span class="minus">${f.minus ? "−" + f.minus : ""}</span></small></button>`;
      })
      .join("");
  }

  function drawTop() {
    const n = state.threads.filter(waiting).length + drafts.filter((d) => d.text.trim() && d.kind !== "edit").length;
    const comments = n === 1 ? "1 comment" : `${n} comments`;
    document.title = `Review: ${state.title}`;
    document.querySelector("h1").textContent = state.title;
    const sum = (k) => files.reduce((all, f) => all + (shown.has(f.path) ? f[k] : 0), 0);
    $("sum").innerHTML = `${state.viewed.length} of ${files.length === 1 ? "1 file" : `${files.length} files`} looked at${shown.size < files.length ? `, ${files.length - shown.size} hidden` : ""} · <span class="plus">+${sum("plus")}</span> <span class="minus">−${sum("minus")}</span>${round > 1 ? ` · round ${round}` : ""}${state.folder ? ` · ${esc(state.folder)}` : ""}`;
    for (const b of document.querySelectorAll("[data-view]")) b.setAttribute("aria-pressed", (b.dataset.view === "two") === split);
    for (const b of document.querySelectorAll("[data-end]")) {
      b.hidden = !!state.verdict;
      if (b.dataset.end === "changes_requested") b.textContent = n ? `Ask for changes (${n})` : "Ask for changes";
    }
    $("ended").hidden = !state.verdict;
    $("ended").textContent = state.verdict === "approved" ? "Approved" : "Sent to the agent";
    const approve = ending === "approved";
    $("count").textContent = n ? `${comments} will go ${approve ? "along" : "to the agent"}.` : approve ? "The agent goes on with these changes." : "Say what should change, here or on the lines.";
    $("note").placeholder = approve || n ? "Anything else? (optional)" : "What should change?";
    $("send").textContent = approve ? "Approve" : "Ask for changes";
    $("send").disabled = !approve && !n && !$("note").value.trim();
    if (state.verdict) finish(null);
    const away = files.length - shown.size;
    $("unseen").hidden = !away;
    $("unseen").textContent = `${away === 1 ? "1 file is" : `${away} files are`} hidden by your filters. The agent will hear that you didn't see ${away === 1 ? "it" : "them"}.`;

    let banner = "";
    if (state.verdict) {
      const said = state.verdict === "approved" ? "You approved these changes." : "The agent is working on your comments. The new version will appear here.";
      banner = state.listening || state.heard
        ? `<div class="banner"><b>${said}</b></div>`
        : `<div class="banner"><b>Your answer is ready, but the agent stopped waiting for it.</b>Tell it that you finished the review and it will pick it up, or paste your answer to it.\n<button class="button" id="copy">Copy my answer</button></div>`;
    }
    const gone = state.threads.filter((t) => !files.some((f) => f.path === t.file));
    const html = banner
      + (state.note ? `<div class="banner">${rich(state.note)}</div>` : "")
      + (shown.size ? "" : '<div class="nothing">Every file is hidden. Tick something on the left.</div>')
      + (gone.length ? `<div class="file"><div class="talk"><p>On files that aren't changed any more:</p>${gone.map((t) => thread(t, true)).join("")}</div></div>` : "");
    if ($("top").dataset.html !== html) { $("top").innerHTML = html; $("top").dataset.html = html; }
  }

  /// Keeps what is being typed where it is.
  function keepingFocus(draw) {
    const box = document.activeElement?.closest?.("[data-draft]");
    const [a, b] = box ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : [];
    draw();
    const again = box && document.querySelector(`[data-draft="${box.dataset.draft}"] textarea`);
    if (again && a !== undefined) { again.focus({ preventScroll: true }); again.setSelectionRange(a, b); }
  }

  function draw(path) {
    const before = [...shown].join("\n");
    choose();
    if ([...shown].join("\n") !== before) path = undefined;
    keepingFocus(() => {
      if (path === undefined) {
        $("diff").innerHTML = files.map((f, i) => `<section class="file${isShut(f) ? " shut" : ""}" data-file="${i}"${shown.has(f.path) ? "" : " hidden"}>${shown.has(f.path) ? fileHtml(f, i) : ""}</section>`).join("");
        watcher.disconnect();
        if (many) for (const el of $("diff").children) watcher.observe(el);
      } else {
        const index = files.findIndex((f) => f.path === path);
        if (index >= 0) drawFile(index);
      }
      drawFilters();
      drawList();
      drawTop();
    });
  }

  // ----- Talking to Circle -----

  async function call(ask) {
    const reply = await fetch(`${API}&round=${round}`, ask ? { method: "POST", body: JSON.stringify(ask) } : {});
    if (!reply.ok) throw new Error(await reply.text());
    return reply.json();
  }

  function take(next) {
    const fresh = next.round !== round;
    state = next;
    if (fresh) {
      round = next.round;
      files = parse(next.patch);
      many = files.reduce((all, f) => all + f.rows.length, 0) > MANY;
      near.clear();
      folded.clear();
      $("note").value = "";
    }
    $("page").hidden = document.querySelector("header").hidden = false;
    $("empty").hidden = true;
    return fresh;
  }

  async function refresh() {
    try {
      // Whether the agent listens shows on questions it hasn't heard.
      const talk = () => JSON.stringify([state?.threads, state?.threads.some((t) => t.messages.some((m) => m.asks && !m.sent)) && state.listening]);
      const talks = talk();
      const fresh = take(await call());
      if (fresh || talk() !== talks) draw();
      else drawTop();
    } catch {
      finish(null);
      $("page").hidden = document.querySelector("header").hidden = true;
      $("empty").hidden = false;
      $("empty").textContent = "This review has ended. Ask the agent to show you its changes again.";
      state = null;
    }
  }
  circle.refresh = refresh;

  async function ask(what, path) {
    try {
      const fresh = take(await call(what));
      draw(fresh ? undefined : path);
      return true;
    } catch (err) {
      console.warn("review:", err.message);
      await refresh();
      return false;
    }
  }

  // ----- Comments -----

  function write(draft) {
    const same = drafts.find((d) => (draft.thread ? d.thread === draft.thread : d.kind === "new" && d.file === draft.file && d.side === draft.side && String(d.lines) === String(draft.lines)));
    const d = same || { key: nextDraft++, text: "", round, ...draft };
    if (!same) drafts.push(d);
    if (folded.get(d.file) !== false) folded.set(d.file, false);
    near.add(d.file);
    draw(files.some((f) => f.path === d.file) ? d.file : undefined);
    const box = document.querySelector(`[data-draft="${d.key}"] textarea`);
    box?.focus();
    box?.setSelectionRange(box.value.length, box.value.length);
    box?.scrollIntoView({ block: "nearest" });
  }

  /// `now` has the agent answer it while the review goes on.
  async function save(d, now = false) {
    if (!d.text.trim() || d.saving) return !d.saving;
    d.saving = true;
    const what =
      d.kind === "edit" ? { do: "edit", thread: d.thread, text: d.text }
      : d.kind === "reply" ? { do: "reply", thread: d.thread, text: d.text, now }
      : { do: "comment", file: d.file, side: d.side, lines: d.lines, code: d.code, text: d.text, now };
    if (d.kind === "new" && d.round !== round) {
      // Written about the version before: where that code is now.
      const file = files.find((f) => f.path === d.file);
      const at = file && locate(file, d);
      if (at) what.lines = [at[0], at[1]].map((i) => number(file.rows[i], d.side));
    }
    drafts = drafts.filter((x) => x !== d);
    const ok = await ask(what, d.file);
    d.saving = false;
    if (!ok) { drafts.push(d); draw(); }
    return ok;
  }

  function commentOn(index, from, to) {
    const file = files[index];
    const rows = file.rows.slice(Math.min(from, to), Math.max(from, to) + 1).filter((r) => r.t !== "@");
    const side = rows.every((r) => r.t === "-") ? "old" : "new";
    const mine = rows.filter((r) => has(r, side));
    write({ kind: "new", file: file.path, side, lines: [number(mine[0], side), number(mine.at(-1), side)], code: mine.map((r) => r.s).join("\n") });
  }

  // Pressing on a line's number or "+", and dragging for more lines.
  let pick = null;
  const paintPick = () => {
    for (const el of document.querySelectorAll("td.picked")) el.classList.remove("picked");
    if (!pick) return;
    const [a, b] = [Math.min(pick.from, pick.to), Math.max(pick.from, pick.to)];
    for (const el of pick.file.querySelectorAll("td[data-i]")) if (+el.dataset.i >= a && +el.dataset.i <= b) el.classList.add("picked");
  };
  $("diff").addEventListener("pointerdown", (e) => {
    const el = e.button === 0 && e.target.closest("td.no[data-i], .plusone");
    if (!el) return;
    e.preventDefault();
    pick = { file: el.closest(".file"), from: +el.dataset.i, to: +el.dataset.i };
    paintPick();
  });
  addEventListener("pointermove", (e) => {
    if (!pick) return;
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest("td[data-i]");
    if (el && pick.file.contains(el) && +el.dataset.i !== pick.to) { pick.to = +el.dataset.i; paintPick(); }
  });
  addEventListener("pointerup", () => {
    if (!pick) return;
    const { file, from, to } = pick;
    pick = null;
    paintPick();
    commentOn(+file.dataset.file, from, to);
  });
  addEventListener("pointercancel", () => { pick = null; paintPick(); });

  document.addEventListener("click", (e) => {
    const plus = e.target.closest(".plusone");
    // From the keyboard; the pointer is handled above.
    if (plus && e.detail === 0) return commentOn(+plus.closest(".file").dataset.file, +plus.dataset.i, +plus.dataset.i);
    const el = e.target.closest("[data-do]");
    if (!el) return;
    const file = files[el.closest("[data-file]")?.dataset.file];
    const draft = drafts.find((d) => d.key === +el.closest("[data-draft]")?.dataset.draft);
    const t = state.threads.find((x) => x.id === +el.closest("[data-thread]")?.dataset.thread);
    switch (el.dataset.do) {
      case "fold": folded.set(file.path, !isShut(file)); drawFile(files.indexOf(file)); break;
      case "viewed": folded.delete(file.path); ask({ do: "viewed", file: file.path, on: el.checked }, file.path); break;
      case "file-comment": write({ kind: "new", file: file.path, side: "new", lines: null, code: "" }); break;
      case "cancel": drop(draft); break;
      case "save": save(draft); break;
      case "ask": save(draft, true); break;
      case "reply": write({ kind: "reply", thread: t.id, file: t.file }); break;
      case "edit": write({ kind: "edit", thread: t.id, file: t.file, text: t.messages.at(-1).text }); break;
      case "delete": ask({ do: "edit", thread: t.id, text: "" }, t.file); break;
      case "resolve": ask({ do: "resolve", thread: t.id, on: true }, t.file); break;
      case "reopen": ask({ do: "resolve", thread: t.id, on: false }, t.file); break;
    }
  });

  function drop(draft) {
    drafts = drafts.filter((d) => d !== draft);
    draw(files.some((f) => f.path === draft.file) ? draft.file : undefined);
  }

  document.addEventListener("input", (e) => {
    const box = e.target.closest("[data-draft]");
    if (box) {
      const d = drafts.find((x) => x.key === +box.dataset.draft);
      d.text = e.target.value;
      for (const b of box.querySelectorAll('[data-do="save"], [data-do="ask"]')) b.disabled = !d.text.trim();
    }
    if (e.target.id === "f-name" || e.target.id === "f-patterns") {
      editing = { ...editing, name: $("f-name").value, patterns: $("f-patterns").value };
      return drawFilters();
    }
    if (e.target.id === "filter") drawList();
    if (state) drawTop();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Tab") document.documentElement.classList.add("keys");
    const box = e.target.closest?.("[data-draft]");
    if (box) {
      const d = drafts.find((x) => x.key === +box.dataset.draft);
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(d, e.shiftKey && d.kind !== "edit" && !state.verdict); }
      // Only what is empty goes away by itself.
      if (e.key === "Escape" && (!d.text.trim() || d.kind === "edit")) { e.preventDefault(); drop(d); }
      return;
    }
    if (e.key === "Escape" && e.target.closest?.("#edit")) { editing = null; return drawFilters(); }
    if (e.key === "Escape" && ending) return finish(null);
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && e.target.id === "note") { e.preventDefault(); return $("send").click(); }
    if (!state || e.metaKey || e.ctrlKey || e.altKey || e.target.matches?.("input, textarea")) return;
    if (e.key === "j" || e.key === "k") step(e.key === "j" ? 1 : -1);
  });

  // ----- Getting around -----

  const here = () => {
    let at = 0;
    [...$("diff").children].forEach((el, i) => { if (!el.hidden && el.getBoundingClientRect().top < 90) at = i; });
    return at;
  };
  const go = (i) => $("diff").children[i]?.scrollIntoView();
  const step = (by) => {
    const seen = files.map((_, i) => i).filter((i) => shown.has(files[i].path));
    go(seen[Math.max(0, Math.min(seen.length - 1, seen.indexOf(here()) + by))]);
  };
  $("files").addEventListener("click", (e) => {
    const el = e.target.closest("[data-go]");
    if (el) go(+el.dataset.go);
  });
  $("filter").addEventListener("keydown", (e) => { if (e.key === "Enter") $("files").querySelector("button")?.click(); });
  let marking = false;
  addEventListener("scroll", () => {
    if (marking) return;
    marking = true;
    requestAnimationFrame(() => {
      marking = false;
      const at = here();
      for (const el of $("files").children) el.classList.toggle("here", +el.dataset.go === at);
    });
  }, { passive: true });

  document.querySelector(".seg").addEventListener("click", (e) => {
    const view = e.target.dataset.view;
    if (!view) return;
    const at = here();
    split = view === "two";
    try { localStorage.setItem("review-view", view); } catch {}
    draw();
    if (scrollY > 100) go(at);
  });

  // ----- The end -----

  function finish(verdict) {
    if (ending === verdict) return;
    ending = verdict;
    $("finish").hidden = !verdict;
    for (const b of document.querySelectorAll("[data-end]")) b.setAttribute("aria-expanded", b.dataset.end === verdict);
    if (!verdict) return;
    drawTop();
    $("note").focus();
  }
  for (const b of document.querySelectorAll("[data-end]")) b.addEventListener("click", () => finish(ending === b.dataset.end ? null : b.dataset.end));
  $("not-yet").addEventListener("click", () => finish(null));
  document.addEventListener("pointerdown", (e) => { if (!e.target.closest("#finish, [data-end]")) finish(null); });
  let sent = null;
  $("send").addEventListener("click", async () => {
    const verdict = ending;
    if (!verdict) return;
    // What is still being written goes too.
    for (const d of [...drafts]) if (d.text.trim() && !(await save(d))) return;
    drafts = [];
    const note = $("note").value.trim();
    sent = { verdict, note, threads: state.threads.filter(waiting) };
    if (await ask({ do: "send", verdict, note, unseen: unseen() })) scrollTo({ top: 0 });
  });

  document.addEventListener("click", async (e) => {
    if (e.target.id !== "copy") return;
    const lines = [state.verdict === "approved" ? "I reviewed your changes and approve them." : "I reviewed your changes. Please take care of these comments:"];
    if (sent?.note) lines.push(sent.note);
    for (const t of sent?.threads || []) lines.push(`- ${t.file}${t.lines ? `, ${t.side === "old" ? "removed " : ""}${span(t.lines)}` : ""}: ${t.messages.filter((m) => !m.agent).at(-1).text}`);
    lines.push(`(Circle review ${id})`);
    await navigator.clipboard.writeText(lines.join("\n"));
    e.target.textContent = "Copied";
  });

  filtersFrom().then(refresh).then(() => document.querySelector("main").focus({ preventScroll: true }));
  // Whether the agent still waits; Circle also says when it brings something.
  setInterval(() => { if (state && !document.hidden) refresh(); }, 4000);
})();
