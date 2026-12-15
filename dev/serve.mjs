#!/usr/bin/env node
// Live preview for working on the renderer or a model: serves one diagram that imports
// viewer/calmview.js straight from source and reloads the page whenever the viewer, a model or a
// theme changes. No build step, no dependencies. The viewer keeps its state in the URL hash
// (deep-links), and a reload keeps the hash, so you keep the same open containers / flow / audience.
//
// Usage: node dev/serve.mjs [<model.architecture.json | dir> ...] [--theme <theme.json>] [--port 4180] [--host 127.0.0.1]
//   Each path is a model file or a directory searched for *.architecture.json and *.proposal.json (a few levels deep,
//   skipping node_modules, build output and dot-folders). With no paths it serves examples/.
//   e.g. node dev/serve.mjs examples ../my-repo ../other/system.architecture.json
// Open:  http://127.0.0.1:4180/?model=<name>   (&theme=<path to theme.json> overrides --theme)
//
// The model list is rescanned on every page load, so a new model file shows up after a reload.
// Only the models found and theme files inside the project, the working folder or a given path
// are served; nothing else outside the project is readable through the server.
import { createServer } from "node:http";
import { readFile, readdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { watch } from "node:fs";
import {
  basename,
  dirname,
  extname,
  join,
  normalize,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cwd = process.cwd();
const SUFFIX = ".architecture.json";
// A proposal option is a patch against its base model, not a CALM file of its own.
const PATCH = ".proposal.json";
const isModelFile = (f) => f.endsWith(SUFFIX) || f.endsWith(PATCH);
const SKIP = new Set(["node_modules", "dist", "build", "out", "coverage", "target", "vendor"]);
const DEPTH = 3;

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const v = args[i + 1];
  if (!v || v.startsWith("--")) {
    console.error(`error ${name} needs a value`);
    process.exit(2);
  }
  args.splice(i, 2);
  return v;
};
const port = Number(opt("--port") ?? process.env.PORT ?? 4180);
const host = opt("--host") ?? "127.0.0.1";
const defaultTheme = opt("--theme");
const unknown = args.find((a) => a.startsWith("--"));
if (unknown) {
  console.error(`error unknown option ${unknown}`);
  process.exit(2);
}
const sources = (args.length ? args : [join(root, "examples")]).map((p) =>
  resolve(cwd, p),
);

// Folders the server may read a theme from: the project, the working folder and the given paths.
const roots = [root, cwd, ...sources];
const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);
const allowed = (p) => roots.some((r) => inside(p, r));

const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".json": "application/json",
  ".css": "text/css",
  ".svg": "image/svg+xml",
};
const clients = new Set();

// ---- model discovery ----

async function scan(dir, depth, found) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.isFile() && isModelFile(e.name)) found.push(join(dir, e.name));
    else if (
      e.isDirectory() &&
      depth > 0 &&
      !e.name.startsWith(".") &&
      !SKIP.has(e.name)
    )
      await scan(join(dir, e.name), depth - 1, found);
  }
}

// name -> absolute path. Names are the file name without the suffix; when two models share one,
// each gets its parent folder in front (my-repo/system, examples/system).
let models = new Map();
async function discover() {
  const files = [];
  for (const s of sources) {
    const st = await stat(s).catch(() => null);
    if (st?.isDirectory()) await scan(s, DEPTH, files);
    else if (st?.isFile()) files.push(s);
    else console.warn(`warn ${s}: not found`);
  }
  const unique = [...new Set(files)];
  const base = (f) => basename(f, f.endsWith(PATCH) ? PATCH : SUFFIX);
  const count = new Map();
  for (const f of unique) count.set(base(f), (count.get(base(f)) || 0) + 1);
  const next = new Map();
  for (const f of unique) {
    const name =
      count.get(base(f)) > 1 ? `${basename(dirname(f))}/${base(f)}` : base(f);
    next.set(next.has(name) ? relative(cwd, f) : name, f);
  }
  models = new Map([...next].sort(([a], [b]) => a.localeCompare(b)));
  for (const f of models.values()) watchDir(dirname(f), false);
  return models;
}

// ---- theme ----

