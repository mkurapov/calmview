#!/usr/bin/env node
// Render a CALM architecture file with the <calmview-map> component.
//
// Usage:
//   node render.mjs <model.architecture.json> -o <out.html> [--title <text>] [--theme <theme.json>]
//   node render.mjs <model.architecture.json> --component <out-dir>
//   either form with --audience <view id>: publish one audience view from metadata.views only
//
// Default output: one self-contained HTML file (viewer + model inlined, no network calls).
// --component: writes calmview.js and the model into <out-dir> for a docs site, and prints the embed snippet.
// --theme: a JSON object of design tokens, e.g. {"accent": "#7c3aed", "font": "Inter, sans-serif"}.
//          Keys map to --calmview-<key> (or pass full "--calmview-…" names); a "dark" object sets dark-mode values.
// --audience: the view is applied before the model is written out, so nodes it hides are not in the
//          output at all (not just hidden on screen), and the page has no audience picker.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const viewerPath = join(here, '..', 'viewer', 'calmview.js')

function fail(msg) {
  console.error(`error ${msg}`)
  process.exit(2)
}

const args = process.argv.slice(2)
const opt = (...names) => {
  for (const name of names) {
    const i = args.indexOf(name)
    if (i !== -1) {
      const v = args[i + 1]
      if (!v || v.startsWith('-')) fail(`${name} needs a value`)
      args.splice(i, 2)
      return v
    }
  }
  return undefined
}
const out = opt('-o', '--out')
const componentDir = opt('--component')
const titleArg = opt('--title')
const themeFile = opt('--theme')
const audience = opt('--audience')
const input = args[0]
if (!input || (!out && !componentDir)) {
  fail('usage: render.mjs <model.architecture.json> (-o <out.html> | --component <dir>) [--title <text>] [--theme <theme.json>] [--audience <view id>]')
}

const readJson = (f, what) => {
  let text
  try {
    text = readFileSync(f, 'utf8')
  } catch (e) {
    fail(`cannot read ${what} ${f}: ${e.code ?? e.message}`)
  }
  try {
    return JSON.parse(text)
  } catch (e) {
    fail(`${what} ${f} is not valid JSON: ${e.message}`)
  }
}

let model = readJson(input, 'model')
if (!Array.isArray(model.nodes) || !model.nodes.length) fail(`${input} has no nodes`)
let viewName = ''
if (audience) {
  const { viewsOf, exportView } = await import(pathToFileURL(viewerPath).href)
  const ids = viewsOf(model).map((v) => v['unique-id'])
  if (!ids.includes(audience)) fail(`${input} has no view "${audience}"${ids.length ? ` (views: ${ids.join(', ')})` : ' (no metadata.views)'}`)
  viewName = viewsOf(model).find((v) => v['unique-id'] === audience).name || audience
  model = exportView(model, audience)
}
const viewer = readFileSync(viewerPath, 'utf8')
if (/<\/script/i.test(viewer)) fail('viewer source contains "</script" and cannot be inlined')

const tokenName = (k) => (k.startsWith('--') ? k : `--calmview-${k}`)
const cssValue = (v) => String(v).replace(/[;{}<>]/g, '')
const decls = (obj) =>
  Object.entries(obj || {})
    .filter(([k, v]) => k !== 'dark' && (typeof v === 'string' || typeof v === 'number'))
    .map(([k, v]) => `${tokenName(k)}: ${cssValue(v)};`)
    .join(' ')
let themeCss = ''
if (themeFile) {
  const theme = readJson(themeFile, 'theme')
  themeCss = `calmview-map { ${decls(theme)} }`
  if (theme.dark) themeCss += ` calmview-map[data-theme='dark'] { ${decls(theme.dark)} }`
}

const title = titleArg || `${model.name || basename(input)} architecture${viewName ? ` for ${viewName.toLowerCase()}s` : ''}`
// Inside <script type="application/json">, escape "<" so no "</script>" or "<!--" can end the block early.
const modelJson = JSON.stringify(model).replace(/</g, '\\u003c')
const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

if (out) {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(title)}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: Canvas; color: CanvasText; }
  main { max-width: 1240px; margin: 0 auto; padding: 24px 20px 48px; }
  h1 { font-size: 20px; margin: 0 0 12px; }
  ${themeCss}
</style>
</head>
<body>
<main>
<h1>${escHtml(title)}</h1>
<calmview-map deep-links><script type="application/json">${modelJson}</script></calmview-map>
</main>
<script type="module">
${viewer}
</script>
</body>
</html>
`
  mkdirSync(dirname(resolve(out)), { recursive: true })
  writeFileSync(out, html)
  console.log(`wrote ${out} (${Math.round(html.length / 1024)} KB): ${model.nodes.length} nodes, ${(model.relationships || []).length} relationships, ${(model.flows || []).length} flows`)
}

if (componentDir) {
  mkdirSync(componentDir, { recursive: true })
  copyFileSync(viewerPath, join(componentDir, 'calmview.js'))
  const modelName = audience ? basename(input).replace(/(\.architecture)?\.json$/, `.${audience}$1.json`) : basename(input)
  writeFileSync(join(componentDir, modelName), JSON.stringify(model, null, 2))
  console.log(`wrote ${join(componentDir, 'calmview.js')} and ${join(componentDir, modelName)}`)
  console.log('\nEmbed in a docs page (paths relative to where the page is served):\n')
  console.log(`<script type="module" src="calmview.js"></script>`)
  console.log(`<calmview-map src="${modelName}" deep-links></calmview-map>`)
  if (themeCss) console.log(`\nTheme (add to the site's stylesheet):\n\n${themeCss}`)
}
