#!/usr/bin/env node
// Structural and convention checks for a CALM 1.3 architecture file. Not a full schema
// validation; use `calm validate -a <file>` from @finos/calm-cli for that.
//
// Usage:
//   node check-calm.mjs <file.architecture.json> [--root <repo-root>]
//                       [--base <previous.architecture.json> --changed <changed-paths.txt>]
//
//   --root     check that every metadata.sources path exists under the repo root
//   --base     previous version of the file (incremental mode)
//   --changed  file listing changed paths, one per line (e.g. `git diff --name-only main`);
//              nodes and relationships in --base they don't touch must stay as they were
import { readFileSync } from 'node:fs'
import { checkModel, sourceFinder } from '../../../scripts/lib/check.mjs'

const args = process.argv.slice(2)
const opt = (name) => {
  const i = args.indexOf(name)
  if (i === -1) return undefined
  const v = args[i + 1]
  args.splice(i, 2)
  if (!v || v.startsWith('--')) fail(`${name} needs a value`)
  return v
}
function fail(msg) {
  console.error(`error ${msg}`)
  process.exit(2)
}
const root = opt('--root')
const baseFile = opt('--base')
const changedFile = opt('--changed')
const file = args[0]
if (!file) fail('usage: check-calm.mjs <file.architecture.json> [--root <dir>] [--base <file> --changed <file>]')
if (Boolean(baseFile) !== Boolean(changedFile)) fail('--base and --changed go together')

const load = (f) => {
  let text
  try {
    text = readFileSync(f, 'utf8')
  } catch (e) {
    fail(`cannot read ${f}: ${e.code ?? e.message}`)
  }
  try {
    return JSON.parse(text)
  } catch (e) {
    fail(`${f} is not valid JSON: ${e.message}`)
  }
}

const doc = load(file)
let base
let changed
if (baseFile) {
  base = load(baseFile)
  let changedText
  try {
    changedText = readFileSync(changedFile, 'utf8')
  } catch (e) {
    fail(`cannot read ${changedFile}: ${e.code ?? e.message}`)
  }
  changed = changedText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
}

const { errors, warnings, stated, questions, nodes, relationships, flows, decomposed } = checkModel(doc, { root, found: root && sourceFinder(root), base, changed })
for (const w of warnings) console.log(`warn  ${w.message}`)
for (const e of errors) console.log(`error ${e.message}`)
for (const f of stated) console.log(`said  ${f}`)
for (const q of questions) console.log(`open  ${q}`)
console.log(
  `${nodes.length} nodes, ${relationships.length} relationships, ${flows.length} flows, ` +
    `${decomposed} decomposed units: ${errors.length} errors, ${warnings.length} warnings, ` +
    `${stated.length} stated facts, ${questions.length} open questions`
)
process.exit(errors.length ? 1 : 0)
