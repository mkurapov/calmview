#!/usr/bin/env node
// Live preview for working on the renderer or a model: serves one diagram that imports
// viewer/calmview.js straight from source and reloads the page whenever the viewer, a model or a
// theme changes. No build step, no dependencies. The viewer keeps its state in the URL hash
// (deep-links), and a reload keeps the hash, so you keep the same open containers / flow / audience.
//
// Usage: node dev/serve.mjs [<model.architecture.json | dir> ...] [--theme <theme.json>] [--port 4180] [--host 127.0.0.1]
//   Each path is a model file or a directory searched for *.architecture.json and *.changes.json (a few levels deep,
//   skipping node_modules, build output and dot-folders). A folder of *.proposal.json options is served as one
//   proposal, named after the folder, with its options as tabs. With no paths it serves examples/.
//   e.g. node dev/serve.mjs examples ../my-repo ../other/system.architecture.json
// Open:  http://127.0.0.1:4180/?model=<name>   (&theme=<path to theme.json> overrides --theme)
//
// The model list is rescanned on every page load, so a new model file shows up after a reload.
// Only the models found and theme files inside the project, the working folder or a given path
// are served; nothing else outside the project is readable through the server.
import { createServer } from "node:http";
import { readFile, readdir, stat } from "node:fs/promises";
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
import { fileURLToPath } from "node:url";
import { themeToCss } from "../scripts/lib/theme.mjs";
import { optionFiles, PATCH, readProposals } from "../scripts/lib/proposals.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cwd = process.cwd();
const SUFFIX = ".architecture.json";
// The same system at two points in time, from scripts/changes.mjs. The viewer opens it like a model.
const CHANGES = ".changes.json";
const isModelFile = (f) => f.endsWith(SUFFIX) || f.endsWith(CHANGES) || f.endsWith(PATCH);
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
  // A folder of a proposal's options stands for the proposal as a whole.
  if (entries.some((e) => e.isFile() && e.name.endsWith(PATCH))) found.push(dir);
  for (const e of entries) {
    if (e.isFile() && isModelFile(e.name) && !e.name.endsWith(PATCH)) found.push(join(dir, e.name));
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
// The entries that are a folder of proposal options rather than one file.
const proposalDirs = new Set();
async function discover() {
  const files = [];
  for (const s of sources) {
    const st = await stat(s).catch(() => null);
    if (st?.isDirectory()) await scan(s, DEPTH, files);
    else if (st?.isFile() && s.endsWith(PATCH)) files.push(dirname(s));
    else if (st?.isFile()) files.push(s);
    else console.warn(`warn ${s}: not found`);
  }
  const unique = [...new Set(files)];
  proposalDirs.clear();
  for (const f of unique) if (!isModelFile(f)) proposalDirs.add(f);
  const base = (f) => basename(f, f.endsWith(CHANGES) ? ".json" : f.endsWith(SUFFIX) ? SUFFIX : "");
  const count = new Map();
  for (const f of unique) count.set(base(f), (count.get(base(f)) || 0) + 1);
  const next = new Map();
  for (const f of unique) {
    const name =
      count.get(base(f)) > 1 ? `${basename(dirname(f))}/${base(f)}` : base(f);
    next.set(next.has(name) ? relative(cwd, f) : name, f);
  }
  models = new Map([...next].sort(([a], [b]) => a.localeCompare(b)));
  for (const f of models.values()) watchDir(proposalDirs.has(f) ? f : dirname(f), false);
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
    return themeToCss(JSON.parse(await readFile(full, "utf8")));
  } catch (e) {
    return `/* theme ${themePath}: ${String(e.message).replace(/\*\/|</g, "")} */`;
  }
}