async function themeCss(themePath) {
  if (!themePath) return "";
  try {
    const full = resolve(cwd, themePath);
    if (!allowed(full)) throw new Error("outside the project and the given paths");
    themeFiles.add(full);
    watchDir(dirname(full), false);
    const theme = JSON.parse(await readFile(full, "utf8"));
    const name = (k) => (k.startsWith("--") ? k : `--calmview-${k}`);
    const decls = (o) =>
      Object.entries(o || {})
        .filter(([k, v]) => k !== "dark" && typeof v !== "object")
        .map(([k, v]) => `${name(k)}: ${String(v).replace(/[;{}<>]/g, "")};`)
        .join(" ");
    return (
      `calmview-map { ${decls(theme)} }` +
      (theme.dark ? ` calmview-map[data-theme='dark'] { ${decls(theme.dark)} }` : "")
    );
  } catch (e) {
    return `/* theme ${themePath}: ${String(e.message).replace(/\*\/|</g, "")} */`;
  }
}

// ---- proposals ----
// A model with metadata.basis "proposal" is one option for a feature (metadata.proposal.feature),
// drawn against its base (metadata.proposal.base.path, relative to the option file). The page shows
// the base and every option for the feature as tabs and the option as a diff overlay on the map; the
// viewer's side panel shows the option's summary.

const readModel = async (file) => JSON.parse(await readFile(file, "utf8"));
const nameOf = (file) => [...models].find(([, f]) => f === file)?.[0];

// Every option in the served models, with the base it was drafted against. Read once per page.
async function proposalOptions() {
  const options = [];
  for (const [name, f] of models) {
    let d;
    try {
      d = await readModel(f);
    } catch {
      continue;
    }
    const p = d.metadata?.basis === "proposal" && d.metadata.proposal;
    if (!p?.base?.path) continue;
    options.push({ name, file: f, doc: d, p, base: resolve(dirname(f), p.base.path) });
  }
  return options;
}

// One proposal per feature and base: the model list shows these instead of the single options.
function proposalsOf(options) {
  const byKey = new Map();
  for (const o of options) {
    const key = o.p.feature || o.name;
    if (!byKey.has(key)) byKey.set(key, { feature: key, first: o.name });
  }
  return [...byKey.values()].sort((a, b) => a.feature.localeCompare(b.feature));
}

// The tabs show only when a proposal is open: an option, or a base opened with ?proposal=<feature>.
// A base on its own is just the base.
async function proposalGroup(model, options, feature) {
  const mine = options.find((o) => o.name === model);
  if (!mine && !feature) return null;
  const baseFile = mine ? mine.base : models.get(model);
  feature = mine ? mine.p.feature || mine.name : feature;
  const group = options.filter(
    (o) => o.base === baseFile && (o.p.feature || o.name) === feature,
  );
  if (!group.length) return null;
  const baseName = nameOf(baseFile);
  if (!baseName) return { feature, error: `base ${relative(cwd, baseFile)} is not among the served models` };
  const baseText = await readFile(baseFile, "utf8");
  const baseDoc = JSON.parse(baseText);
  const baseHash = "sha256:" + createHash("sha256").update(baseText).digest("hex").slice(0, 16);
  const { applyPatch, isPatch } = await import(pathToFileURL(join(root, "viewer", "calmview.js")).href + "?t=" + Date.now());
  for (const o of group) {
    o.problems = [];
    if (isPatch(o.doc)) {
      const r = applyPatch(baseDoc, o.doc);
      o.doc = r.doc;
      o.problems = r.problems;
    }
    // Base drift: the base changed since the option was drafted, so the option may no longer fit.
    if (o.p.base.hash && o.p.base.hash !== baseHash) o.problems.unshift(`drafted against ${o.p.base.hash}, the base is now ${baseHash}`);
  }
  return { feature, baseName, baseDoc, current: mine ? model : baseName, options: group };
}

