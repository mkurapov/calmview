// Reads a proposal's options (*.proposal.json, or a folder of them) and their shared base into one proposals
// file for the viewer: { basis: "proposals", base, options }. Checked here, so an option that no longer fits its
// base fails the build instead of confusing the reader.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'

export const PATCH = '.proposal.json'

const bad = (msg) => {
  throw new Error(msg)
}
const readJson = (f, what) => {
  let text
  try {
    text = readFileSync(f, 'utf8')
  } catch (e) {
    bad(`cannot read ${what} ${f}: ${e.code ?? e.message}`)
  }
  try {
    return { text, doc: JSON.parse(text) }
  } catch (e) {
    bad(`${what} ${f} is not valid JSON: ${e.message}`)
  }
}

// A folder stands for the options in it, in name order.
export const optionFiles = (inputs) =>
  inputs.flatMap((f) => {
    let dir = false
    try {
      dir = statSync(f).isDirectory()
    } catch {}
    return dir ? readdirSync(f).filter((x) => x.endsWith(PATCH)).sort().map((x) => join(f, x)) : [f]
  })

/**
 * @param {string[]} files the options, each a *.proposal.json
 * @param {{ viewer: object, base?: string }} o viewer: the viewer module; base: the base model, else each option's metadata.proposal.base.path
 * @returns {{ doc: object, warnings: string[] }}
 */
export function readProposals(files, { viewer, base }) {
  if (!files.length) bad('no *.proposal.json options found')
  const options = files.map((file) => {
    const { doc } = readJson(file, 'proposal')
    const p = doc.metadata?.basis === 'proposal' ? doc.metadata.proposal : null
    if (!p) bad(`${file} is not a proposal (no metadata.basis "proposal")`)
    return { file, doc, p, id: p.option?.id || basename(file).slice(0, -PATCH.length) }
  })
  const bases = new Set(options.map((o) => (o.p.base?.path ? resolve(dirname(o.file), o.p.base.path) : null)))
  const baseFile = base ? resolve(base) : bases.size === 1 ? [...bases][0] : null
  if (!baseFile)
    bad(bases.has(null) ? 'an option has no metadata.proposal.base.path; pass --base <model>' : `the options name different bases (${[...bases].map((b) => relative(process.cwd(), b)).join(', ')}); pass --base <model> or render them separately`)
  const { text, doc: baseDoc } = readJson(baseFile, 'base')
  if (!Array.isArray(baseDoc.nodes) || !baseDoc.nodes.length) bad(`${baseFile} has no nodes`)
  const hash = 'sha256:' + createHash('sha256').update(text).digest('hex').slice(0, 16)
  const ids = new Set()
  const warnings = []
  for (const o of options) {
    if (ids.has(o.id)) bad(`option id "${o.id}" is used twice; give each option its own metadata.proposal.option.id`)
    ids.add(o.id)
    if (viewer.isPatch(o.doc)) {
      const { problems } = viewer.applyPatch(baseDoc, o.doc)
      if (problems.length) bad(`${o.file} does not fit its base ${relative(process.cwd(), baseFile)}:\n  ${problems.join('\n  ')}`)
    } else if (!Array.isArray(o.doc.nodes) || !o.doc.nodes.length) bad(`${o.file} has no nodes`)
    // Base drift: it still renders, but the option may no longer mean what it did.
    if (o.p.base?.hash && o.p.base.hash !== hash) warnings.push(`${basename(o.file)} was drafted against ${o.p.base.hash}; the base is now ${hash}, so it may be out of date`)
  }
  const features = [...new Set(options.map((o) => o.p.feature).filter(Boolean))]
  return { doc: { basis: 'proposals', feature: features.join(', '), brief: options[0].p.brief || '', base: baseDoc, options: options.map((o) => o.doc) }, warnings }
}
