// <calmview-map>: a dependency-free web component that renders a FINOS CALM architecture.
//
//   <calmview-map src="system.architecture.json" deep-links></calmview-map>
//   <calmview-map> with the model inline in a child script element of type application/json
//   el.model = modelObject
//
// Attributes: src, deep-links (sync view state to the URL hash), theme="light|dark" (force a theme),
// audience="<view id>" (show one audience view from metadata.views and hide the picker),
// view="<node id>" (open inside this container instead of the model's metadata.start or L0).
// Styling: CSS custom properties --calmview-font, --calmview-fg, --calmview-muted, --calmview-bg, --calmview-surface,
// --calmview-border, --calmview-edge, --calmview-accent, --calmview-radius; ::part(toolbar|breadcrumbs|canvas|panel|context).

const BROKER_RE = /kafka|nats|mqtt|rabbit|amqp|pub\/?sub|sqs|sns|eventbridge|kinesis|event ?hub|service ?bus/i
const INFRA_TYPES = new Set(['database', 'network', 'data-asset'])
// Stands in for the supporting services (metadata.role: "supporting") hidden at a level.
const STUB = '__supporting'

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

function metaOf(x) {
  const m = x && x.metadata
  if (Array.isArray(m)) return Object.assign({}, ...m.filter((e) => e && typeof e === 'object'))
  return m && typeof m === 'object' ? m : {}
}

function firstSentence(s, max = 160) {
  const t = String(s || '').trim()
  const m = t.match(/^.*?[.!?](\s|$)/)
  const out = m ? m[0].trim() : t
  return out.length > max ? out.slice(0, max - 1) + '…' : out
}

// ---------------------------------------------------------------------------------------------
// Model

function parseModel(doc) {
  const N = new Map()
  ;(doc.nodes || []).forEach((n, i) => {
    const id = n['unique-id']
    if (!id) return
    N.set(id, {
      id,
      i,
      raw: n,
      type: n['node-type'] || 'service',
      name: n.name || id,
      desc: n.description || '',
      meta: metaOf(n),
      details: n.details || {},
      interfaces: Array.isArray(n.interfaces) ? n.interfaces : [],
      parent: null,
      children: [],
      cands: []
    })
  })

  const edges = []
  const rels = new Map()
  const brokers = new Set()
  for (const r of doc.relationships || []) {
    const id = r['unique-id']
    rels.set(id, r)
    const t = r['relationship-type'] || {}
    const rm = metaOf(r)
    if (t['composed-of']) {
      const c = t['composed-of']
      for (const m of c.nodes || []) {
        if (N.has(m) && N.has(c.container) && m !== c.container) N.get(m).cands.push(c.container)
      }
    } else if (t.connects) {
      const s = t.connects.source && t.connects.source.node
      const d = t.connects.destination && t.connects.destination.node
      if (!N.has(s) || !N.has(d)) continue
      const detail = rm['protocol-detail'] || ''
      edges.push({ id, relId: id, src: s, dst: d, kind: 'connects', desc: r.description || '', protocol: r.protocol || '', detail })
      if (r.protocol === 'AMQP' || BROKER_RE.test(detail)) brokers.add(d)
    } else if (t.interacts) {
      const a = t.interacts.actor
      for (const n of t.interacts.nodes || []) {
        if (N.has(a) && N.has(n)) {
          edges.push({ id: `${id}::${n}`, relId: id, src: a, dst: n, kind: 'interacts', desc: r.description || '', protocol: '', detail: '' })
        }
      }
    }
  }

  // Parents: a node listed in several composed-of relationships goes under the deepest container.
  for (const n of N.values()) n.parent = n.cands[0] || null
  const depth = (id) => {
    let d = 0
    const seen = new Set()
    while (id && N.get(id).parent && !seen.has(id)) {
      seen.add(id)
      id = N.get(id).parent
      d++
    }
    return d
  }
  for (const n of N.values()) {
    if (n.cands.length > 1) n.parent = n.cands.reduce((best, c) => (depth(c) > depth(best) ? c : best))
  }
  for (const n of N.values()) {
    const seen = new Set([n.id])
    let p = n.parent
    while (p) {
      if (seen.has(p)) {
        n.parent = null
        break
      }
      seen.add(p)
      p = N.get(p).parent
    }
  }
  for (const n of [...N.values()].sort((a, b) => a.i - b.i)) if (n.parent) N.get(n.parent).children.push(n.id)
  const roots = [...N.values()].filter((n) => !n.parent).sort((a, b) => a.i - b.i).map((n) => n.id)
  const anySources = [...N.values()].some((n) => Array.isArray(n.meta.sources) && n.meta.sources.length)

  const flows = (doc.flows || []).map((f) => ({
    id: f['unique-id'],
    name: f.name || f['unique-id'],
    desc: f.description || '',
    steps: [...(f.transitions || [])]
      .sort((a, b) => (a['sequence-number'] ?? 0) - (b['sequence-number'] ?? 0))
      // A step names a relationship; an interacts relationship becomes one edge per node, so take its first.
      .map((t) => {
        const e = edges.find((x) => x.relId === t['relationship-unique-id'])
        return e && { rel: e.id, desc: t.description || '', reverse: t.direction === 'destination-to-source', seq: t['sequence-number'] }
      })
      .filter(Boolean)
  }))

  const pathCache = new Map()
  const path = (id) => {
    if (!pathCache.has(id)) {
      const p = []
      for (let c = id; c; c = N.get(c).parent) p.unshift(c)
      pathCache.set(id, p)
    }
    return pathCache.get(id)
  }

  return { doc, N, edges, rels, brokers, roots, flows, path, anySources, meta: metaOf(doc), name: doc.name || 'Architecture', desc: doc.description || '' }
}

// ---------------------------------------------------------------------------------------------
// Audience views: one model, several readers. A view lives in the model's metadata.views:
//
//   { "unique-id": "integrator", "name": "Integrator", "default": false,
//     "keep": ["external", "public"],          // selectors: external | public | type:<node-type> | <node id>
//     "start": "<node id>",                     // container to open in (overrides metadata.start)
//     "hide": ["<node or flow id>"],            // force out
//     "internal": { "name": "…", "description": "…" },  // what hidden nodes collapse into (false: drop them)
//     "labels": { "<id>": "…" }, "descriptions": { "<id>": "…" },  // nodes, relationships, flows
//     "steps": { "<flow id>": { "<sequence-number>": "…" | null | { "description": "…", "reverse": true } } } }
//                                               // reword, drop, or flip the arrow of a flow step
//
// A view without "keep" is the full model. applyView returns a plain CALM document, so the rest of
// the viewer (and anyone else) needs no knowledge of views.

function viewsOf(doc) {
  const v = metaOf(doc).views
  return Array.isArray(v) ? v.filter((x) => x && x['unique-id']) : []
}

function applyView(doc, view) {
  if (!view) return doc
  if (!Array.isArray(view.keep)) return view.start ? { ...doc, metadata: { ...metaOf(doc), start: view.start } } : doc
  const m = parseModel(doc)
  const hide = new Set(view.hide || [])
  const labels = view.labels || {}
  const descs = view.descriptions || {}
  const match = (n, sel) =>
    sel === 'external' ? !n.parent && !n.children.length
    : sel === 'public' ? n.meta.public === true
    : sel.startsWith('type:') ? n.type === sel.slice(5)
    : n.id === sel

  // Kept: nodes a selector picks, plus the top-level container each sits in.
  const kept = new Set()
  for (const n of m.N.values()) if (!hide.has(n.id) && view.keep.some((s) => match(n, s))) kept.add(n.id)
  for (const id of [...kept]) kept.add(m.path(id)[0])
  const keptParent = (id) => {
    for (let p = m.N.get(id).parent; p; p = m.N.get(p).parent) if (kept.has(p)) return p
    return null
  }

  // Hidden nodes collapse into one synthetic node per kept container (or vanish with internal: false).
  const rep = new Map()
  const synth = new Map()
  for (const n of m.N.values()) {
    if (kept.has(n.id)) rep.set(n.id, n.id)
    else if (view.internal !== false && !hide.has(n.id)) {
      const anc = keptParent(n.id)
      if (!anc) continue
      const sid = `${anc}--internal`
      if (!synth.has(sid)) synth.set(sid, { anc, first: n.id, members: [] })
      synth.get(sid).members.push(n.id)
      rep.set(n.id, sid)
    }
  }
  const relabel = (id, obj) => {
    if (labels[id]) obj.name = labels[id]
    if (descs[id]) obj.description = descs[id]
    return obj
  }

  const nodes = []
  for (const raw of doc.nodes || []) {
    const id = raw['unique-id']
    if (kept.has(id)) nodes.push(relabel(id, { ...raw }))
    for (const [sid, s] of synth) {
      if (s.first !== id) continue
      const ancName = labels[s.anc] || m.N.get(s.anc).name
      const internal = view.internal || {}
      nodes.push(relabel(sid, {
        'unique-id': sid,
        'node-type': 'service',
        name: internal.name || `${ancName} internals`,
        description: internal.description || `The internal components of ${ancName}, combined in this view.`,
        metadata: { 'view-internal': true, 'hidden-components': s.members.length }
      }))
    }
  }

  const relationships = []
  const byContainer = new Map()
  const parentOf = (id) => (synth.has(id) ? synth.get(id).anc : keptParent(id))
  for (const n of nodes) {
    const c = parentOf(n['unique-id'])
    if (!c) continue
    if (!byContainer.has(c)) byContainer.set(c, [])
    byContainer.get(c).push(n['unique-id'])
  }
  for (const [c, ns] of byContainer) {
    relationships.push({ 'unique-id': `${c}--view-composed-of`, 'relationship-type': { 'composed-of': { container: c, nodes: ns } } })
  }

  // Connections: reroute ends to their stand-in; merge rerouted duplicates, remembering the alias for flows.
  const alias = new Map()
  const merged = new Map()
  for (const r of doc.relationships || []) {
    const id = r['unique-id']
    const t = r['relationship-type'] || {}
    if (t.interacts) {
      const a = rep.get(t.interacts.actor)
      const ns = [...new Set((t.interacts.nodes || []).map((n) => rep.get(n)).filter((n) => n && n !== a))]
      if (a && ns.length) {
        relationships.push(relabel(id, { ...r, 'relationship-type': { interacts: { ...t.interacts, actor: a, nodes: ns } } }))
        alias.set(id, id)
      }
    }
    if (!t.connects) continue
    const src = t.connects.source && t.connects.source.node
    const dst = t.connects.destination && t.connects.destination.node
    const a = rep.get(src)
    const b = rep.get(dst)
    if (!a || !b || a === b) continue
    if (a === src && b === dst) {
      relationships.push(relabel(id, { ...r }))
      alias.set(id, id)
      continue
    }
    // One connection per direction: what runs underneath (gRPC, Kafka, a cache) is what the view hides.
    const key = `${a}>${b}`
    if (!merged.has(key)) {
      const out = {
        'unique-id': `${a}-to-${b}`,
        _protocols: new Set(),
        description: '',
        protocol: r.protocol,
        'relationship-type': { connects: { source: { node: a }, destination: { node: b } } },
        _descs: []
      }
      if (a === src) out['relationship-type'].connects.source = { ...t.connects.source }
      if (b === dst) out['relationship-type'].connects.destination = { ...t.connects.destination }
      merged.set(key, out)
      relationships.push(out)
    }
    const out = merged.get(key)
    if (r.description && !out._descs.includes(r.description)) out._descs.push(r.description)
    out._protocols.add(r.protocol || '')
    alias.set(id, out['unique-id'])
  }
  for (const out of merged.values()) {
    out.description = descs[out['unique-id']] || out._descs.join(' ')
    // Between a kept node and the internals beside it, the protocol is plumbing (Kafka, gRPC): leave it out.
    const ends = [out['relationship-type'].connects.source.node, out['relationship-type'].connects.destination.node]
    const plumbing = ends.some((e) => synth.has(e)) && parentOf(ends[0]) === parentOf(ends[1])
    if (plumbing || out._protocols.size !== 1 || !out.protocol) delete out.protocol
    delete out._descs
    delete out._protocols
  }

  // Flows: follow aliases, drop steps that became internal, merge repeats, apply rewording.
  const flows = []
  for (const f of doc.flows || []) {
    if (hide.has(f['unique-id'])) continue
    const reword = (view.steps || {})[f['unique-id']] || {}
    const ts = []
    const sorted = [...(f.transitions || [])].sort((x, y) => (x['sequence-number'] ?? 0) - (y['sequence-number'] ?? 0))
    for (const tr of sorted) {
      const rel = alias.get(tr['relationship-unique-id'])
      const seq = String(tr['sequence-number'])
      if (!rel || reword[seq] === null) continue
      const w = reword[seq] && typeof reword[seq] === 'object' ? reword[seq] : { description: reword[seq] }
      const flip = (d) => (d === 'destination-to-source' ? 'source-to-destination' : 'destination-to-source')
      const direction = w.reverse ? flip(tr.direction) : tr.direction
      const last = ts[ts.length - 1]
      if (last && last['relationship-unique-id'] === rel && last.direction === direction) continue
      const step = { ...tr, 'relationship-unique-id': rel, description: w.description ?? tr.description, 'sequence-number': ts.length + 1 }
      if (direction) step.direction = direction
      ts.push(step)
    }
    if (ts.length) flows.push(relabel(f['unique-id'], { ...f, transitions: ts }))
  }

  const meta = { ...metaOf(doc), view: view['unique-id'] }
  if (view.start) meta.start = view.start
  return { ...relabel(doc['unique-id'], { ...doc }), metadata: meta, nodes, relationships, flows }
}

