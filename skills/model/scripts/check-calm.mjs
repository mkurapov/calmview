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
//              nodes in --base whose sources match none of them must keep their id
//
// A proposal patch (<option>.proposal.json) is applied to its base model (metadata.proposal.base.path,
// relative to the patch) and the result is checked. Ids the patch expects but the base lacks are
// errors; a base whose hash differs from metadata.proposal.base.hash is a warning (base drift).
import * as fs from 'node:fs'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const NODE_TYPES = ['actor', 'ecosystem', 'system', 'service', 'database', 'network', 'ldap', 'webclient', 'data-asset']
const PROTOCOLS = ['HTTP', 'HTTPS', 'FTP', 'SFTP', 'JDBC', 'WebSocket', 'SocketIO', 'LDAP', 'AMQP', 'TLS', 'mTLS', 'TCP']
const DIRECTIONS = ['source-to-destination', 'destination-to-source']
const SCHEMA = 'https://calm.finos.org/release/1.3/meta/calm.json'
const MESSAGE_KEYS = ['name', 'format', 'description', 'doc', 'example']
const FLOW_KEYS = ['unique-id', 'name', 'description', 'transitions', 'requirement-url', 'controls', 'metadata']
const KINDS = ['worker', 'cron', 'function', 'module', 'library', 'domain']
const DETAIL_KEYS = ['detailed-architecture', 'required-pattern']
const OWNED_TYPES = ['service', 'webclient', 'database']
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/
const globSync = fs.globSync // Node 22+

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

// CALM allows metadata as an object or an array of objects; read both the same way.
const meta = (x) => {
  const m = x?.metadata
  if (Array.isArray(m)) return Object.assign({}, ...m.filter((e) => e && typeof e === 'object'))
  return m && typeof m === 'object' ? m : {}
}
const asArray = (v) => (Array.isArray(v) ? v : [])

const globToRegex = (g) =>
  new RegExp(
    '^' +
      g
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*\/?/g, '\u0000')
        .replace(/\*/g, '[^/]*')
        .replace(/\?/g, '[^/]')
        .replace(/\u0000/g, '.*') +
      '$'
  )
// A changed path matches a source glob if the glob matches it, or the glob is a plain folder containing it.
const matches = (glob, path) => {
  const g = glob.replace(/^\.\//, '').replace(/\/$/, '')
  return globToRegex(g).test(path) || (!/[*?]/.test(g) && (path === g || path.startsWith(g + '/')))
}

let doc = load(file)
const errors = []
const warnings = []

const { isPatch, applyPatch } = await import(
  pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'viewer', 'calmview.js')).href
)
if (isPatch(doc)) {
  const base = meta(doc).proposal?.base
  if (!base?.path) fail(`${file} is a proposal patch without metadata.proposal.base.path`)
  const baseFile = resolve(dirname(file), base.path)
  let text
  try {
    text = readFileSync(baseFile, 'utf8')
  } catch (e) {
    fail(`cannot read the base model ${baseFile}: ${e.code ?? e.message}`)
  }
  const hash = 'sha256:' + createHash('sha256').update(text).digest('hex').slice(0, 16)
  if (base.hash && base.hash !== hash) warnings.push(`proposal: drafted against base ${base.hash}, ${base.path} is now ${hash}; check the patch still means what it did`)
  const applied = applyPatch(JSON.parse(text), doc)
  for (const p of applied.problems) errors.push(`proposal: ${p}`)
  doc = applied.doc
}

const nodes = asArray(doc.nodes)
const relationships = asArray(doc.relationships)
const flows = asArray(doc.flows)
if (!Array.isArray(doc.nodes)) errors.push('document: "nodes" must be an array')