function proposalHtml(g, model) {
  if (g.error) return `<p class="pp-err">${esc(g.error)}</p>`;
  const label = (o) => o.p.option?.name || o.name;
  const chip = (st) => (st && st !== "draft" ? ` <span class="pp-chip ${esc(st)}">${esc(st)}</span>` : "");
  const tab = (name, text, st) =>
    `<a class="pp-tab" href="?model=${encodeURIComponent(name)}&amp;proposal=${encodeURIComponent(g.feature)}" data-model="${esc(name)}" ${name === model ? 'aria-current="page"' : ""}>${esc(text)}${chip(st)}</a>`;
  const tabs =
    tab(g.baseName, "Current: " + (g.baseDoc.name || g.baseName)) +
    g.options.map((o) => tab(o.name, label(o), o.p.status)).join("");
  // Each tab's problems and file, for the page to switch tabs without a reload. The option's summary
  // is in the viewer's side panel, so the page doesn't repeat it.
  const info = (name, o) => ({
    problems: o?.problems || [],
    path: relative(cwd, models.get(name)),
  });
  const data = {
    base: g.baseName,
    feature: g.feature,
    current: model,
    tabs: Object.fromEntries([[g.baseName, info(g.baseName)], ...g.options.map((o) => [o.name, info(o.name, o)])]),
  };
  const cur = data.tabs[model] || info(model);
  return `<nav class="pp-tabs" aria-label="Proposal options">${tabs}</nav>
<p class="pp-err"${cur.problems.length ? "" : " hidden"}>${cur.problems.map(esc).join("; ")}</p>
<script type="application/json" id="pp-data">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;
}

// ---- page ----

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const page = async (params) => {
  await discover();
  const names = [...models.keys()];
  const asked = params.get("model");
  const byName = (n) => (models.has(n) ? n : names.find((m) => basename(m) === n));
  const all = await proposalOptions();
  // The list holds the models and one entry per proposal, never the proposal's single options.
  const optionNames = new Set(all.map((o) => o.name));
  const model = byName(asked) ?? names.find((m) => !optionNames.has(m)) ?? names[0];
  if (!model)
    return `<!doctype html><meta charset="utf-8"><title>live</title><p>No ${SUFFIX} files in ${sources.map(esc).join(", ")}</p>`;
  const css = await themeCss(params.get("theme") ?? defaultTheme);
  const t = Date.now();
  const group = await proposalGroup(model, all, params.get("proposal"));
  const proposals = proposalsOf(all);
  const picked = group ? "proposal:" + group.feature : model;
  const entry = (value, text) =>
    `<option value="${esc(value)}"${value === picked ? " selected" : ""}>${esc(text)}</option>`;
  const options =
    names.filter((m) => !optionNames.has(m)).map((m) => entry(m, m)).join("") +
    (proposals.length
      ? `<optgroup label="Proposals">${proposals.map((p) => entry("proposal:" + p.feature, p.feature)).join("")}</optgroup>`
      : "");
  const proposalFirst = Object.fromEntries(proposals.map((p) => [p.feature, p.first]));
  const baseAttr =
    group && !group.error && group.current !== group.baseName
      ? ` base="/__model/${encodeURIComponent(group.baseName)}?t=${t}"`
      : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>live: ${esc(model)}</title>
<style>
  :root { color-scheme: light dark; scrollbar-gutter: stable; } /* a flow is taller than its map: the scrollbar it brings must not shift the page */
  /* In dark mode the map sits on its own darker panel, the viewer's dark background, on a lighter page. */
  :root { --page: light-dark(#fff, #1c1c1c); --panel: light-dark(#fff, #121212); --ink: light-dark(#1f2328, #ededed); }
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: var(--page); color: var(--ink); }
  main { max-width: 1240px; margin: 0 auto; padding: 0 20px 48px; }
  /* Dev chrome only: one quiet line for the model, then the option tabs, pinned at the top. The
     viewer's own pinned toolbar and lifeline heads stop below it (--calmview-sticky-top). */
  .live-top { position: sticky; top: 0; z-index: 10; display: flow-root; background: var(--page); padding: 16px 0; }
  header { display: flex; gap: 8px; align-items: center; font-size: 12px; color: color-mix(in srgb, var(--ink) 60%, var(--page)); margin-bottom: 16px; }
  header select { font: inherit; color: var(--ink); background: none; border: 0; padding: 2px 0; cursor: pointer; max-width: 40ch; field-sizing: content; margin-right: 4px; }
  #live-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  #live-status { flex: none; width: 7px; height: 7px; border-radius: 50%; background: #16a34a; }
  #live-status.off { background: #dc2626; }
  /* The room before the map is the pinned header's own padding, not the map's margin, so once the
     viewer's toolbar pins under the tabs the two still read as one header instead of butting together. */
  header:last-child { margin-bottom: 0; }
  .pp-tabs { display: flex; flex-wrap: wrap; column-gap: 24px; border-bottom: 1px solid color-mix(in srgb, var(--ink) 12%, transparent); }
  .pp-tab { display: inline-flex; align-items: center; gap: 6px; padding: 8px 0; margin-bottom: -1px; border-bottom: 2px solid transparent; color: color-mix(in srgb, var(--ink) 62%, var(--page)); text-decoration: none; font-size: 14px; }
  .pp-tab:hover { color: var(--ink); }
  .pp-tab[aria-current] { color: var(--ink); border-bottom-color: var(--ink); }
  .pp-tab:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; border-radius: 2px; }
  .pp-chip { font-size: 11px; font-weight: 600; color: #fff; border-radius: 999px; padding: 0 7px; background: #59636e; }
  .pp-chip.chosen { background: #1a7f37; } .pp-chip.rejected { background: #cf222e; }
  .pp-err { color: #cf222e; font-size: 13px; margin: 8px 0 0; }
  .live-map { background: var(--panel); }
  @media (prefers-color-scheme: dark) { .live-map { border-radius: 10px; padding: 0 24px 24px; min-height: 640px; box-sizing: border-box; } }
  @media (prefers-color-scheme: dark) and (max-width: 600px) { .live-map { padding: 0 12px 12px; } }
  calmview-map { --calmview-bg: var(--panel); }
  ${css}
</style>
</head>
<body>
<main>
<div class="live-top">
<header>
  <span id="live-status" role="status" aria-label="live reload on"></span>
  <select id="live-model" aria-label="Model">${options}</select>
  <span id="live-path" title="${esc(models.get(model))}">${esc(relative(cwd, models.get(model)))}</span>
</header>
${group ? proposalHtml(group, model) : ""}
</div>
<div class="live-map"><calmview-map src="/__model/${encodeURIComponent(model)}?t=${t}"${baseAttr} deep-links pin-steps></calmview-map></div>
</main>
<script type="module">
import '/viewer/calmview.js?t=${t}'
const status = document.getElementById('live-status')
status.title = 'Live reload on, loaded ' + new Date().toLocaleTimeString()
// Keep the viewer's pinned toolbar just under the sticky dev header, whatever its height.
const top = document.querySelector('.live-top')
new ResizeObserver(() => document.querySelector('main').style.setProperty('--calmview-sticky-top', Math.floor(top.getBoundingClientRect().height) + 'px')).observe(top)
// A proposal opens on its first option; a model opens on its own, without the proposal tabs.
const proposalFirst = ${JSON.stringify(proposalFirst).replace(/</g, "\\u003c")}
document.getElementById('live-model').onchange = (e) => {
  const q = new URLSearchParams(location.search)
  const v = e.target.value
  if (v.startsWith('proposal:')) { q.set('proposal', v.slice(9)); q.set('model', proposalFirst[v.slice(9)]) }
  else { q.delete('proposal'); q.set('model', v) }
  location.href = location.pathname + '?' + q
}
// Option tabs swap the model in place: no reload, no refetch of the base, and the viewer keeps the
// level, selection and flow step where they exist in the next option.
const pp = document.getElementById('pp-data') && JSON.parse(document.getElementById('pp-data').textContent)
if (pp) {
  const map = document.querySelector('calmview-map')
  const docs = new Map()
  const get = (name) => {
    if (!docs.has(name)) docs.set(name, fetch('/__model/' + encodeURIComponent(name)).then((r) => r.json()))
    return docs.get(name)
  }
  // Every option of the proposal, so the map lays each view out once for all of them and nodes
  // keep their places from tab to tab.
  const allOptions = Promise.all(Object.keys(pp.tabs).filter((n) => n !== pp.base).map(get))
  allOptions.then((options) => { map.options = options })
  const show = async (name) => {
    const tab = pp.tabs[name]
    for (const a of document.querySelectorAll('.pp-tab')) a.toggleAttribute('aria-current', a.dataset.model === name)
    const err = document.querySelector('.pp-err')
    err.textContent = tab.problems.join('; ')
    err.hidden = !tab.problems.length
    const path = document.getElementById('live-path')
    path.textContent = path.title = tab.path
    document.title = 'live: ' + name
    const [model, base] = await Promise.all([get(name), name === pp.base ? null : get(pp.base)])
    map.setModels({ model, base, options: await allOptions })
  }
  const current = () => new URLSearchParams(location.search).get('model') ?? pp.current
  let shown = current()
  for (const a of document.querySelectorAll('.pp-tab'))
    a.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
      e.preventDefault()
      if (a.dataset.model === current()) return
      const q = new URLSearchParams(location.search)
      q.set('model', a.dataset.model); q.set('proposal', pp.feature)
      history.pushState(null, '', location.pathname + '?' + q + location.hash)
      shown = a.dataset.model
      show(shown)
    })
  // Back and forward between options; a hash-only change is the viewer's own.
  window.addEventListener('popstate', () => {
    const name = current()
    if (name === shown) return
    shown = name
    if (pp.tabs[name]) show(name)
    else location.reload()
  })
}
const es = new EventSource('/__live')
es.onopen = () => { status.classList.remove('off'); status.setAttribute('aria-label', 'live reload on') }
es.onerror = () => { status.classList.add('off'); status.setAttribute('aria-label', 'live reload off'); status.title = 'Live reload off: the server stopped' }
es.onmessage = () => location.reload()
</script>
</body>
</html>
`;
};