// The document to publish for one audience only: the view applied, and nothing about other views left in it.
function exportView(doc, viewId) {
  const view = viewsOf(doc).find((v) => v['unique-id'] === viewId)
  if (!view) return null
  const out = applyView(doc, view)
  const meta = { ...out.metadata }
  delete meta.views
  if (Array.isArray(view.keep)) for (const k of ['notes', 'open-questions']) delete meta[k]
  return { ...out, metadata: meta }
}

// ---------------------------------------------------------------------------------------------
// Layout: a small deterministic layered layout (rank by longest path, order by barycenter).

// Longest-path ranks for one group: break cycles with a DFS that reverses back edges, then rank by
// longest path and pull sources next to their nearest successor.
function rankGraph(ids, succ, byIdx) {
  const state = new Map()
  const dag = new Map(ids.map((id) => [id, new Set()]))
  const visit = (u) => {
    state.set(u, 1)
    for (const v of byIdx(succ.get(u))) {
      const st = state.get(v)
      if (st === 1) dag.get(v).add(u)
      else {
        dag.get(u).add(v)
        if (!st) visit(v)
      }
    }
    state.set(u, 2)
  }
  const indeg = new Map(ids.map((id) => [id, 0]))
  for (const out of succ.values()) for (const b of out) indeg.set(b, indeg.get(b) + 1)
  for (const id of ids) if (!state.get(id) && indeg.get(id) === 0) visit(id)
  for (const id of ids) if (!state.get(id)) visit(id)

  const preds = new Map(ids.map((id) => [id, []]))
  for (const [a, out] of dag) for (const b of out) if (a !== b) preds.get(b).push(a)
  const left = new Map(ids.map((id) => [id, preds.get(id).length]))
  const queue = ids.filter((id) => left.get(id) === 0)
  const topo = []
  while (queue.length) {
    const u = queue.shift()
    topo.push(u)
    for (const v of byIdx(dag.get(u))) {
      if (v === u) continue
      left.set(v, left.get(v) - 1)
      if (left.get(v) === 0) queue.push(v)
    }
  }
  const rank = new Map()
  for (const u of topo) rank.set(u, Math.max(0, ...preds.get(u).map((p) => rank.get(p) + 1)))
  for (const u of [...topo].reverse()) {
    if (!preds.get(u).length && dag.get(u).size) rank.set(u, Math.max(0, Math.min(...[...dag.get(u)].map((v) => rank.get(v))) - 1))
  }
  return rank
}

function layered(ids, links, o) {
  const dir = o.dir || 'LR'
  const gapR = o.gapRank ?? 64
  const gapN = o.gapNode ?? 16
  const idx = new Map(ids.map((id, i) => [id, i]))
  const succ = new Map(ids.map((id) => [id, new Set()]))
  const und = new Map(ids.map((id) => [id, new Set()]))
  for (const { a, b } of links) {
    if (a === b || !idx.has(a) || !idx.has(b)) continue
    succ.get(a).add(b)
    und.get(a).add(b)
    und.get(b).add(a)
  }
  const byIdx = (s) => [...s].sort((x, y) => idx.get(x) - idx.get(y))

  // Rank three groups separately and place them side by side: externals that call in (left / top),
  // the system itself, then externals it calls (right / bottom). So outside parties always sit at the edges.
  const side = o.side || new Map()
  const rank = new Map()
  let base = 0
  for (const which of ['left', undefined, 'right']) {
    const group = ids.filter((id) => side.get(id) === which)
    if (!group.length) continue
    const inGroup = new Set(group)
    const gSucc = new Map(group.map((id) => [id, [...succ.get(id)].filter((v) => inGroup.has(v))]))
    const r = rankGraph(group, gSucc, byIdx)
    let top = 0
    for (const id of group) {
      rank.set(id, r.get(id) + base)
      top = Math.max(top, r.get(id))
    }
    base += top + 1
  }

  // A long edge gets one placeholder per column it crosses, so it is routed through the gaps.
  const real = new Set(ids)
  const all = [...ids]
  const chains = new Map()
  for (const [a, s] of succ) {
    for (const b of s) {
      const ra = rank.get(a)
      const rb = rank.get(b)
      if (Math.abs(ra - rb) < 2) continue
      const dirn = ra < rb ? 1 : -1
      const chain = []
      let prev = a
      und.get(a).delete(b)
      und.get(b).delete(a)
      for (let r = ra + dirn; r !== rb; r += dirn) {
        const v = `\u0000${a}>${b}:${r}`
        all.push(v)
        idx.set(v, idx.size)
        rank.set(v, r)
        und.set(v, new Set([prev]))
        und.get(prev).add(v)
        chain.push(v)
        prev = v
      }
      und.get(prev).add(b)
      und.get(b).add(prev)
      chains.set(`${a}>${b}`, chain)
    }
  }

  const maxRank = Math.max(0, ...all.map((id) => rank.get(id)))
  const layers = Array.from({ length: maxRank + 1 }, () => [])
  for (const id of all) layers[rank.get(id)].push(id)

  // Order within layers: barycenter sweeps, ties by model order.
  const pos = new Map()
  const index = () => layers.forEach((L) => L.forEach((id, i) => pos.set(id, i - (L.length - 1) / 2)))
  index()
  for (let it = 0; it < 10; it++) {
    const order = it % 2 ? [...layers.keys()].reverse() : [...layers.keys()]
    for (const r of order) {
      const L = layers[r]
      const bc = new Map(
        L.map((id) => {
          const nb = [...und.get(id)].filter((v) => rank.get(v) !== r)
          return [id, nb.length ? nb.reduce((s, v) => s + pos.get(v), 0) / nb.length : pos.get(id)]
        })
      )
      L.sort((x, y) => bc.get(x) - bc.get(y) || idx.get(x) - idx.get(y))
      L.forEach((id, i) => pos.set(id, i - (L.length - 1) / 2))
    }
  }

  const size = (id) => (real.has(id) ? o.size(id) : { w: 6, h: 6 })
  const mainLen = (id) => (dir === 'LR' ? size(id).w : size(id).h)
  const crossLen = (id) => (dir === 'LR' ? size(id).h : size(id).w)
  const layerMain = layers.map((L) => Math.max(0, ...L.map(mainLen)))
  let acc = 0
  const layerStart = layerMain.map((l) => {
    const s = acc
    acc += l + gapR
    return s
  })

  const cross = new Map()
  for (const L of layers) {
    const total = L.reduce((s, id) => s + crossLen(id), 0) + gapN * (L.length - 1)
    let c = -total / 2
    for (const id of L) {
      cross.set(id, c + crossLen(id) / 2)
      c += crossLen(id) + gapN
    }
  }
  // Straighten edges: move each node toward its neighbours' mean, keeping order and spacing.
  for (let it = 0; it < 8; it++) {
    const order = it % 2 ? [...layers.keys()].reverse() : [...layers.keys()]
    for (const r of order) {
      const L = layers[r]
      if (!L.length) continue
      const want = L.map((id) => {
        const nb = [...und.get(id)].filter((v) => rank.get(v) !== r)
        return nb.length ? nb.reduce((s, v) => s + cross.get(v), 0) / nb.length : null
      })
      // A node with no links in this view has nowhere to pull toward: pack it against its
      // neighbours in the column instead of leaving it behind where it started.
      const step = (i, j) => crossLen(L[i]) / 2 + gapN + crossLen(L[j]) / 2
      if (want.every((v) => v === null)) L.forEach((id, i) => (want[i] = cross.get(id)))
      for (let i = 1; i < L.length; i++) if (want[i] === null && want[i - 1] !== null) want[i] = want[i - 1] + step(i - 1, i)
      for (let i = L.length - 2; i >= 0; i--) if (want[i] === null && want[i + 1] !== null) want[i] = want[i + 1] - step(i, i + 1)
      const c = want.slice()
      for (let i = 1; i < L.length; i++) {
        const min = c[i - 1] + crossLen(L[i - 1]) / 2 + gapN + crossLen(L[i]) / 2
        if (c[i] < min) c[i] = min
      }
      // Parts of an open container stay packed together in their column, so its frame has no gaps;
      // the nodes around them line up with the pack instead.
      if (o.compact) for (let i = 1; i < L.length; i++) if (o.compact.has(L[i]) && o.compact.has(L[i - 1])) c[i] = c[i - 1] + step(i - 1, i)
      const shift = want.reduce((a, b) => a + b, 0) / L.length - c.reduce((a, b) => a + b, 0) / L.length
      L.forEach((id, i) => cross.set(id, c[i] + shift))
    }
  }

  const box = new Map()
  for (const id of all) {
    const r = rank.get(id)
    const { w, h } = size(id)
    const main = layerStart[r] + (layerMain[r] - (dir === 'LR' ? w : h)) / 2
    const cr = cross.get(id) - (dir === 'LR' ? h : w) / 2
    box.set(id, dir === 'LR' ? { x: main, y: cr, w, h, rank: r } : { x: cr, y: main, w, h, rank: r })
  }
  const res = normalise(box)
  const routes = new Map()
  for (const [key, chain] of chains) routes.set(key, chain.map((v) => ({ x: box.get(v).x + 3, y: box.get(v).y + 3 })))
  for (const id of all) if (!real.has(id)) box.delete(id)
  return { ...res, routes, dir }
}

// A smooth path from box A through placeholder points to box B.
function routedPath(A, B, pts, dir, off = 0) {
  const horiz = dir === 'LR'
  const first = pts[0]
  const last = pts[pts.length - 1]
  const S = horiz
    ? { x: first.x > A.x + A.w / 2 ? A.x + A.w : A.x, y: A.y + A.h / 2 + off }
    : { x: A.x + A.w / 2 + off, y: first.y > A.y + A.h / 2 ? A.y + A.h : A.y }
  const E = horiz
    ? { x: last.x > B.x + B.w / 2 ? B.x + B.w : B.x, y: B.y + B.h / 2 + off }
    : { x: B.x + B.w / 2 + off, y: last.y > B.y + B.h / 2 ? B.y + B.h : B.y }
  const P = [S, ...pts.map((p) => (horiz ? { x: p.x, y: p.y + off } : { x: p.x + off, y: p.y })), E]
  let d = `M${r1(P[0].x)},${r1(P[0].y)}`
  for (let i = 1; i < P.length; i++) {
    const a = P[i - 1]
    const b = P[i]
    if (horiz) {
      const mx = (a.x + b.x) / 2
      d += ` C${r1(mx)},${r1(a.y)} ${r1(mx)},${r1(b.y)} ${r1(b.x)},${r1(b.y)}`
    } else {
      const my = (a.y + b.y) / 2
      d += ` C${r1(a.x)},${r1(my)} ${r1(b.x)},${r1(my)} ${r1(b.x)},${r1(b.y)}`
    }
  }
  const mid = P[Math.floor(P.length / 2)]
  return { d, mx: mid.x, my: mid.y }
}

// A titled frame around the boxes of `ids`. Grows the layout (shifting it when the frame would
// start above or left of the origin) so the frame is never clipped.
function frameAround(L, ids, id, pad = 12, title = 22) {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const k of ids) {
    const b = L.box.get(k)
    if (!b) continue
    x0 = Math.min(x0, b.x)
    y0 = Math.min(y0, b.y)
    x1 = Math.max(x1, b.x + b.w)
    y1 = Math.max(y1, b.y + b.h)
  }
  const f = { id, x: x0 - pad, y: y0 - pad - title, w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 + title }
  const dx = Math.max(0, -f.x)
  const dy = Math.max(0, -f.y)
  if (dx || dy) {
    for (const b of L.box.values()) {
      b.x += dx
      b.y += dy
    }
    if (L.routes) for (const pts of L.routes.values()) for (const p of pts) (p.x += dx), (p.y += dy)
    f.x += dx
    f.y += dy
    L.w += dx
    L.h += dy
  }
  L.w = Math.max(L.w, f.x + f.w)
  L.h = Math.max(L.h, f.y + f.h)
  return f
}

function normalise(box) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const b of box.values()) {
    minX = Math.min(minX, b.x)
    minY = Math.min(minY, b.y)
    maxX = Math.max(maxX, b.x + b.w)
    maxY = Math.max(maxY, b.y + b.h)
  }
  if (!box.size) return { box, w: 0, h: 0 }
  for (const b of box.values()) {
    b.x -= minX
    b.y -= minY
  }
  return { box, w: maxX - minX, h: maxY - minY }
}