// Facts the user gave in the skill's step 3c: "<id or topic>: <fact> (user, YYYY-MM-DD)".
const stated = asArray(meta(doc).stated)
if (meta(doc).stated !== undefined && !Array.isArray(meta(doc).stated)) errors.push('document: metadata.stated must be an array of strings')
for (const f of stated) {
  if (typeof f !== 'string') errors.push('document: every metadata.stated entry must be a string')
}
// Audience views: step rewording is gone; depth does that job (a view's depth caps it).
for (const v of asArray(meta(doc).views)) {
  const vid = v?.['unique-id'] || '(no id)'
  if (v?.steps !== undefined) warnings.push(`view ${vid}: "steps" is no longer applied; write the flow's depth-1 steps for every reader, mark the rest metadata.depth 2, and give the view "depth": 1`)
  if (v?.depth !== undefined && !(Number.isInteger(v.depth) && v.depth > 0)) errors.push(`view ${vid}: depth must be a positive integer, got ${JSON.stringify(v.depth)}`)
}
const statedIds = new Set(stated.filter((f) => typeof f === 'string').map((f) => f.split(':')[0].trim()))
// A proposal's new nodes have no code yet, so they cannot cite sources.
const isProposal = meta(doc).basis === 'proposal'

const seen = new Set()
const claim = (id, where) => {
  if (!id) errors.push(`${where}: missing unique-id`)
  else if (seen.has(id)) errors.push(`${where}: duplicate unique-id "${id}"`)
  else {
    seen.add(id)
    if (!KEBAB.test(id)) warnings.push(`${where}: id "${id}" is not kebab-case`)
  }
}