function safePath(p) {
  const full = normalize(join(root, decodeURIComponent(p)));
  if (!inside(full, root)) throw new Error("outside project");
  return full;
}

// ---- server ----

const send = (res, status, type, body) => {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
};

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname === "/__live") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        connection: "keep-alive",
      });
      res.write(": hi\n\n");
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }
    if (url.pathname === "/" || url.pathname === "/index.html")
      return send(res, 200, "text/html", await page(url.searchParams));
    if (url.pathname.startsWith("/__model/")) {
      const name = decodeURIComponent(url.pathname.slice("/__model/".length));
      if (!models.has(name)) await discover();
      const file = models.get(name);
      if (!file) return send(res, 404, "text/plain", `no model ${name}`);
      return send(res, 200, "application/json", await readFile(file));
    }
    const file = safePath(url.pathname);
    send(res, 200, types[extname(file)] || "application/octet-stream", await readFile(file));
  } catch (e) {
    send(res, e.code === "ENOENT" ? 404 : 400, "text/plain", String(e.message));
  }
}).listen(port, host, async () => {
  await discover();
  console.log(`live preview on http://${host}:${port}/`);
  console.log(
    models.size
      ? `models: ${[...models].map(([n, f]) => `\n  ${n}  ${relative(cwd, f)}`).join("")}`
      : `no ${SUFFIX} files in ${sources.join(", ")}`,
  );
});

// ---- live reload ----

let timer;
const reload = (what) => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    console.log(`changed ${what}, reloading ${clients.size} page(s)`);
    for (const c of clients) c.write("data: reload\n\n");
  }, 80);
};

// The viewer reloads on any change. Model and theme folders reload only when a model or a theme
// in use changes, so a build or install in a mapped repo does not keep reloading the page.
const watched = new Set();
const themeFiles = new Set();
function watchDir(dir, all, recursive = false) {
  if (watched.has(dir)) return;
  watched.add(dir);
  try {
    watch(dir, { recursive }, (_event, name) => {
      const file = join(dir, String(name ?? ""));
      if (all || isModelFile(file) || themeFiles.has(file))
        reload(relative(cwd, file) || dir);
    });
  } catch (e) {
    console.warn(`warn cannot watch ${dir}: ${e.message}`);
  }
}
watchDir(join(root, "viewer"), true, true);
for (const s of sources)
  stat(s)
    .then((st) => st.isDirectory() && watchDir(s, false, true))
    .catch(() => {});