// Edge geometry between two boxes, chosen from their relative position.
function edgePath(A, B, off = 0) {
  const acx = A.x + A.w / 2
  const acy = A.y + A.h / 2
  const bcx = B.x + B.w / 2
  const bcy = B.y + B.h / 2
  let sx, sy, ex, ey, c1x, c1y, c2x, c2y
  if (B.x >= A.x + A.w - 1 || B.x + B.w <= A.x + 1) {
    const right = B.x >= A.x + A.w - 1
    sx = right ? A.x + A.w : A.x
    ex = right ? B.x : B.x + B.w
    sy = acy + off
    ey = bcy + off
    const dx = Math.max(24, Math.abs(ex - sx) / 2) * (right ? 1 : -1)
    c1x = sx + dx
    c1y = sy
    c2x = ex - dx
    c2y = ey
  } else if (B.y >= A.y + A.h - 1 || B.y + B.h <= A.y + 1) {
    const down = B.y >= A.y + A.h - 1
    sy = down ? A.y + A.h : A.y
    ey = down ? B.y : B.y + B.h
    sx = acx + off
    ex = bcx + off
    const dy = Math.max(20, Math.abs(ey - sy) / 2) * (down ? 1 : -1)
    c1x = sx
    c1y = sy + dy
    c2x = ex
    c2y = ey - dy
  } else {
    // Overlapping on both axes (shouldn't happen): straight line between centres.
    return { d: `M${acx},${acy} L${bcx},${bcy}`, mx: (acx + bcx) / 2, my: (acy + bcy) / 2 }
  }
  // Midpoint of a cubic at t = 0.5.
  const mx = (sx + 3 * c1x + 3 * c2x + ex) / 8
  const my = (sy + 3 * c1y + 3 * c2y + ey) / 8
  return { d: `M${r1(sx)},${r1(sy)} C${r1(c1x)},${r1(c1y)} ${r1(c2x)},${r1(c2y)} ${r1(ex)},${r1(ey)}`, mx, my }
}
const r1 = (n) => Math.round(n * 10) / 10

// Arrowheads: a fixed size in user space (not scaled by stroke width), so a selected, thicker
// line gets the same arrow as a resting one. The line stops MK_TRIM short of the box and the
// marker's tip is pushed forward by the same amount, so the line ends inside the head instead
// of poking out beside its narrow tip.
const MK_SIZE = 9
const MK_TRIM = 4
const MK_REF = r1(9 - (MK_TRIM * 10) / MK_SIZE)
function trimEnd(d, k) {
  const nums = d.match(/-?\d*\.?\d+(?:e-?\d+)?/g)
  if (!nums || nums.length < 4) return d
  const ex = +nums[nums.length - 2]
  const ey = +nums[nums.length - 1]
  for (let i = nums.length - 4; i >= 0; i -= 2) {
    const dx = ex - +nums[i]
    const dy = ey - +nums[i + 1]
    const len = Math.hypot(dx, dy)
    if (len < 0.5) continue
    const t = Math.min(k, len / 2) / len
    const tail = `${r1(ex - dx * t)},${r1(ey - dy * t)}`
    return d.replace(/-?\d*\.?\d+(?:e-?\d+)?\s*,\s*-?\d*\.?\d+(?:e-?\d+)?\s*$/, tail)
  }
  return d
}

// ---------------------------------------------------------------------------------------------
// Node sizing and shapes

const FONT = 12.5
const LINE = 15
const CHARS = 22
// Database cylinders: the top cap's depth, and a narrower wrap so long names go onto two lines.
const CAP = 6
const DB_CHARS = 10
// A single word longer than DB_CHARS still gets its own line, up to this many characters.
const DB_WORD = 14

function wrap(text, max = CHARS, hard = max) {
  const words = String(text).split(/\s+/)
  const lines = ['']
  for (const w of words) {
    const cur = lines[lines.length - 1]
    if (!cur) lines[lines.length - 1] = w
    else if ((cur + ' ' + w).length <= max) lines[lines.length - 1] = cur + ' ' + w
    else lines.push(w)
  }
  if (lines.length > 2) {
    lines.length = 2
    lines[1] = lines[1].slice(0, hard - 1) + '…'
  }
  return lines.map((l) => (l.length > hard ? l.slice(0, hard - 1) + '…' : l))
}

function nodeSize(n) {
  const db = n.type === 'database'
  const lines = db ? wrap(n.name, DB_CHARS, DB_WORD) : wrap(n.name)
  const longest = Math.max(...lines.map((l) => l.length))
  const extra = n.type === 'actor' ? 18 : 0
  // A cylinder's top cap takes 2 × CAP of its height, so give it that much more room.
  const h = (lines.length > 1 ? 50 : 36) + (db ? 2 * CAP : 0)
  const [minW, maxW] = db ? [88, 120] : [112, 184]
  return { w: Math.min(maxW, Math.max(minW, Math.round(longest * 7.1) + 28 + extra)), h, lines }
}

// ---------------------------------------------------------------------------------------------
// Styles

const CSS = `
:host {
  --_font: var(--calmview-font, inherit);
  --_fg: var(--calmview-fg, #1f2328);
  --_muted: var(--calmview-muted, #59636e);
  --_bg: var(--calmview-bg, transparent);
  --_surface: var(--calmview-surface, #ffffff);
  --_border: var(--calmview-border, #d1d9e0);
  --_edge: var(--calmview-edge, #8c959f);
  --_accent: var(--calmview-accent, #0969da);
  --_radius: var(--calmview-radius, 8px);
  --_tint: color-mix(in srgb, var(--_accent) 10%, var(--_surface));
  display: block;
  font-family: var(--_font);
  color: var(--_fg);
  background: var(--_bg);
  font-size: 14px;
  line-height: 1.45;
  outline: none;
}
:host([data-theme='dark']) {
  --_fg: var(--calmview-fg, #e6edf3);
  --_muted: var(--calmview-muted, #9198a1);
  --_surface: var(--calmview-surface, #151b23);
  --_border: var(--calmview-border, #3d444d);
  --_edge: var(--calmview-edge, #656c76);
  --_accent: var(--calmview-accent, #4493f8);
}
* { box-sizing: border-box; }
button, select { font: inherit; font-size: 13px; color: var(--_fg); background: var(--_surface); border: 1px solid var(--_border); border-radius: 6px; padding: 3px 10px; cursor: pointer; }
select {
  appearance: none; -webkit-appearance: none;
  padding: 3px 28px 3px 10px;
  text-overflow: ellipsis; white-space: nowrap; overflow: hidden;
  background-image:
    linear-gradient(45deg, transparent 50%, var(--_muted) 50%),
    linear-gradient(135deg, var(--_muted) 50%, transparent 50%);
  background-position: calc(100% - 15px) 50%, calc(100% - 10px) 50%;
  background-size: 5px 5px, 5px 5px;
  background-repeat: no-repeat;
}
button:hover, select:hover { border-color: var(--_edge); }
button[aria-pressed='true'] { background: var(--_tint); border-color: var(--_accent); color: var(--_accent); }
button:focus-visible, select:focus-visible, a:focus-visible, .node:focus-visible { outline: 2px solid var(--_accent); outline-offset: 2px; }
a { color: var(--_accent); }
.bar { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; justify-content: space-between; padding: 4px 0 8px; }
.crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; font-size: 14px; min-width: 0; }
.crumbs button { border: 0; background: none; padding: 2px 4px; color: var(--_accent); }
.crumbs .sep { color: var(--_muted); }
.crumbs .here { font-weight: 600; padding: 2px 4px; }
/* Items keep their padding for the hit area; pull the first back so its text lines up with the edge. */
.crumbs > :first-child { margin-left: -4px; }
.tools { display: flex; flex-wrap: wrap; gap: 6px; }
.tools select { max-width: 230px; }
.context { color: var(--_muted); font-size: 13px; margin: 0 0 8px; max-width: 72ch; }
.body { display: flex; gap: 16px; align-items: flex-start; }
.stage { position: relative; flex: 1 1 auto; min-width: 0; overflow-x: auto; align-self: stretch; width: 100%; }
svg { display: block; margin: 0 auto; overflow: visible; }
.panel { flex: 0 0 320px; max-width: 320px; border: 1px solid var(--_border); border-radius: var(--_radius); background: var(--_surface); padding: 12px 14px; font-size: 13px; max-height: 640px; overflow: auto; }
:host(.narrow) .body { flex-direction: column; }
:host(.narrow) .panel { flex-basis: auto; max-width: none; width: 100%; }
.panel h3 { margin: 0 0 4px; font-size: 15px; }
.panel h4 { margin: 14px 0 4px; font-size: 13px; font-weight: 600; color: var(--_fg); }
.panel p { margin: 0 0 8px; }
.panel ul, .panel ol { margin: 0; padding-left: 18px; }
.panel li { margin: 2px 0; }
.chip { display: inline-block; font-size: 11.5px; border: 1px solid var(--_border); border-radius: 999px; padding: 0 8px; color: var(--_muted); margin: 0 4px 6px 0; }
.muted { color: var(--_muted); }
.phead { position: sticky; top: -12px; z-index: 1; display: flex; align-items: flex-start; gap: 8px; margin: -12px -14px 4px; padding: 12px 14px 4px; background: var(--_surface); border-radius: calc(var(--_radius) - 1px) calc(var(--_radius) - 1px) 0 0; }
.phead h3 { flex: 1 1 auto; min-width: 0; }
.phead h3 .chip { display: block; width: fit-content; margin: 4px 0 0; font-weight: 400; }
.close { flex: none; border: 0; padding: 0 4px; font-size: 16px; line-height: 1; color: var(--_muted); }
.stepnav { display: flex; align-items: center; gap: 8px; margin: 8px 0; }
.stepnav span { flex: 1; text-align: center; color: var(--_muted); }
.steps { max-height: 300px; overflow: auto; position: relative; padding-left: 28px !important; }
.steps li { cursor: pointer; color: var(--_muted); padding: 2px 6px; border-radius: 4px; }
.steps li.cur { color: var(--_fg); background: var(--_tint); }
.steps li.done { color: var(--_fg); }
.tip { position: fixed; inset: auto; left: 0; top: 0; margin: 0; border: 0; overflow: visible; pointer-events: none; z-index: 2147483647; max-width: 280px; background: var(--_fg); color: var(--_surface); font-size: 12.5px; padding: 6px 8px; border-radius: 6px; opacity: 0; transition: opacity .12s; }
.tip.on { opacity: 1; }
.empty { color: var(--_muted); padding: 24px 0; }

/* SVG */
.node { cursor: pointer; }
.node .shape { fill: var(--_surface); stroke: var(--_border); stroke-width: 1.25; }
.node .stack { fill: var(--_surface); stroke: var(--_border); stroke-width: 1.25; }
.node text { fill: var(--_fg); font-size: ${FONT}px; font-family: var(--_font); }
.node .glyph { fill: none; stroke: var(--_muted); stroke-width: 1.25; }
.node .chev { fill: var(--_muted); font-size: 13px; }
.node.external .shape { stroke-dasharray: 4 3; }
.node.ghost { opacity: .6; }
.node.stub text { fill: var(--_muted); }
.node.ghost .shape { stroke-dasharray: 3 3; }
.node.container .shape { stroke: var(--_edge); }
.node:hover .shape { stroke: var(--_accent); }
.node.selected .shape, .node.active .shape { stroke: var(--_accent); stroke-width: 2; fill: var(--_tint); }
.node.dim { opacity: .3; }
.frame rect { fill: none; stroke: var(--_border); stroke-width: 1; }
.frame text { fill: var(--_muted); font-size: 12px; font-weight: 600; font-family: var(--_font); paint-order: stroke; stroke: var(--_surface); stroke-width: 4px; stroke-linejoin: round; }
.frame.external rect { stroke-dasharray: 4 3; }
.frame { cursor: pointer; }
.frame:hover rect { stroke: var(--_accent); }
.frame.selected rect { stroke: var(--_accent); stroke-width: 2; }
.frame.stop rect { stroke: var(--_edge); stroke-width: 1.25; }
.frame.stop.active rect { stroke: var(--_accent); stroke-width: 2; fill: var(--_tint); }
.edge { cursor: pointer; }
.edge .line { fill: none; stroke: var(--_edge); stroke-width: 1.25; opacity: .15; } /* resting arrows stay faint; they come forward on hover, selection and in a flow */
.edge .hit { fill: none; stroke: transparent; stroke-width: 12; }
.edge.async .line { stroke-dasharray: 5 4; }
.edge:hover .line { stroke: var(--_fg); opacity: 1; }
.edge.selected .line, .edge.active .line { stroke: var(--_accent); stroke-width: 2.25; opacity: 1; }
.edge.done .line { stroke: var(--_fg); opacity: .8; }
.edge.todo .line { opacity: .15; }
.edge text { fill: var(--_muted); font-size: 11px; font-family: var(--_font); paint-order: stroke; stroke: var(--_surface); stroke-width: 4px; stroke-linejoin: round; }
.edge.active text { fill: var(--_accent); }
.mk path { fill: var(--_edge); }
.mk.mk-accent path { fill: var(--_accent); }
.mk.mk-fg path { fill: var(--_fg); }
.bus rect { fill: var(--_surface); stroke: var(--_edge); stroke-width: 1.25; }
.seg { display: inline-flex; margin-left: 8px; }
.crumbs .seg button { border: 1px solid var(--_border); background: var(--_surface); border-radius: 0; padding: 2px 10px; color: var(--_fg); }
.crumbs .seg button[aria-pressed='true'] { background: var(--_tint); border-color: var(--_accent); color: var(--_accent); position: relative; }
.seg button:first-child { border-radius: 6px 0 0 6px; }
.seg button:last-child { border-radius: 0 6px 6px 0; margin-left: -1px; }
.crumbs .seqnav { display: inline-flex; align-items: center; gap: 6px; margin: 0 4px 0 8px; color: var(--_muted); font-size: 13px; font-variant-numeric: tabular-nums; }
.crumbs .seqnav button { border: 1px solid var(--_border); color: var(--_fg); padding: 1px 8px; }
button:disabled { opacity: .4; cursor: default; }
.band rect { fill: color-mix(in srgb, var(--_fg) 2.5%, transparent); }
.band { cursor: default; }
.band:hover rect { stroke: var(--_border); }
.life { stroke: var(--_border); stroke-width: 1; stroke-dasharray: 3 4; }
.seq-cur { fill: var(--_tint); }
.seq-msg .hit-row { fill: transparent; stroke: none; }
.seq-msg .dot { fill: var(--_edge); opacity: .4; }
.seq-msg .seq-label { fill: var(--_muted); font-size: 11.5px; font-family: var(--_font); stroke: none; }
.seq-msg.todo .line { opacity: .3; }
.seq-msg.done .seq-label { fill: var(--_fg); }
.seq-msg.done .dot { fill: var(--_fg); opacity: .8; }
.seq-msg.active .seq-label { fill: var(--_fg); font-weight: 600; }
.seq-msg.active .dot { fill: var(--_accent); opacity: 1; }
.seq-msg:hover .seq-label { fill: var(--_fg); }
.bus text { fill: var(--_fg); font-size: 12px; font-weight: 600; font-family: var(--_font); }
@media (prefers-reduced-motion: no-preference) {
  .edge.active .line { stroke-dasharray: 6 4; animation: flow 0.9s linear infinite; }
  @keyframes flow { to { stroke-dashoffset: -20; } }
}
`

