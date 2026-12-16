// Structural and convention checks for a CALM 1.3 architecture file, shared by check-calm.mjs and the
// VS Code extension's Problems panel, so the two never disagree.
import * as fs from 'node:fs'
import { join } from 'node:path'
import { matches } from './paths.mjs'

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

// CALM allows metadata as an object or an array of objects; read both the same way.
const meta = (x) => {
  const m = x?.metadata
  if (Array.isArray(m)) return Object.assign({}, ...m.filter((e) => e && typeof e === 'object'))
  return m && typeof m === 'object' ? m : {}
}
const asArray = (v) => (Array.isArray(v) ? v : [])

// Whether a metadata.sources path exists under a folder.
export function sourceFinder(root) {
  const globSync = fs.globSync // Node 22+
  return (s) => {
    const clean = s.replace(/^\.\//, '').replace(/\/$/, '')
    if (!/[*?[]/.test(clean)) return fs.existsSync(join(root, clean))
    if (globSync) {
      // "packages/x/**" matches the folder itself; drop a trailing /** so empty folders still count.
      const pattern = clean.replace(/\/\*\*$/, '')
      return /[*?[]/.test(pattern) ? globSync(pattern, { cwd: root, exclude: (f) => /(^|[\\/])node_modules$/.test(f) }).length > 0 : fs.existsSync(join(root, pattern))
    }
    // Node < 22 has no fs.globSync: check the folder before the first wildcard.
    const head = clean.split(/[*?[]/)[0]
    return fs.existsSync(join(root, head.slice(0, head.lastIndexOf('/') + 1) || '.'))
  }
}

// Checks a model. Options:
//   root, found     the repo root as the messages name it, and whether a source path exists (see sourceFinder);
//                   without `found` source paths aren't checked
//   base, changed   a previous version of the model and the paths changed since: what they don't touch must be the same
// Each error and warning is { message, at }, `at` being its place in the document, e.g. ['flows', 0, 'transitions', 2].
export function checkModel(doc, { root, found, base, changed = [] } = {}) {
  const errors = []
  const warnings = []
  let at = []
  const error = (message) => errors.push({ message, at })
  const warn = (message) => warnings.push({ message, at })

  at = []
  const nodes = asArray(doc.nodes)
  const relationships = asArray(doc.relationships)
  const flows = asArray(doc.flows)
  if (!Array.isArray(doc.nodes)) error('document: "nodes" must be an array')

  // Facts the user gave in the skill's step 3c: "<id or topic>: <fact> (user, YYYY-MM-DD)".
  const stated = asArray(meta(doc).stated)
  if (meta(doc).stated !== undefined && !Array.isArray(meta(doc).stated)) error('document: metadata.stated must be an array of strings')
  for (const [i, f] of stated.entries()) {
    at = ['metadata', 'stated', i]
    if (typeof f !== 'string') error('document: every metadata.stated entry must be a string')
  }
  // Audience views: step rewording is gone; depth does that job (a view's depth caps it).
  for (const [i, v] of asArray(meta(doc).views).entries()) {
    at = ['metadata', 'views', i]
    const vid = v?.['unique-id'] || '(no id)'
    if (v?.steps !== undefined) warn(`view ${vid}: "steps" is no longer applied; write the flow's depth-1 steps for every reader, mark the rest metadata.depth 2, and give the view "depth": 1`)
    if (v?.depth !== undefined && !(Number.isInteger(v.depth) && v.depth > 0)) error(`view ${vid}: depth must be a positive integer, got ${JSON.stringify(v.depth)}`)
  }
  const statedIds = new Set(stated.filter((f) => typeof f === 'string').map((f) => f.split(':')[0].trim()))
  const seen = new Set()
  const claim = (id, where) => {
    if (!id) error(`${where}: missing unique-id`)
    else if (seen.has(id)) error(`${where}: duplicate unique-id "${id}"`)
    else {
      seen.add(id)
      if (!KEBAB.test(id)) warn(`${where}: id "${id}" is not kebab-case`)
    }
  }

  const byId = new Map()
  const nodeInterfaces = new Map()
  for (const [ni, n] of nodes.entries()) {
    at = ['nodes', ni]
    const id = n['unique-id']
    claim(id, `node ${id}`)
    byId.set(id, n)
    if (!n.name) error(`node ${id}: missing name`)
    if (!n.description) warn(`node ${id}: missing description`)
    if (!NODE_TYPES.includes(n['node-type'])) warn(`node ${id}: non-standard node-type "${n['node-type']}"`)
    const ifaces = new Set()
    for (const [k, i] of asArray(n.interfaces).entries()) {
      at = ['nodes', ni, 'interfaces', k]
      claim(i['unique-id'], `interface on ${id}`)
      ifaces.add(i['unique-id'])
    }
    at = ['nodes', ni]
    nodeInterfaces.set(id, ifaces)

    for (const k of Object.keys(n.details ?? {})) {
      if (!DETAIL_KEYS.includes(k)) warn(`node ${id}: details.${k} is not a CALM key; move it to metadata`)
    }
    const m = meta(n)
    if (m.kind === 'domain') {
      if (n['node-type'] !== 'system') warn(`node ${id}: a domain group should be node-type system`)
      if (ifaces.size) error(`node ${id}: a domain group has no interfaces`)
    }
    if (m.kind && !KINDS.includes(m.kind)) warn(`node ${id}: unknown metadata.kind "${m.kind}"`)
    if (m.role !== undefined) warn(`node ${id}: metadata.role is retired; give the external a metadata.category instead (Telemetry, Messaging, …)`)
    if (m.category !== undefined) {
      if (typeof m.category !== 'string' || !m.category.trim()) warn(`node ${id}: metadata.category must be a non-empty string`)
      else if (n['node-type'] === 'actor' || asArray(m.sources).length) warn(`node ${id}: only external systems (no sources) take a category`)
    }
    if (m.audience && !['public', 'internal'].includes(m.audience)) warn(`node ${id}: metadata.audience must be public or internal`)
    if (m.sources && !Array.isArray(m.sources)) error(`node ${id}: metadata.sources must be an array of paths`)
    const sources = asArray(m.sources)
    if (OWNED_TYPES.includes(n['node-type']) && !sources.length && !n.details?.['detailed-architecture'] && !statedIds.has(id)) {
      warn(`node ${id}: no metadata.sources or metadata.stated entry (needed for repo links and PR diffs; skip only for externals)`)
    }
    if (found) {
      for (const [k, s] of sources.entries()) {
        at = ['nodes', ni, 'metadata', 'sources', k]
        if (!found(s)) error(`node ${id}: source path "${s}" matches nothing under ${root}`)
      }
    }
  }

  const nodeExists = (id, where) => {
    if (!byId.has(id)) error(`${where}: unknown node "${id}"`)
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
  for (const [ri, r] of relationships.entries()) {
    at = ['relationships', ri]
    const id = r['unique-id']
    claim(id, `relationship ${id}`)
    relIds.add(id)
    const t = r['relationship-type'] ?? {}
    const kinds = Object.keys(t)
    if (kinds.length !== 1) {
      error(`relationship ${id}: relationship-type must have exactly one key, got [${kinds}]`)
      continue
    }
    if (r.protocol && !PROTOCOLS.includes(r.protocol)) {
      error(`relationship ${id}: invalid protocol "${r.protocol}" (see references/protocol-mapping.md)`)
    }

    if (t.connects) {
      for (const [end, e] of [['source', t.connects.source], ['destination', t.connects.destination]]) {
        if (!e?.node) {
          error(`relationship ${id}: connects.${end} missing node`)
          continue
        }
        referenced.add(e.node)
        nodeExists(e.node, `relationship ${id} ${end}`)
        if (meta(byId.get(e.node)).kind === 'domain') {
          error(`relationship ${id}: ${end} "${e.node}" is a domain group; connect the service inside it instead`)
        }
        for (const i of asArray(e.interfaces)) {
          if (!nodeInterfaces.get(e.node)?.has(i)) error(`relationship ${id} ${end}: node "${e.node}" has no interface "${i}"`)
        }
      }
      const dest = t.connects.destination?.node
      if (listenerSplit.has(dest)) {
        error(`relationship ${id}: inbound edge targets decomposed parent "${dest}"; point it at the child API instead`)
      }
      if (!r.description) warn(`relationship ${id}: missing description`)
    } else if (t.interacts) {
      const actor = t.interacts.actor
      referenced.add(actor)
      nodeExists(actor, `relationship ${id} actor`)
      if (byId.has(actor) && byId.get(actor)['node-type'] !== 'actor') {
        warn(`relationship ${id}: interacts.actor "${actor}" is a ${byId.get(actor)['node-type']}, not an actor`)
      }
      if (!asArray(t.interacts.nodes).length) error(`relationship ${id}: interacts.nodes is empty`)
      for (const n of asArray(t.interacts.nodes)) {
        referenced.add(n)
        nodeExists(n, `relationship ${id}`)
      }
    } else if (t['composed-of'] || t['deployed-in']) {
      const kind = t['composed-of'] ? 'composed-of' : 'deployed-in'
      const c = t[kind]
      referenced.add(c.container)
      nodeExists(c.container, `relationship ${id} container`)
      if (!asArray(c.nodes).length) error(`relationship ${id}: ${kind}.nodes is missing or empty`)
      for (const n of asArray(c.nodes)) {
        referenced.add(n)
        nodeExists(n, `relationship ${id}`)
      }
    } else if (!t.options) {
      warn(`relationship ${id}: unknown relationship-type "${kinds[0]}"`)
    }
  }

  for (const p of listenerSplit) {
    at = ['nodes', nodes.findIndex((n) => n['unique-id'] === p)]
    if (nodeInterfaces.get(p)?.size) {
      warn(`node ${p}: decomposed parent still has interfaces [${[...nodeInterfaces.get(p)]}]; move each to its own child API`)
    }
  }
  for (const [ni, n] of nodes.entries()) {
    at = ['nodes', ni]
    if (!referenced.has(n['unique-id'])) warn(`node ${n['unique-id']}: not in any relationship`)
  }

  at = ['$schema']
  if (doc.$schema !== SCHEMA) warn(`$schema is ${JSON.stringify(doc.$schema)}, expected ${SCHEMA}`)

  for (const [fi, f] of flows.entries()) {
    at = ['flows', fi]
    const id = f['unique-id']
    claim(id, `flow ${id}`)
    const transitions = asArray(f.transitions)
    if (!transitions.length) error(`flow ${id}: no transitions`)
    for (const k of ['name', 'description']) if (!f[k]) error(`flow ${id}: missing ${k}`)
    for (const k of Object.keys(f)) if (!FLOW_KEYS.includes(k)) error(`flow ${id}: "${k}" is not allowed on a flow in CALM 1.3 (put it in metadata)`)
    const seqs = []
    for (const [ti, tr] of transitions.entries()) {
      at = ['flows', fi, 'transitions', ti]
      if (!relIds.has(tr['relationship-unique-id'])) error(`flow ${id}: unknown relationship "${tr['relationship-unique-id']}"`)
      const s = tr['sequence-number']
      if (!Number.isInteger(s)) error(`flow ${id}: sequence-number must be an integer, got ${JSON.stringify(s)}`)
      else if (seqs.includes(s)) error(`flow ${id}: duplicate sequence-number ${s}`)
      else seqs.push(s)
      if (tr.direction && !DIRECTIONS.includes(tr.direction)) error(`flow ${id}: invalid direction "${tr.direction}"`)
      if (!tr.description) error(`flow ${id}: step ${s} has no description (required in CALM 1.3)`)
      // Detail: the longer account a short step label leaves out (metadata.detail: string).
      const detail = meta(tr).detail
      if (detail !== undefined && (typeof detail !== 'string' || !detail.trim())) error(`flow ${id}: step ${s}: metadata.detail must be non-empty text`)
      // Messages: what the step sends (metadata.messages: [{ name, format, description, doc, example }]).
      const msgs = meta(tr).messages
      if (msgs !== undefined && !Array.isArray(msgs)) error(`flow ${id}: step ${s}: metadata.messages must be an array`)
      for (const [k, msg] of asArray(msgs).entries()) {
        const where = `flow ${id}: step ${s}: message ${k + 1}`
        if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
          error(`${where} must be an object { name, format, description, doc, example }`)
          continue
        }
        if (typeof msg.name !== 'string' || !msg.name.trim()) error(`${where} has no name`)
        for (const k2 of ['format', 'description', 'doc']) if (msg[k2] !== undefined && typeof msg[k2] !== 'string') error(`${where}: ${k2} must be a string`)
        for (const k2 of Object.keys(msg)) if (!MESSAGE_KEYS.includes(k2)) warn(`${where}: unknown key "${k2}"`)
        if (msg.example === undefined && !msg.description) warn(`${where} has neither an example nor a description`)
      }
    }
    at = ['flows', fi]
    const sorted = [...seqs].sort((a, b) => a - b)
    if (sorted.some((s, i) => s !== i + 1)) warn(`flow ${id}: sequence-numbers are [${sorted}], expected 1..${sorted.length}`)
    // Depth: a step deeper than 1 is how the shallower step before it happens (metadata.depth: 1, 2, …).
    let prevDepth = 0
    let deeper = 0
    for (const tr of [...transitions].sort((a, b) => (a['sequence-number'] ?? 0) - (b['sequence-number'] ?? 0))) {
      at = ['flows', fi, 'transitions', transitions.indexOf(tr)]
      const d = meta(tr).depth
      const s = tr['sequence-number']
      if (d !== undefined && !(Number.isInteger(d) && d > 0)) {
        error(`flow ${id}: step ${s}: metadata.depth must be a positive integer, got ${JSON.stringify(d)}`)
        continue
      }
      const depth = d ?? 1
      if (depth > prevDepth + 1) error(`flow ${id}: step ${s}: depth ${depth} after depth ${prevDepth}${prevDepth ? '' : ' (the first step)'}; depth goes up one level at a time from 1`)
      if (depth > 1) deeper++
      prevDepth = depth
    }
    at = ['flows', fi]
    if (deeper && deeper === transitions.length - 1) warn(`flow ${id}: every step but the first is deeper than 1, so the folded flow is one step`)
    // Flows have no notes: a stretch left out goes in as deeper steps (metadata.depth) instead.
    if (meta(f).notes !== undefined) warn(`flow ${id}: metadata.notes is not drawn; write what it says as steps with metadata.depth 2 under the step it follows`)
    // Phases: named stretches of the flow, each from a step until the next phase (metadata.phases: [{ from, name }]).
    const phases = meta(f).phases
    if (phases !== undefined && !Array.isArray(phases)) error(`flow ${id}: metadata.phases must be an array`)
    const phaseNames = new Set()
    let lastFrom = -Infinity
    for (const [k, p] of asArray(phases).entries()) {
      at = ['flows', fi, 'metadata', 'phases', k]
      const where = `flow ${id}: phase ${k + 1}`
      if (!p || typeof p !== 'object') {
        error(`${where} must be an object { from, name }`)
        continue
      }
      if (typeof p.name !== 'string' || !p.name.trim()) error(`${where} has no name`)
      else if (phaseNames.has(p.name)) error(`${where}: name "${p.name}" is used twice`)
      else phaseNames.add(p.name)
      if (!Number.isInteger(p.from) || !seqs.includes(p.from)) error(`${where}: from must be a sequence-number of the flow, got ${JSON.stringify(p.from)}`)
      else if (p.from <= lastFrom) error(`${where}: from ${p.from} must come after the previous phase's ${lastFrom}`)
      else lastFrom = p.from
      for (const k2 of Object.keys(p)) if (!['from', 'name'].includes(k2)) warn(`${where}: unknown key "${k2}"`)
    }
    at = ['flows', fi]
    if (asArray(phases).length === 1) warn(`flow ${id}: a single phase adds nothing; drop it or split the flow into more`)
    // Squash: containers the sequence view draws as one lifeline when the flow opens (metadata.squash: [<node id>]).
    const squash = meta(f).squash
    if (squash !== undefined && !Array.isArray(squash)) error(`flow ${id}: metadata.squash must be an array of container ids`)
    for (const c of asArray(squash)) {
      const isContainer = relationships.some((r) => r['relationship-type']?.['composed-of']?.container === c || r['relationship-type']?.['deployed-in']?.container === c)
      if (!nodes.some((x) => x['unique-id'] === c)) error(`flow ${id}: unknown node "${c}" in metadata.squash`)
      else if (!isContainer) warn(`flow ${id}: "${c}" in metadata.squash has no parts, so there is nothing to squash`)
    }
    const cont = meta(f).continues
    if (cont && !/^[^/\s]+\/flow-[a-z0-9-]+$/.test(cont)) warn(`flow ${id}: metadata.continues "${cont}" should look like <scope>/flow-<name>`)
  }

  at = []
  if (base) {
    const own = (n) => asArray(meta(n).sources).some((g) => changed.some((p) => matches(g, p)))
    const all = [...asArray(base.nodes), ...nodes]
    const touched = new Set(all.filter(own).map((n) => n['unique-id']))
    const endsOf = (r) => {
      const t = r['relationship-type'] ?? {}
      return t.connects ? [t.connects.source?.node, t.connects.destination?.node] : t.interacts ? [t.interacts.actor, ...asArray(t.interacts.nodes)] : []
    }
    const near = (r) => endsOf(r).some((id) => touched.has(id))
    // Something with no files of its own (an external, an actor) goes with the parts it is connected to.
    const sourced = new Set(all.filter((n) => asArray(meta(n).sources).length).map((n) => n['unique-id']))
    const beside = new Set([...asArray(base.relationships), ...relationships].filter(near).flatMap(endsOf).filter((id) => !sourced.has(id)))
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
    for (const n of asArray(base.nodes)) {
      const id = n['unique-id']
      if (touched.has(id) || beside.has(id)) continue
      if (!byId.has(id)) error(`node ${id}: in --base and none of its sources changed, but it is missing now (renamed or dropped?)`)
      else if (!same(n, byId.get(id))) error(`node ${id}: none of its sources changed, but it was edited`)
    }
    for (const r of asArray(base.relationships)) {
      const id = r['unique-id']
      if (!endsOf(r).length || near(r)) continue
      const cur = relationships.find((x) => x['unique-id'] === id)
      if (!cur) error(`relationship ${id}: no sources at either end changed, but it is missing now`)
      else if (!same(r, cur)) error(`relationship ${id}: no sources at either end changed, but it was edited`)
    }
  }

  const questions = asArray(meta(doc)['open-questions'])
  return { errors, warnings, stated, questions, nodes, relationships, flows, decomposed: listenerSplit.size }
}
