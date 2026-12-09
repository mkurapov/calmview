#!/usr/bin/env node
// Live preview for working on the renderer or a model: serves one diagram that imports
// viewer/calmview.js straight from source and reloads the page whenever the viewer, a model or a
// theme changes. No build step, no dependencies. The viewer keeps its state in the URL hash
// (deep-links), and a reload keeps the hash, so you stay on the same drill-down / flow / audience.
//
// Usage: node dev/serve.mjs [<model.architecture.json | dir> ...] [--theme <theme.json>] [--port 4180] [--host 127.0.0.1]
//   Each path is a model file or a directory searched for *.architecture.json (a few levels deep,
//   skipping node_modules, build output and dot-folders). With no paths it serves examples/.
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

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cwd = process.cwd();
const SUFFIX = ".architecture.json";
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
    if (e.isFile() && e.name.endsWith(SUFFIX)) found.push(join(dir, e.name));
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
  const base = (f) => basename(f, SUFFIX);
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
  const options = names
    .map((m) => `<option${m === model ? " selected" : ""}>${esc(m)}</option>`)
    .join("");
  const t = Date.now();
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>live: ${esc(model)}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: Canvas; color: CanvasText; }
  main { max-width: 1240px; margin: 0 auto; padding: 16px 20px 48px; }
  header { display: flex; gap: 12px; align-items: center; font-size: 12px; opacity: .7; margin-bottom: 12px; }
  #live-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  #live-status::before { content: '●'; margin-right: 4px; color: #16a34a; }
  #live-status.off::before { color: #dc2626; }
  ${css}
</style>
</head>
<body>
<main>
<header>
  <span id="live-status">live</span>
  <label>model <select id="live-model">${options}</select></label>
  <span id="live-path" title="${esc(models.get(model))}">${esc(relative(cwd, models.get(model)))}</span>
  <span id="live-stamp"></span>
</header>
<calmview-map src="/__model/${encodeURIComponent(model)}?t=${t}" deep-links></calmview-map>
</main>
<script type="module">
import '/viewer/calmview.js?t=${t}'
document.getElementById('live-stamp').textContent = 'loaded ' + new Date().toLocaleTimeString()
document.getElementById('live-model').onchange = (e) => {
  const q = new URLSearchParams(location.search); q.set('model', e.target.value)
  location.href = location.pathname + '?' + q
}
const status = document.getElementById('live-status')
const es = new EventSource('/__live')
es.onopen = () => status.classList.remove('off')
es.onerror = () => status.classList.add('off')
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
      if (all || file.endsWith(SUFFIX) || themeFiles.has(file))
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
