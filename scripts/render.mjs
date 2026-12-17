#!/usr/bin/env node
// Render a CALM architecture file with the <calmview-map> component.
//
// Usage:
//   node render.mjs <model.architecture.json> -o <out.html> [--title <text>] [--theme <theme.json>]
//   node render.mjs <model.architecture.json> --component <out-dir>
//   either form with --audience <view id>: publish one audience view from metadata.views only
//   either form with a <name>.changes.json from changes.mjs: the same system at two points in time
//   any form with --step-width <px>: the narrowest a flow step's text wraps to (default 480 on pages)
//   node render.mjs <option.proposal.json | proposals dir> ... -o <out.html> [--base <model>]
//       a proposal's options as tabs over the base, every option on one layout
//
// Changes: the page opens on the current map with what changed marked on it. --diff <style> pins one way of
// showing it (all or tour) and drops the picker.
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
import { pageOf } from './lib/page.mjs'
import { optionFiles, PATCH, readProposals } from './lib/proposals.mjs'
import { themeToCss } from './lib/theme.mjs'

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
const diff = opt('--diff')
const baseArg = opt('--base')
if (diff && !['all', 'tour'].includes(diff)) fail('--diff is one of all, tour')
// A page has the room a docs embed may not: wrap flow steps wider so each reads in a line or two.
const stepWidth = opt('--step-width') ?? '480'
if (!/^\d+$/.test(stepWidth)) fail('--step-width needs a number of pixels')
const unknownOpt = args.find((a) => a.startsWith('-'))
if (unknownOpt) fail(`unknown option ${unknownOpt}`)
const proposalFiles = optionFiles(args)
const isProposal = !!baseArg || (args.length > 0 && proposalFiles.length > 0 && proposalFiles.every((f) => f.endsWith(PATCH)))
if (!isProposal && args.length > 1) fail('give one model or changes file, or the options of a proposal (*.proposal.json, or their folder)')
if (isProposal && componentDir) fail('a proposals page takes no --component')
const input = args[0]
if (!input || (!out && !componentDir)) {
  fail('usage: render.mjs <model.architecture.json | name.changes.json> (-o <out.html> | --component <dir>) [--title <text>] [--theme <theme.json>] [--audience <view id>] [--diff <style>]\n       render.mjs <option.proposal.json | dir> ... -o <out.html> [--base <model>] [--title <text>] [--theme <theme.json>]')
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

const viewer = await import(pathToFileURL(viewerPath).href)
let model
if (isProposal) {
  try {
    const r = readProposals(proposalFiles, { viewer, base: baseArg })
    for (const w of r.warnings) console.warn(`warn ${w}`)
    model = r.doc
  } catch (e) {
    fail(e.message)
  }
} else model = readJson(input, 'model')
const themeCss = themeFile ? themeToCss(readJson(themeFile, 'theme')) : ''
let page
try {
  page = pageOf(model, { viewer, viewerSource: readFileSync(viewerPath, 'utf8'), name: basename(input), title: titleArg, audience, diff, stepWidth, themeCss })
} catch (e) {
  fail(e.message)
}
model = page.model
const { html, summary } = page
if (out) {
  mkdirSync(dirname(resolve(out)), { recursive: true })
  writeFileSync(out, html)
  console.log(`wrote ${out} (${Math.round(html.length / 1024)} KB): ${summary}`)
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
