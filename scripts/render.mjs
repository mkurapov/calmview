#!/usr/bin/env node
// Render a CALM architecture file with the <calmview-map> component.
//
// Usage:
//   node render.mjs <model.architecture.json> -o <out.html> [--title <text>] [--theme <theme.json>]
//   node render.mjs <model.architecture.json> --component <out-dir>
//   either form with --audience <view id>: publish one audience view from metadata.views only
//   node render.mjs <option.proposal.json | proposals dir> ... -o <out.html> [--base <model.architecture.json>]
//   any form with --step-width <px>: the narrowest a flow step's text wraps to (default 480 on pages)
//
// Proposals: one self-contained page with the base ("Current") and each option as tabs, every option
// drawn as a diff against the base. The base comes from --base or from each option's
// metadata.proposal.base.path; all options must share it. A directory stands for its *.proposal.json files.
// The URL hash records the open option (calmview-option=<option id>), next to the map's own deep links.
//
// Default output: one self-contained HTML file (viewer + model inlined, no network calls).
// --component: writes calmview.js and the model into <out-dir> for a docs site, and prints the embed snippet.
// --theme: a JSON object of design tokens, e.g. {"accent": "#7c3aed", "font": "Inter, sans-serif"}.
//          Keys map to --calmview-<key> (or pass full "--calmview-…" names); a "dark" object sets dark-mode values.
// --audience: the view is applied before the model is written out, so nodes it hides are not in the
//          output at all (not just hidden on screen), and the page has no audience picker.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, dirname, join, relative, resolve } from 'node:path'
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
const baseArg = opt('--base')
// A page has the room a docs embed may not: wrap flow steps wider so each reads in a line or two.
const stepWidth = opt('--step-width') ?? '480'
if (!/^\d+$/.test(stepWidth)) fail('--step-width needs a number of pixels')
const unknownOpt = args.find((a) => a.startsWith('-'))
if (unknownOpt) fail(`unknown option ${unknownOpt}`)
const PATCH = '.proposal.json'
// A directory stands for the proposal options in it.
const inputs = args.flatMap((a) => {
  let st
  try {
    st = statSync(a)
  } catch (e) {
    fail(`cannot read ${a}: ${e.code ?? e.message}`)
  }
  if (!st.isDirectory()) return [a]
  const found = readdirSync(a).filter((f) => f.endsWith(PATCH)).sort().map((f) => join(a, f))
  if (!found.length) fail(`${a} has no *${PATCH} files`)
  return found
})
const proposalMode = !!baseArg || inputs.some((f) => f.endsWith(PATCH))
const input = inputs[0]
if (!proposalMode && inputs.length > 1) fail('give one model, or proposal files (*.proposal.json) for a proposal page')
if (proposalMode && (componentDir || audience)) fail('a proposal page takes neither --component nor --audience')
if (!input || (!out && !componentDir)) {
  fail('usage: render.mjs <model.architecture.json> (-o <out.html> | --component <dir>) [--title <text>] [--theme <theme.json>] [--audience <view id>]\n      render.mjs <option.proposal.json | dir> ... -o <out.html> [--base <model.architecture.json>] [--title <text>] [--theme <theme.json>]')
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

// ---- proposals: the base and its options, checked here so a broken option fails the build, not the reader
let proposal = null
if (proposalMode) {
  const { applyPatch, isPatch } = await import(pathToFileURL(viewerPath).href)
  const options = inputs.map((file) => {
    const doc = readJson(file, 'proposal')
    const p = doc.metadata?.basis === 'proposal' ? doc.metadata.proposal : null
    if (!p) fail(`${file} is not a proposal (no metadata.basis "proposal")`)
    return { file, doc, p, id: p.option?.id || basename(file).replace(/(\.proposal|\.architecture)?\.json$/, '') }
  })
  const bases = new Set(options.map((o) => (o.p.base?.path ? resolve(dirname(o.file), o.p.base.path) : null)))
  const baseFile = baseArg ? resolve(baseArg) : bases.size === 1 ? [...bases][0] : null
  if (!baseFile) fail(bases.has(null) ? 'an option has no metadata.proposal.base.path; pass --base <model>' : `the options name different bases (${[...bases].map((b) => relative(process.cwd(), b)).join(', ')}); pass --base <model> or render them separately`)
  let baseText
  try {
    baseText = readFileSync(baseFile, 'utf8')
  } catch (e) {
    fail(`cannot read base ${baseFile}: ${e.code ?? e.message}`)
  }
  const baseDoc = readJson(baseFile, 'base')
  if (!Array.isArray(baseDoc.nodes) || !baseDoc.nodes.length) fail(`${baseFile} has no nodes`)
  const baseHash = 'sha256:' + createHash('sha256').update(baseText).digest('hex').slice(0, 16)
  const ids = new Set(['current'])
  const features = new Set()
  for (const o of options) {
    if (ids.has(o.id)) fail(`option id "${o.id}" is used twice (or is "current"); give each option its own metadata.proposal.option.id`)
    ids.add(o.id)
    if (o.p.feature) features.add(o.p.feature)
    o.problems = []
    if (isPatch(o.doc)) o.problems = applyPatch(baseDoc, o.doc).problems
    else if (!Array.isArray(o.doc.nodes)) fail(`${o.file} is neither a patch nor a whole model`)
    if (o.problems.length) fail(`${o.file} does not fit its base ${relative(process.cwd(), baseFile)}:\n  ${o.problems.join('\n  ')}`)
    // Base drift: still renders, but the reader is told the option may no longer mean what it did.
    if (o.p.base?.hash && o.p.base.hash !== baseHash) o.problems.push(`Drafted against ${o.p.base.hash}; the base is now ${baseHash}, so this option may be out of date.`)
    for (const w of o.problems) console.warn(`warn ${basename(o.file)}: ${w}`)
  }
  if (features.size > 1) console.warn(`warn the options are for different features: ${[...features].join(', ')}`)
  proposal = { baseDoc, options, feature: [...features].join(', ') }
}

let model = proposal ? proposal.baseDoc : readJson(input, 'model')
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

const title =
  titleArg ||
  (proposal
    ? `${proposal.feature ? `${proposal.feature}: ` : ''}proposals for ${model.name || 'the system'}`
    : `${model.name || basename(input)} architecture${viewName ? ` for ${viewName.toLowerCase()}s` : ''}`)
// Inside <script type="application/json">, escape "<" so no "</script>" or "<!--" can end the block early.
const modelJson = JSON.stringify(model).replace(/</g, '\\u003c')
const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

if (out && proposal) {
  // Every model inline; the page script hands the open one and the base to the map with setModels,
  // so switching tabs keeps the level, selection and flow step where they exist in the next option.
  const data = {
    base: model,
    options: proposal.options.map((o) => ({ id: o.id, name: o.p.option?.name || o.id, status: o.p.status || 'draft', problems: o.problems, doc: o.doc }))
  }
  const dataJson = JSON.stringify(data).replace(/</g, '\\u003c')
  const chip = (st) => (st && st !== 'draft' ? ` <span class="pp-chip ${escHtml(st)}">${escHtml(st)}</span>` : '')
  const tab = (id, text, st) => `<a class="pp-tab" href="#calmview-option=${encodeURIComponent(id)}" data-option="${escHtml(id)}">${escHtml(text)}${chip(st)}</a>`
  const tabs = tab('current', `Current: ${model.name || 'base'}`) + data.options.map((o) => tab(o.id, o.name, o.status)).join('')
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(title)}</title>
<style>
  :root { color-scheme: light dark; scrollbar-gutter: stable; } /* a flow is taller than its map: the scrollbar it brings must not shift the page */
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: Canvas; color: CanvasText; }
  main { max-width: 1600px; margin: 0 auto; padding: 24px 20px 48px; }
  h1 { font-size: 20px; margin: 0 0 12px; }
  /* The option tabs stay pinned at the top; the map's own pinned toolbar and flow heads stop below
     them (--calmview-sticky-top, kept in step with their height by the page script). The room
     before the map is the tabs' own padding, so it stays pinned with them and the tabs and the map's
     toolbar read as one header instead of butting together. */
  .pp-top { position: sticky; top: 0; z-index: 10; display: flow-root; background: Canvas; padding-bottom: 16px; }
  .pp-tabs { display: flex; flex-wrap: wrap; column-gap: 24px; border-bottom: 1px solid color-mix(in srgb, CanvasText 12%, transparent); }
  .pp-tab { display: inline-flex; align-items: center; gap: 6px; padding: 8px 0; margin-bottom: -1px; border-bottom: 2px solid transparent; color: color-mix(in srgb, CanvasText 62%, Canvas); text-decoration: none; font-size: 14px; }
  .pp-tab:hover { color: CanvasText; }
  .pp-tab[aria-current] { color: CanvasText; border-bottom-color: CanvasText; }
  .pp-tab:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; border-radius: 2px; }
  .pp-chip { font-size: 11px; font-weight: 600; color: #fff; border-radius: 999px; padding: 0 7px; background: #59636e; }
  .pp-chip.chosen { background: #1a7f37; } .pp-chip.rejected { background: #cf222e; }
  .pp-err { color: #cf222e; font-size: 13px; margin: 8px 0 0; }
  /* The map pins its toolbar and flow heads over the page while stepping a long flow: same colour as the page. */
  calmview-map { --calmview-bg: Canvas; }
  ${themeCss}
</style>
</head>
<body>
<main>
<h1>${escHtml(title)}</h1>
<div class="pp-top">
<nav class="pp-tabs" aria-label="Proposal options">${tabs}</nav>
<p class="pp-err" hidden></p>
</div>
<calmview-map deep-links pin-steps step-width="${stepWidth}"></calmview-map>
</main>
<script type="application/json" id="pp-data">${dataJson}</script>
<script type="module">
${viewer}
;{
  const pp = JSON.parse(document.getElementById('pp-data').textContent)
  const map = document.querySelector('calmview-map')
  const err = document.querySelector('.pp-err')
  // Keep the map's pinned toolbar just under the sticky tabs, whatever their height.
  const top = document.querySelector('.pp-top')
  new ResizeObserver(() => document.querySelector('main').style.setProperty('--calmview-sticky-top', Math.floor(top.getBoundingClientRect().height) + 'px')).observe(top)
  const byId = new Map(pp.options.map((o) => [o.id, o]))
  // No option in the hash opens the first option: the page exists to review the options.
  const wanted = () => {
    const id = new URLSearchParams(location.hash.slice(1)).get('calmview-option')
    return id === 'current' || byId.has(id) ? id : pp.options[0].id
  }
  let shown = null
  const show = (id) => {
    if (id === shown) return
    shown = id
    const o = byId.get(id)
    for (const a of document.querySelectorAll('.pp-tab')) a.toggleAttribute('aria-current', a.dataset.option === id)
    err.textContent = o ? o.problems.join(' ') : ''
    err.hidden = !err.textContent
    // Every option goes along, so the map lays each view out once for all of them and nodes keep their places.
    const options = pp.options.map((x) => x.doc)
    map.setModels(o ? { model: o.doc, base: pp.base, options } : { model: pp.base, base: null, options })
  }
  for (const a of document.querySelectorAll('.pp-tab'))
    a.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
      e.preventDefault()
      if (a.dataset.option === shown) return
      // Keep the map's place in the hash, so the next option opens on the same level and flow step.
      const parts = location.hash.slice(1).split('&').filter((p) => p && !p.startsWith('calmview-option='))
      try {
        history.pushState(null, '', '#' + ['calmview-option=' + encodeURIComponent(a.dataset.option), ...parts].join('&'))
      } catch {}
      show(a.dataset.option)
    })
  // Back, forward and an edited hash; a change the map makes to its own keys leaves the option alone.
  window.addEventListener('popstate', () => show(wanted()))
  window.addEventListener('hashchange', () => show(wanted()))
  show(wanted())
}
</script>
</body>
</html>
`
  mkdirSync(dirname(resolve(out)), { recursive: true })
  writeFileSync(out, html)
  console.log(`wrote ${out} (${Math.round(html.length / 1024)} KB): base ${model.name || basename(input)} and ${data.options.length} option(s): ${data.options.map((o) => o.id).join(', ')}`)
} else if (out) {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(title)}</title>
<style>
  :root { color-scheme: light dark; scrollbar-gutter: stable; } /* a flow is taller than its map: the scrollbar it brings must not shift the page */
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: Canvas; color: CanvasText; }
  main { max-width: 1600px; margin: 0 auto; padding: 24px 20px 48px; }
  h1 { font-size: 20px; margin: 0 0 12px; }
  /* The map pins its toolbar and flow heads over the page while stepping a long flow: same colour as the page. */
  calmview-map { --calmview-bg: Canvas; }
  ${themeCss}
</style>
</head>
<body>
<main>
<h1>${escHtml(title)}</h1>
<calmview-map deep-links pin-steps step-width="${stepWidth}"><script type="application/json">${modelJson}</script></calmview-map>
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