const byId = new Map()
const nodeInterfaces = new Map()
for (const n of nodes) {
  const id = n['unique-id']
  claim(id, `node ${id}`)
  byId.set(id, n)
  if (!n.name) errors.push(`node ${id}: missing name`)
  if (!n.description) warnings.push(`node ${id}: missing description`)
  if (!NODE_TYPES.includes(n['node-type'])) warnings.push(`node ${id}: non-standard node-type "${n['node-type']}"`)
  const ifaces = new Set()
  for (const i of asArray(n.interfaces)) {
    claim(i['unique-id'], `interface on ${id}`)
    ifaces.add(i['unique-id'])
  }
  nodeInterfaces.set(id, ifaces)

  for (const k of Object.keys(n.details ?? {})) {
    if (!DETAIL_KEYS.includes(k)) warnings.push(`node ${id}: details.${k} is not a CALM key; move it to metadata`)
  }
  const m = meta(n)
  if (m.kind === 'domain') {
    if (n['node-type'] !== 'system') warnings.push(`node ${id}: a domain group should be node-type system`)
    if (ifaces.size) errors.push(`node ${id}: a domain group has no interfaces`)
  }
  if (m.kind && !KINDS.includes(m.kind)) warnings.push(`node ${id}: unknown metadata.kind "${m.kind}"`)
  if (m.role !== undefined) warnings.push(`node ${id}: metadata.role is retired; give the external a metadata.category instead (Telemetry, Messaging, …)`)
  if (m.category !== undefined) {
    if (typeof m.category !== 'string' || !m.category.trim()) warnings.push(`node ${id}: metadata.category must be a non-empty string`)
    else if (n['node-type'] === 'actor' || asArray(m.sources).length) warnings.push(`node ${id}: only external systems (no sources) take a category`)
  }
  if (m.audience && !['public', 'internal'].includes(m.audience)) warnings.push(`node ${id}: metadata.audience must be public or internal`)
  if (m.sources && !Array.isArray(m.sources)) errors.push(`node ${id}: metadata.sources must be an array of paths`)
  const sources = asArray(m.sources)
  if (OWNED_TYPES.includes(n['node-type']) && !sources.length && !n.details?.['detailed-architecture'] && !statedIds.has(id) && !isProposal) {
    warnings.push(`node ${id}: no metadata.sources or metadata.stated entry (needed for repo links and PR diffs; skip only for externals)`)
  }
  if (root) {
    for (const s of sources) {
      const clean = s.replace(/^\.\//, '').replace(/\/$/, '')
      let found
      if (!/[*?[]/.test(clean)) found = existsSync(join(root, clean))
      else if (globSync) {
        // "packages/x/**" matches the folder itself; drop a trailing /** so empty folders still count.
        const pattern = clean.replace(/\/\*\*$/, '')
        found = /[*?[]/.test(pattern) ? globSync(pattern, { cwd: root }).length > 0 : existsSync(join(root, pattern))
      } else {
        // Node < 22 has no fs.globSync: check the folder before the first wildcard.
        const head = clean.split(/[*?[]/)[0]
        found = existsSync(join(root, head.slice(0, head.lastIndexOf('/') + 1) || '.'))
      }
      if (!found) errors.push(`node ${id}: source path "${s}" matches nothing under ${root}`)
    }
  }
}

const nodeExists = (id, where) => {
  if (!byId.has(id)) errors.push(`${where}: unknown node "${id}"`)
}

// A service container whose composed-of children carry interfaces was split by listener:
// nothing may connect into it. (Module children have no interfaces, so a monolith parent keeps its own.)
const listenerSplit = new Set()
for (const r of relationships) {
  const c = r['relationship-type']?.['composed-of']
  if (!c) continue
  const container = byId.get(c.container)
  if (container?.['node-type'] !== 'service') continue
  if (asArray(c.nodes).some((m) => nodeInterfaces.get(m)?.size)) listenerSplit.add(c.container)
}

const referenced = new Set()
const relIds = new Set()
for (const r of relationships) {
  const id = r['unique-id']
  claim(id, `relationship ${id}`)
  relIds.add(id)
  const t = r['relationship-type'] ?? {}
  const kinds = Object.keys(t)
  if (kinds.length !== 1) {
    errors.push(`relationship ${id}: relationship-type must have exactly one key, got [${kinds}]`)
    continue
  }
  if (r.protocol && !PROTOCOLS.includes(r.protocol)) {
    errors.push(`relationship ${id}: invalid protocol "${r.protocol}" (see references/protocol-mapping.md)`)
  }

  if (t.connects) {
    for (const [end, e] of [['source', t.connects.source], ['destination', t.connects.destination]]) {
      if (!e?.node) {
        errors.push(`relationship ${id}: connects.${end} missing node`)
        continue
      }
      referenced.add(e.node)
      nodeExists(e.node, `relationship ${id} ${end}`)
      if (meta(byId.get(e.node)).kind === 'domain') {
        errors.push(`relationship ${id}: ${end} "${e.node}" is a domain group; connect the service inside it instead`)
      }
      for (const i of asArray(e.interfaces)) {
        if (!nodeInterfaces.get(e.node)?.has(i)) errors.push(`relationship ${id} ${end}: node "${e.node}" has no interface "${i}"`)
      }
    }
    const dest = t.connects.destination?.node
    if (listenerSplit.has(dest)) {
      errors.push(`relationship ${id}: inbound edge targets decomposed parent "${dest}"; point it at the child API instead`)
    }
    if (!r.description) warnings.push(`relationship ${id}: missing description`)
  } else if (t.interacts) {
    const actor = t.interacts.actor
    referenced.add(actor)
    nodeExists(actor, `relationship ${id} actor`)
    if (byId.has(actor) && byId.get(actor)['node-type'] !== 'actor') {
      warnings.push(`relationship ${id}: interacts.actor "${actor}" is a ${byId.get(actor)['node-type']}, not an actor`)
    }
    if (!asArray(t.interacts.nodes).length) errors.push(`relationship ${id}: interacts.nodes is empty`)
    for (const n of asArray(t.interacts.nodes)) {
      referenced.add(n)
      nodeExists(n, `relationship ${id}`)
    }
  } else if (t['composed-of'] || t['deployed-in']) {
    const kind = t['composed-of'] ? 'composed-of' : 'deployed-in'
    const c = t[kind]
    referenced.add(c.container)
    nodeExists(c.container, `relationship ${id} container`)
    if (!asArray(c.nodes).length) errors.push(`relationship ${id}: ${kind}.nodes is missing or empty`)
    for (const n of asArray(c.nodes)) {
      referenced.add(n)
      nodeExists(n, `relationship ${id}`)
    }
  } else if (!t.options) {
    warnings.push(`relationship ${id}: unknown relationship-type "${kinds[0]}"`)
  }
}

for (const p of listenerSplit) {
  if (nodeInterfaces.get(p)?.size) {
    warnings.push(`node ${p}: decomposed parent still has interfaces [${[...nodeInterfaces.get(p)]}]; move each to its own child API`)
  }
}
for (const n of nodes) {
  if (!referenced.has(n['unique-id'])) warnings.push(`node ${n['unique-id']}: not in any relationship`)
}

if (doc.$schema !== SCHEMA) warnings.push(`$schema is ${JSON.stringify(doc.$schema)}, expected ${SCHEMA}`)

for (const f of flows) {
  const id = f['unique-id']
  claim(id, `flow ${id}`)
  const transitions = asArray(f.transitions)
  if (!transitions.length) errors.push(`flow ${id}: no transitions`)
  for (const k of ['name', 'description']) if (!f[k]) errors.push(`flow ${id}: missing ${k}`)
  for (const k of Object.keys(f)) if (!FLOW_KEYS.includes(k)) errors.push(`flow ${id}: "${k}" is not allowed on a flow in CALM 1.3 (put it in metadata)`)
  const seqs = []
  for (const tr of transitions) {
    if (!relIds.has(tr['relationship-unique-id'])) errors.push(`flow ${id}: unknown relationship "${tr['relationship-unique-id']}"`)
    const s = tr['sequence-number']
    if (!Number.isInteger(s)) errors.push(`flow ${id}: sequence-number must be an integer, got ${JSON.stringify(s)}`)
    else if (seqs.includes(s)) errors.push(`flow ${id}: duplicate sequence-number ${s}`)
    else seqs.push(s)
    if (tr.direction && !DIRECTIONS.includes(tr.direction)) errors.push(`flow ${id}: invalid direction "${tr.direction}"`)
    if (!tr.description) errors.push(`flow ${id}: step ${s} has no description (required in CALM 1.3)`)
    // Detail: the longer account a short step label leaves out (metadata.detail: string).
    const detail = meta(tr).detail
    if (detail !== undefined && (typeof detail !== 'string' || !detail.trim())) errors.push(`flow ${id}: step ${s}: metadata.detail must be non-empty text`)
    // Messages: what the step sends (metadata.messages: [{ name, format, description, doc, example }]).
    const msgs = meta(tr).messages
    if (msgs !== undefined && !Array.isArray(msgs)) errors.push(`flow ${id}: step ${s}: metadata.messages must be an array`)
    for (const [k, msg] of asArray(msgs).entries()) {
      const where = `flow ${id}: step ${s}: message ${k + 1}`
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
        errors.push(`${where} must be an object { name, format, description, doc, example }`)
        continue
      }
      if (typeof msg.name !== 'string' || !msg.name.trim()) errors.push(`${where} has no name`)
      for (const k2 of ['format', 'description', 'doc']) if (msg[k2] !== undefined && typeof msg[k2] !== 'string') errors.push(`${where}: ${k2} must be a string`)
      for (const k2 of Object.keys(msg)) if (!MESSAGE_KEYS.includes(k2)) warnings.push(`${where}: unknown key "${k2}"`)
      if (msg.example === undefined && !msg.description) warnings.push(`${where} has neither an example nor a description`)
    }
  }
  const sorted = [...seqs].sort((a, b) => a - b)
  if (sorted.some((s, i) => s !== i + 1)) warnings.push(`flow ${id}: sequence-numbers are [${sorted}], expected 1..${sorted.length}`)
  // Depth: a step deeper than 1 is how the shallower step before it happens (metadata.depth: 1, 2, …).
  let prevDepth = 0
  let deeper = 0
  for (const tr of [...transitions].sort((a, b) => (a['sequence-number'] ?? 0) - (b['sequence-number'] ?? 0))) {
    const d = meta(tr).depth
    const s = tr['sequence-number']
    if (d !== undefined && !(Number.isInteger(d) && d > 0)) {
      errors.push(`flow ${id}: step ${s}: metadata.depth must be a positive integer, got ${JSON.stringify(d)}`)
      continue
    }
    const depth = d ?? 1
    if (depth > prevDepth + 1) errors.push(`flow ${id}: step ${s}: depth ${depth} after depth ${prevDepth}${prevDepth ? '' : ' (the first step)'}; depth goes up one level at a time from 1`)
    if (depth > 1) deeper++
    prevDepth = depth
  }
  if (deeper && deeper === transitions.length - 1) warnings.push(`flow ${id}: every step but the first is deeper than 1, so the folded flow is one step`)
  // Flows have no notes: a stretch left out goes in as deeper steps (metadata.depth) instead.
  if (meta(f).notes !== undefined) warnings.push(`flow ${id}: metadata.notes is not drawn; write what it says as steps with metadata.depth 2 under the step it follows`)
  // Phases: named stretches of the flow, each from a step until the next phase (metadata.phases: [{ from, name }]).
  const phases = meta(f).phases
  if (phases !== undefined && !Array.isArray(phases)) errors.push(`flow ${id}: metadata.phases must be an array`)
  const phaseNames = new Set()
  let lastFrom = -Infinity
  for (const [k, p] of asArray(phases).entries()) {
    const where = `flow ${id}: phase ${k + 1}`
    if (!p || typeof p !== 'object') {
      errors.push(`${where} must be an object { from, name }`)
      continue
    }
    if (typeof p.name !== 'string' || !p.name.trim()) errors.push(`${where} has no name`)
    else if (phaseNames.has(p.name)) errors.push(`${where}: name "${p.name}" is used twice`)
    else phaseNames.add(p.name)
    if (!Number.isInteger(p.from) || !seqs.includes(p.from)) errors.push(`${where}: from must be a sequence-number of the flow, got ${JSON.stringify(p.from)}`)
    else if (p.from <= lastFrom) errors.push(`${where}: from ${p.from} must come after the previous phase's ${lastFrom}`)
    else lastFrom = p.from
    for (const k2 of Object.keys(p)) if (!['from', 'name'].includes(k2)) warnings.push(`${where}: unknown key "${k2}"`)
  }
  if (asArray(phases).length === 1) warnings.push(`flow ${id}: a single phase adds nothing; drop it or split the flow into more`)
  // Squash: containers the sequence view draws as one lifeline when the flow opens (metadata.squash: [<node id>]).
  const squash = meta(f).squash
  if (squash !== undefined && !Array.isArray(squash)) errors.push(`flow ${id}: metadata.squash must be an array of container ids`)
  for (const c of asArray(squash)) {
    const isContainer = relationships.some((r) => r['relationship-type']?.['composed-of']?.container === c || r['relationship-type']?.['deployed-in']?.container === c)
    if (!nodes.some((x) => x['unique-id'] === c)) errors.push(`flow ${id}: unknown node "${c}" in metadata.squash`)
    else if (!isContainer) warnings.push(`flow ${id}: "${c}" in metadata.squash has no parts, so there is nothing to squash`)
  }
  const cont = meta(f).continues
  if (cont && !/^[^/\s]+\/flow-[a-z0-9-]+$/.test(cont)) warnings.push(`flow ${id}: metadata.continues "${cont}" should look like <scope>/flow-<name>`)
}

if (baseFile) {
  const base = load(baseFile)
  let changedText
  try {
    changedText = readFileSync(changedFile, 'utf8')
  } catch (e) {
    fail(`cannot read ${changedFile}: ${e.code ?? e.message}`)
  }
  const changed = changedText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  for (const n of asArray(base.nodes)) {
    const id = n['unique-id']
    const sources = asArray(meta(n).sources)
    const touched = sources.some((g) => changed.some((p) => matches(g, p)))
    if (!touched && !byId.has(id)) {
      errors.push(`node ${id}: in --base and none of its sources changed, but it is missing now (renamed or dropped?)`)
    }
  }
}

const questions = asArray(meta(doc)['open-questions'])
for (const w of warnings) console.log(`warn  ${w}`)
for (const e of errors) console.log(`error ${e}`)
for (const f of stated) console.log(`said  ${f}`)
for (const q of questions) console.log(`open  ${q}`)
console.log(
  `${nodes.length} nodes, ${relationships.length} relationships, ${flows.length} flows, ` +
    `${listenerSplit.size} decomposed units: ${errors.length} errors, ${warnings.length} warnings, ` +
    `${stated.length} stated facts, ${questions.length} open questions`
)
process.exit(errors.length ? 1 : 0)