// ---- page ----

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const page = async (params) => {
  await discover();
  const names = [...models.keys()];
  const asked = params.get("model");
  const byName = (n) => (models.has(n) ? n : names.find((m) => basename(m) === n));
  const model = byName(asked) ?? names[0];
  if (!model)
    return `<!doctype html><meta charset="utf-8"><title>live</title><p>No ${SUFFIX} files in ${sources.map(esc).join(", ")}</p>`;
  const css = await themeCss(params.get("theme") ?? defaultTheme);
  const t = Date.now();
  const options = names.map((m) => `<option value="${esc(m)}"${m === model ? " selected" : ""}>${esc(m)}</option>`).join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>live: ${esc(model)}</title>
<script>
// The header's dark mode switch, applied before first paint so a live reload does not flash.
// Only a choice that differs from the system's is kept; otherwise the page follows the system.
try { const s = localStorage.getItem('live-scheme'); if (s === 'dark' || s === 'light') document.documentElement.dataset.theme = s } catch {}
</script>
<style>
  :root { color-scheme: light dark; scrollbar-gutter: stable; } /* a flow is taller than its map: the scrollbar it brings must not shift the page */
  /* In dark mode the whole page is the viewer's own dark background. */
  :root[data-theme='light'] { color-scheme: light; }
  :root[data-theme='dark'] { color-scheme: dark; }
  :root { --page: light-dark(#fff, #121212); --ink: light-dark(#1f2328, #ededed); }
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: var(--page); color: var(--ink); }
  main { padding: 0 20px 24px; }
  /* Dev chrome only: one quiet line for the model, pinned at the top. The
     viewer's own pinned toolbar and lifeline heads stop below it (--calmview-sticky-top). */
  .live-top { position: sticky; top: 0; z-index: 10; display: flow-root; background: var(--page); padding: 16px 0; }
  header { display: flex; gap: 8px; align-items: center; font-size: 12px; color: color-mix(in srgb, var(--ink) 60%, var(--page)); margin-bottom: 16px; }
  header select { font: inherit; color: var(--ink); background: none; border: 0; padding: 2px 0; cursor: pointer; max-width: 40ch; field-sizing: content; margin-right: 4px; }
  #live-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  #live-dark { flex: none; margin-left: auto; font: inherit; color: inherit; background: none; border: 0; padding: 2px 0; cursor: pointer; }
  #live-dark:hover { color: var(--ink); }
  #live-status { flex: none; width: 7px; height: 7px; border-radius: 50%; background: #16a34a; }
  #live-status.off { background: #dc2626; }
  /* The room before the map is the pinned header's own padding, not the map's margin, so once the
     viewer's toolbar pins under the tabs the two still read as one header instead of butting together. */
  header:last-child { margin-bottom: 0; }
  calmview-map { --calmview-bg: var(--page); }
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
  <button id="live-dark" type="button" aria-pressed="false">Dark mode: off</button>
</header>
</div>
<calmview-map src="/__model/${encodeURIComponent(model)}?t=${t}" deep-links pin-steps max-scale="1.5"></calmview-map>
</main>
<script type="module">
import '/viewer/calmview.js?t=${t}'
const status = document.getElementById('live-status')
status.title = 'Live reload on, loaded ' + new Date().toLocaleTimeString()
// Keep the viewer's pinned toolbar just under the sticky dev header, whatever its height.
const top = document.querySelector('.live-top')
new ResizeObserver(() => document.querySelector('main').style.setProperty('--calmview-sticky-top', Math.floor(top.getBoundingClientRect().height) + 'px')).observe(top)
document.getElementById('live-model').onchange = (e) => {
  const q = new URLSearchParams(location.search)
  q.set('model', e.target.value)
  location.href = location.pathname + '?' + q
}
const dark = document.getElementById('live-dark')
const system = matchMedia('(prefers-color-scheme: dark)')
const html = document.documentElement
const isDark = () => (html.dataset.theme ? html.dataset.theme === 'dark' : system.matches)
const showDark = () => {
  dark.setAttribute('aria-pressed', isDark())
  dark.setAttribute('aria-label', 'Dark mode')
  dark.textContent = 'Dark mode: ' + (isDark() ? 'on' : 'off')
}
dark.onclick = () => {
  const next = !isDark()
  if (next === system.matches) delete html.dataset.theme
  else html.dataset.theme = next ? 'dark' : 'light'
  try {
    if (html.dataset.theme) localStorage.setItem('live-scheme', html.dataset.theme)
    else localStorage.removeItem('live-scheme')
  } catch {}
  showDark()
}
system.addEventListener('change', showDark)
showDark()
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
      if (!proposalDirs.has(file))
        return send(res, 200, "application/json", await readFile(file));
      // Imported fresh so an edit to the viewer's patching shows on the next reload.
      const viewer = await import(`../viewer/calmview.js?t=${Date.now()}`);
      const { doc, warnings } = readProposals(optionFiles([file]), { viewer });
      for (const w of warnings) console.warn(`warn ${w}`);
      return send(res, 200, "application/json", JSON.stringify(doc));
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