// ---------------------------------------------------------------------------------------------
// Component

class CalmviewMap extends (globalThis.HTMLElement || class {}) {
  static get observedAttributes() {
    return ['src', 'theme', 'audience', 'view']
  }

  constructor() {
    super()
    this.attachShadow({ mode: 'open' })
    this.s = { audience: null, view: null, node: null, edge: null, flow: null, step: 0, seq: null, expand: false, protocols: false, infra: false, supporting: false }
    this.m = null
  }

  set model(v) {
    this._model = v
    if (this.isConnected) this.load()
  }
  get model() {
    return this._model
  }

  connectedCallback() {
    if (!this.hasAttribute('tabindex')) this.tabIndex = 0
    this.shadowRoot.innerHTML = `<style>${CSS}</style>
      <div class="bar" part="toolbar">
        <nav class="crumbs" part="breadcrumbs" aria-label="Level"></nav>
        <div class="tools">
          <select class="aud" part="audience-select" aria-label="Audience" title="Who this view is for" hidden></select>
          <select class="flows" part="flow-select" aria-label="Step through a flow"></select>
          <button type="button" data-t="protocols" aria-pressed="false" title="Show protocols on connections">Protocols</button>
          <button type="button" data-t="infra" aria-pressed="false" title="Show databases and message brokers">Infrastructure</button>
          <button type="button" data-t="supporting" aria-pressed="false" title="Show supporting services: telemetry, analytics, alerting, notifications" hidden>Supporting</button>
          <button type="button" data-t="expand" aria-pressed="false" title="Show every level at once">Expand all</button>
        </div>
      </div>
      <p class="context" part="context"></p>
      <div class="body">
        <div class="stage" part="canvas"><svg role="group"></svg><div class="tip" role="tooltip" popover="manual"></div></div>
        <aside class="panel" part="panel" hidden></aside>
      </div>`
    const $ = (q) => this.shadowRoot.querySelector(q)
    this.$ = { crumbs: $('.crumbs'), flows: $('.flows'), aud: $('.aud'), ctx: $('.context'), stage: $('.stage'), svg: $('svg'), panel: $('.panel'), tip: $('.tip'), tools: $('.tools') }

    this.$.tools.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-t]')
      if (!b) return
      const t = b.dataset.t
      this.s[t] = !this.s[t]
      if (t === 'expand' && this.s.expand) this.s.flow = null
      this.update()
    })
    this.$.aud.addEventListener('change', () => {
      this.setAudience(this.$.aud.value || null)
      this.update()
    })
    this.$.flows.addEventListener('change', () => {
      this.s.flow = this.$.flows.value || null
      this.s.step = 0
      this.s.node = this.s.edge = null
      this.update()
    })
    this.$.crumbs.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-go]')
      if (!b) return
      const go = b.dataset.go
      if (go === '__exit-flow') this.s.flow = null
      else if (go === '__map' || go === '__seq') this.s.seq = go === '__seq'
      else if (go === '__prev') this.s.step--
      else if (go === '__next') this.s.step++
      else this.goTo(go || null)
      this.update()
    })
    this.$.svg.addEventListener('click', (e) => this.onCanvasClick(e))
    this.$.svg.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-id],[data-edge],[data-step]')) {
        e.preventDefault()
        this.onCanvasClick(e)
      }
    })
    this.$.svg.addEventListener('pointerover', (e) => this.showTip(e))
    this.$.svg.addEventListener('pointermove', (e) => this.moveTip(e))
    this.$.svg.addEventListener('pointerout', () => this.hideTip())
    this.$.panel.addEventListener('click', (e) => this.onPanelClick(e))
    this.addEventListener('keydown', (e) => this.onKey(e))

    this._ro = new ResizeObserver(() => {
      // A big width change can flip the best layout direction; small ones only rescale.
      const w = this.clientWidth
      if (this.m && Math.abs(w - (this._lastW || 0)) > 80) {
        this._lastW = w
        this.update(false)
      } else this.fit()
    })
    this._ro.observe(this)
    this.watchTheme()
    if (this.hasAttribute('deep-links')) {
      this._onHash = () => {
        if (this.readHash()) this.update(false)
      }
      window.addEventListener('hashchange', this._onHash)
    }
    this.load()
  }

  disconnectedCallback() {
    this._ro && this._ro.disconnect()
    this._mo && this._mo.disconnect()
    this._mq && this._mq.removeEventListener('change', this._onTheme)
    this._onHash && window.removeEventListener('hashchange', this._onHash)
  }

  attributeChangedCallback(name) {
    if (!this.$) return
    if (name === 'src' || name === 'audience' || name === 'view') this.load()
    if (name === 'theme') this.applyTheme()
  }

  // ---- theme: follow the host page, unless forced with theme="light|dark"
  watchTheme() {
    this._onTheme = () => this.applyTheme()
    this._mq = window.matchMedia('(prefers-color-scheme: dark)')
    this._mq.addEventListener('change', this._onTheme)
    this._mo = new MutationObserver(this._onTheme)
    const opts = { attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-mode', 'data-bs-theme', 'data-md-color-scheme', 'style'] }
    this._mo.observe(document.documentElement, opts)
    if (document.body) this._mo.observe(document.body, opts)
    this.applyTheme()
  }
  applyTheme() {
    const forced = this.getAttribute('theme')
    let dark
    if (forced === 'dark' || forced === 'light') dark = forced === 'dark'
    else {
      const hostSays = (el) => {
        if (!el) return null
        const v = [el.getAttribute('data-theme'), el.getAttribute('data-color-mode'), el.getAttribute('data-bs-theme'), el.getAttribute('data-md-color-scheme')].filter(Boolean).join(' ')
        if (/dark|slate/i.test(v) || el.classList.contains('dark') || el.classList.contains('theme-dark')) return true
        if (/light|default/i.test(v) || el.classList.contains('light') || el.classList.contains('theme-light')) return false
        return null
      }
      dark = hostSays(document.documentElement) ?? hostSays(document.body) ?? window.matchMedia('(prefers-color-scheme: dark)').matches
    }
    this.dataset.theme = dark ? 'dark' : 'light'
  }

  async load() {
    let doc = this._model
    try {
      if (!doc) {
        const inline = this.querySelector('script[type="application/json"]')
        if (inline) doc = JSON.parse(inline.textContent)
        else if (this.getAttribute('src')) doc = await (await fetch(this.getAttribute('src'))).json()
      }
    } catch (err) {
      this.$.svg.innerHTML = ''
      this.$.ctx.textContent = `Could not load the architecture model: ${err.message}`
      return
    }
    if (!doc) return
    this.doc = doc
    this.views = viewsOf(doc)
    const fixed = this.getAttribute('audience')
    const fromHash = this.hasAttribute('deep-links') ? new URLSearchParams(location.hash.slice(1)).get('calmview-audience') : null
    const dflt = this.views.find((v) => v.default) || this.views[0]
    const known = (id) => id && this.views.some((v) => v['unique-id'] === id)
    const pick = known(fixed) ? fixed : known(fromHash) ? fromHash : dflt ? dflt['unique-id'] : null
    // A picker only when there is a choice; audience="…" pins one view for a page written for that reader.
    const hasFull = this.views.some((v) => !Array.isArray(v.keep))
    this.$.aud.innerHTML =
      this.views.map((v) => `<option value="${esc(v['unique-id'])}">${esc(v.name || v['unique-id'])}</option>`).join('') +
      (hasFull ? '' : `<option value="">All details</option>`)
    this.$.aud.hidden = !this.views.length || known(fixed)
    this.setAudience(pick)
    this.readHash()
    this.update(false)
  }

  setAudience(id) {
    const view = this.views.find((v) => v['unique-id'] === id) || null
    this.s.audience = view ? id : null
    this.m = parseModel(applyView(this.doc, view))
    this.$.aud.value = this.s.audience || ''
    // Ids differ between views (hidden nodes, merged connections), so start from the opening level.
    Object.assign(this.s, { view: this.startView(), node: null, edge: null, flow: null, step: 0, expand: false })
    this.$.flows.innerHTML =
      `<option value="">Step through a flow…</option>` + this.m.flows.map((f) => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('')
    this.$.flows.hidden = !this.m.flows.length
  }

  // The container to open in: the view="…" attribute, else metadata.start (which applyView sets from
  // the audience view's own start). Anything that isn't a container in the current view means L0.
  startView() {
    if (!this.m) return null
    for (const id of [this.getAttribute('view'), this.m.meta.start]) {
      if (id && this.m.N.has(id) && this.m.N.get(id).children.length) return id
    }
    return null
  }

  // ---- URL hash state
  readHash() {
    if (!this.hasAttribute('deep-links') || !this.m) return false
    const p = new URLSearchParams(location.hash.slice(1))
    if (![...p.keys()].some((k) => k.startsWith('calmview-'))) return false
    const aud = p.get('calmview-audience') || null
    if (!this.getAttribute('audience') && aud !== this.s.audience && this.views.some((v) => v['unique-id'] === aud)) this.setAudience(aud)
    const id = (k) => {
      const v = p.get(k)
      return v && this.m.N.has(v) ? v : null
    }
    // No calmview-view key means the opening level; an empty one means L0.
    const view = id('calmview-view')
    this.s.view = !p.has('calmview-view') ? this.startView() : view && this.m.N.get(view).children.length ? view : null
    this.s.node = id('calmview-node')
    const f = p.get('calmview-flow')
    this.s.flow = f && this.m.flows.some((x) => x.id === f) ? f : null
    this.s.step = Math.max(0, (parseInt(p.get('calmview-step'), 10) || 1) - 1)
    const fv = p.get('calmview-flow-view')
    this.s.seq = fv === 'sequence' ? true : fv === 'map' ? false : null
    this.s.expand = p.get('calmview-expand') === '1'
    return true
  }
  writeHash() {
    if (!this.hasAttribute('deep-links')) return
    // Keep the page's own hash parts (e.g. a heading anchor) exactly as they were; only rewrite calmview-* ones.
    const keep = location.hash.slice(1).split('&').filter((part) => part && !part.startsWith('calmview-'))
    const p = new URLSearchParams()
    if (this.s.audience && !this.getAttribute('audience')) p.set('calmview-audience', this.s.audience)
    if (this.s.view !== this.startView()) p.set('calmview-view', this.s.view || '')
    if (this.s.node) p.set('calmview-node', this.s.node)
    if (this.s.flow) {
      p.set('calmview-flow', this.s.flow)
      p.set('calmview-step', String(this.s.step + 1))
      if (this.s.seq !== null) p.set('calmview-flow-view', this.s.seq ? 'sequence' : 'map')
    }
    if (this.s.expand) p.set('calmview-expand', '1')
    const h = [...keep, p.toString()].filter(Boolean).join('&')
    const url = location.pathname + location.search + (h ? '#' + h : '')
    if (url !== location.pathname + location.search + location.hash) history.replaceState(history.state, '', url)
  }

  goTo(view) {
    this.s.view = view
    this.s.node = this.s.edge = null
    this.s.expand = false
  }

  // ---- visibility helpers
  isInfra(id) {
    const n = this.m.N.get(id)
    return INFRA_TYPES.has(n.type) || this.m.brokers.has(id)
  }
  // A group counts as external when every part of it is external (e.g. the systems of one outside party),
  // so it keeps the outer columns and the dashed outline.
  isExternal(n) {
    if (n.type === 'actor' || n.meta['view-internal']) return false
    if (n.children.length) return n.children.every((c) => this.isExternal(this.m.N.get(c)))
    if (n.details['detailed-architecture']) return true
    return this.m.anySources ? !(Array.isArray(n.meta.sources) && n.meta.sources.length) : false
  }
  // Hiding a single service saves nothing, so a model needs two or more for any of this to apply.
  supCount() {
    if (this.m._supCount === undefined) this.m._supCount = [...this.m.N.values()].filter((n) => n.meta.role === 'supporting').length
    return this.m._supCount
  }
  isSupporting(id) {
    const n = this.m.N.get(id)
    return !!n && n.meta.role === 'supporting'
  }
  // A supporting service hides unless the toggle is on, or it is selected or connects to the selected node.
  hiddenSupport(id) {
    if (this.supCount() < 2) return false
    return !this.s.supporting && this.isSupporting(id) && !(this._reveal && this._reveal.has(id))
  }
  shown(id) {
    return (this.s.infra || !this.isInfra(id)) && !this.hiddenSupport(id)
  }
  // With the toggle off, would this view collapse anything into a stub?
  wouldStub() {
    this.s.supporting = false
    const off = this.buildLevel(this.s.view)
    this.s.supporting = true
    return off.ids.includes(STUB)
  }
  // Supporting services next to the selected node stay visible, so its connections read in full.
  revealSet() {
    const r = new Set()
    const sel = this.s.node
    if (!sel || !this.m.N.has(sel) || this.s.supporting) return r
    if (this.isSupporting(sel)) r.add(sel)
    for (const e of this.m.edges) {
      if (e.src === sel && this.isSupporting(e.dst)) r.add(e.dst)
      if (e.dst === sel && this.isSupporting(e.src)) r.add(e.src)
    }
    return r
  }

  // ---------------------------------------------------------------------------------------------
  // Views

  // The node at the current level that stands for `id`, and whether it sits inside the current container.
  rep(id, C) {
    const p = this.m.path(id)
    const pc = C ? this.m.path(C) : []
    let k = 0
    while (k < pc.length && k < p.length && p[k] === pc[k]) k++
    if (k >= p.length) return null
    return { id: p[k], inside: k === pc.length }
  }

  buildLevel(C) {
    const { N, edges, roots } = this.m
    const kids = (C ? N.get(C).children : roots).filter((id) => this.shown(id))
    const ghosts = new Set()
    const agg = new Map()
    // The container's own connections (e.g. a worker's calls to its database) stay visible after
    // drilling in: they attach to the container's frame. With no visible parts there is no frame,
    // so the container is drawn as a plain node instead.
    const at = (id) => (C && id === C ? { id: C, inside: true } : this.hiddenSupport(id) ? { id: STUB, inside: false } : this.rep(id, C))
    // Hidden supporting services collapse into one stub per level, with one arrow per caller.
    const stubbed = new Set()
    const okEnd = (id) => this.shown(id) || ((this.s.infra || !this.isInfra(id)) && this.hiddenSupport(id))
    for (const e of edges) {
      if (!okEnd(e.src) || !okEnd(e.dst)) continue
      if (this.hiddenSupport(e.src) && this.hiddenSupport(e.dst)) continue
      const a = at(e.src)
      const b = at(e.dst)
      if (!a || !b || a.id === b.id || (!a.inside && !b.inside)) continue
      if ((a.id !== STUB && !this.shown(a.id)) || (b.id !== STUB && !this.shown(b.id))) continue
      if (a.id === STUB) stubbed.add(e.src)
      if (b.id === STUB) stubbed.add(e.dst)
      if (!a.inside) ghosts.add(a.id)
      if (!b.inside) ghosts.add(b.id)
      const key = `${a.id}>${b.id}`
      if (!agg.has(key)) agg.set(key, { key, a: a.id, b: b.id, edges: [] })
      agg.get(key).edges.push(e)
    }
    // A stub for one service hides nothing worth hiding: draw the service itself.
    if (stubbed.size === 1) {
      this._reveal = new Set([...(this._reveal || []), ...stubbed])
      return this.buildLevel(C)
    }
    if (stubbed.size) {
      const names = [...stubbed].sort((x, y) => N.get(x).i - N.get(y).i).map((id) => N.get(id).name)
      N.set(STUB, {
        id: STUB, i: Infinity, raw: {}, type: 'system', name: `+${names.length} supporting service${names.length > 1 ? 's' : ''}`,
        desc: `${names.join(', ')}. Click to show them.`, meta: { synthetic: true }, details: {}, interfaces: [], parent: null, children: [], cands: []
      })
    }
    const hasSelf = C && [...agg.values()].some((l) => l.a === C || l.b === C)
    const onFrame = hasSelf && kids.length > 0
    if (hasSelf && !onFrame) kids.push(C)
    const ids = [...kids, ...[...ghosts].sort((x, y) => N.get(x).i - N.get(y).i)]
    const links = [...agg.values()].map((l) => ({ a: l.a, b: l.b }))
    // Lay out without the frame's own links: the frame is not a box in the columns.
    const laid = onFrame ? links.filter((l) => l.a !== C && l.b !== C) : links
    const sizes = new Map(ids.map((id) => [id, nodeSize(N.get(id))]))
    const side = this.outerSides(ids, links)
    // Inside a container, its own parts stay in the middle columns even when they look external
    // (another scope's system the container includes): an outer column would pull the frame over
    // the ghosts that share it.
    if (C) for (const k of kids) side.delete(k)
    // Every ghost sits outside the container, so it goes to an outer column too: left when it calls in.
    for (const g of ghosts) {
      if (side.has(g)) continue
      const calls = links.filter((l) => l.a === g).length
      side.set(g, calls >= links.filter((l) => l.b === g).length ? 'left' : 'right')
    }
    const L = this.bestLayout(ids, laid, (id) => sizes.get(id), { side, compact: C ? new Set(kids) : undefined })
    // Inside a container: frame its parts, so the grouping stays visible after drilling in.
    const frames = C && kids.length ? [frameAround(L, kids, C)] : undefined
    // The frame stands in for the container: its own edges run to and from the frame's border.
    if (onFrame) L.box.set(C, { ...frames[0] })
    return { kind: 'level', ids, ghosts, links: [...agg.values()], sizes, L, frames }
  }

  // Actors and external systems go to the outer columns: left (or top) when they mostly call into
  // the system, right (or bottom) when the system mostly calls them. Only links to inside nodes count.
  outerSides(ids, links) {
    const side = new Map()
    const outer = (id) => {
      const n = this.m.N.get(id)
      return n.type === 'actor' || this.isExternal(n)
    }
    for (const id of ids) {
      const n = this.m.N.get(id)
      if (!outer(id)) continue
      if (n.type === 'actor') {
        side.set(id, 'left')
        continue
      }
      let out = 0
      let inn = 0
      let fromActor = false
      for (const l of links) {
        if (l.a === id && !outer(l.b)) out++
        if (l.b === id && !outer(l.a)) inn++
        if (l.b === id && this.m.N.get(l.a).type === 'actor') fromActor = true
      }
      side.set(id, out > inn || (!out && !inn && fromActor) ? 'left' : 'right')
    }
    return side
  }

  // Lay out left-to-right and top-to-bottom; keep whichever needs less shrinking to fit the width.
  // Measure the whole body, not the stage: the details panel narrows the stage while it is open, and
  // the direction must not flip when something is selected or deselected.
  bestLayout(ids, links, size, o = {}) {
    const body = this.$.stage.parentElement
    const avail = Math.max(320, ((body && body.clientWidth) || this.clientWidth || 800) - 24)
    const wide = this.s.protocols ? 40 : 0 // room for labels between columns
    const lr = layered(ids, links, { ...o, dir: 'LR', size, gapRank: 64 + wide })
    const tb = layered(ids, links, { ...o, dir: 'TB', size, gapRank: 44 + wide / 2 })
    const fit = (L) => Math.min(1, avail / Math.max(1, L.w))
    return fit(tb) > fit(lr) + 0.05 ? tb : lr
  }

  buildExpanded() {
    const { N, edges, roots } = this.m
    const sizes = new Map()
    const PAD = 14
    const TITLE = 26
    const leafOf = new Map()
    const layoutIn = (C) => {
      const kids = (C ? N.get(C).children : roots).filter((id) => this.shown(id))
      const subs = new Map()
      for (const k of kids) {
        const visibleKids = N.get(k).children.filter((c) => this.shown(c))
        if (visibleKids.length) {
          const sub = layoutIn(k)
          subs.set(k, sub)
          sizes.set(k, { w: Math.max(sub.w + PAD * 2, 160, Math.round(N.get(k).name.length * 6.6) + 28), h: sub.h + PAD + TITLE, frame: true })
        } else sizes.set(k, nodeSize(N.get(k)))
      }
      const kidSet = new Set(kids)
      const toKid = (id) => this.m.path(id).find((p) => kidSet.has(p))
      const links = []
      for (const e of edges) {
        if (!this.shown(e.src) || !this.shown(e.dst)) continue
        const a = toKid(e.src)
        const b = toKid(e.dst)
        if (a && b && a !== b) links.push({ a, b })
      }
      const side = C ? new Map() : this.outerSides(kids, links)
      const L = layered(kids, links, { dir: 'LR', size: (id) => sizes.get(id), gapRank: 56, gapNode: 14, side })
      return { ...L, subs, kids }
    }
    const root = layoutIn(null)
    const abs = new Map()
    const frames = []
    const place = (L, ox, oy) => {
      for (const id of L.kids) {
        const b = L.box.get(id)
        const x = ox + b.x
        const y = oy + b.y
        if (L.subs.has(id)) {
          frames.push({ id, x, y, w: b.w, h: b.h })
          const sub = L.subs.get(id)
          place(sub, x + (b.w - sub.w) / 2, y + TITLE)
        } else abs.set(id, { x, y, w: b.w, h: b.h })
      }
    }
    place(root, 0, 0)
    const agg = new Map()
    for (const e of edges) {
      if (!abs.has(e.src) || !abs.has(e.dst) || e.src === e.dst) continue
      const key = `${e.src}>${e.dst}`
      if (!agg.has(key)) agg.set(key, { key, a: e.src, b: e.dst, edges: [] })
      agg.get(key).edges.push(e)
    }
    for (const id of abs.keys()) leafOf.set(id, true)
    return { kind: 'expanded', ids: [...abs.keys()], ghosts: new Set(), links: [...agg.values()], sizes, L: { box: abs, w: root.w, h: root.h }, frames }
  }

  flowHops(flow) {
    const byId = new Map(this.m.edges.map((e) => [e.id, e]))
    return flow.steps.map((s, i) => {
      const e = byId.get(s.rel)
      return { i, e, from: s.reverse ? e.dst : e.src, to: s.reverse ? e.src : e.dst, step: s }
    })
  }

  // Containers of the flow's stops as a tree, in order of first appearance, so each container's parts
  // sit next to each other. A container that is itself a stop stays a plain stop, unless some of its
  // parts are stops too: then it becomes a frame around them (`framed`), and with `stopAsItem` also
  // the first item inside its own frame (the sequence view gives it a lifeline there).
  flowGroups(ids, stopAsItem = false) {
    const { N } = this.m
    const inFlow = new Set(ids)
    const root = { id: null, title: '', items: [] }
    const groups = new Map([[null, root]])
    const framed = new Set(ids.filter((id) => ids.some((o) => o !== id && this.m.path(o).slice(0, -1).includes(id))))
    for (const id of ids) {
      let g = root
      for (const a of framed.has(id) ? this.m.path(id) : this.m.path(id).slice(0, -1)) {
        if (inFlow.has(a) && !framed.has(a)) continue
        if (!groups.has(a)) {
          const ng = { id: a, title: N.get(a).name, items: stopAsItem && framed.has(a) ? [a] : [], stop: framed.has(a) }
          groups.set(a, ng)
          g.items.push(ng)
        }
        g = groups.get(a)
      }
      if (!framed.has(id)) g.items.push(id)
    }
    // A frame whose only content is another frame: draw one frame titled with both names.
    const squash = (g) => {
      g.items = g.items.map((it) => (typeof it === 'string' ? it : squash(it)))
      if (g.id && g.items.length === 1 && typeof g.items[0] !== 'string') {
        const only = g.items[0]
        return { ...only, title: `${g.title} › ${only.title}` }
      }
      return g
    }
    squash(root)
    return { root, framed }
  }

  buildFlow(flow) {
    const { N } = this.m
    const hops = this.flowHops(flow)
    const all = new Set()
    for (const h of hops) {
      all.add(h.from)
      all.add(h.to)
    }
    const buses = [...all].filter((id) => this.m.brokers.has(id))
    const busSet = new Set(buses)
    const ids = [...all].filter((id) => !busSet.has(id)).sort((x, y) => firstUse(x) - firstUse(y))
    function firstUse(id) {
      return hops.findIndex((h) => h.from === id || h.to === id)
    }
    // One column in order of first appearance, so the flow reads top to bottom like a sequence.
    // Parts of the same container stay together inside a titled frame (nested for nested
    // containers), placed where the container's first part appears.
    const sizes = new Map(ids.map((id) => [id, nodeSize(N.get(id))]))
    const GAP = 22
    const PAD = 12
    const TITLE = 24
    const { root, framed } = this.flowGroups(ids)
    const measure = (g) => {
      let w = 0
      let h = 0
      for (const it of g.items) {
        const sz = typeof it === 'string' ? sizes.get(it) : measure(it)
        w = Math.max(w, sz.w)
        h += sz.h + GAP
      }
      h = Math.max(0, h - GAP)
      if (g.id) {
        w = Math.max(w + PAD * 2, Math.round(g.title.length * 6.6) + 28)
        h += TITLE + PAD
      }
      return (g.size = { w, h })
    }
    measure(root)
    const box = new Map()
    const frames = []
    let row = 0
    const place = (g, x, y, w) => {
      const top = row
      if (g.id) {
        frames.push({ id: g.id, title: g.title, x, y, w, h: g.size.h, stop: g.stop })
        if (g.stop) box.set(g.id, { x, y, w, h: g.size.h, row: top })
        x += PAD
        y += TITLE
        w -= PAD * 2
      }
      for (const it of g.items) {
        if (typeof it === 'string') {
          const sz = sizes.get(it)
          box.set(it, { x: x + (w - sz.w) / 2, y, w: sz.w, h: sz.h, row: row, rowEnd: row++ })
          y += sz.h + GAP
        } else {
          place(it, x, y, w)
          y += it.size.h + GAP
        }
      }
      // A frame spans the rows of everything inside it.
      if (g.stop) box.get(g.id).rowEnd = row - 1
    }
    place(root, 0, 0, root.size.w)
    const L = { box, w: root.size.w, h: root.size.h, dir: 'TB', routes: new Map() }
    const busBoxes = new Map()
    buses.forEach((id, k) => busBoxes.set(id, { x: L.w + 56 + k * 56, y: -8, w: 30, h: L.h + 16 }))
    const agg = new Map()
    for (const h of hops) {
      const key = `${h.from}>${h.to}`
      if (!agg.has(key)) agg.set(key, { key, a: h.from, b: h.to, edges: [h.e], steps: [] })
      agg.get(key).steps.push(h.i)
    }
    return { kind: 'flow', ids, ghosts: new Set(), links: [...agg.values()], sizes, L, buses: busBoxes, hops, frames, framed }
  }

  // Sequence view of a flow: one lifeline per stop, left to right in order of first appearance, and
  // one row per step, top to bottom. Containers become nested titled bands over their parts'
  // lifelines, the same tree the map view draws as frames, turned on its side. Message brokers are
  // ordinary lifelines here.
  buildSeq(flow) {
    const { N } = this.m
    const hops = this.flowHops(flow)
    const firstUse = (id) => hops.findIndex((h) => h.from === id || h.to === id)
    const ids = [...new Set(hops.flatMap((h) => [h.from, h.to]))].sort((x, y) => firstUse(x) - firstUse(y))
    const { root, framed } = this.flowGroups(ids, true)
    const GAP = 14 // between lifeline columns
    const PAD = 10 // a band's inset around its columns
    const TITLE = 22 // height of one band's title row
    const sizes = new Map()
    for (const id of new Set([...ids, ...framed])) {
      const n = N.get(id)
      const db = n.type === 'database'
      const lines = wrap(n.name, db ? DB_CHARS : 16, db ? DB_WORD : 16)
      const longest = Math.max(...lines.map((l) => l.length))
      const extra = n.type === 'actor' ? 18 : 0
      const h = (lines.length > 1 ? 50 : 36) + (db ? 2 * CAP : 0)
      sizes.set(id, { w: Math.min(db ? 120 : 150, Math.max(db ? 88 : 96, Math.round(longest * 7.1) + 24 + extra)), h, lines })
    }
    let depth = 0
    const measure = (g, d) => {
      let w = 0
      for (const it of g.items) w += (typeof it === 'string' ? sizes.get(it).w : measure(it, d + 1)) + GAP
      w = Math.max(0, w - GAP)
      if (g.id) {
        depth = Math.max(depth, d)
        w = Math.max(w + PAD * 2, Math.round(g.title.length * 6.6) + 24)
      }
      return (g.w = w)
    }
    measure(root, 0)
    const headTop = depth * TITLE + (depth ? 6 : 0)
    const headH = Math.max(...[...sizes.values()].map((z) => z.h))
    const cols = new Map() // id -> { x, w, cx }
    const frames = []
    const place = (g, x, d) => {
      let inner = g.w
      if (g.id) {
        frames.push({ id: g.id, title: g.title, x, d, w: g.w, stop: g.stop })
        x += PAD
        inner -= PAD * 2
        d += 1
      }
      const content = g.items.reduce((a, it) => a + (typeof it === 'string' ? sizes.get(it).w : it.w), 0) + GAP * Math.max(0, g.items.length - 1)
      x += Math.max(0, (inner - content) / 2)
      for (const it of g.items) {
        if (typeof it === 'string') {
          const w = sizes.get(it).w
          cols.set(it, { x, w, cx: x + w / 2 })
          x += w + GAP
        } else {
          place(it, x, d)
          x += it.w + GAP
        }
      }
    }
    place(root, 0, 0)
    const W = root.w
    // Rows: the step's text sits above its arrow, wrapped to the arrow's span (at least a readable width).
    const CH = 6.1
    let y = headTop + headH + 22
    const rows = hops.map((h) => {
      const a = cols.get(h.from)
      const b = cols.get(h.to)
      const span = Math.abs(a.cx - b.cx)
      const lw = Math.max(250, span - 16)
      const text = `${h.i + 1}. ${h.step.desc || `${N.get(h.from).name} → ${N.get(h.to).name}`}`
      const lines = wrap(text, Math.floor(lw / CH), Math.floor(lw / CH))
      const tw = Math.max(...lines.map((l) => l.length)) * CH
      const mid = h.from === h.to ? a.cx + 40 + tw / 2 : (a.cx + b.cx) / 2
      const lx = Math.min(Math.max(mid, tw / 2 + 2), W - tw / 2 - 2)
      const row = { ...h, y, lines, full: text, lx, ax: a.cx, bx: b.cx, h: 12 + lines.length * 14 + (h.from === h.to ? 28 : 14) }
      y += row.h
      return row
    })
    const bottom = y + 8
    for (const f of frames) {
      f.y = f.d * TITLE
      f.h = bottom + (depth - f.d) * 6 - f.y
    }
    const H = bottom + depth * 6
    return { kind: 'seq', ids: [...cols.keys()], cols, sizes, frames, framed, rows, hops, headTop, headH, bottom, W, H }
  }

  renderSeq(view, flow) {
    const { N } = this.m
    const s = this.s
    const out = []
    const pad = 12
    const active = view.rows[s.step]
    out.push(`<defs>
      <marker id="mk" class="mk" viewBox="0 0 10 10" refX="${MK_REF}" refY="5" markerUnits="userSpaceOnUse" markerWidth="${MK_SIZE}" markerHeight="${MK_SIZE}" orient="auto-start-reverse"><path d="M0,1 L9,5 L0,9 z"/></marker>
      <marker id="mk-accent" class="mk mk-accent" viewBox="0 0 10 10" refX="${MK_REF}" refY="5" markerUnits="userSpaceOnUse" markerWidth="${MK_SIZE}" markerHeight="${MK_SIZE}" orient="auto-start-reverse"><path d="M0,1 L9,5 L0,9 z"/></marker>
      <marker id="mk-fg" class="mk mk-fg" viewBox="0 0 10 10" refX="${MK_REF}" refY="5" markerUnits="userSpaceOnUse" markerWidth="${MK_SIZE}" markerHeight="${MK_SIZE}" orient="auto-start-reverse"><path d="M0,1 L9,5 L0,9 z"/></marker>
    </defs>`)
    // Bands, outermost first, so nested ones draw on top.
    for (const f of view.frames) {
      const n = N.get(f.id)
      const cls = `frame band${this.isExternal(n) ? ' external' : ''}`
      out.push(`<g class="${cls}" data-id="${esc(f.id)}" data-frame="1" aria-hidden="true"><rect x="${r1(f.x)}" y="${r1(f.y)}" width="${r1(f.w)}" height="${r1(f.h)}" rx="10"/><text x="${r1(f.x + 10)}" y="${r1(f.y + 16)}">${esc(f.title)}</text></g>`)
    }
    // Active row: a tinted stripe across the whole width.
    if (active) out.push(`<rect class="seq-cur" x="${-pad / 2}" y="${r1(active.y)}" width="${r1(view.W + pad)}" height="${r1(active.h)}" rx="6"/>`)
    // Lifelines and their heads.
    const lifeTop = view.headTop + view.headH
    for (const [id, c] of view.cols) {
      out.push(`<line class="life" x1="${r1(c.cx)}" y1="${r1(lifeTop)}" x2="${r1(c.cx)}" y2="${r1(view.bottom)}"/>`)
    }
    for (const [id, c] of view.cols) {
      const n = N.get(id)
      const z = view.sizes.get(id)
      const b = { x: c.x, y: view.headTop, w: z.w, h: z.h }
      let cls = 'node'
      if (this.isExternal(n)) cls += ' external'
      if (view.framed.has(id)) cls += ' container'
      if (active && (active.from === id || active.to === id)) cls += ' active'
      out.push(`<g class="${cls}" data-id="${esc(id)}" aria-label="${esc(n.name)}">${shape(n, b, false, this.m.brokers.has(id))}${text(n, b, z.lines)}</g>`)
    }
    // Messages.
    for (const r of view.rows) {
      const ay = r.y + r.h - 12
      const async = this.m.brokers.has(r.from) || this.m.brokers.has(r.to)
      let cls = 'edge seq-msg' + (async ? ' async' : '')
      let marker = 'mk'
      if (r.i === s.step) {
        cls += ' active'
        marker = 'mk-accent'
      } else if (r.i < s.step) {
        cls += ' done'
        marker = 'mk-fg'
      } else cls += ' todo'
      const d =
        r.from === r.to
          ? `M${r1(r.ax)},${r1(ay - 20)} H${r1(r.ax + 30)} V${r1(ay)} H${r1(r.ax + 2)}`
          : `M${r1(r.ax + (r.bx > r.ax ? 2 : -2))},${r1(ay)} H${r1(r.bx)}`
      const ty = r.y + 16
      const label = r.lines.map((l, k) => `<tspan x="${r1(r.lx)}" y="${r1(ty + k * 14)}">${esc(l)}</tspan>`).join('')
      out.push(`<g class="${cls}" data-step="${r.i}" tabindex="-1" aria-label="${esc(r.lines.join(' '))}">
        <title>${esc(r.full)}</title><rect class="hit-row" x="${-pad / 2}" y="${r1(r.y)}" width="${r1(view.W + pad)}" height="${r1(r.h)}"/>
        <path class="line" d="${trimEnd(d, MK_TRIM)}" marker-end="url(#${marker})"/>
        <circle class="dot" cx="${r1(r.ax)}" cy="${r1(ay)}" r="2.5"/>
        <text class="seq-label" text-anchor="middle">${label}</text></g>`)
    }
    this.$.svg.setAttribute('viewBox', `${-pad} ${-pad} ${view.W + pad * 2} ${view.H + pad * 2}`)
    this.$.svg.setAttribute('aria-label', `${flow.name}, sequence diagram`)
    this._dims = { w: view.W + pad * 2, h: view.H + pad * 2 }
    this.$.svg.innerHTML = out.join('')
  }

  // Sequence is the default for flows the map draws worst: a pair of stops talking more than once,
  // or a step drawn against its connection's direction (a reply, a consume).
  seqFor(flow) {
    if (this.s.seq !== null) return this.s.seq
    const hops = this.flowHops(flow)
    const pairs = new Set()
    for (const h of hops) {
      const k = [h.from, h.to].sort().join('>')
      if (pairs.has(k) || h.step.reverse) return true
      pairs.add(k)
    }
    return false
  }

  // ---------------------------------------------------------------------------------------------
  // Render

  update(write = true) {
    if (!this.m) return
    this.hideTip()
    const s = this.s
    this._reveal = this.revealSet()
    for (const b of this.$.tools.querySelectorAll('button[data-t]')) b.setAttribute('aria-pressed', String(!!s[b.dataset.t]))
    this.$.flows.value = s.flow || ''
    const flow = s.flow && this.m.flows.find((f) => f.id === s.flow)
    if (flow) s.step = Math.min(Math.max(0, s.step), flow.steps.length - 1)

    this.renderCrumbs(flow)
    const seq = !!flow && this.seqFor(flow)
    this.classList.toggle('seq', seq)
    const view = seq ? this.buildSeq(flow) : flow ? this.buildFlow(flow) : s.expand ? this.buildExpanded() : this.buildLevel(s.view)
    this.view = view
    // The Supporting toggle only shows when it would change this view: a stub to expand, or
    // supporting services on screen to collapse again. Flows always show what they use.
    const sup = this.shadowRoot.querySelector('button[data-t="supporting"]')
    // Expand all has no stub, so there the toggle is the only way to show them.
    sup.hidden = !!flow || this.supCount() < 2 || (view.kind === 'level' && !view.ids.includes(STUB) && !(s.supporting && this.wouldStub()))
    if (seq) this.renderSeq(view, flow)
    else this.renderSvg(view, flow)
    this.renderPanel(view, flow)
    this.fit()
    // Keep the current step on screen when stepping through a tall sequence.
    if (seq && write && this._shownStep !== s.step) {
      const row = this.$.svg.querySelector(`[data-step="${s.step}"]`)
      if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' })
    }
    this._shownStep = seq ? s.step : null
    if (write) this.writeHash()
  }

  renderCrumbs(flow) {
    const { N } = this.m
    if (flow) {
      const seq = this.seqFor(flow)
      const total = flow.steps.length
      const nav = seq
        ? `<span class="seqnav"><button type="button" data-go="__prev" ${this.s.step === 0 ? 'disabled' : ''} aria-label="Previous step">←</button><span>${this.s.step + 1} / ${total}</span><button type="button" data-go="__next" ${this.s.step >= total - 1 ? 'disabled' : ''} aria-label="Next step">→</button></span>`
        : ''
      this.$.crumbs.innerHTML =
        `<span class="here">Flow: ${esc(flow.name)}</span>` +
        `<span class="seg" role="group" aria-label="Flow layout"><button type="button" data-go="__map" aria-pressed="${!seq}">Map</button><button type="button" data-go="__seq" aria-pressed="${seq}">Sequence</button></span>` +
        nav +
        `<button type="button" data-go="__exit-flow">Exit flow</button>`
      this.$.ctx.textContent = firstSentence(flow.desc, 220)
      return
    }
    if (this.s.expand) {
      this.$.crumbs.innerHTML = `<span class="here">${esc(this.m.name)}: every level</span>`
      this.$.ctx.textContent = firstSentence(this.m.desc, 220)
      return
    }
    const path = this.s.view ? this.m.path(this.s.view) : []
    const parts = [`<button type="button" data-go="">Overview</button>`]
    path.forEach((id, i) => {
      const n = N.get(id)
      parts.push(`<span class="sep" aria-hidden="true">›</span>`)
      parts.push(i === path.length - 1 ? `<span class="here" aria-current="location">${esc(n.name)}</span>` : `<button type="button" data-go="${esc(id)}">${esc(n.name)}</button>`)
    })
    if (!path.length) parts[0] = `<span class="here" aria-current="location">Overview</span>`
    this.$.crumbs.innerHTML = parts.join('')
    this.$.ctx.textContent = firstSentence(this.s.view ? N.get(this.s.view).desc : this.m.desc, 220)
  }

  renderSvg(view, flow) {
    const { N } = this.m
    const s = this.s
    const out = []
    const { box } = view.L
    const pad = 12
    let W = view.L.w
    let H = view.L.h
    if (view.buses) for (const b of view.buses.values()) W = Math.max(W, b.x + b.w)

    // Highlight sets
    const sel = s.node
    const selEdge = s.edge
    let activeHop = null
    const stepOf = new Map()
    if (flow) {
      activeHop = view.hops[s.step]
      for (const l of view.links) stepOf.set(l.key, l.steps)
    }
    const neighbours = new Set()
    if (sel && !flow) {
      for (const l of view.links) {
        if (l.a === sel || l.b === sel) {
          neighbours.add(l.a)
          neighbours.add(l.b)
        }
      }
    }

    out.push(`<defs>
      <marker id="mk" class="mk" viewBox="0 0 10 10" refX="${MK_REF}" refY="5" markerUnits="userSpaceOnUse" markerWidth="${MK_SIZE}" markerHeight="${MK_SIZE}" orient="auto-start-reverse"><path d="M0,1 L9,5 L0,9 z"/></marker>
      <marker id="mk-accent" class="mk mk-accent" viewBox="0 0 10 10" refX="${MK_REF}" refY="5" markerUnits="userSpaceOnUse" markerWidth="${MK_SIZE}" markerHeight="${MK_SIZE}" orient="auto-start-reverse"><path d="M0,1 L9,5 L0,9 z"/></marker>
      <marker id="mk-fg" class="mk mk-fg" viewBox="0 0 10 10" refX="${MK_REF}" refY="5" markerUnits="userSpaceOnUse" markerWidth="${MK_SIZE}" markerHeight="${MK_SIZE}" orient="auto-start-reverse"><path d="M0,1 L9,5 L0,9 z"/></marker>
    </defs>`)

    // Frames: every container in expand-all and flows, the open container in a level view
    if (view.frames) {
      for (const f of view.frames) {
        const n = N.get(f.id)
        let cls = 'frame'
        if (f.stop) cls += ' stop'
        if (this.isExternal(n)) cls += ' external'
        if (sel === f.id) cls += ' selected'
        if (f.stop && activeHop && (activeHop.from === f.id || activeHop.to === f.id)) cls += ' active'
        out.push(`<g class="${cls}" data-id="${esc(f.id)}" data-frame="1" tabindex="0" role="button" aria-label="${esc(f.title || n.name)}">
          <rect x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" rx="10"/></g>`)
      }
    }
    // Frame titles go above the edges, so an arrow crossing into a frame doesn't cover its name.
    const frameTitles = (view.frames || []).map(
      (f) => `<g class="frame" data-id="${esc(f.id)}" data-frame="1" aria-hidden="true"><text x="${f.x + 12}" y="${f.y + 18}">${esc(f.title || N.get(f.id).name)}</text></g>`
    )

    // Buses (flow view)
    const busBox = view.buses || new Map()
    for (const [id, b] of busBox) {
      const n = N.get(id)
      out.push(`<g class="bus node" data-id="${esc(id)}" tabindex="0" role="button" aria-label="${esc(n.name)}"><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${b.w / 2}"/>
        <text transform="translate(${b.x + b.w / 2 + 4},${b.y + b.h / 2}) rotate(-90)" text-anchor="middle">${esc(n.name)}</text></g>`)
    }

    // Edges
    const placed = [] // label boxes already drawn, to skip overlapping ones
    const fits = (x, y, w) => {
      const b = { x: x - w / 2 - 2, y: y - 12, w: w + 4, h: 14 }
      if (placed.some((p) => b.x < p.x + p.w && p.x < b.x + b.w && b.y < p.y + p.h && p.y < b.y + b.h)) return false
      placed.push(b)
      return true
    }
    const pairs = new Set(view.links.map((l) => l.key))
    const isExt = (id) => {
      const n = N.get(id)
      return !!n && (n.type === 'actor' || this.isExternal(n))
    }
    for (const l of view.links) {
      const A = box.get(l.a) || busBox.get(l.a)
      const B = box.get(l.b) || busBox.get(l.b)
      if (!A || !B) continue
      const both = pairs.has(`${l.b}>${l.a}`)
      // Two-way pair: split the arrows. Side by side (the pair is drawn left/right), the left-to-right
      // arrow goes on top and the right-to-left one underneath. Otherwise, with an external at one
      // end, the arrow into it goes on the left and its reply on the right.
      const extA = isExt(l.a)
      const extB = isExt(l.b)
      const route = view.L.routes && view.L.routes.get(l.key)
      const bus = busBox.has(l.a) || busBox.has(l.b)
      const sideBySide =
        (B.x >= A.x + A.w - 1 || B.x + B.w <= A.x + 1) && (bus || !(route && route.length) || view.L.dir === 'LR')
      const off = !both
        ? 0
        : sideBySide
          ? A.x + A.w / 2 < B.x + B.w / 2
            ? -5
            : 5
          : extA !== extB
            ? extB
              ? -5
              : 5
            : l.a < l.b
              ? -5
              : 5
      let g
      if (busBox.has(l.b)) g = toBus(A, B, false, off)
      else if (busBox.has(l.a)) g = toBus(B, A, true, off)
      else {
        // Rows apart with something in between: arc round the side instead of crossing it.
        const apart = A.row > B.rowEnd ? A.row - B.rowEnd : B.row - A.rowEnd
        if (view.kind === 'flow' && apart > 1) g = sideArc(A, B, off)
        else g = route && route.length ? routedPath(A, B, route, view.L.dir, off) : edgePath(A, B, off)
      }
      const async = l.edges.every((e) => this.m.brokers.has(e.dst) || this.m.brokers.has(e.src))
      let cls = 'edge' + (async ? ' async' : '')
      let marker = 'mk'
      if (flow) {
        const steps = stepOf.get(l.key) || []
        if (activeHop && steps.includes(activeHop.i)) {
          cls += ' active'
          marker = 'mk-accent'
        } else if (steps.some((i) => i < s.step)) {
          cls += ' done'
          marker = 'mk-fg'
        } else cls += ' todo'
      } else if (selEdge === l.key || (sel && (l.a === sel || l.b === sel))) {
        cls += ' selected'
        marker = 'mk-accent'
      } // Arrows not touching the selection keep their resting look; the selected ones stand out on their own.
      let label = s.protocols ? protocolLabel(l.edges) : ''
      if (label && !fits(g.mx, g.my - 4, label.length * 6.2)) label = ''
      const names = `${N.get(l.a).name} to ${N.get(l.b).name}`
      out.push(`<g class="${cls}" data-edge="${esc(l.key)}" tabindex="-1" aria-label="${esc(names)}">
        <path class="hit" d="${g.d}"/><path class="line" d="${trimEnd(g.d, MK_TRIM)}" marker-end="url(#${marker})"/>
        ${label ? `<text x="${r1(g.mx)}" y="${r1(g.my - 4)}" text-anchor="middle">${esc(label)}</text>` : ''}</g>`)
    }

    out.push(...frameTitles)

    // Nodes
    for (const id of view.ids) {
      const b = box.get(id)
      if (!b || (view.framed && view.framed.has(id))) continue
      const n = N.get(id)
      const size = view.sizes.get(id) || nodeSize(n)
      const container = n.children.some((c) => this.shown(c)) && view.kind === 'level'
      const ghost = view.ghosts.has(id)
      let cls = 'node'
      if (container) cls += ' container'
      if (ghost) cls += ' ghost'
      if (this.isExternal(n)) cls += ' external'
      if (id === STUB) cls += ' stub'
      if (sel === id) cls += ' selected'
      else if (sel && !flow && !neighbours.has(id)) cls += ' dim'
      if (activeHop && (activeHop.from === id || activeHop.to === id)) cls += ' active'
      const label = container ? `${n.name}, ${n.children.length} parts, open` : n.name
      out.push(`<g class="${cls}" data-id="${esc(id)}" tabindex="0" role="button" aria-label="${esc(label)}">${shape(n, b, container, this.m.brokers.has(id))}${text(n, b, size.lines || nodeSize(n).lines)}${container ? `<text class="chev" x="${b.x + b.w - 12}" y="${b.y + b.h / 2 + 4}">›</text>` : ''}</g>`)
    }

    if (!view.ids.length) {
      this.$.svg.innerHTML = ''
      this.$.svg.setAttribute('viewBox', '0 0 10 10')
      this.$.ctx.textContent = 'Nothing to show at this level. Try turning on Infrastructure.'
      return
    }
    this.$.svg.setAttribute('viewBox', `${-pad} ${-pad} ${W + pad * 2} ${H + pad * 2}`)
    this.$.svg.setAttribute('aria-label', `${this.m.name} architecture diagram`)
    this._dims = { w: W + pad * 2, h: H + pad * 2 }
    this.$.svg.innerHTML = out.join('')
  }

  fit() {
    if (!this._dims) return
    this.classList.toggle('narrow', this.clientWidth < 1080)
    const avail = Math.max(200, this.$.stage.clientWidth - 2)
    const scale = Math.max(0.6, Math.min(1, avail / this._dims.w))
    this.$.svg.setAttribute('width', String(Math.round(this._dims.w * scale)))
    this.$.svg.setAttribute('height', String(Math.round(this._dims.h * scale)))
  }

  // ---------------------------------------------------------------------------------------------
  // Panel

  renderPanel(view, flow) {
    const p = this.$.panel
    if (view.kind === 'seq') {
      p.hidden = true
      p.innerHTML = ''
      return
    }
    if (flow) {
      p.hidden = false
      p.innerHTML = this.flowPanel(view, flow)
      // Scroll the step list only, so the panel header and the page stay put.
      const list = p.querySelector('.steps')
      const cur = p.querySelector('.steps li.cur')
      if (list && cur) list.scrollTop = Math.max(0, cur.offsetTop - list.clientHeight / 2)
      return
    }
    if (this.s.node && this.m.N.has(this.s.node)) {
      p.hidden = false
      p.innerHTML = this.nodePanel(this.m.N.get(this.s.node))
      return
    }
    const l = this.s.edge && view.links.find((x) => x.key === this.s.edge)
    if (l) {
      p.hidden = false
      p.innerHTML = this.edgePanel(l)
      return
    }
    p.hidden = true
    p.innerHTML = ''
  }

  kindLabel(n) {
    if (n.meta.kind === 'domain') return 'domain'
    if (n.meta['view-internal']) return `${n.meta['hidden-components']} components combined`
    if (this.isExternal(n)) return 'external'
    if (this.m.brokers.has(n.id)) return 'message broker'
    if (n.meta.role === 'supporting') return 'supporting'
    return n.meta.kind || n.type
  }

  nodePanel(n) {
    const { N, edges } = this.m
    const parts = [`<div class="phead"><h3>${esc(n.name)}<span class="chip">${esc(this.kindLabel(n))}</span></h3><button type="button" class="close" data-act="close" aria-label="Close">×</button></div>`]
    if (n.desc) parts.push(`<p>${esc(n.desc)}</p>`)
    if (n.children.length) parts.push(`<p><button type="button" data-act="open" data-id="${esc(n.id)}">Show its ${n.children.length} parts</button></p>`)
    if (n.interfaces.length) {
      parts.push(`<h4>Interfaces</h4><ul>`)
      for (const i of n.interfaces) {
        const bits = [i.port && `port ${i.port}`, i.host, i.url].filter(Boolean).join(', ')
        parts.push(`<li>${esc(bits || i['unique-id'])}${i.description ? ` <span class="muted">${esc(i.description)}</span>` : ''}</li>`)
      }
      parts.push(`</ul>`)
    }
    const mine = edges.filter((e) => e.src === n.id || e.dst === n.id)
    if (mine.length) {
      parts.push(`<h4>Connections</h4><ul>`)
      for (const e of mine.slice(0, 16)) {
        const out = e.src === n.id
        const other = N.get(out ? e.dst : e.src)
        const proto = protocolLabel([e])
        parts.push(`<li>${out ? '→' : '←'} <a href="#" data-act="select" data-id="${esc(other.id)}">${esc(other.name)}</a>${proto ? ` <span class="muted">${esc(proto)}</span>` : ''}${e.desc ? `<br><span class="muted">${esc(e.desc)}</span>` : ''}</li>`)
      }
      if (mine.length > 16) parts.push(`<li class="muted">${mine.length - 16} more</li>`)
      parts.push(`</ul>`)
    }
    const links = this.sourceLinks(n)
    if (links.length) parts.push(`<h4>Source</h4><ul>${links.map((l) => `<li><a href="${esc(l.href)}" target="_blank" rel="noopener">${esc(l.text)}</a></li>`).join('')}</ul>`)
    const detailed = n.details['detailed-architecture']
    if (detailed) parts.push(`<h4>More detail</h4><p><a href="${esc(detailed)}">Open its architecture</a></p>`)
    return parts.join('')
  }

  sourceLinks(n) {
    const sources = Array.isArray(n.meta.sources) ? n.meta.sources : []
    const repo = String(this.m.meta.repository || '').replace(/\/$/, '')
    const ref = this.m.meta['generated-from'] || 'HEAD'
    return sources.map((src) => {
      const clean = String(src).replace(/^\.\//, '')
      const head = clean.split(/[*?[]/)[0]
      const dir = (head === clean ? clean : head.slice(0, head.lastIndexOf('/') + 1)).replace(/\/$/, '')
      const href = /^https?:\/\//.test(repo) ? `${repo}/tree/${encodeURIComponent(ref)}/${dir.split('/').map(encodeURIComponent).join('/')}` : null
      return { text: clean, href }
    }).filter((l) => l.href)
  }

  edgePanel(l) {
    const { N } = this.m
    const proto = protocolLabel(l.edges)
    const parts = [`<div class="phead"><h3>${esc(N.get(l.a).name)} → ${esc(N.get(l.b).name)}${proto ? `<span class="chip">${esc(proto)}</span>` : ''}</h3><button type="button" class="close" data-act="close" aria-label="Close">×</button></div>`]
    parts.push(`<ul>`)
    for (const e of l.edges.slice(0, 20)) {
      const inner = e.src !== l.a || e.dst !== l.b ? `<span class="muted">${esc(N.get(e.src).name)} → ${esc(N.get(e.dst).name)}</span><br>` : ''
      parts.push(`<li>${inner}${esc(e.desc || 'No description')}</li>`)
    }
    if (l.edges.length > 20) parts.push(`<li class="muted">${l.edges.length - 20} more</li>`)
    parts.push(`</ul>`)
    return parts.join('')
  }

  flowPanel(view, flow) {
    const { N } = this.m
    const s = this.s
    const total = view.hops.length
    const parts = [`<h3>${esc(flow.name)}</h3>`]
    parts.push(`<div class="stepnav"><button type="button" data-act="prev" ${s.step === 0 ? 'disabled' : ''} aria-label="Previous step">← Prev</button><span>${s.step + 1} / ${total}</span><button type="button" data-act="next" ${s.step >= total - 1 ? 'disabled' : ''} aria-label="Next step">Next →</button></div>`)
    // The current step is shown only in the list (highlighted), not repeated above it.
    parts.push(`<ol class="steps">`)
    view.hops.forEach((h, i) => {
      const cls = i === s.step ? 'cur' : i < s.step ? 'done' : ''
      const body = esc(h.step.desc || `${N.get(h.from).name} → ${N.get(h.to).name}`)
      parts.push(`<li class="${cls}" data-step="${i}">${body}</li>`)
    })
    parts.push(`</ol>`)
    return parts.join('')
  }

  // ---------------------------------------------------------------------------------------------
  // Interaction

  onCanvasClick(e) {
    const s = this.s
    const nodeEl = e.target.closest('[data-id]')
    const edgeEl = e.target.closest('[data-edge]')
    if (s.flow) {
      const rowEl = e.target.closest('[data-step]')
      if (rowEl) {
        s.step = parseInt(rowEl.dataset.step, 10)
        this.update()
        return
      }
      if (edgeEl) {
        const l = this.view.links.find((x) => x.key === edgeEl.dataset.edge)
        if (l && l.steps.length) s.step = l.steps.find((i) => i >= s.step) ?? l.steps[0]
        this.update()
      }
      return
    }
    if (nodeEl) {
      const id = nodeEl.dataset.id
      if (id === STUB) {
        s.supporting = true
        s.node = s.edge = null
        this.update()
        return
      }
      const n = this.m.N.get(id)
      s.edge = null
      if (this.view.ghosts.has(id) && n.children.length) {
        // A node from another level that has parts of its own: drill into it.
        this.goTo(n.parent)
        s.node = null
        s.view = id
      } else if (this.view.ghosts.has(id)) {
        // A leaf from another level (e.g. an external system): show its details here, stay put.
        s.node = s.node === id ? null : id
      } else if (!s.expand && !nodeEl.dataset.frame && n.children.some((c) => this.shown(c))) {
        this.goTo(id)
      } else s.node = s.node === id ? null : id
      this.update()
      return
    }
    if (edgeEl) {
      s.node = null
      s.edge = s.edge === edgeEl.dataset.edge ? null : edgeEl.dataset.edge
      this.update()
      return
    }
    if (s.node || s.edge) {
      s.node = s.edge = null
      this.update()
    }
  }

  onPanelClick(e) {
    const t = e.target.closest('[data-act],[data-step]')
    if (!t) return
    e.preventDefault()
    const s = this.s
    if (t.dataset.step) s.step = parseInt(t.dataset.step, 10)
    else if (t.dataset.act === 'close') s.node = s.edge = null
    else if (t.dataset.act === 'prev') s.step--
    else if (t.dataset.act === 'next') s.step++
    else if (t.dataset.act === 'open') this.goTo(t.dataset.id)
    else if (t.dataset.act === 'select') {
      const id = t.dataset.id
      if (!s.expand) {
        const parent = this.m.N.get(id).parent
        if (id !== s.view && parent !== s.view && !(this.view.ids.includes(id) && !this.view.ghosts.has(id))) this.goTo(parent)
      }
      s.node = id
    }
    this.update()
  }

  onKey(e) {
    const s = this.s
    const src = e.composedPath()[0]
    if (e.target !== this && !this.shadowRoot.contains(src)) return
    const step = e.key === 'ArrowRight' || e.key === 'ArrowLeft'
    // Arrows only step within the open flow. On the flow picker (which keeps focus after a pick)
    // the native arrow behaviour would switch flows, so swallow it and step instead.
    if (src === this.$.flows && s.flow && /^Arrow(Up|Down|Left|Right)$/.test(e.key)) {
      e.preventDefault()
      if (!step) return
    } else if (/SELECT|INPUT|TEXTAREA/.test(src.tagName || '')) return
    if (s.flow && step) {
      e.preventDefault()
      s.step += e.key === 'ArrowRight' ? 1 : -1
      this.update()
    } else if (e.key === 'Escape') {
      if (s.node || s.edge) s.node = s.edge = null
      else if (s.flow) s.flow = null
      else if (s.expand) s.expand = false
      else if (s.view) this.goTo(this.m.N.get(s.view).parent)
      else return
      this.update()
    }
  }

  // ---- tooltip
  showTip(e) {
    const el = e.target.closest('[data-id],[data-edge]')
    if (!el || !this.m) return
    let text = ''
    if (el.dataset.id) text = firstSentence(this.m.N.get(el.dataset.id).desc)
    else {
      const l = this.view.links.find((x) => x.key === el.dataset.edge)
      if (l) text = l.edges.length > 1 ? `${l.edges.length} connections. ${firstSentence(l.edges[0].desc)}` : firstSentence(l.edges[0].desc)
    }
    if (!text) return
    const tip = this.$.tip
    tip.textContent = text
    // The top layer (Popover API) escapes the stage's overflow clipping and any host-page stacking context;
    // without it, position: fixed still escapes the stage's scroll box.
    if (tip.showPopover && !tip.matches(':popover-open')) {
      try { tip.showPopover() } catch {}
    }
    tip.classList.add('on')
    this.moveTip(e)
  }
  hideTip() {
    const tip = this.$.tip
    tip.classList.remove('on')
    if (tip.hidePopover && tip.matches(':popover-open')) {
      try { tip.hidePopover() } catch {}
    }
  }
  // Place the tip below-right of the pointer, flipping to the other side when it would leave the viewport.
  moveTip(e) {
    const tip = this.$.tip
    if (!tip.classList.contains('on')) return
    const gap = 8
    const vw = document.documentElement.clientWidth || window.innerWidth
    const vh = document.documentElement.clientHeight || window.innerHeight
    const w = tip.offsetWidth
    const h = tip.offsetHeight
    let x = e.clientX + 12
    let y = e.clientY + 16
    if (x + w > vw - gap) x = e.clientX - 12 - w
    if (y + h > vh - gap) y = e.clientY - 12 - h
    x = Math.max(gap, Math.min(x, vw - gap - w))
    y = Math.max(gap, Math.min(y, vh - gap - h))
    tip.style.left = `${Math.round(x)}px`
    tip.style.top = `${Math.round(y)}px`
  }
}

// Between non-adjacent rows of a single column: loop out to the left so the line misses the rows between.
function sideArc(A, B, off) {
  const x0 = Math.min(A.x, B.x) - 36
  const ay = A.y + A.h / 2 + off
  const by = B.y + B.h / 2 + off
  return { d: `M${r1(A.x)},${r1(ay)} C${r1(x0)},${r1(ay)} ${r1(x0)},${r1(by)} ${r1(B.x)},${r1(by)}`, mx: x0 + 9, my: (ay + by) / 2 }
}

function toBus(N, B, fromBus, off) {
  // N = service box, B = bus box. Horizontal connector between the node's right edge and the bus.
  const y = N.y + N.h / 2 + off
  const nx = N.x + N.w
  const bx = B.x
  const d = fromBus ? `M${r1(bx)},${r1(y)} L${r1(nx)},${r1(y)}` : `M${r1(nx)},${r1(y)} L${r1(bx)},${r1(y)}`
  return { d, mx: (nx + bx) / 2, my: y }
}

function protocolLabel(es) {
  const set = new Set(es.map((e) => e.detail || e.protocol).filter(Boolean))
  return [...set].join(', ')
}

function shape(n, b, container, broker) {
  const { x, y, w, h } = b
  if (n.type === 'database') {
    const e = CAP
    return `<path class="shape" d="M${x},${y + e} a${w / 2},${e} 0 0 1 ${w},0 v${h - 2 * e} a${w / 2},${e} 0 0 1 ${-w},0 z"/><path class="glyph" d="M${x},${y + e} a${w / 2},${e} 0 0 0 ${w},0"/>`
  }
  if (n.type === 'actor') {
    return `<rect class="shape" x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}"/><circle class="glyph" cx="${x + 16}" cy="${y + h / 2 - 4}" r="3.5"/><path class="glyph" d="M${x + 10},${y + h / 2 + 8} a6,6 0 0 1 12,0"/>`
  }
  if (broker) return `<rect class="shape" x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}"/>`
  const stack = container ? `<rect class="stack" x="${x + 4}" y="${y + 4}" width="${w}" height="${h}" rx="8"/>` : ''
  return `${stack}<rect class="shape" x="${x}" y="${y}" width="${w}" height="${h}" rx="8"/>`
}

function text(n, b, lines) {
  const cx = b.x + b.w / 2 + (n.type === 'actor' ? 8 : 0)
  // Center a cylinder's label in its body, below the top cap.
  const cy = b.y + b.h / 2 + (n.type === 'database' ? CAP : 0)
  const top = cy - ((lines.length - 1) * LINE) / 2 + FONT / 3
  return `<text text-anchor="middle">${lines.map((l, i) => `<tspan x="${r1(cx)}" y="${r1(top + i * LINE)}">${esc(l)}</tspan>`).join('')}</text>`
}

if (globalThis.customElements && !customElements.get('calmview-map')) customElements.define('calmview-map', CalmviewMap)
export { CalmviewMap, parseModel, layered, viewsOf, applyView, exportView }
