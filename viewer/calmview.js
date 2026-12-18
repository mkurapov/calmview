// <calmview-map>: a dependency-free web component that renders a FINOS CALM architecture.
//
//   <calmview-map src="system.architecture.json" deep-links></calmview-map>
//   <calmview-map> with the model inline in a child script element of type application/json
//   el.model = modelObject
//
// Attributes: src, deep-links (sync view state to the URL hash), theme="light|dark" (force a theme),
// audience="<view id>" (show one audience view from metadata.views and hide the picker),
// view="<node id>" (open this container in place, and the ones around it, instead of the model's metadata.start),
// max-scale="<number>" (how far past its natural size a diagram may grow to fill a wider viewer; default 1;
// above 1, the toolbar's controls are a little larger in a wide viewer too),
// step-width="<px>" (the narrowest a flow step's text wraps to in the sequence view; default 270),
// pin-steps (in a flow, pin the toolbar, lifeline heads and the phase scrolled into at the top and scroll
// each step up to just under them; on a phone, of the toolbar only its Back / Next row pins; meant for a page that is the map, so off by default),
// open-sources (the host opens source files itself, see calmview-source: list them even when the model names no repository),
// reveal="<label>" (a link with this label in the details of a part, connection or step, which fires calmview-reveal).
//
// For a host that does more than show the map, such as an editor:
//   el.state             the view on screen as the calmview-* part of a deep link; set it to go back to that view
//   el.swap(model)       a new version of the same model, keeping the view where its ids still exist
//   el.select(id, step)  shows a node, interface, relationship or flow (at a sequence number); false when the view has none
//   el.touched           parts to mark as changed, for a branch being worked on, or null: { since: "main", parts: { "<node id>": [{ path, deleted }] } }
//   calmview-state       the view changed: { state, audience, audienceName, selection: { id, step } | null }
//   calmview-source      a source or definition link was clicked: { id, path, href, old }. Cancel it to open the file
//                        yourself. href is empty without a repository; old: the file is from before the changes shown
//   calmview-model       a link to another model file was clicked: { id, path }. Cancelable too
//   calmview-reveal      a reveal link was clicked: { id, step }
// Ids and steps are the ones in the model file, also in an audience view that merges or renumbers them.
// Styling: CSS custom properties --calmview-font, --calmview-fg, --calmview-muted, --calmview-bg, --calmview-surface,
// --calmview-border, --calmview-edge, --calmview-accent, --calmview-sticky-top (with pin-steps:
// where the pinned toolbar and heads stop, below a host page's own sticky header);
// ::part(toolbar|title|audience-select|flow-select|flow-start|flow-exit|step-nav|toggles|canvas|panel|card|context).

const BROKER_RE = /kafka|nats|mqtt|rabbit|amqp|pub\/?sub|sqs|sns|eventbridge|kinesis|event ?hub|service ?bus/i
const INFRA_TYPES = new Set(['database', 'network', 'data-asset'])
const CATEGORY = 'category:' // id prefix of the viewer's category groups
// What something an audience view made or renumbered was in the model file: ids, or a sequence number. A symbol,
// so a published view (JSON) doesn't carry what it hides.
const FROM = Symbol('from')

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

function metaOf(x) {
  const m = x && x.metadata
  if (Array.isArray(m)) return Object.assign({}, ...m.filter((e) => e && typeof e === 'object'))
  return m && typeof m === 'object' ? m : {}
}

// The web address of the model's repository, without a trailing slash; empty when it isn't a URL.
function repoUrl(meta) {
  const repo = String(meta.repository || '').replace(/\/$/, '')
  return /^https?:\/\//.test(repo) ? repo : ''
}

// A flow's transitions in the order they happen.
const orderedSteps = (f) => [...(f.transitions || [])].sort((a, b) => (a['sequence-number'] ?? 0) - (b['sequence-number'] ?? 0))

// What a flow step carries (metadata.messages on a transition): the requests, responses or documents
// sent over it, each { name, format?, description?, doc?, example? }. A bare object counts as a list of one.
function messagesOf(t) {
  const raw = metaOf(t).messages
  return (Array.isArray(raw) ? raw : raw ? [raw] : [])
    .filter((m) => m && typeof m === 'object' && typeof m.name === 'string' && m.name)
    .map((m) => ({ name: m.name, format: typeof m.format === 'string' ? m.format : '', description: typeof m.description === 'string' ? m.description : '', doc: typeof m.doc === 'string' ? m.doc : '', example: m.example }))
}

// A message example as indented JSON (a string stays as written), with keys, strings and literals marked.
function codeBlock(v) {
  const text = typeof v === 'string' ? v : JSON.stringify(v, null, 2)
  if (typeof v === 'string') return esc(text)
  return esc(text).replace(/(&quot;(?:\\&quot;|\\.|[^&\\]|&(?!quot;))*?&quot;)(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g, (m, str, colon, lit, num) =>
    str ? `<span class="${colon ? 'jk' : 'js'}">${str}</span>${colon || ''}` : `<span class="jl">${lit || num}</span>`,
  )
}

// A flow step has details when it says more than its label: a longer account, or what it sends.
const hasDetails = (st) => !!(st.detail || st.messages.length)

// Plain text with `code` spans, as a step's detail is written.
const inlineCode = (t) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>')

function firstSentence(s, max = 160) {
  const t = String(s || '').trim()
  const m = t.match(/^.*?[.!?](\s|$)/)
  const out = m ? m[0].trim() : t
  return out.length > max ? out.slice(0, max - 1) + '…' : out
}

// ---------------------------------------------------------------------------------------------
// Model

function parseModel(doc, opts = {}) {
  const N = new Map()
  ;(doc.nodes || []).forEach((n, i) => {
    const id = n['unique-id']
    if (!id) return
    N.set(id, {
      id,
      from: n[FROM] || [id],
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
      edges.push({ id, relId: id, from: r[FROM] || [id], src: s, dst: d, kind: 'connects', desc: r.description || '', protocol: r.protocol || '', detail })
      if (r.protocol === 'AMQP' || BROKER_RE.test(detail)) brokers.add(d)
    } else if (t.interacts) {
      const a = t.interacts.actor
      for (const n of t.interacts.nodes || []) {
        if (N.has(a) && N.has(n)) {
          edges.push({ id: `${id}::${n}`, relId: id, from: [id], src: a, dst: n, kind: 'interacts', desc: r.description || '', protocol: '', detail: '' })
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
  // Categories: top-level externals that share metadata.category (on/off-ramps, KYC, messaging) gather
  // under one group node, so a system that fans out to many providers draws one box per kind of
  // provider. The group is the viewer's own, not the model's: it opens in place like any container,
  // and flows leave it out. Off for applyView, whose selectors read the model as written.
  if (opts.categories !== false) {
    const byCat = new Map()
    for (const n of [...N.values()].sort((a, b) => a.i - b.i)) {
      // Models written before categories tagged telemetry, analytics and the like role: "supporting";
      // they group as one category until a re-run gives them their own.
      const cat = typeof n.meta.category === 'string' && n.meta.category.trim() ? n.meta.category.trim() : n.meta.role === 'supporting' ? 'Supporting services' : ''
      if (!cat || n.parent || n.type === 'actor') continue
      if ([...N.values()].some((c) => c.parent === n.id)) continue
      if (!byCat.has(cat)) byCat.set(cat, [])
      byCat.get(cat).push(n)
    }
    for (const [cat, members] of byCat) {
      if (members.length < 2) continue
      const id = `${CATEGORY}${cat.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`
      if (N.has(id)) continue
      N.set(id, {
        id, i: members[0].i - 0.5, raw: {}, type: 'system', name: cat,
        desc: `${members.map((m) => m.name).join(', ')}.`, meta: { category: cat, 'category-group': true },
        details: {}, interfaces: [], parent: null, children: [], cands: []
      })
      for (const m of members) m.parent = id
    }
  }
  for (const n of [...N.values()].sort((a, b) => a.i - b.i)) if (n.parent) N.get(n.parent).children.push(n.id)
  const roots = [...N.values()].filter((n) => !n.parent).sort((a, b) => a.i - b.i).map((n) => n.id)
  const anySources = [...N.values()].some((n) => Array.isArray(n.meta.sources) && n.meta.sources.length)

  const flows = (doc.flows || []).map((f) => {
    const steps = orderedSteps(f)
      // A step names a relationship; an interacts relationship becomes one edge per node, so take its first.
      .map((t) => {
        const e = edges.find((x) => x.relId === t['relationship-unique-id'])
        return e && { rel: e.id, desc: t.description || '', reverse: t.direction === 'destination-to-source', seq: t['sequence-number'], at: t[FROM] ?? t['sequence-number'], detail: typeof metaOf(t).detail === 'string' ? metaOf(t).detail.trim() : '', messages: messagesOf(t), change: metaOf(t).change || '', pair: metaOf(t).pair }
      })
      .filter(Boolean)
    // Depth: a step with metadata.depth 2 or more is how the step before it at a lower depth happens.
    // Depth goes up one level at a time from 1; a step's parent is the nearest one before it that is
    // shallower. Numbers are per level, so the top-level ones stay put: 1, 2, 2.1, 2.2, 3.
    const raw = (f.transitions || []).reduce((m, t) => m.set(t['sequence-number'], metaOf(t).depth), new Map())
    const stack = [] // index of the open step at each depth
    const count = [0] // steps numbered so far at each depth, under the current parent
    for (let i = 0; i < steps.length; i++) {
      const st = steps[i]
      // A step that is gone (see Changes) keeps its place but takes no number, and nothing nests under it.
      const lost = st.change === 'removed'
      const want = Number.isInteger(raw.get(st.seq)) && raw.get(st.seq) > 0 ? raw.get(st.seq) : 1
      st.depth = Math.min(want, stack.length + 1)
      st.parent = st.depth > 1 ? stack[st.depth - 2] : -1
      if (!lost) {
        stack.length = st.depth - 1
        count.length = st.depth
        count[st.depth - 1] = (count[st.depth - 1] || 0) + 1
      }
      st.num = lost ? '−' : count.join('.')
      st.kids = 0
      st.fi = i
      if (st.parent >= 0) steps[st.parent].kids++
      if (!lost) stack.push(i)
    }
    // Phases: named stretches of the flow, each from the first step at or after "from" until the next
    // phase. Keyed by step index; a phase left with no step of its own is dropped.
    const phases = []
    for (const p of Array.isArray(metaOf(f).phases) ? metaOf(f).phases : []) {
      if (!p || typeof p.name !== 'string' || !p.name || !Number.isFinite(p.from)) continue
      const at = steps.findIndex((s) => s.seq >= p.from)
      if (at < 0 || (phases.length && at <= phases[phases.length - 1].at)) continue
      phases.push({ at, name: p.name })
    }
    // Squash: containers drawn as one lifeline when the flow opens, for parts whose internals don't matter here.
    const squash = (Array.isArray(metaOf(f).squash) ? metaOf(f).squash : []).filter((id) => N.has(id) && N.get(id).children.length)
    return { id: f['unique-id'], name: f.name || f['unique-id'], desc: f.description || '', steps, phases, squash, deep: steps.some((x) => x.depth > 1) }
  })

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
//     "depth": 1 }                              // drop flow steps deeper than this (metadata.depth)
//
// Flow steps aren't reworded per view: a flow's depth-1 steps are written for every reader, and a view
// that wants only those sets depth.
//
// A view without "keep" is the full model. applyView returns a plain CALM document, so the rest of
// the viewer (and anyone else) needs no knowledge of views.

function viewsOf(doc) {
  const v = metaOf(doc).views
  return Array.isArray(v) ? v.filter((x) => x && x['unique-id']) : []
}

// A view's depth: flow steps deeper than it go, as if never written (metadata.depth, 1 when absent).
function capDepth(doc, max) {
  const depth = (t) => (Number.isInteger(metaOf(t).depth) && metaOf(t).depth > 0 ? metaOf(t).depth : 1)
  return { ...doc, flows: (doc.flows || []).map((f) => ({ ...f, transitions: (f.transitions || []).filter((t) => depth(t) <= max) })) }
}

function applyView(doc, view) {
  if (!view) return doc
  if (Number.isInteger(view.depth) && view.depth > 0) doc = capDepth(doc, view.depth)
  if (!Array.isArray(view.keep)) return view.start ? { ...doc, metadata: { ...metaOf(doc), start: view.start } } : doc
  const m = parseModel(doc, { categories: false })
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
        metadata: { 'view-internal': true, 'hidden-components': s.members.length },
        [FROM]: s.members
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
    // Both ends inside one stand-in is an internal hop; a node calling itself (src === dst) stays.
    if (!a || !b || (a === b && src !== dst)) continue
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
        _descs: [],
        [FROM]: []
      }
      if (a === src) out['relationship-type'].connects.source = { ...t.connects.source }
      if (b === dst) out['relationship-type'].connects.destination = { ...t.connects.destination }
      merged.set(key, out)
      relationships.push(out)
    }
    const out = merged.get(key)
    out[FROM].push(id)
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

  // Flows: follow aliases, drop steps that became internal, merge repeats.
  const flows = []
  for (let f of doc.flows || []) {
    if (hide.has(f['unique-id'])) continue
    const ts = []
    const before = new Map() // old sequence number -> how many steps were kept before it
    for (const tr of orderedSteps(f)) {
      before.set(tr['sequence-number'], ts.length)
      const rel = alias.get(tr['relationship-unique-id'])
      if (!rel) continue
      const last = ts[ts.length - 1]
      if (last && last['relationship-unique-id'] === rel && last.direction === tr.direction) {
        // A merged repeat keeps the first step's text, and adds the messages the repeat sends.
        const more = messagesOf(tr)
        if (more.length) last.metadata = { ...metaOf(last), messages: [...messagesOf(last), ...more] }
        continue
      }
      ts.push({ ...tr, 'relationship-unique-id': rel, 'sequence-number': ts.length + 1, [FROM]: tr['sequence-number'] })
    }
    if (!ts.length) continue
    const fm = metaOf(f)
    // Phases start at the first step kept at or after their old start; one left with no steps goes.
    if (Array.isArray(fm.phases)) {
      const phases = []
      for (const p of fm.phases) {
        if (!p || !before.has(p.from)) continue
        const from = before.get(p.from) + 1
        if (from > ts.length) continue
        if (phases.length && phases[phases.length - 1].from === from) phases.pop()
        phases.push({ ...p, from })
      }
      f = { ...f, metadata: { ...metaOf(f), phases } }
    }
    flows.push(relabel(f['unique-id'], { ...f, transitions: ts }))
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
// Changes: the same system at two points in time. A changes file (scripts/changes.mjs) holds both whole
// models, "then" and "now", and what git says about the time between them. What changed is worked out
// here, by unique-id, so the page and the script can't disagree.
//
// Only facts about the system count: what exists, its type, interfaces and container, who talks to whom
// and how, and the steps of a flow. A reworded name or description is kept apart (`reworded`), and the
// rest of metadata (sources, views, category) isn't compared at all.

const isChanges = (doc) => !!doc && doc.basis === 'changes' && !!doc.then && !!doc.now

const typeOf = (n) => n.meta.kind || n.type
const ifaceText = (i) => [i.port && `port ${i.port}`, i.host, i.url, i.path, i.protocol].filter(Boolean).join(', ') || i['unique-id']
const reworded = (a, b) => [a.name !== b.name && { field: 'name', before: a.name, after: b.name }, a.desc !== b.desc && { field: 'description', before: a.desc, after: b.desc }].filter(Boolean)

function nodeFacts(a, b, A, B) {
  const what = []
  if (typeOf(a) !== typeOf(b)) what.push({ field: 'type', before: typeOf(a), after: typeOf(b) })
  if (a.parent !== b.parent) what.push({ field: 'container', before: a.parent ? A.N.get(a.parent).name : 'the top level', after: b.parent ? B.N.get(b.parent).name : 'the top level' })
  const was = new Map(a.interfaces.map((i) => [i['unique-id'], ifaceText(i)]))
  const is = new Map(b.interfaces.map((i) => [i['unique-id'], ifaceText(i)]))
  for (const [id, t] of is) if (was.get(id) !== t) what.push({ field: 'interface', before: was.get(id) || '', after: t })
  for (const [id, t] of was) if (!is.has(id)) what.push({ field: 'interface', before: t, after: '' })
  return what
}

// Lines two flows' steps up, as { t, n } index pairs: a step on one side only has null for the other.
// Steps match by who talks to whom, in order, never by number, since one new step renumbers the rest;
// among equals, the pair with the same text wins.
function alignSteps(ts, ns) {
  const key = (s) => `${s.from}>${s.to}`
  const score = (a, b) => (key(a) !== key(b) ? 0 : a.desc === b.desc ? 3 : 2)
  const best = Array.from({ length: ts.length + 1 }, () => new Array(ns.length + 1).fill(0))
  for (let i = ts.length - 1; i >= 0; i--)
    for (let j = ns.length - 1; j >= 0; j--) {
      const m = score(ts[i], ns[j])
      best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], m ? m + best[i + 1][j + 1] : 0)
    }
  const rows = []
  let i = 0
  let j = 0
  while (i < ts.length || j < ns.length) {
    const m = i < ts.length && j < ns.length ? score(ts[i], ns[j]) : 0
    if (m && best[i][j] === m + best[i + 1][j + 1]) rows.push({ t: i++, n: j++ })
    else if (i < ts.length && (j >= ns.length || best[i][j] === best[i + 1][j])) rows.push({ t: i++, n: null })
    else rows.push({ t: null, n: j++ })
  }
  return rows
}

// Returns { nodes, edges, flows }, each a Map from id to { status, what, reworded, … } for what differs.
// status is added, removed, changed, or reworded when only the wording did. Edges go by the parsed edge's
// id, so an interacts relationship is compared one target at a time. With `descriptions`, as for a proposal,
// whose descriptions say what a part will do, a new description is a change rather than a rewording.
function compareModels(then, now, { descriptions = false } = {}) {
  const A = parseModel(then, { categories: false })
  const B = parseModel(now, { categories: false })
  const diff = (before, after, facts) => {
    const out = new Map()
    for (const [id, b] of after) {
      const a = before.get(id)
      if (!a) {
        out.set(id, { status: 'added', what: [], reworded: [], after: b })
        continue
      }
      const what = facts(a, b)
      const words = reworded(a, b)
      if (descriptions) what.push(...words.filter((w) => w.field === 'description'))
      if (what.length || words.length) out.set(id, { status: what.length ? 'changed' : 'reworded', what, reworded: words, before: a, after: b })
    }
    for (const [id, a] of before) if (!after.has(id)) out.set(id, { status: 'removed', what: [], reworded: [], before: a })
    return out
  }
  const byId = (list) => new Map(list.map((x) => [x.id, x]))
  const ends = (e, M) => `${M.N.get(e.src).name} → ${M.N.get(e.dst).name}`
  const edges = diff(byId(A.edges), byId(B.edges), (a, b) => {
    const what = []
    if (a.src !== b.src || a.dst !== b.dst) what.push({ field: 'ends', before: ends(a, A), after: ends(b, B) })
    if (protocolLabel([a]) !== protocolLabel([b])) what.push({ field: 'protocol', before: protocolLabel([a]), after: protocolLabel([b]) })
    return what
  })
  const hops = (f, M) => {
    const E = byId(M.edges)
    return f.steps.map((s) => {
      const e = E.get(s.rel)
      return { from: s.reverse ? e.dst : e.src, to: s.reverse ? e.src : e.dst, desc: s.desc }
    })
  }
  const flows = diff(byId(A.flows), byId(B.flows), (a, b) => {
    const rows = alignSteps(hops(a, A), hops(b, B))
    const added = rows.filter((r) => r.t === null).length
    const removed = rows.filter((r) => r.n === null).length
    return added || removed ? [{ field: 'steps', added, removed, rows }] : []
  })
  return { A, B, nodes: diff(A.N, B.N, (a, b) => nodeFacts(a, b, A, B)), edges, flows }
}

// What a changes file says: the comparison, less what no changed file explains. Those differences come from
// the model being corrected, not from the code, so they are only counted. A file with no `evidence` at all
// (two models and no repository) keeps everything.
function readChanges(file) {
  const cmp = compareModels(file.then, file.now, { descriptions: !!file.descriptions })
  cmp.corrections = []
  if (file.evidence) {
    for (const k of ['nodes', 'edges', 'flows'])
      for (const [id, c] of [...cmp[k]]) {
        const key = k === 'edges' ? (c.after || c.before).relId : id
        if (c.status === 'reworded' || (file.evidence[key] || []).length) continue
        cmp.corrections.push(key)
        cmp[k].delete(id)
        if (c.reworded.length) cmp[k].set(id, { ...c, status: 'reworded', what: [] })
      }
    cmp.corrections = [...new Set(cmp.corrections)]
  }
  return cmp
}

// Both models as one CALM document, so each side can be drawn on the same layout and nothing moves between
// them: now, plus what was removed back in its old container. A part
// that changed container is drawn where it is now, on both sides. `nodes` and `edges` say which side each belongs to ('then' or
// 'now'; both when absent) and its status. `side` picks whose flows it has: 'then', 'now', or 'both' for
// now's with the removed flows and steps put back.
const THEN = '~then'
function mergeModels(file, cmp, side, union) {
  const { A, B } = cmp
  const nodes = new Map()
  const edges = new Map()
  const raws = [...(file.now.nodes || [])]
  const parent = new Map([...B.N.values()].map((n) => [n.id, n.parent]))
  const gone = [...cmp.nodes].filter(([, c]) => c.status === 'removed').map(([id]) => id)
  const here = (id) => B.N.has(id) || gone.includes(id)
  const oldParent = (id) => {
    for (let p = A.N.get(id).parent; p; p = A.N.get(p).parent) if (here(p)) return p
    return null
  }
  for (const [id, c] of cmp.nodes) {
    if (c.status === 'reworded') continue
    nodes.set(id, { ...c, side: { added: 'now', removed: 'then' }[c.status] })
    if (c.status !== 'removed') continue
    raws.push(A.N.get(id).raw)
    parent.set(id, oldParent(id))
  }
  const rels = (file.now.relationships || []).filter((r) => !(r['relationship-type'] || {})['composed-of'])
  for (const [id, c] of cmp.edges) if (c.status !== 'removed' && c.status !== 'reworded') edges.set(id, { ...c, side: c.status === 'added' ? 'now' : undefined })
  // A connection that was removed, or went somewhere else, is also drawn as it was (<id>~then).
  const was = new Map() // then's edge id -> the relationship standing for it
  for (const e of A.edges) {
    const c = cmp.edges.get(e.id)
    const rerouted = c && c.what.some((w) => w.field === 'ends')
    was.set(e.id, e.relId)
    if (!rerouted && !(c && c.status === 'removed')) continue
    const rid = e.id.replace(/::/g, '--') + THEN
    const t = e.kind === 'connects' ? { connects: { source: { node: e.src }, destination: { node: e.dst } } } : { interacts: { actor: e.src, nodes: [e.dst] } }
    rels.push({ ...A.rels.get(e.relId), 'unique-id': rid, 'relationship-type': t })
    was.set(e.id, rid)
    edges.set(e.kind === 'connects' ? rid : `${rid}::${e.dst}`, { ...c, status: 'removed', side: 'then' })
    if (rerouted) edges.set(e.id, { ...edges.get(e.id), side: 'now' })
  }
  const groups = new Map()
  for (const n of raws) {
    const p = parent.get(n['unique-id'])
    if (p) groups.set(p, [...(groups.get(p) || []), n['unique-id']])
  }
  for (const [container, ids] of groups) rels.push({ 'unique-id': `${container}--parts`, 'relationship-type': { 'composed-of': { container, nodes: ids } } })

  // Flows. Each step keeps `pair`, its row in the two sides lined up, so a reader who switches sides stays
  // at the same point of the flow.
  const build = (f, rows) => {
    const seq = new Map() // the flow's own numbers -> the numbers here, for its phases
    const transitions = rows.map((r, i) => {
      if (r.own) seq.set(r.t['sequence-number'], i + 1)
      return { ...r.t, 'relationship-unique-id': r.rel, 'sequence-number': i + 1, metadata: { ...metaOf(r.t), pair: r.pair, ...(r.change ? { change: r.change } : {}) } }
    })
    const m = metaOf(f)
    const phases = Array.isArray(m.phases) ? m.phases.map((p) => ({ ...p, from: seq.get(p.from) ?? p.from })) : undefined
    return { ...f, transitions, metadata: { ...m, ...(phases ? { phases } : {}) } }
  }
  // parseModel drops a step whose relationship is missing; the rows count only the ones it keeps.
  const steps = (f, M) => orderedSteps(f).filter((t) => M.edges.some((e) => e.relId === t['relationship-unique-id']))
  const oldRel = (t) => was.get(A.edges.find((e) => e.relId === t['relationship-unique-id']).id)
  const thenFlow = (f, rows) => {
    const ts = steps(f, A)
    const pairs = rows ? rows.flatMap((r, pair) => (r.t === null ? [] : [pair])) : ts.map((_, i) => i)
    return build(f, ts.map((t, i) => ({ t, own: true, rel: oldRel(t), pair: pairs[i], change: rows && rows[pairs[i]].n === null ? 'gone' : '' })))
  }
  const flows = []
  const find = (list, id) => (list || []).find((f) => f['unique-id'] === id)
  if (side === 'then') {
    for (const f of file.then.flows || []) {
      const c = cmp.flows.get(f['unique-id'])
      const w = c && c.what.find((x) => x.field === 'steps')
      if (find(file.now.flows, f['unique-id']) || (c && c.status === 'removed')) flows.push(thenFlow(f, w && w.rows))
    }
  } else {
    for (const f of file.now.flows || []) {
      const c = cmp.flows.get(f['unique-id'])
      const w = c && c.what.find((x) => x.field === 'steps')
      const ns = steps(f, B)
      const ts = w ? steps(find(file.then.flows, f['unique-id']), A) : []
      const rows = w ? w.rows : ns.map((_, i) => ({ t: i, n: i }))
      flows.push(
        build(f, rows.flatMap((r, pair) =>
          r.n !== null ? [{ t: ns[r.n], own: true, rel: ns[r.n]['relationship-unique-id'], pair, change: r.t === null ? 'added' : '' }]
          : side === 'both' ? [{ t: ts[r.t], rel: oldRel(ts[r.t]), pair, change: 'removed' }]
          : []))
      )
    }
    if (side === 'both') for (const [id, c] of cmp.flows) if (c.status === 'removed') flows.push(thenFlow(find(file.then.flows, id)))
  }
  const meta = { ...metaOf(file.now) }
  delete meta.views
  const doc = { ...file.now, metadata: meta, nodes: raws, relationships: rels, flows }
  if (!union) return { doc, nodes, edges }
  const pad = padToUnion(doc, union)
  return { doc: pad.doc, nodes, edges, others: pad.others }
}

// ---------------------------------------------------------------------------------------------
// Proposals: several options for one change, each a patch against the same base. A proposals file holds the
// base and every option; each option is shown as a changes file, the base then and the option now, with
// every option drawn on one shared layout so a part stays where it is when the reader switches options.
//
//   { "basis": "proposals", "base": <CALM model>, "options": [ <patch or whole model>, … ] }
//
// An option's metadata.proposal says what it is: { option: { id, name }, status, summary, tradeoffs, axes, … }.

const isProposals = (doc) => !!doc && doc.basis === 'proposals' && !!doc.base && Array.isArray(doc.options) && doc.options.length > 0

// A patch against the base, keyed by unique-id rather than by array index, so it survives reordering in the
// base and can be reapplied after the base changes:
//
//   { "name": "…",                                   // optional, replaces the base's name
//     "metadata": { "basis": "proposal", "proposal": { … }, "open-questions": [ … ] },
//     "nodes":         { "add": [ <node> ], "change": { "<id>": <merge patch> }, "remove": [ "<id>" ] },
//     "relationships": { … same … },
//     "flows":         { … same … },
//     "containers":    { "<container id>": [ "<node id to add to its composed-of>" ] } }
//
// A change is an RFC 7386 merge patch on that one element (null deletes a field). A removed node also leaves
// every composed-of list. The patch's open questions are added to the base's; the rest of the base metadata
// is kept.
const isPatch = (doc) => !!doc && typeof doc === 'object' && ['nodes', 'relationships', 'flows'].some((k) => doc[k] && !Array.isArray(doc[k]))

function mergePatch(target, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch
  const out = target && typeof target === 'object' && !Array.isArray(target) ? { ...target } : {}
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k]
    else out[k] = mergePatch(out[k], v)
  }
  return out
}

// Returns { doc, problems }: problems name ids the patch expects that the base lacks (or has already), which
// is what a base that moved on since the option was drafted looks like.
function applyPatch(base, patch) {
  const problems = []
  const section = (list = [], p = {}, what) => {
    const ids = new Set(list.map((x) => x['unique-id']))
    const remove = new Set(p.remove || [])
    for (const id of remove) if (!ids.has(id)) problems.push(`${what} ${id}: to remove, but not in the base`)
    for (const id of Object.keys(p.change || {})) if (!ids.has(id)) problems.push(`${what} ${id}: to change, but not in the base`)
    for (const x of p.add || []) if (ids.has(x['unique-id'])) problems.push(`${what} ${x['unique-id']}: to add, but already in the base`)
    const kept = list.filter((x) => !remove.has(x['unique-id'])).map((x) => (p.change && p.change[x['unique-id']] ? mergePatch(x, p.change[x['unique-id']]) : x))
    return [...kept, ...(p.add || [])]
  }
  const nodes = section(base.nodes, patch.nodes, 'node')
  const gone = new Set((patch.nodes && patch.nodes.remove) || [])
  const into = patch.containers || {}
  const placed = new Set()
  const relationships = section(base.relationships, patch.relationships, 'relationship').map((r) => {
    const c = (r['relationship-type'] || {})['composed-of']
    if (!c) return r
    const extra = into[c.container] || []
    if (!extra.length && !(c.nodes || []).some((m) => gone.has(m))) return r
    if (extra.length) placed.add(c.container)
    const members = [...(c.nodes || []).filter((m) => !gone.has(m)), ...extra.filter((m) => !(c.nodes || []).includes(m))]
    return { ...r, 'relationship-type': { 'composed-of': { ...c, nodes: members } } }
  })
  for (const id of Object.keys(into)) if (!placed.has(id)) problems.push(`container ${id}: no composed-of relationship in the base`)
  const flows = section(base.flows, patch.flows, 'flow')
  const bm = metaOf(base)
  const pm = patch.metadata || {}
  const metadata = { ...bm, ...pm, 'open-questions': [...(bm['open-questions'] || []), ...(pm['open-questions'] || [])] }
  return { doc: { ...base, ...(patch.name ? { name: patch.name } : {}), metadata, nodes, relationships, flows }, problems }
}

const composedOf = (r) => (r['relationship-type'] || {})['composed-of']
// A connection by where it goes, so the same one in two options counts once. A connection drawn as it was
// before (<id>~then) is the same as that one in an option that leaves it alone.
const relKey = (r) => `${String(r['unique-id']).replace(/~then$/, '')}|${JSON.stringify(r['relationship-type'] || {})}`

// Every option of a proposal, each as a changes file against the base, and the union of the parts and
// connections of all of them in one order. Returns { options, union, problems }: each option is
// { id, name, status, summary, tradeoffs, axes, questions, file, cmp }.
function proposalOptions(doc) {
  const problems = []
  const base = doc.base
  const baseQs = new Set(metaOf(base)['open-questions'] || [])
  const seen = new Set()
  const options = doc.options.map((o, k) => {
    const p = metaOf(o).proposal || {}
    const opt = p.option || {}
    let id = opt.id || `option-${k + 1}`
    while (seen.has(id)) id += '-'
    seen.add(id)
    const applied = isPatch(o) ? applyPatch(base, o) : { doc: o, problems: [] }
    for (const x of applied.problems) problems.push(`${opt.name || id}: ${x}`)
    const file = { basis: 'changes', descriptions: true, notes: [], then: base, now: applied.doc }
    return {
      id,
      name: opt.name || id,
      status: p.status || '',
      summary: p.summary || '',
      tradeoffs: Array.isArray(p.tradeoffs) ? p.tradeoffs.filter((t) => typeof t === 'string') : [],
      axes: p.axes && typeof p.axes === 'object' ? p.axes : {},
      questions: (metaOf(applied.doc)['open-questions'] || []).filter((q) => !baseQs.has(q)),
      file,
      cmp: readChanges(file),
    }
  })
  // The union: the base first, then whatever each option adds, as each option draws it with what it removes
  // put back. Each part keeps the container it has where it first appears.
  const nodes = new Map()
  const rels = new Map()
  const relIds = new Set()
  const take = (d, k) => {
    const parent = new Map()
    for (const r of d.relationships || []) {
      const c = composedOf(r)
      if (c) for (const m of c.nodes || []) if (m !== c.container && !parent.has(m)) parent.set(m, c.container)
    }
    for (const n of d.nodes || []) {
      const id = n['unique-id']
      if (!nodes.has(id)) nodes.set(id, { raw: n, parent: parent.get(id) || null, i: nodes.size })
    }
    for (const r of d.relationships || []) {
      if (composedOf(r)) continue
      const key = relKey(r)
      if (rels.has(key)) continue
      // A connection another option already uses under this id, going somewhere else: kept under its own id.
      const raw = relIds.has(r['unique-id']) ? { ...r, 'unique-id': `${r['unique-id']}~${k}` } : r
      relIds.add(raw['unique-id'])
      rels.set(key, { raw, i: rels.size })
    }
  }
  take(base, 'base')
  options.forEach((o, k) => take(mergeModels(o.file, o.cmp, 'both').doc, k))
  return { options, union: { nodes, rels }, problems }
}

// One option's merged document with the parts and connections only other options have added in, all in the
// union's order, so every option lays out the same. Returns { doc, others }: others holds the node and
// relationship ids that are there only to keep the places, and are never drawn.
// Each flow as the base and the options have it, so a flow keeps its lanes when the option changes: `steps`, every
// version's steps in one list (the base's first, then each option's in tab order), which sets the lanes' order;
// `keys`, each option's steps as relationship, direction and text, to tell which steps every option shares;
// `differs`, whether two options have it differently (a flow no option changes has nothing to compare).
const stepKey = (rel, reverse, desc) => `${String(rel).replace(/~then$/, '')}|${reverse ? 1 : 0}|${desc || ''}`
function optionFlows(base, options) {
  const flows = new Map()
  const add = (doc, id) => {
    for (const f of (doc && doc.flows) || []) {
      const fid = f['unique-id']
      if (!flows.has(fid)) flows.set(fid, { steps: [], keys: new Map() })
      const F = flows.get(fid)
      const ts = orderedSteps(f)
      for (const t of ts) F.steps.push({ rel: t['relationship-unique-id'], reverse: t.direction === 'destination-to-source' })
      if (id) F.keys.set(id, new Set(ts.map((t) => stepKey(t['relationship-unique-id'], t.direction === 'destination-to-source', t.description))))
    }
  }
  add(base, null)
  for (const o of options) add(o.file.now, o.id)
  const same = (a, b) => a.size === b.size && [...a].every((k) => b.has(k))
  for (const F of flows.values()) {
    const ks = [...F.keys.values()]
    F.differs = ks.length > 1 && ks.some((k) => !same(k, ks[0]))
  }
  return flows
}
function padToUnion(doc, union) {
  const others = { nodes: new Set(), rels: new Set() }
  const parent = new Map()
  for (const r of doc.relationships) {
    const c = composedOf(r)
    if (c) for (const m of c.nodes || []) parent.set(m, c.container)
  }
  const nodes = [...doc.nodes]
  const have = new Set(nodes.map((n) => n['unique-id']))
  for (const [id, u] of union.nodes) {
    if (have.has(id)) continue
    nodes.push(u.raw)
    others.nodes.add(id)
    if (u.parent) parent.set(id, u.parent)
  }
  const rels = doc.relationships.filter((r) => !composedOf(r))
  const haveRel = new Set(rels.map(relKey))
  for (const [key, u] of union.rels) {
    if (haveRel.has(key)) continue
    rels.push(u.raw)
    others.rels.add(u.raw['unique-id'])
  }
  const at = (m, key) => (m.has(key) ? m.get(key).i : Infinity)
  nodes.sort((a, b) => at(union.nodes, a['unique-id']) - at(union.nodes, b['unique-id']))
  rels.sort((a, b) => at(union.rels, relKey(a)) - at(union.rels, relKey(b)))
  const groups = new Map()
  for (const n of nodes) {
    const p = parent.get(n['unique-id'])
    if (p) groups.set(p, [...(groups.get(p) || []), n['unique-id']])
  }
  for (const [container, ids] of groups) rels.push({ 'unique-id': `${container}--parts`, 'relationship-type': { 'composed-of': { container, nodes: ids } } })
  return { doc: { ...doc, nodes, relationships: rels }, others }
}

// The changes as a short list of stops, each { text, ids, flows, edges, commits }: the written headlines when the
// file has them, else one per part that changed, with the connections that changed along with it.
function stopsOf(file, cmp) {
  const relEdges = new Map()
  for (const [id, c] of cmp.edges) {
    const r = (c.after || c.before).relId
    relEdges.set(r, [...(relEdges.get(r) || []), id])
  }
  if (Array.isArray(file.headlines) && file.headlines.length)
    return file.headlines.map((h) => ({
      text: h.text,
      commits: h.commits || [],
      ids: (h.ids || []).filter((id) => cmp.A.N.has(id) || cmp.B.N.has(id)),
      edges: (h.ids || []).flatMap((id) => relEdges.get(id) || []),
      flows: (h.ids || []).filter((id) => [...cmp.A.flows, ...cmp.B.flows].some((f) => f.id === id))
    }))
  const name = (id) => (cmp.B.N.get(id) || cmp.A.N.get(id)).name
  const real = (m) => [...m].filter(([, c]) => c.status !== 'reworded')
  const used = new Set()
  const stops = []
  const rank = { added: 0, removed: 1, changed: 2 }
  for (const [id, c] of real(cmp.nodes).sort((a, b) => rank[a[1].status] - rank[b[1].status])) {
    const mine = real(cmp.edges).filter(([e, x]) => !used.has(e) && [x.before, x.after].some((v) => v && (v.src === id || v.dst === id)))
    for (const [e] of mine) used.add(e)
    const how = c.status !== 'changed' ? `${name(id)} was ${c.status}` : c.what.map((w) => factText(name(id), w).replace(/\.$/, '')).join('; ')
    const links = mine.length ? `, with ${mine.length} connection${mine.length > 1 ? 's' : ''}` : ''
    stops.push({ text: `${how}${c.status === 'changed' ? '' : links}.`, ids: [id], edges: mine.map(([e]) => e), flows: [], commits: [] })
  }
  for (const [e, c] of real(cmp.edges)) {
    if (used.has(e)) continue
    const x = c.after || c.before
    const edgeFact = (w) => (w.field === 'description' ? newWords(w) || 'carries something else' : `${w.before || 'none'} became ${w.after || 'none'}`)
    stops.push({ text: c.status === 'changed' ? `${name(x.src)} → ${name(x.dst)}: ${c.what.map(edgeFact).join('; ').replace(/\.$/, '')}.` : `${name(x.src)} ${c.status === 'added' ? 'now calls' : 'no longer calls'} ${name(x.dst)}.`, ids: [], edges: [e], flows: [], commits: [] })
  }
  for (const [id, c] of real(cmp.flows)) stops.push({ text: `The flow “${(c.after || c.before).name}” ${c.status === 'changed' ? `changed: ${stepCount(c)}` : `was ${c.status}`}.`, ids: [], edges: [], flows: [id], commits: [] })
  return stops
}

// A new description says what changed when it only adds to the old one, which is how a proposal reads.
const newWords = (w) => {
  const rest = w.before && w.after.startsWith(w.before) ? w.after.slice(w.before.length).trim() : ''
  return rest ? rest : ''
}
const factText = (name, w) =>
  w.field === 'description' ? (newWords(w) ? `${name}: ${newWords(w)}` : `${name} works differently.`)
  : w.field === 'container' ? `${name} moved from ${w.before} to ${w.after}`
  : !w.before ? `${name} gained an ${w.field} (${w.after})`
  : !w.after ? `${name} lost an ${w.field} (${w.before})`
  : `${name}: ${w.before} became ${w.after}`
const stepCount = (c) => {
  const w = c.what.find((x) => x.field === 'steps')
  return w ? [w.added && `+${w.added}`, w.removed && `−${w.removed}`].filter(Boolean).join(' ') + (w.added + w.removed === 1 ? ' step' : ' steps') : ''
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
  const order = ['left', undefined, 'right']
  const groupOf = (id) => order.indexOf(side.get(id))
  const rank = new Map()
  let base = 0
  for (const [gi, which] of order.entries()) {
    const group = ids.filter((id) => side.get(id) === which)
    if (!group.length) continue
    const inGroup = new Set(group)
    const gSucc = new Map(group.map((id) => [id, [...succ.get(id)].filter((v) => inGroup.has(v))]))
    const r = rankGraph(group, gSucc, byIdx)
    // A node with no links inside its group (say, one whose other links run through a hidden broker)
    // would get rank 0 by default: put it at the edge of the group nearest the groups it does link to.
    const lone = group.filter((id) => ![...und.get(id)].some((v) => inGroup.has(v)))
    let top = 0
    for (const id of group) if (!lone.includes(id)) top = Math.max(top, r.get(id))
    for (const id of lone) {
      const out = [...und.get(id)].map(groupOf)
      const before = out.some((g) => g < gi)
      const after = out.some((g) => g > gi)
      r.set(id, after && !before ? top : 0)
    }
    for (const id of group) rank.set(id, r.get(id) + base)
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
    box.set(id, dir === 'LR' ? { x: main, y: cr, w, h } : { x: cr, y: main, w, h })
  }
  const res = normalise(box)
  const routes = new Map()
  for (const [key, chain] of chains) routes.set(key, chain.map((v) => ({ x: box.get(v).x + 3, y: box.get(v).y + 3 })))
  for (const id of all) if (!real.has(id)) box.delete(id)
  return { ...res, routes, dir }
}

// A smooth path from box A through placeholder points to box B.
function routedPath(A, B, pts, dir) {
  const horiz = dir === 'LR'
  const first = pts[0]
  const last = pts[pts.length - 1]
  const S = horiz
    ? { x: first.x > A.x + A.w / 2 ? A.x + A.w : A.x, y: A.y + A.h / 2 }
    : { x: A.x + A.w / 2, y: first.y > A.y + A.h / 2 ? A.y + A.h : A.y }
  const E = horiz
    ? { x: last.x > B.x + B.w / 2 ? B.x + B.w : B.x, y: B.y + B.h / 2 }
    : { x: B.x + B.w / 2, y: last.y > B.y + B.h / 2 ? B.y + B.h : B.y }
  const P = [S, ...pts, E]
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

// ---- keeping arrows out from behind boxes
// Where the cubic from a to b, with handles c and d, is at k.
const cubicAt = (a, c, d, b, k) => {
  const q = 1 - k
  return [0, 1].map((j) => q * q * q * a[j] + 3 * q * q * k * c[j] + 3 * q * k * k * d[j] + k * k * k * b[j])
}
// The handles of a curve that is level at both ends, `ease` being how far they reach; at an end on a box's
// side (`side`) it runs straight into that side instead.
function handles(a, b, ease) {
  const k = a.side || b.side ? 0.6 : ease
  const at = (p, q) => (p.side ? [p[0], p[1] + (q[1] - p[1]) * k] : [p[0] + (q[0] - p[0]) * k, p[1]])
  return [at(a, b), at(b, a)]
}
// An end moved back from its box by the length an arrowhead takes, `s` being the way off the box along u.
const backOff = (p, s) => (p.side ? Object.assign([p[0], p[1] + p.side * MK_TRIM], { side: p.side }) : [p[0] + s * MK_TRIM, p[1]])
// Whether a path of M, L and C segments passes behind any of the boxes.
function crosses(d, boxes) {
  let at = null
  for (const seg of d.match(/[MLC][^MLC]*/g)) {
    const p = seg.slice(1).trim().split(/\s+/).map((x) => x.split(',').map(Number))
    const to = p[p.length - 1]
    if (at) {
      const [c, e] = seg[0] === 'C' ? p : [at, to]
      const all = [at, c, e, to]
      const lo = [0, 1].map((j) => Math.min(...all.map((x) => x[j])))
      const hi = [0, 1].map((j) => Math.max(...all.map((x) => x[j])))
      const near = boxes.filter((b) => b.x < hi[0] && b.x + b.w > lo[0] && b.y < hi[1] && b.y + b.h > lo[1])
      const n = near.length ? Math.ceil((hi[0] - lo[0] + hi[1] - lo[1]) / 4) : 0
      for (let i = 0; i <= n; i++) {
        const [x, y] = cubicAt(at, c, e, to, n ? i / n : 0)
        if (near.some((b) => x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h)) return true
      }
    }
    at = to
  }
  return false
}
// The line that takes an arrow from a to b through the gaps between `boxes`: its ends and the points where it
// turns. Null when there is no way that keeps moving forward. In (u, v), with u running from a to b: the arrow
// is level at every turn, so the curves between them join smoothly. Turns sit at the corners of the boxes in the
// way, at a few distances; the cheapest line wins, counting length, turns, steepness and lanes other arrows
// took (`used`). `A` and `B`, when given, are the boxes at the ends, which the arrow may then leave or enter
// by the side, for a box stacked too close behind another to reach head on. `within` keeps it between two edges.
const LANES = [10, 18, 26, 6]
const CLEAR = 4 // how near an arrow may pass to a box
function thread(a, b, boxes, used, ease, A, B, within) {
  const sides = (x) => (x ? [-1, 1].map((side) => Object.assign([(x.u0 + x.u1) / 2, side < 0 ? x.v0 : x.v1], { side })) : [])
  const starts = [a, ...sides(A)]
  const ends = [b, ...sides(B)]
  const u0 = Math.min(...starts.map((p) => p[0]))
  const u1 = Math.max(...ends.map((p) => p[0]))
  if (u1 - u0 < 8) return null
  const obs = boxes.filter((o) => o.u1 + CLEAR > u0 && o.u0 - CLEAR < u1)
  const inside = (u, v) => (x) => u > x.u0 - CLEAR + 0.1 && u < x.u1 + CLEAR - 0.1 && v > x.v0 - CLEAR && v < x.v1 + CLEAR
  const blocker = (p, q) => {
    const [v0, v1] = p[1] < q[1] ? [p[1], q[1]] : [q[1], p[1]]
    const near = obs.filter((o) => o.u0 - CLEAR < q[0] && o.u1 + CLEAR > p[0] && o.v0 - CLEAR < v1 + 0.01 && o.v1 + CLEAR > v0 - 0.01)
    if (!near.length) return null
    if (v1 - v0 < 0.1) return near[0]
    const [c, d] = handles(p, q, ease)
    const n = Math.max(8, Math.ceil((q[0] - p[0] + v1 - v0) / 8))
    for (let i = 1; i < n; i++) {
      const o = near.find(inside(...cubicAt(p, c, d, q, i / n)))
      if (o) return o
    }
    return null
  }
  const first = b[0] - a[0] < 8 ? null : blocker(a, b)
  if (!first && b[0] - a[0] >= 8) return [a, b]
  const inWay = new Set(first ? [first] : [])
  const busy = (v, p, q) => used.some((x) => Math.abs(x.v - v) < 5 && x.u0 < q && x.u1 > p)
  // The last bit to a box's side: a quarter turn, with room for an arrowhead.
  const turn = (side, p, du) => {
    const dv = (p[1] - side[1]) * side.side
    return !p.side && dv >= 12 && dv <= 60 && du <= 60
  }
  for (let tries = 0; tries < 6; tries++) {
    const pts = []
    const add = (u, v) => {
      if (u > u0 + 4 && u < u1 - 4 && (!within || (v > within.v0 + CLEAR && v < within.v1 - CLEAR)) && !obs.some(inside(u, v))) pts.push([u, v])
    }
    for (const o of inWay) {
      // Past a long box's corner too, where there's room for a gentler turn.
      for (const u of [o.u0 - CLEAR, o.u1 + CLEAR, ...(o.u1 - o.u0 > 100 ? [o.u0 + 24, o.u1 - 24] : [])]) {
        for (const v of [a[1], b[1], ...LANES.flatMap((l) => [o.v0 - l, o.v1 + l])]) add(u, v)
      }
    }
    for (const [list, s] of [[starts, 1], [ends, -1]]) for (const p of list) if (p.side) for (const l of [14, 20, 28, 40]) add(p[0] + s * 14, p[1] + p.side * l)
    pts.push(...starts, ...ends)
    pts.sort((x, y) => x[0] - y[0] || x[1] - y[1])
    const cost = pts.map((p) => (starts.includes(p) ? (p.side ? 60 : 0) : Infinity))
    const from = []
    const met = new Set()
    let best = Infinity
    let last = -1
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]
      if (cost[i] === Infinity || ends.includes(p)) continue
      for (let j = i + 1; j < pts.length; j++) {
        const q = pts[j]
        const du = q[0] - p[0]
        const dv = Math.abs(q[1] - p[1])
        if (du < (dv > 1 ? 12 : 4) || starts.includes(q)) continue
        if ((p.side && !turn(p, q, du)) || (q.side && !turn(q, p, du))) continue
        const c = cost[i] + Math.hypot(du, dv) + 24 + (q.side ? 60 : 0) + Math.max(0, dv - 1.5 * du) + (dv < 1 && busy(p[1], p[0], q[0]) ? 80 : 0)
        if (c >= cost[j] || c >= best) continue
        const o = blocker(p, q)
        if (o) {
          met.add(o)
          continue
        }
        ;[cost[j], from[j]] = [c, i]
        if (ends.includes(q)) [best, last] = [c, j]
      }
    }
    if (last >= 0) {
      const line = []
      for (let i = last; i !== undefined; i = from[i]) line.unshift(pts[i])
      for (let i = 1; i < line.length; i++) if (Math.abs(line[i][1] - line[i - 1][1]) < 1) used.push({ v: line[i][1], u0: line[i - 1][0], u1: line[i][0] })
      return line
    }
    const n = inWay.size
    for (const o of met) if (inWay.size < 12) inWay.add(o)
    if (inWay.size === n) return null
  }
  return null
}
// The (u, v) frame for arrows running along one axis: u across it (`horiz`) or down it, in direction s.
function axes(horiz, s) {
  const pt = (u, v) => (horiz ? { x: s * u, y: v } : { x: v, y: s * u })
  const P = ([u, v]) => `${r1(pt(u, v).x)},${r1(pt(u, v).y)}`
  const uv = (b) => {
    const [a0, a1] = horiz ? [s * b.x, s * (b.x + b.w)] : [s * b.y, s * (b.y + b.h)]
    const [v0, v1] = horiz ? [b.y, b.y + b.h] : [b.x, b.x + b.w]
    return { u0: Math.min(a0, a1), u1: Math.max(a0, a1), v0, v1, v: (v0 + v1) / 2 }
  }
  return { pt, P, uv }
}
// An arrow from box A to box B that goes round `boxes`: along the given axis if that works, else the other.
// `port` gives a box's edges as arrows on that axis meet them. Null when there is no way through.
function wayRound(port, boxes, horiz, used) {
  for (const [h, aside] of [[horiz, false], [!horiz, false], [horiz, true], [!horiz, true]]) {
    const [A, B] = port(h)
    const s = h ? (B.x + B.w / 2 > A.x + A.w / 2 ? 1 : -1) : B.y + B.h / 2 > A.y + A.h / 2 ? 1 : -1
    const { pt, P, uv } = axes(h, s)
    const [p, q] = [uv(A), uv(B)]
    const [a, b] = [[p.u1, p.v], [q.u0, q.v]]
    const lanes = (used[`${h}${s}`] = used[`${h}${s}`] || [])
    const whole = (i) => uv({ ...port(false)[i], w: port(true)[i].w })
    const line = thread(a, b, boxes.map(uv), lanes, 0.5, ...(aside ? [whole(0), whole(1)] : []))
    if (!line) continue
    let d = `M${P(line[0])}`
    for (let i = 1; i < line.length; i++) d += ` C${handles(line[i - 1], line[i], 0.5).map(P).join(' ')} ${P(line[i])}`
    // The label goes on the longest stretch.
    const i = line.slice(1).reduce((m, x, j) => (x[0] - line[j][0] > line[m + 1][0] - line[m][0] ? j : m), 0)
    const mid = pt((line[i][0] + line[i + 1][0]) / 2, (line[i][1] + line[i + 1][1]) / 2)
    return { d, mx: mid.x, my: mid.y }
  }
  return null
}

// The arrows between the parts of an open container's frame and the boxes on one side of it. At rest each
// outside box has one arrow, to or from its own exit on the frame's border; `paths` holds every link's own
// path, which sweeps from its part into that exit and then follows the arrow out.
// Worked out in (u, v): u runs outwards from the frame and v along its border, so all four sides are one case.
const EXIT_GAP = 16 // between two exits on the border
const FAN_PAD = 48 // extra room inside the frame, and
const FAN_GAP = 40 // outside it, for the sweeps on either side of the border
const EASE = 0.4
// `obstacles` gives the boxes in a part's way to the border, `beyond` those in the way from there to an outside box.
function fan({ f, side, links }, port, obstacles, beyond, used) {
  const horiz = side === 'L' || side === 'R'
  const s = side === 'R' || side === 'B' ? 1 : -1
  const { pt, P, uv } = axes(horiz, s)
  const lanes = (used[`${horiz}${s}`] = used[`${horiz}${s}`] || [])
  const frame = uv(f)
  const outer = new Map()
  for (const x of links) {
    if (!outer.has(x.outer)) outer.set(x.outer, { id: x.outer, b: uv(port(x.outer, horiz)), links: [], in: false, out: false })
    const o = outer.get(x.outer)
    o.links.push(x)
    o[x.out ? 'out' : 'in'] = true
  }
  // Exits sit close together around the middle of the border, in the outside boxes' order, so nothing crosses
  // outside the frame and neither side has far to climb.
  const list = [...outer.values()].sort((a, b) => a.b.v - b.b.v)
  const top = frame.v0 + (horiz ? NEST_TITLE : 24)
  const bottom = frame.v1 - 24
  const gap = Math.min(EXIT_GAP, Math.max(0, bottom - top) / Math.max(1, list.length - 1))
  list.forEach((o, i) => (o.exit = [frame.u1, (top + bottom - gap * (list.length - 1)) / 2 + i * gap]))

  const curve = (a, b) => ` C${handles(a, b, EASE).map(P).join(' ')} ${P(b)}`
  const on = (line) => line.slice(1).map((p, i) => curve(line[i], p)).join('')
  const along = (line) => `M${P(line[0])}${on(line)}`
  const whole = (id) => uv({ ...port(id, false), w: port(id, true).w })
  // From a part to an exit: one curve when nothing is in between, otherwise through the gaps between the parts
  // ahead, leaving by the part's side if that's the only way. Never outside the frame.
  const sweep = (id, head, to) => {
    const b = uv(port(id, horiz))
    const start = [b.u1, b.v]
    const inWay = obstacles(id).map(uv)
    const line = thread(start, to, inWay, lanes, EASE, undefined, undefined, frame) || thread(start, to, inWay, lanes, EASE, whole(id), undefined, frame) || [start, to]
    return along([head ? backOff(line[0], 1) : line[0], ...line.slice(1)])
  }
  return list.map((o) => {
    const tip = [o.b.u0, o.b.v]
    const inWay = beyond(o.id).map(uv)
    const line = thread(o.exit, tip, inWay, lanes, EASE) || thread(o.exit, tip, inWay, lanes, EASE, undefined, whole(o.id)) || [o.exit, tip]
    const out = line.slice(0, -1)
    const end = (head) => (head ? backOff(line[line.length - 1], -1) : line[line.length - 1])
    const inner = new Map() // a part's way to the exit, which its links both ways share
    const a = [o.exit[0] + (o.in ? MK_TRIM : 0), o.exit[1]]
    const z = end(o.out)
    const last = out.length > 1 ? out[out.length - 1] : a
    const mid = pt((last[0] + z[0]) / 2, (last[1] + z[1]) / 2)
    const paths = new Map()
    for (const x of o.links) {
      // Links that share a line end at the same points, head or no head, so they lie on each other.
      const two = o.links.some((y) => y.inner === x.inner && y.out !== x.out)
      if (!inner.has(x.inner)) inner.set(x.inner, sweep(x.inner, two || !x.out, o.exit))
      const d = inner.get(x.inner) + on([...out, end(o.out)])
      paths.set(x.l.key, x.out ? d : reversed(d))
    }
    return {
      key: `${f.id}|${side}|${o.id}`, frame: f.id, outer: o.id, links: o.links.map((x) => x.l), paths,
      parts: { out: o.links.filter((x) => x.out).map((x) => x.inner), in: o.links.filter((x) => !x.out).map((x) => x.inner) },
      hit: along(line), d: along([a, ...out.slice(1), z]),
      start: o.in, end: o.out, mx: mid.x, my: mid.y,
    }
  })
}
// Whether links, given the part each one touches, are worth fanning: four or more from two or more parts.
const isFan = (inner) => inner.length >= 4 && new Set(inner).size >= 2
// A path of M, L and C segments, drawn from its other end.
function reversed(d) {
  const segs = d.match(/[MLC][^MLC]*/g).map((x) => ({ c: x[0], p: x.slice(1).trim().split(/\s+/) }))
  const at = (i) => segs[i].p[segs[i].p.length - 1]
  let out = `M${at(segs.length - 1)}`
  for (let i = segs.length - 1; i > 0; i--) out += segs[i].c === 'C' ? ` C${segs[i].p[1]} ${segs[i].p[0]} ${at(i - 1)}` : ` L${at(i - 1)}`
  return out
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
function edgePath(A, B) {
  const acx = A.x + A.w / 2
  const acy = A.y + A.h / 2
  const bcx = B.x + B.w / 2
  const bcy = B.y + B.h / 2
  let sx, sy, ex, ey, c1x, c1y, c2x, c2y
  if (B.x >= A.x + A.w - 1 || B.x + B.w <= A.x + 1) {
    const right = B.x >= A.x + A.w - 1
    sx = right ? A.x + A.w : A.x
    ex = right ? B.x : B.x + B.w
    sy = acy
    ey = bcy
    const dx = Math.max(24, Math.abs(ex - sx) / 2) * (right ? 1 : -1)
    c1x = sx + dx
    c1y = sy
    c2x = ex - dx
    c2y = ey
  } else if (B.y >= A.y + A.h - 1 || B.y + B.h <= A.y + 1) {
    const down = B.y >= A.y + A.h - 1
    sy = down ? A.y + A.h : A.y
    ey = down ? B.y : B.y + B.h
    sx = acx
    ex = bcx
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
const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi))
// How much two { x, y, w, h } boxes cover each other, in square pixels.
const overlapArea = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
const TIP_GAP = 8 // between a tip and what it is beside, and the window's edge
const windowSize = () => ({ vw: document.documentElement.clientWidth || window.innerWidth, vh: document.documentElement.clientHeight || window.innerHeight })
// The nearest place to (x, y) where a w by h box is inside the window.
function clampToWindow(x, y, w, h) {
  const { vw, vh } = windowSize()
  return [clamp(x, TIP_GAP, vw - TIP_GAP - w), clamp(y, TIP_GAP, vh - TIP_GAP - h)]
}
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

// Arrowheads: a fixed size in user space (not scaled by stroke width), so a selected, thicker
// line gets the same arrow as a resting one. The line stops MK_TRIM short of the box and the
// marker's tip is pushed forward by the same amount, so the line ends inside the head instead
// of poking out beside its narrow tip.
const MK_SIZE = 9
const MK_TRIM = 4
const PLATE = 4 // padding round a step label's plate
const INFO = 14 // width of the mark on a step that has details
const INFO_GAP = 8 // between a step's label and that mark
// The ways to show what changed. The first is the default; diff="…" on the element pins one.
const DIFFS = [
  ['tour', 'Walkthrough', 'One change at a time'],
  ['all', 'All changes', 'One map, with everything added, changed and removed marked on it'],
]
const PICK_FLOW = 'Step through a flow'
const stepButtons = (at, first, last) =>
  `<button type="button" data-go="__prev" ${first ? 'disabled' : ''} aria-label="Back one step" title="Previous step (←)">← Back</button><span aria-live="polite">${at}</span><button type="button" data-go="__next" ${last ? 'disabled' : ''} aria-label="Next step" title="Next step (→)">Next →</button>`
const COMPACT = 720 // px: a viewer narrower than this stacks its toolbar, as on a phone
// Below this, the tabs, the toggles and the picker of a map with changes don't fit on one row.
const TIGHT = 920
// From this width the toolbar's controls are drawn larger, where the diagram may be too (max-scale).
const ROOMY = 1400
const HEAD_GAP = 10 // room below the pinned heads, so the boxes don't sit on the strip's edge
const FADE = 220 // ms for an arrow on the map to light up or settle back
const SLIDE = 280 // ms for the panel to slide out, and for the diagram to glide to its new place
const SLIDE_EASE = 'cubic-bezier(.3, 0, .2, 1)'
const MK_REF = r1(9 - (MK_TRIM * 10) / MK_SIZE)
// The × on the buttons that leave a flow and close the panel.
const CROSS = `<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1,1 L9,9 M9,1 L1,9"/></svg>`

// A triangle whose outline is stroked in its own colour with round joins, which rounds its tip and
// corners. The stroke's half-width brings the tip to x = 9, where MK_REF expects it.
const MARKERS = `<defs>${['mk', 'mk-accent'].map((id) => `<marker id="${id}" class="mk ${id}" viewBox="0 0 10 10" refX="${MK_REF}" refY="5" markerUnits="userSpaceOnUse" markerWidth="${MK_SIZE}" markerHeight="${MK_SIZE}" orient="auto-start-reverse"><path d="M3,3 L7,5 L3,7 z"/></marker>`).join('')}</defs>`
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

const FONT = 13
const LINE = 17
const KIND_FONT = 10 // the kind under a box's name, or after an open container's
const PAD_X = 16 // a box's side padding
const GLYPH = 20 // room for an actor's glyph before its name
const STACK = 5 // offset of the layer behind a box that holds parts
const CHARS = 22
const STEP_CH = 6.6 // width of a character of step text, estimated before it is drawn
const HEAD_CHARS = 16 // a flow's lifeline heads wrap sooner, to keep the columns close
// Database cylinders: the top cap's depth, and a narrower wrap so long names go onto two lines.
const CAP = 6
const DB_CHARS = 10
// A single word longer than DB_CHARS still gets its own line, up to this many characters.
const DB_WORD = 14

function wrap(text, max = CHARS, hard = max, rows = 2) {
  const words = String(text).split(/\s+/)
  const lines = ['']
  for (const w of words) {
    const cur = lines[lines.length - 1]
    if (!cur) lines[lines.length - 1] = w
    else if ((cur + ' ' + w).length <= max) lines[lines.length - 1] = cur + ' ' + w
    else lines.push(w)
  }
  if (lines.length > rows) {
    lines.length = rows
    lines[rows - 1] = lines[rows - 1].slice(0, hard - 1) + '…'
  }
  return lines.map((l) => (l.length > hard ? l.slice(0, hard - 1) + '…' : l))
}

// Labels are measured in the font they are drawn in (set by the component before it lays out).
// Without a DOM, or before a web font has loaded, the width is close enough for the padding to absorb.
let labelFont = 'sans-serif'
let measurer
function textWidth(str, size = FONT) {
  if (measurer === undefined) measurer = globalThis.document ? document.createElement('canvas').getContext('2d') : null
  if (!measurer) return (str.length * 7.1 * size) / FONT
  measurer.font = `${size}px ${labelFont}`
  return measurer.measureText(str).width
}

function nodeSize(n, chars = CHARS, minW = 112) {
  const db = n.type === 'database'
  const lines = db ? wrap(n.name, DB_CHARS, DB_WORD) : wrap(n.name, chars)
  const longest = Math.max(...lines.map((l) => textWidth(l)))
  // A cylinder's top cap takes 2 × CAP of its height, so give it that much more room.
  const h = (lines.length > 1 ? 60 : 46) + (db ? 2 * CAP : 0)
  return { w: Math.max(db ? 88 : minW, Math.ceil(longest) + PAD_X * 2 + (n.type === 'actor' ? GLYPH : 0)), h, lines }
}

// The kinds a box names under its name. It would otherwise pass for a service of its own that others call.
const NAMED_KINDS = new Set(['module', 'worker', 'cron', 'function'])
const KIND_PLURALS = { module: 'modules', worker: 'workers', cron: 'cron jobs', function: 'functions' }
const KIND_UP = 9 // how far the name moves up to make room for the kind under it

// A box's size with its kind under its name.
function withKind(size, kind) {
  if (!kind) return size
  return { ...size, w: Math.max(size.w, Math.ceil(textWidth(kind, KIND_FONT)) + PAD_X * 2), h: size.h + (size.lines.length > 1 ? 14 : 6) }
}

// A container opened in place: a frame with its title (after its collapse icon) on top of its parts' layout.
// The smallest a map is drawn: narrower than that, it scrolls sideways instead.
const MAP_MIN_SCALE = 0.6
const NEST_PAD = 18
const NEST_TITLE = 38
function blockSize(n, sub, kinds) {
  return { w: Math.max(sub.w + NEST_PAD * 2, 160, Math.round(n.name.length * 7.2) + 56 + (kinds ? Math.ceil(textWidth(kinds, KIND_FONT)) + 8 : 0)), h: sub.h + NEST_PAD + NEST_TITLE }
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
  --_accent: var(--calmview-accent, #236cc1);
  /* The one pale accent: the system's own boxes on the map, the current step's row and heads in a
     flow, and a pressed toggle. -under is the layer behind a box that holds parts. */
  --_tint: color-mix(in srgb, var(--_accent) 14%, var(--_surface));
  --_tint-under: color-mix(in srgb, var(--_accent) 28%, var(--_surface));
  --_pin-bg: var(--calmview-bg, var(--_surface));
  /* The one grey fill: people and externals on the map, heads outside the current step in a flow,
     tags, code and toolbar hover. -under is the layer behind a grey box, and a folded step's button. */
  --_grey: color-mix(in srgb, var(--_fg) 9%, var(--_surface));
  --_grey-under: color-mix(in srgb, var(--_fg) 18%, var(--_surface));
  /* The toolbar's card, and the soft shadow that lifts it off the page. */
  --_card: var(--_surface);
  --_raise: 0 1px 2px rgb(0 0 0 / .04), 0 2px 8px rgb(0 0 0 / .05);
  --_hover: color-mix(in srgb, var(--_accent) 35%, var(--_surface)); /* a hovered box's or group's outline; --_select is for selected */
  --_select: color-mix(in srgb, var(--_accent) 75%, var(--_surface)); /* a selected box, group or relationship on the map, and the current step's arrow in a flow: clear, but softer than the full accent */
  display: block;
  font-family: var(--_font);
  color: var(--_fg);
  background: var(--_bg);
  font-size: 14px;
  line-height: 1.45;
  outline: none;
}
:host([data-theme='dark']) {
  --_fg: var(--calmview-fg, #ededed);
  --_muted: var(--calmview-muted, #a0a0a0);
  --_surface: var(--calmview-surface, #121212);
  --_border: var(--calmview-border, #383838);
  --_edge: var(--calmview-edge, #6e6e6e);
  --_accent: var(--calmview-accent, #6ea3e8);
  --_hover: color-mix(in srgb, var(--_accent) 60%, var(--_surface));
  --_card: color-mix(in srgb, var(--_fg) 4%, var(--_surface));
  --_raise: 0 1px 6px rgb(0 0 0 / .28);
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
button:focus-visible, select:focus-visible, a:focus-visible, .node:focus-visible { outline: 2px solid var(--_accent); outline-offset: 2px; }
a { color: var(--_accent); }
/* The toolbar is one raised card over two rows: the title and the flow controls, then the description
   and what the diagram shows; a map with changes has its own arrangement (see .difftabs). What the map and a flow share sits in the same place in both: the picker
   and Protocols hold the right edge, the step buttons open to the picker's left, and the title and
   description keep room for the longest ones (see reserveText), so the diagram starts level. The card is drawn behind the bar, inset from its
   edges, so the bar itself stays opaque when it pins. Only the space under the card is clear: the side panel
   comes up through it to the card (--_lift), and over the diagram the pinned heads cover it. */
.bar { position: relative; isolation: isolate; padding: 20px 18px 24px; background: linear-gradient(var(--_pin-bg), var(--_pin-bg)) no-repeat 0 0 / 100% calc(100% - 12px); }
.bar::before { content: ''; position: absolute; z-index: -1; inset: 8px 1px 12px; border: 1px solid var(--_border); border-radius: 14px; background: var(--_card); box-shadow: var(--_raise); }
/* The controls' sizes. In a wide viewer whose diagrams may grow (.roomy, see max-scale) they grow a little too, so
   they don't look small beside the boxes. A control is as tall as two lines of the description (--_about-lh), so
   the text at the left lines up with the controls at the right: the title with the picker, the description with
   the toggles. On the host, since on a phone the step buttons are outside the bar. */
:host { --_ctl-fs: 14px; --_ctl-h: 36px; --_ctl-px: 13px; --_title-fs: 21px; --_about-fs: 13px; --_about-lh: 18px; --_tab-fs: 18px; }
:host(.roomy) { --_ctl-fs: 16px; --_ctl-h: 42px; --_ctl-px: 16px; --_title-fs: 25px; --_about-fs: 15px; --_about-lh: 21px; --_tab-fs: 20px; }
.row { display: flex; align-items: center; gap: 8px 20px; }
/* The room below makes the description's last line as far from the card's edge as the title is at the top. */
.row + .row { flex-wrap: wrap; margin-top: 10px; padding-bottom: 5px; }
:host(.roomy) .row + .row { padding-bottom: 6px; }
/* Every control has a faint outline, so it reads as a button. The next thing to do has a darker
   one: picking a flow on the map (in bold, too), Next in a flow. */
:is(.bar, .seqnav) :is(button, select) { font-size: var(--_ctl-fs); min-height: var(--_ctl-h); background-color: transparent; border-color: var(--_border); border-radius: 10px; }
:is(.bar, .seqnav) button { padding-inline: var(--_ctl-px); }
:is(.bar, .seqnav) select { padding-left: var(--_ctl-px); }
:is(.bar, .seqnav) :is(button, select):hover:not(:disabled) { border-color: var(--_border); background-color: var(--_grey); }
:host(:not(.seq)) .pick :is(select, .start), :host(:not(.seq)) .pick :is(select, .start):hover:not(:disabled), .seqnav [data-go='__next'], .seqnav [data-go='__next']:hover:not(:disabled) { border-color: var(--_edge); }
:host(:not(.seq)) .pick :is(select, .start) { font-weight: 600; }
/* The title (the architecture's name, or the open flow's name) takes what the controls leave and wraps its own text. */
.title { flex: 1 1 0; min-width: 0; min-height: var(--_title-h, 0px); align-content: center; font-size: var(--_title-fs); line-height: 1.2; }
.title .here { font-weight: 600; }
.flow { flex: none; display: flex; align-items: center; gap: 20px; margin-left: auto; }
/* The picker's slot is as wide as the longest flow name (--_pick-w, see sizePicker). On the map the picker
   fills it; in a flow the flow's name and the exit button share it, so neither edge moves. */
.pick { display: flex; width: var(--_pick-w, 264px); }
.pick[hidden] { display: none; }
.pick select, .pick .start { flex: 1 1 0; width: auto; min-width: 0; }
.pick .start { text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pick .exit { display: none; }
.exit svg, .close svg { width: 10px; height: 10px; overflow: visible; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; }
:host(.seq) .pick { border: 1px solid var(--_border); border-radius: 10px; overflow: hidden; }
:host(.seq) .pick :is(select, .exit) { min-height: calc(var(--_ctl-h) - 2px); border: 0; border-radius: 0; }
:host(.seq) .pick .exit { display: grid; place-items: center; width: calc(var(--_ctl-h) + 5px); padding: 0; border-left: 1px solid var(--_border); color: var(--_muted); } /* 40 or 46 inside the divider: an even width puts the 10px cross on whole pixels, so it stays sharp */
:host(.seq) .pick .exit:hover { color: var(--_fg); border-color: var(--_border); }
/* The slot clips its corners, so a focus ring is drawn inside it. */
:host(.seq) .pick :focus-visible { outline-offset: -2px; }
:host(.seq) .pick select:focus-visible { border-radius: 9px 0 0 9px; }
:host(.seq) .pick .exit:focus-visible { border-radius: 0 9px 9px 0; }
/* The row keeps the room its picker and toggles need at its right end, level with the description's first two lines. */
.show { flex: 0 1 auto; align-self: flex-start; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; margin-left: auto; }
.show select { max-width: 230px; }
/* View toggles: each its own button, apart from the others, so they read as independent on/off
   switches (not tabs of one choice). A pressed one gets an accent tint and outline. */
.toggles { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.toggles button { padding: 2px var(--_ctl-px); }
/* Both labels share one cell, so the button keeps its width when it switches between them. */
.collapse:not([hidden]) { display: inline-grid; place-items: center; align-content: center; }
.collapse span { grid-area: 1 / 1; }
.collapse.open span:last-child, .collapse:not(.open) span:first-child { visibility: hidden; }
.toggles button[aria-pressed='true'], .toggles button[aria-pressed='true']:hover:not(:disabled) { background-color: var(--_tint); border-color: var(--_hover); }
.toggles button[aria-pressed='true']:hover:not(:disabled) { background-color: var(--_tint-under); }
.context { flex: 1 1 20rem; min-width: 0; min-height: var(--_about-h, 0px); max-width: 100ch; margin: 0; color: var(--_muted); font-size: var(--_about-fs); line-height: var(--_about-lh); } /* wide enough for the longest (see firstSentence) to take two lines where there is room */
/* On a phone the toolbar stacks and the step buttons move out of it, to a row of their own right above the
   diagram (see placeSteps): the one part of the toolbar that pins there. */
:host(.compact) .row { flex-wrap: wrap; }
:host(.compact) .row + .row { padding-bottom: 0; } /* the toggles come last here */
:host(.compact) :is(.title, .flow, .context) { flex: 1 0 100%; }
:host(.compact) .flow { min-width: 0; }
:host(.compact) .pick { width: 100%; }
:host(.compact) .show { margin-left: 0; }
:host(.compact) :is(.toggles, .sides, [data-t='protocols']) { order: -1; } /* this row starts at the left, so the toggle both views share goes first */
:host(.compact) .seqnav:not([hidden]) { justify-content: space-between; padding: 8px 0; background: var(--_pin-bg); }
.body { display: flex; gap: 16px; align-items: flex-start; }
.col { flex: 1 1 auto; min-width: 0; align-self: stretch; }
.stage { position: relative; min-width: 0; overflow-x: auto; width: 100%; }
.heads { overflow: hidden; }
/* A flow's two halves meet at the lifeline heads; each clips to its own half. */
:host(.seq) svg { overflow: hidden; }
/* With pin-steps, a flow stepped through keeps the toolbar and the lifeline heads pinned at the
   top (below --calmview-sticky-top, for a host page with its own sticky header), and each step scrolls
   up to just under them. Opt-in: in someone else's article, pinning over their page is intrusive. */
:host(.long:not(.compact)) .bar, :host(.long.compact) .seqnav { position: sticky; top: var(--calmview-sticky-top, 0px); z-index: 6; }
:host(.long:not(.compact)) .heads { --_over: 0 -12px 0 var(--_pin-bg); }
:host(.long) .heads { position: sticky; top: calc(var(--calmview-sticky-top, 0px) + var(--_bar-h, 44px)); z-index: 5; background: var(--_pin-bg); box-shadow: 0 1px 0 var(--_border), var(--_over, 0 0 transparent); } /* the line closes off the bands, which are cut at the strip's bottom edge */
/* The phase a long flow has scrolled into stays pinned under the heads, like a section header,
   until the next phase's heading comes up to take its place. It hangs from a strip of no height,
   so showing it moves nothing. */
.pwrap { display: none; }
:host(.long) .pwrap { display: block; position: sticky; top: calc(var(--calmview-sticky-top, 0px) + var(--_bar-h, 44px) + var(--_heads-h, 0px)); height: 0; z-index: 4; }
.pphase { display: none; }
:host(.long) .pphase.on { display: block; position: absolute; left: 0; right: 0; top: 0; padding: 4px 12px 6px; background: var(--_pin-bg); color: var(--_fg); font-size: var(--_pp-fs, 15px); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
:host(.long) .pphase.current { color: var(--_accent); }
svg { display: block; margin: 0 auto; overflow: visible; }
/* The side panel (the list of changes, a flow step's details): docked along the
   diagram's right edge, as tall as the diagram, with a hairline between them. Dragging that edge resizes
   it (--_pw, one width for every panel, kept between visits) up to 60% of the width; until then each kind
   has its own width (--_pwd), wider for a step's code. Its content (.pin) sticks to the top of the window
   while the diagram scrolls past (under the toolbar when that pins too), scrolls on its own when longer
   than the window, and doesn't hand its scroll on to the page. Its width never comes from its content
   (contain: inline-size): a step's long unbroken line, such as a URL, scrolls inside its code block
   instead of widening the panel, the viewer and a host column that grows to fit its content. */
.body.docked { gap: 0; }
/* The panel starts right at the toolbar's card, not level with the diagram, which keeps its space above. */
:host(:not(.narrow)) .body { --_lift: 12px; }
:host(.compact.seq) .body { --_lift: 0px; } /* the step buttons are in between */
:is(.panel, .resize) { margin-top: calc(-1 * var(--_lift, 0px)); }
.panel { contain: inline-size; --_pwd: 320px; --_pin-top: calc(var(--calmview-sticky-top, 0px) + 8px); flex: 0 0 var(--_pw, var(--_pwd)); max-width: min(var(--_pw, var(--_pwd)), 60%, var(--_pfit, 100%)); min-width: 260px; align-self: stretch; border-left: 1px solid var(--_border); background: var(--_surface); font-size: calc(13px + var(--_up, 0px)); }
/* The panel's text grows along with the toolbar's. The details card shares these styles, but keeps its own size. */
.panel { --_up: 1px; }
:host(.roomy) .panel { --_up: 2px; }
.panel.steps { --_pwd: 400px; }
:host(.long) .panel { --_pin-top: calc(var(--calmview-sticky-top, 0px) + var(--_bar-h, 44px) - var(--_lift, 0px) + 8px); }
:host(.long) .panel.steps { --_pin-top: calc(var(--calmview-sticky-top, 0px) + var(--_bar-h, 44px) - var(--_lift, 0px)); }
.pin { position: sticky; top: var(--_pin-top); max-height: calc(100vh - var(--_pin-top) - 8px); overflow: auto; overscroll-behavior: contain; padding: 12px 16px; }
.resize { flex: none; align-self: stretch; width: 9px; margin-left: 7px; cursor: col-resize; position: relative; touch-action: none; }
.resize::after { content: ''; position: absolute; top: 0; bottom: 0; right: -1px; width: 3px; background: transparent; transition: background .12s; }
.resize:hover::after, .resize.drag::after, .resize:focus-visible::after { background: var(--_accent); }
.resize:focus-visible { outline: none; }
:host(.narrow) .resize { display: none; }
/* The panel covers the diagram's right side instead of shrinking it, and the covered part scrolls into view.
   The handle then lies over the diagram's edge instead of beside it, so the diagram runs up to the panel's
   hairline, and fades out there while there is more to scroll to. Under the toolbar when that pins. */
:host(.xscroll) .resize { margin-left: -9px; z-index: 5; }
.resize::before { content: ''; position: absolute; top: 0; bottom: 0; right: 0; width: 36px; pointer-events: none; background: linear-gradient(to right, transparent, var(--_pin-bg)); opacity: 0; transition: opacity .12s; }
:host(.xscroll.more) .resize::before { opacity: 1; }
/* A panel slides in and out over the diagram. While it comes in, the diagram is still drawn up to the full
   width (--_in is the panel's), with as much padding so that it can't scroll further than it will at rest.
   A closed one slides out over a diagram that already has the full width back. */
.body:is(.entering, .leaving) { position: relative; overflow-x: clip; }
.body.entering :is(.stage, .heads) { width: calc(100% + var(--_in)); padding-right: var(--_in); }
.body.entering .panel { position: relative; z-index: 5; }
:host(.more) .body.entering .resize::before { opacity: 0; }
.panel.leaving { position: absolute; top: 0; bottom: 0; right: 0; z-index: 5; max-width: none; pointer-events: none; }
:host(.narrow) .panel .pin { position: static; max-height: none; overflow: visible; padding-left: 0; padding-right: 0; }
:host(.narrow) .body { flex-direction: column; }
:host(.narrow) .panel { flex-basis: auto; max-width: none; min-width: 0; width: 100%; border-left: 0; border-top: 1px solid var(--_border); }
:is(.panel, .card) h3 { margin: 0 0 4px; font-size: calc(15px + var(--_up, 0px)); }
:is(.panel, .card) h4 { margin: 14px 0 4px; font-size: calc(13px + var(--_up, 0px)); font-weight: 600; color: var(--_fg); }
:is(.panel, .card) p { margin: 0 0 8px; }
:is(.panel, .card) :is(ul, ol) { margin: 0; padding-left: 18px; }
:is(.panel, .card) li { margin: 2px 0; }
:is(.panel, .card) p code { font: calc(12px + var(--_up, 0px)) ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: var(--_grey); border-radius: 4px; padding: 0 3px; }
/* A step's details are laid out like the list of changes: sections from edge to edge with a line between them,
   the step's own account first, then each message. */
.steps .sect { margin: 0 -16px; padding: 14px 16px; border-top: 1px solid var(--_border); }
.steps .phead + .sect { border-top: 0; }
:host(.narrow) .steps .sect { margin: 0; padding-left: 0; padding-right: 0; }
.steps .sect h4 { margin: 0 0 4px; }
.steps .sect > :last-child { margin-bottom: 0; }
.msg > p:not(.msg-meta) { color: var(--_muted); }
.msg-meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; }
.msg-meta .chip { margin: 0; }
.msg-meta a { color: var(--_accent); font-size: calc(12.5px + var(--_up, 0px)); }
.code { margin: 6px 0 0; padding: 8px 10px; background: var(--_grey); border-radius: 6px; overflow-x: auto; font: calc(11.5px + var(--_up, 0px))/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--_fg); }
.code .jk { color: var(--_accent); }
.code .js { color: color-mix(in srgb, var(--_fg) 70%, #16a34a); }
.code .jl { color: color-mix(in srgb, var(--_fg) 60%, #c2410c); }
.chip { display: inline-block; font-size: calc(11.5px + var(--_up, 0px)); background: var(--_grey); border-radius: 999px; padding: 1px 8px; color: var(--_muted); margin: 0 4px 6px 0; }
.muted { color: var(--_muted); }
.phead { position: sticky; top: -12px; z-index: 2; display: flex; align-items: flex-start; gap: 8px; margin: -12px -16px 4px; padding: 12px 16px 4px; background: var(--_surface); }
:host(.narrow) .panel .phead { position: static; margin-left: 0; margin-right: 0; padding-left: 0; padding-right: 0; }
/* A docked step's title has the same space around it as the list of changes'. */
:host(:not(.narrow)) .steps .pin { padding-top: 0; }
:host(:not(.narrow)) .steps .phead { top: 0; margin-top: 0; padding: 12px 16px; }
.phead h3 { flex: 1 1 auto; min-width: 0; line-height: 22px; } /* whole pixels, so the cross beside it is sharp */
.phead h3 .chip { display: block; width: fit-content; margin: 4px 0 0; font-weight: 400; }
.close { flex: none; display: grid; place-items: center; width: 28px; height: 28px; margin: -4px -8px -4px 0; border: 0; border-radius: 10px; padding: 0; background: none; color: var(--_muted); }
:host(.narrow) .panel .close { margin-right: 0; }
.close:hover { background: var(--_grey); color: var(--_fg); }
/* On the map, the details of a box or an arrow float beside it in a card, on the toolbar's own surface.
   The tick on its edge points at what it describes. */
.body { position: relative; }
.card { position: absolute; z-index: 3; scroll-margin: 8px; width: 340px; max-width: calc(100% - 8px); border: 1px solid var(--_border); border-radius: 14px; background: var(--_card); box-shadow: var(--_raise); font-size: 13px; }
.card .pin { position: relative; top: auto; scroll-padding-top: calc(var(--_head, 38px) + 40px); max-height: min(400px, calc(100vh - 32px)); padding: 12px 16px 14px; border-radius: 13px; background: var(--_card); }
.card .phead { position: sticky; margin: -12px -16px 0; padding: 12px 16px 4px; background: var(--_card); }
.card .phead h3 .chip { display: inline-block; margin: 0 0 0 8px; vertical-align: 1px; }
.card .close { margin-right: -8px; }
.card :is(p, ul):last-child { margin-bottom: 0; }
.card ul { list-style: none; padding: 0; }
.card li + li { margin-top: 8px; }
.card .shared { margin: 0 0 10px; color: var(--_muted); }
.card .entries li { margin: 0; padding: 10px 0; border-top: 1px solid var(--_border); overflow-wrap: anywhere; }
.card .entries li:last-child { padding-bottom: 0; }
.card .phead + .entries { margin-top: 6px; }
.entries .who { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; margin-bottom: 2px; font-weight: 600; }
.entries .who .dchip { flex: none; margin: 0; }
.entries .muted { margin-top: 2px; }
.reveal { margin: 10px 0 0; } .entries .reveal { margin-top: 4px; }
/* Every tab's list lies in the same cell, so the card is as tall as the longest and stays put from tab to tab. */
.lists { display: grid; }
.lists > ul { grid-area: 1 / 1; min-width: 0; }
.lists > ul:not(.on) { visibility: hidden; max-height: 400px; overflow: hidden; } /* no taller than the card gets, so a short list doesn't scroll on into nothing */
.card a { overflow-wrap: anywhere; }
.tick { position: absolute; width: 11px; height: 11px; border: 1px solid var(--_border); background: var(--_card); transform: rotate(45deg); }
.tabs { position: sticky; top: calc(var(--_head, 38px) - 12px); z-index: 1; display: flex; flex-wrap: wrap; gap: 0 16px; margin: 8px -16px 12px; padding: 0 16px; border-bottom: 1px solid var(--_border); background: var(--_card); } /* scrolled, they pin right under the title (--_head is its height) */
.tabs button { padding: 4px 0 7px; margin-bottom: -1px; border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: none; color: var(--_muted); font-size: 12.5px; white-space: nowrap; }
.tabs button:hover { color: var(--_fg); }
.tabs button[aria-selected='true'] { border-bottom-color: var(--_accent); color: var(--_fg); }
.tabs .n { margin-left: 5px; color: var(--_muted); font-variant-numeric: tabular-nums; }
.tip { white-space: pre-line; position: fixed; inset: auto; left: 0; top: 0; margin: 0; border: 0; overflow: visible; pointer-events: none; z-index: 2147483647; max-width: 280px; background: var(--_fg); color: var(--_surface); font-size: 12.5px; padding: 6px 8px; border-radius: 6px; opacity: 0; transition: opacity .12s; }
.tip.on { opacity: 1; }

/* SVG */
.node { cursor: pointer; }
/* A box, on the map or heading a lifeline, is a flat fill; a strong accent outline is kept for what is selected or changed. */
.node { --_fill: var(--_tint); --_under: var(--_tint-under); --_line: transparent; }
.node:is(.external, .actor) { --_fill: var(--_grey); --_under: var(--_grey-under); }
/* In a flow the accent means "now": every head is grey but the current step's two. */
:host(.seq) .node { --_fill: var(--_grey); --_under: var(--_grey-under); }
:host(.seq) .node.active { --_fill: var(--_tint); --_under: var(--_tint-under); }
/* A closed parent, which opens on click, has a soft outline in its own hue: grey on a grey box, blue on a blue one. */
:host(:not(.seq)) .node.container, .node.squashed { --_line: color-mix(in srgb, var(--_accent) 50%, var(--_surface)); --_hover: var(--_select); }
:host(:not(.seq)) .node.container:is(.external, .actor), :host(.seq) .node.squashed:not(.active) { --_line: color-mix(in srgb, var(--_fg) 38%, var(--_surface)); }
.node .shape { fill: var(--_fill); stroke: var(--_line); stroke-width: 1.25; }
.node .stack { fill: var(--_under); stroke: transparent; stroke-width: 1.25; }
.node text { fill: var(--_fg); font-size: ${FONT}px; font-family: var(--_font); }
.node .glyph { fill: none; stroke: var(--_muted); stroke-width: 1.25; }
.node .cap { fill: none; stroke: var(--_under); stroke-width: 1.25; } /* a cylinder's rim: a step deeper than its own fill */
.node text.kind { fill: var(--_muted); font-size: ${KIND_FONT}px; }
.node.external text { fill: var(--_muted); }
.node .shape, .frame rect { transition: stroke .12s; }
.node:hover .shape { stroke: var(--_hover); }
.node.selected .shape { stroke: var(--_select); stroke-width: 2; }
.node:is(.selected, .active) text { fill: var(--_fg); }
.node.dim { opacity: .3; }
.node.outside { opacity: .4; } /* outside the selected open group */
/* Groups are outlines and boxes are fills, so the two never read as each other. */
.frame rect { fill: none; stroke: var(--_border); stroke-width: 1; }
.frame text { fill: var(--_muted); font-size: 12px; font-family: var(--_font); }
:host(:not(.seq)) .frame text { font-size: 13px; }
:host(:not(.seq)) .frame .kind { fill: var(--_muted); font-size: ${KIND_FONT}px; font-weight: 400; }
.frame { cursor: pointer; }
.frame:hover rect { stroke: var(--_hover); }
.frame.selected rect { stroke: var(--_select); stroke-width: 2; }
.frame.selected text { fill: var(--_fg); font-weight: 600; }
.edge { cursor: pointer; }
.edge .line { fill: none; stroke: var(--_edge); stroke-width: 1.25; opacity: .15; } /* resting arrows stay faint; they come forward on hover, selection and in a flow */
.edge .hit { fill: none; stroke: transparent; stroke-width: 12; }
.edge.async .line { stroke-dasharray: 5 4; }
.edge:hover .line { stroke: var(--_fg); opacity: 1; }
.edge.active .line { stroke: var(--_select); stroke-width: 2; opacity: 1; }
.edge.done .line { opacity: .75; } /* a step already passed: grey, but firmer than the ones to come */
.edge text { fill: var(--_muted); font-size: 11px; font-family: var(--_font); paint-order: stroke; stroke: var(--_surface); stroke-width: 4px; stroke-linejoin: round; }
.edge.active text { fill: var(--_accent); }
/* The map's arrows come in three layers: the resting lines, each link's own path (a wire: hidden until its
   node or arrow is hovered or selected), and on top the areas that take the pointer, with the labels. */
.rest { pointer-events: none; opacity: var(--_rest, .16); transition: opacity ${FADE}ms ease-out; } /* on the layer, not each line, so lines that share a stretch don't add up to a darker one */
.rest path { fill: none; stroke: var(--_edge); stroke-width: 1.25; }
/* Lighter than an open group's outline (--_border), so the two don't run together. A map with changes keeps them firmer. */
:host(.changes) { --_rest: .42; --_rest-lit: .16; }
.rest .async, .wire.async { stroke-dasharray: 5 4; }
.lit .rest { opacity: var(--_rest-lit, .09); }
.wire { pointer-events: none; fill: none; stroke: var(--_edge); stroke-width: 1.75; opacity: 0; transition: opacity ${FADE}ms ease-out, stroke ${FADE}ms ease-out; }
.wire:is(.on, .selected) { stroke: var(--_select); opacity: 1; }
@media (prefers-reduced-motion: reduce) { .rest, .wire { transition: none; } }
.mk path { fill: var(--_edge); stroke: var(--_edge); stroke-width: 4; stroke-linejoin: round; }
.mk.mk-accent path { fill: var(--_select); stroke: var(--_select); }
.seqnav { display: flex; align-items: center; gap: 4px; color: var(--_muted); font-size: 13px; font-variant-numeric: tabular-nums; }
.seqnav[hidden] { display: none; }
.seqnav span { min-width: 6ch; text-align: center; } /* the same from 1 / 4 to 10 / 12, so the buttons stay put */
button:disabled { opacity: .4; cursor: default; }
.band { cursor: default; }
.band:hover rect { stroke: var(--_border); }
.fold { cursor: pointer; }
.fold rect { stroke: none; }
.fold path { fill: none; stroke: var(--_muted); stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.fold:hover path, .fold:focus-visible path { stroke: var(--_accent); }
.fold:focus { outline: none; }
.squash { cursor: pointer; }
.squash path { fill: none; stroke: var(--_muted); stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.squash:hover path, .squash:focus-visible path { stroke: var(--_accent); }
.squash:focus { outline: none; }
.node.squashed { cursor: pointer; }
.node.squashed:hover .shape { stroke: var(--_hover); }
.node.squashed:focus-visible .shape { stroke: var(--_accent); }
.life { stroke: var(--_border); stroke-width: 1; stroke-dasharray: 3 4; opacity: .5; }
.life.on { opacity: 1; } /* the two lifelines the current step runs between */
.seq-cur { fill: var(--_tint); }
.seq-msg .hit-row { fill: transparent; stroke: none; }
.seq-phase { cursor: pointer; }
.seq-phase .hit-row { fill: transparent; stroke: none; }
/* The halo keeps lifelines from running through the heading. */
.seq-phase text { fill: var(--_fg); font-size: 15px; font-weight: 600; font-family: var(--_font); paint-order: stroke; stroke: var(--_surface); stroke-width: 6px; stroke-linejoin: round; }
.seq-phase.current text { fill: var(--_accent); }
.seq-phase:hover text { fill: var(--_fg); }
/* A step label sits on a plate of the page colour, so lifelines and bands stop at the text instead of crossing it. */
.seq-msg .plate { fill: var(--_surface); stroke: none; }
.seq-fold { cursor: pointer; }
.seq-fold .hit { fill: transparent; stroke: none; }
.seq-fold circle { fill: var(--_grey-under); stroke: transparent; stroke-width: 1; }
.seq-fold .chev { fill: none; stroke: var(--_fg); stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.seq-fold.open circle { fill: var(--_grey); }
.seq-fold.open .chev { stroke: var(--_muted); }
/* Grey sinks into the current step's blue row, so the button takes the accent there. */
.seq-msg.active .seq-fold circle { fill: var(--_tint-under); }
.seq-msg.active .seq-fold .chev { stroke: var(--_accent); }
.seq-fold:hover circle { stroke: var(--_hover); }
.seq-fold:focus-visible circle { stroke: var(--_accent); }
.seq-fold:hover .chev, .seq-fold:focus-visible .chev { stroke: var(--_accent); }
.seq-fold:focus { outline: none; }
.seq-info { cursor: pointer; }
.seq-info .hit { fill: transparent; stroke: none; }
.seq-info .box { fill: var(--_grey-under); stroke: transparent; stroke-width: 1; }
.seq-info path { fill: none; stroke: var(--_muted); stroke-width: 1.25; stroke-linecap: round; }
.seq-msg.active .seq-info .box { fill: var(--_tint-under); }
.seq-msg.active .seq-info path { stroke: var(--_accent); }
.seq-info:hover .box { stroke: var(--_hover); }
.seq-info:is(:focus-visible, .open) .box { stroke: var(--_accent); }
.seq-info:is(:hover, :focus-visible) path { stroke: var(--_accent); }
.seq-info:focus { outline: none; }
.seq-msg.active .plate { fill: var(--_tint); }
.seq-msg .seq-label { fill: var(--_muted); font-size: ${FONT}px; font-family: var(--_font); stroke: none; }
.seq-msg.todo .line { opacity: .3; }
.seq-msg.todo .seq-proto { opacity: .5; }
.seq-msg.active .seq-proto { fill: var(--_fg); stroke: var(--_tint); }
.seq-msg.active .seq-label { fill: var(--_fg); }
/* A proposal's flow: lifelines only other options call, and steps every option shares, step back. */
.node.idle, .life.idle { opacity: .3; }
.seq-msg.same:not(.active, :hover) .seq-label { fill: color-mix(in srgb, var(--_muted) 65%, var(--_surface)); }
.seq-msg.same:not(.active) .line { opacity: .35; }
.seq-msg:hover .seq-label { fill: var(--_fg); }
/* Changes between two points in time. Each kind has its own colour and its own badge, and what is removed has
   dashed arrows, so none is told by colour alone. A changed box is a soft fill without an outline,
   like any other box: full-strength colour is kept for hover and selection, so a map where most is new stays calm.
   A closed container with changes inside (.d-inside) looks like a changed box; the layer behind it says it holds parts. */
:host { --_add: var(--calmview-added, #2c7a4b); --_chg: var(--calmview-changed, #94620a); --_del: var(--calmview-removed, #b04a3f); }
:host([data-theme='dark']) { --_add: var(--calmview-added, #6cc08b); --_chg: var(--calmview-changed, #d9a648); --_del: var(--calmview-removed, #e58a7f); }
.node.d-same text { fill: color-mix(in srgb, var(--_muted) 75%, var(--_surface)); }
.node.d-same:not(.selected, .active) .shape { fill: color-mix(in srgb, var(--_grey) 60%, var(--_surface)); }
.node.d-same.container:not(.selected, .active, :hover) .shape { stroke: var(--_grey-under); stroke-width: 1.25; }
.node.d-same .stack { fill: color-mix(in srgb, var(--_grey-under) 55%, var(--_surface)); }
.node.d-same:is(:hover, .selected, .active) text { fill: var(--_fg); }
:is(.node, .dbadge, .rest, .frame):is(.d-added, .added) { --_mark: var(--_add); }
:is(.node, .dbadge, .rest, .frame):is(.d-changed, .d-inside, .changed, .inside) { --_mark: var(--_chg); }
:is(.node, .dbadge, .rest, .frame):is(.d-removed, .removed) { --_mark: var(--_del); }
.node:is(.d-added, .d-changed, .d-removed, .d-inside) .shape { fill: color-mix(in srgb, var(--_mark) 17%, var(--_surface)); stroke: transparent; stroke-width: 1.5; }
.node:is(.d-added, .d-changed, .d-removed, .d-inside) :is(.stack, .cap) { --_under: color-mix(in srgb, var(--_mark) 34%, var(--_surface)); }
.node:is(.d-added, .d-changed, .d-removed, .d-inside):is(.container, .squashed) .shape { stroke: color-mix(in srgb, var(--_mark) 40%, var(--_surface)); stroke-width: 1.25; }
.node.d-removed .shape { fill: color-mix(in srgb, var(--_mark) 11%, var(--_surface)); }
.node.d-removed :is(.stack, .cap) { --_under: color-mix(in srgb, var(--_mark) 24%, var(--_surface)); }
.node:is(.d-added, .d-changed, .d-removed, .d-inside):is(:hover, .selected, .active) .shape { stroke: var(--_mark); }
.node.d-removed text { fill: var(--_muted); }
.node:is(.d-added, .d-changed, .d-removed, .d-inside).selected .shape { stroke-width: 2.5; }
.node.away, .frame.away { opacity: .35; }
.dbadge .disc { stroke: var(--_surface); stroke-width: 2; }
.dbadge .glyph { fill: none; stroke: color-mix(in srgb, var(--_mark) 80%, var(--_fg)); stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.dbadge .disc { fill: color-mix(in srgb, var(--_mark) 30%, var(--_surface)); }
.rest:is(.d-added, .d-changed, .d-removed) { opacity: 1; }
.rest:is(.d-added, .d-changed, .d-removed) path { stroke: color-mix(in srgb, var(--_mark) 60%, var(--_surface)); stroke-width: 1.5; }
.rest.d-removed path { stroke-width: 1.25; stroke-dasharray: 4 4; }
.rest.d-away { opacity: .12; }
.lit .rest:is(.d-added, .d-changed, .d-removed) { opacity: .3; }
.frame:is(.d-added, .d-changed, .d-removed):not(:hover, .selected) rect { stroke: color-mix(in srgb, var(--_mark) 35%, var(--_surface)); }
.frame:is(.d-added, .d-changed, .d-removed):is(:hover, .selected) rect { stroke: var(--_mark); }
.frame.d-removed rect { stroke-dasharray: 5 4; }
.seq-msg .chg { fill: none; }
.seq-msg.c-added .chg { fill: var(--_add); } .seq-msg.c-removed .chg { fill: var(--_del); }
.seq-msg .chg-row { fill: none; stroke: none; }
.seq-msg.c-added .chg-row, .seq-msg.c-added .plate { fill: color-mix(in srgb, var(--_add) 10%, var(--_surface)); }
.seq-msg.c-removed .chg-row, .seq-msg.c-removed .plate { fill: color-mix(in srgb, var(--_del) 9%, var(--_surface)); }
.seq-msg.c-added .line { stroke: var(--_add); opacity: 1; } .seq-msg.c-removed .line { stroke: var(--_del); stroke-dasharray: 4 4; opacity: .8; }
.seq-msg.c-removed .seq-label { text-decoration: line-through; }
.panel .pitch { font-size: calc(13px + var(--_up, 0px)); line-height: 1.5; margin: 0 0 8px; }
.panel ul.tradeoffs { list-style: disc; margin: 0 0 8px; padding: 0 0 0 18px; font-size: calc(13px + var(--_up, 0px)); line-height: 1.45; }
.panel ul.tradeoffs li { padding: 2px 0; } .panel ul.tradeoffs li::marker { color: var(--_muted); }
.panel .brief { margin: 14px 0 18px; }
/* Scrolled, "What it changes" pins under the option's name (--_head is the name's height). */
.panel h3.subhead { position: sticky; top: calc(var(--_head, 47px) - 12px); z-index: 1; margin: 0 -16px; padding: 10px 16px; line-height: 22px; background: var(--_surface); border-bottom: 1px solid var(--_border); }
:host(.narrow) .panel h3.subhead { position: static; margin: 0; padding-left: 0; padding-right: 0; }
.panel ul.questions li { margin: 0 0 6px; }
.dchip { display: inline-block; font-size: calc(11px + var(--_up, 0px)); font-weight: 600; border-radius: 999px; padding: 0 8px; margin: 0 6px 0 0; color: var(--_muted); background: var(--_grey); }
.dchip.added { color: var(--_add); background: color-mix(in srgb, var(--_add) 14%, var(--_surface)); }
.dchip.changed { color: var(--_chg); background: color-mix(in srgb, var(--_chg) 14%, var(--_surface)); }
.dchip.removed { color: var(--_del); background: color-mix(in srgb, var(--_del) 14%, var(--_surface)); }
.facts { display: grid; grid-template-columns: max-content 1fr; gap: 2px 10px; margin: 0 0 8px; }
.facts dt { color: var(--_muted); } .facts dd { margin: 0; overflow-wrap: anywhere; }
:is(.facts, .shared, .entries) del { color: var(--_del); } :is(.facts, .shared, .entries) ins { color: var(--_add); text-decoration: none; }
/* A map with changes (.changes) is about the changes, so the toolbar leaves out its fixed title and description: a
   tab per way of showing changes takes their place, beside the toggles and the picker. Under the line (.bar::after)
   is what belongs to the open tab: the two sides, or the walkthrough's text and steps, which are the same as in a
   flow. With less room (.tight) the toggles go under the line, at its right; on a phone everything stacks, with
   the tabs right above what they open. */
.difftabs { display: none; gap: 24px; }
:host(.changes) .bar { display: flex; flex-wrap: wrap; align-items: center; column-gap: 12px; }
:host(.changes) .bar::after { content: ''; order: 3; flex: 0 0 100%; height: 1px; background: var(--_border); }
:host(.changes) .row { display: contents; }
:host(.changes) .difftabs:not([hidden]) { display: flex; align-self: flex-end; }
:host(.changes) :is(.context, .difftabs:not([hidden]) ~ .title) { display: none; }
:host(.changes) .show { order: 1; align-self: center; margin-bottom: 12px; }
:host(.changes) .flow { order: 2; margin: 0 0 12px; }
:host(.changes) .diffbar { order: 4; flex: 1 0 100%; min-width: 0; }
:host(.changes.tight) .flow { margin-left: auto; }
:host(.changes.tight) .diffbar { flex: 1 1 0; }
:host(.changes.tight) .show { order: 5; flex: none; align-self: flex-start; margin: 12px 0 0; }
:host(.changes.compact) .flow { order: 0; }
:host(.changes.compact) .show { order: 1; margin: 0; flex: 1 0 100%; }
:host(.changes.compact) .flow { margin-bottom: 8px; }
:host(.changes.compact) .difftabs:not([hidden]) { order: 2; margin-top: 12px; }
:host(.changes.compact) .diffbar { flex: 1 0 100%; }
/* As large as a title, level with the controls beside them, and as far from the line as from the card's edge. */
.difftabs button { min-height: 0; margin-bottom: -1px; padding: 0 0 11px; border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: none; color: var(--_muted); font-size: var(--_tab-fs); line-height: var(--_ctl-h); }
.bar .difftabs button:hover:not(:disabled) { border-color: transparent; background: none; color: var(--_fg); }
.difftabs button[aria-pressed='true'], .bar .difftabs button[aria-pressed='true']:hover:not(:disabled) { border-bottom-color: var(--_fg); color: var(--_fg); font-weight: 600; }
/* Bold is wider: each tab keeps room for it, so picking one doesn't shift the other. */
:host(.flowopts) .bar > .row:first-child { flex-wrap: wrap; }
:host(.flowopts) .difftabs:not([hidden]) { display: flex; flex: 1 0 100%; gap: 20px; margin: -6px 0 10px; border-bottom: 1px solid var(--_border); }
:host(.flowopts) .difftabs button { font-size: calc(var(--_tab-fs) - 3px); padding-bottom: 8px; }
.difftabs button::after { content: attr(data-text); display: block; height: 0; overflow: hidden; visibility: hidden; font-weight: 600; }
.diffrow { padding-top: 12px; }
/* Then and Now are one control with two halves, since one of them is always on; the half that is on is filled
   like a toggle that is on. Each half's border lies on the outline of the whole. */
.sides { display: flex; width: fit-content; border-radius: 10px; box-shadow: inset 0 0 0 1px var(--_border); }
.sides[hidden] { display: none; }
.sides button { padding: 2px calc(var(--_ctl-px) + 2px); border-color: transparent; }
.sides button:hover:not(:disabled) { border-color: transparent; background: none; }
.sides button[aria-pressed='true'], .sides button[aria-pressed='true']:hover:not(:disabled) { background-color: var(--_tint); border-color: var(--_hover); }
.tour { display: flex; flex-direction: column; align-items: flex-start; gap: 12px; }
.tour .seqnav, :host(.compact) .tour .seqnav:not([hidden]) { flex: none; background: none; }
/* Every stop's text lies in the same cell, so the step buttons and the map below stay where they are from one to the next. */
.tour-text { display: grid; max-width: 72ch; } .tour-text > div { grid-area: 1 / 1; min-width: 0; } .tour-text > div:not(.on) { visibility: hidden; }
.tour-text p { margin: 4px 0; font-size: 14px; line-height: 1.5; }
/* Its first sentence is the title, as in the list of changes. */
.tour-text b { display: block; font-size: 16px; line-height: 22px; font-weight: 600; } .tour-text b + span { display: block; margin-top: 4px; color: var(--_muted); }
.links { display: flex; flex-wrap: wrap; gap: 2px 10px; } .links { font-size: calc(12.5px + var(--_up, 0px)); margin: 2px 0 0; } .tour-text .links { margin: 8px 0 0; gap: 4px 12px; }
/* The list of changes: rows with a line between them, each led by its first sentence. The button covers its whole
   row, under the links, so the row is one target. */
.panel.list .pin { height: var(--_list-h, auto); }
.panel:is(.list, .steps) .phead { padding-bottom: 12px; margin-bottom: 0; border-bottom: 1px solid var(--_border); }
.panel .stops { list-style: none; margin: 0; padding: 0; } .panel .stops li:first-child { border-top: 0; }
.panel .stops li { position: relative; margin: 0 -16px; padding: 14px 16px; border-top: 1px solid var(--_border); }
.panel .stops li:has(button:hover) { background: var(--_grey); } .panel .stops li:has(button[aria-pressed='true']) { background: var(--_tint); }
:host(.narrow) .panel .stops li { margin: 0; padding-left: 0; padding-right: 0; }
.stops button { display: block; width: 100%; border: 0; border-radius: 0; padding: 0; background: none; text-align: left; font-size: calc(13px + var(--_up, 0px)); line-height: 1.5; }
.stops button::after { content: ''; position: absolute; inset: 0; }
.stops button:focus-visible { outline: none; } .stops button:focus-visible::after { outline: 2px solid var(--_accent); outline-offset: -2px; }
.stops b { display: block; font-weight: 600; } .stops b + span { display: block; margin-top: 4px; color: var(--_muted); }
.panel .stops .links { position: relative; z-index: 1; width: fit-content; margin: 8px 0 0; gap: 4px 12px; }
.panel .stops ~ h4 { margin: 24px 0 8px; }
.panel .phead + .same { margin-top: 12px; }
.panel .plain { list-style: none; padding: 0; } .panel .plain li { margin: 4px 0; }
:host(.compact) .tour { align-items: stretch; gap: 4px; }
`

// ---------------------------------------------------------------------------------------------
// Component

class CalmviewMap extends (globalThis.HTMLElement || class {}) {
  static get observedAttributes() {
    return ['src', 'theme', 'audience', 'view', 'flow', 'diff', 'option']
  }

  constructor() {
    super()
    this.attachShadow({ mode: 'open' })
    this.s = { audience: null, node: null, edge: null, flow: null, step: 0, open: new Set(), squash: { on: new Set(), off: new Set() }, protocols: false, infra: false, diff: 'tour', at: 'now', flowAt: 'now', stop: 0, spot: null, changes: true, branch: true, flowChanges: true, details: true, stepDetails: false, allSteps: false, unfold: new Map() }
    this.m = null
    this._openIn = {} // by tab of a map with changes (see setDiff)
    // The direction the map had last, across models, so a new choice turns it only when needed.
    this._lastDir = null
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
        <div class="row">
          <div class="difftabs" part="difftabs" role="group" aria-label="How to show the changes" hidden></div>
          <div class="title" part="title breadcrumbs"></div>
          <div class="flow">
            <div class="seqnav" part="step-nav" role="group" aria-label="Steps" hidden></div>
            <div class="pick"><button type="button" class="start" part="flow-start" data-go="__start" hidden></button><select class="flows" part="flow-select" aria-label="Step through a flow"></select><button type="button" class="exit" part="flow-exit" data-go="__exit-flow" aria-label="Exit flow" title="Exit flow (Esc)">${CROSS}</button></div>
          </div>
        </div>
        <div class="row">
          <p class="context" part="context"></p>
          <div class="show">
            <select class="aud" part="audience-select" aria-label="Audience" title="Who this view is for" hidden></select>
            <div class="sides flowsides" role="group" aria-label="Point in time" hidden></div>
            <div class="toggles" part="toggles" role="group" aria-label="Show on the diagram">
              <button type="button" class="collapse" hidden><span>Collapse all</span><span>Expand all</span></button>
              <button type="button" data-t="changes" aria-pressed="true" title="Mark what was added, changed and removed" hidden>Changes</button>
              <button type="button" data-t="details" aria-pressed="true" title="Show the details side panel" hidden>Details</button>
              <button type="button" data-t="infra" aria-pressed="false" title="Show databases and message brokers">Infrastructure</button>
              <button type="button" data-t="protocols" aria-pressed="false" title="Show protocols on connections and flow steps">Protocols</button>
            </div>
          </div>
        </div>
        <div class="diffbar" part="diffbar" hidden></div>
      </div>
      <div class="body">
        <div class="col">
          <div class="heads" hidden><svg role="group" aria-label="Lifelines"></svg></div>
          <div class="pwrap"><div class="pphase" aria-hidden="true"></div></div>
          <div class="stage" part="canvas"><svg role="group"></svg><div class="tip" role="tooltip" popover="manual"></div></div>
        </div>
        <div class="resize" role="separator" aria-orientation="vertical" aria-label="Resize details panel" title="Drag to resize, double-click to reset" tabindex="0" hidden></div>
        <aside class="panel" part="panel" hidden></aside>
        <aside class="card" part="card" aria-label="Details" hidden></aside>
      </div>
      <div class="tail" aria-hidden="true"></div>`
    const $ = (q) => this.shadowRoot.querySelector(q)
    this.$ = { difftabs: $('.difftabs'), diffbar: $('.diffbar'), flowsides: $('.flowsides'), bar: $('.bar'), title: $('.title'), seqnav: $('.seqnav'), pick: $('.pick'), start: $('.start'), flows: $('.flows'), flowctl: $('.flow'), aud: $('.aud'), ctx: $('.context'), heads: $('.heads'), hsvg: $('.heads svg'), pphase: $('.pphase'), stage: $('.stage'), svg: $('.stage svg'), panel: $('.panel'), card: $('.card'), tail: $('.tail'), resize: $('.resize'), tip: $('.tip'), toggles: $('.toggles[part]'), collapse: $('.collapse'), body: $('.body') }

    // Each on its own, since on a phone the step buttons sit outside the toolbar.
    for (const el of [this.$.seqnav, this.$.pick]) el.addEventListener('click', (e) => this.onGo(e))
    this.$.toggles.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-t]')
      if (!b) return
      const t = this.toggleKey(b)
      this.s[t] = !this.s[t]
      this.update()
    })
    this.$.collapse.addEventListener('click', () => this.toggleAll())
    this.$.aud.addEventListener('change', () => {
      // Stay in the open flow when the new view has it too. Views drop, merge and renumber steps,
      // so start it again from the first step.
      const flow = this.s.flow
      this.setAudience(this.$.aud.value || null)
      if (flow && this.m.flows.some((f) => f.id === flow)) Object.assign(this.s, { flow, step: 0 })
      this.update()
    })
    this.$.flows.addEventListener('change', () => {
      this.openFlow(this.$.flows.value || null)
      this.update()
    })
    this.$.svg.addEventListener('click', (e) => this.onCanvasClick(e))
    this.$.svg.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-id],[data-edge],[data-step],[data-fold]')) {
        e.preventDefault()
        this.onCanvasClick(e)
      }
    })
    this.$.hsvg.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-squash]')) {
        e.preventDefault()
        this.onCanvasClick(e)
      }
    })
    // A flow's lifeline heads live in their own strip (pinned while stepping a long flow): same clicks
    // and tips as the diagram, and it follows the diagram when that scrolls sideways.
    this.$.hsvg.addEventListener('click', (e) => this.onCanvasClick(e))
    this.$.hsvg.addEventListener('pointerover', (e) => this.showTip(e))
    this.$.hsvg.addEventListener('pointermove', (e) => this.moveTip(e))
    this.$.hsvg.addEventListener('pointerout', () => this.hideTip())
    this.$.stage.addEventListener('scroll', () => {
      this.$.heads.scrollLeft = this.$.stage.scrollLeft
      this.markMore()
      this.placeCard(true)
      this.pinPhase()
    }, { passive: true })
    // The pinned phase follows whatever scrolls the page: the window or a box around the map.
    this._onScroll = () => this.pinPhase()
    document.addEventListener('scroll', this._onScroll, { capture: true, passive: true })
    // Clicking it goes to the phase's first step, as its heading in the diagram does.
    this.$.pphase.addEventListener('click', () => {
      const at = Number(this.$.pphase.dataset.step)
      if (!Number.isFinite(at)) return
      this.s.step = at
      this._shownStep = null
      this.update()
    })
    this.$.svg.addEventListener('pointerover', (e) => {
      const el = !this.s.flow && e.target.closest('.node, .edge')
      this.light(el ? (el.dataset.edge ? { edge: el.dataset.edge } : { id: el.dataset.id }) : null)
      this.showTip(e)
    })
    this.$.svg.addEventListener('pointerleave', () => this.light(null))
    this.$.svg.addEventListener('pointermove', (e) => this.moveTip(e))
    this.$.svg.addEventListener('pointerout', () => this.hideTip())
    this.$.panel.addEventListener('click', (e) => this.onPanelClick(e))
    for (const el of [this.$.difftabs, this.$.diffbar, this.$.flowsides]) el.addEventListener('click', (e) => this.onDiffbar(e))
    this.$.card.addEventListener('click', (e) => this.onCardClick(e))
    this.initResize()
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
    // Whether a flow counts as long depends on the window's height too.
    this._onResize = () => this.fit()
    window.addEventListener('resize', this._onResize, { passive: true })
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
    this._onScroll && document.removeEventListener('scroll', this._onScroll, { capture: true })
    this._onResize && window.removeEventListener('resize', this._onResize)
    this._mo && this._mo.disconnect()
    this._mq && this._mq.removeEventListener('change', this._onTheme)
    this._onHash && window.removeEventListener('hashchange', this._onHash)
  }

  attributeChangedCallback(name) {
    if (!this.$) return
    if (name === 'src' || name === 'audience' || name === 'view' || name === 'flow' || name === 'diff') this.load()
    if (name === 'theme') this.applyTheme()
    if (name === 'option' && this.prop) this.setOption(this.getAttribute('option'))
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

  // `keep` is the view to come back to: { state, edge }, from swap().
  async load(keep) {
    // A later load (a quick second swap) wins over one still fetching.
    const token = (this._loadId = (this._loadId || 0) + 1)
    let doc = this._model
    try {
      if (!doc) {
        const inline = this.querySelector('script[type="application/json"]')
        if (inline) doc = JSON.parse(inline.textContent)
        else if (this.getAttribute('src')) doc = await (await fetch(this.getAttribute('src'))).json()
      }
    } catch (err) {
      if (token !== this._loadId) return
      this.$.svg.innerHTML = ''
      this.$.ctx.textContent = `Could not load the architecture model: ${err.message}`
      return
    }
    if (!doc || token !== this._loadId) return
    this.file = this.cmp = this.marks = this.models = this.others = null
    if (isProposals(doc)) doc = this.openProposals(doc, keep)
    else this.prop = null
    if (isChanges(doc)) doc = this.openChanges(doc, doc.opt)
    this.doc = doc
    this.views = viewsOf(doc)
    const fixed = this.getAttribute('audience')
    const asked = this.askedAudience(new URLSearchParams(keep ? keep.state : this.hasAttribute('deep-links') ? location.hash.slice(1) : ''))
    const dflt = this.views.find((v) => v.default) || this.views[0]
    const known = (id) => id && this.views.some((v) => v['unique-id'] === id)
    const pick = known(fixed) ? fixed : asked !== undefined ? asked : dflt ? dflt['unique-id'] : null
    // A picker only when there is a choice; audience="…" pins one view for a page written for that reader.
    const hasFull = this.hasFullView()
    this.$.aud.innerHTML =
      this.views.map((v) => `<option value="${esc(v['unique-id'])}">${esc(v.name || v['unique-id'])}</option>`).join('') +
      (hasFull ? '' : `<option value="">All details</option>`)
    this.$.aud.hidden = !this.views.length || known(fixed)
    this.setAudience(pick)
    if (this.cmp && this.s.diff === 'tour') this.startTour() // pinned with diff="tour"
    if (keep) {
      this.readState(new URLSearchParams(keep.state))
      this.s.edge = keep.edge
    } else this.readHash()
    // A part only another option has keeps its place here, but there is nothing to select.
    if (this.others && this.others.nodes.has(this.s.node)) this.s.node = null
    this.update(false)
  }

  hasFullView() {
    return this.views.some((v) => !Array.isArray(v.keep))
  }
  // The audience a link asks for: a view's id, null for All details, or undefined when it names none there is.
  askedAudience(p) {
    const id = p.get('calmview-audience')
    if (id === '') return this.views.length && !this.hasFullView() ? null : undefined
    return this.views.some((v) => v['unique-id'] === id) ? id : undefined
  }

  setAudience(id) {
    const view = this.views.find((v) => v['unique-id'] === id) || null
    this.s.audience = view ? id : null
    this.m = this.models ? this.models.both : parseModel(applyView(this.doc, view))
    this.$.aud.value = this.s.audience || ''
    // Ids differ between views (hidden nodes, merged connections), so start from the view's opening containers.
    this._openIn = {}
    Object.assign(this.s, { open: this.startOpen(), node: null, edge: null, flow: this.startFlow(), step: 0 })
    this.fillPicker()
  }

  // The flows to pick from. With only one there is nothing to choose, so on the map a plain button names
  // it and opens it (see renderTitle).
  fillPicker() {
    const flows = this.m.flows
    this.$.flows.innerHTML = `<option value="">${PICK_FLOW}</option>` + flows.map((f) => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('')
    this.$.start.textContent = flows.length === 1 ? flows[0].name : ''
    this.$.start.title = flows.length === 1 ? `${PICK_FLOW}: ${flows[0].name}` : ''
    this.$.pick.hidden = !flows.length
  }

  // The picker's slot: the longest flow name in full, up to a cap and a third of a narrow toolbar. The
  // same on the map and in every flow, so nothing beside it moves from one to the other.
  sizePicker() {
    if (!this.m.flows.length) return
    const c = (this._measure ||= document.createElement('canvas').getContext('2d'))
    const bar = getComputedStyle(this.$.bar)
    const [fs, h, px] = ['--_ctl-fs', '--_ctl-h', '--_ctl-px'].map((p) => parseFloat(bar.getPropertyValue(p)))
    c.font = `600 ${fs}px ${getComputedStyle(this).fontFamily}`
    const text = Math.max(...[PICK_FLOW, ...this.m.flows.map((f) => f.name)].map((t) => c.measureText(t).width))
    // Its padding and arrow, then the exit button.
    this.style.setProperty('--_pick-w', `${Math.floor(Math.min((340 * fs) / 13, text + 36 + px + h + 5, this.clientWidth * 0.34))}px`)
  }

  // Room for the longest title and description of the map and every flow, as they wrap at this width, so
  // the toolbar is as tall in all of them. Not on a phone, where it would cost too much of the screen.
  reserveText() {
    const { title, ctx, seqnav } = this.$
    const compact = this.classList.contains('compact')
    const key = compact ? 'compact' : this.clientWidth
    if (this._reserved && this._reserved.m === this.m && this._reserved.key === key) return
    this._reserved = { m: this.m, key }
    for (const p of ['--_title-h', '--_about-h']) this.style.removeProperty(p)
    if (compact || !this.m.flows.length) return
    const was = { title: title.innerHTML, ctx: ctx.textContent, nav: seqnav.hidden, changes: this.classList.contains('changes') }
    this.classList.remove('changes') // which hides both, and they are measured for the flows
    const tallest = (el, texts) => Math.max(...texts.map((t) => ((el.textContent = t), el.getBoundingClientRect().height)))
    const about = tallest(ctx, [this.m.desc, ...this.m.flows.map((f) => f.desc)].map((d) => firstSentence(d, 220)))
    const span = document.createElement('span')
    title.replaceChildren(span)
    span.className = 'here'
    const titleHeight = (text) => ((span.textContent = text), title.getBoundingClientRect().height)
    seqnav.hidden = true
    const mapName = titleHeight(this.m.name)
    // A flow's title has the step buttons beside it.
    if (!seqnav.innerHTML) seqnav.innerHTML = stepButtons('1 / 10')
    seqnav.hidden = false
    const name = Math.max(mapName, ...this.m.flows.map((f) => titleHeight(f.name)))
    title.innerHTML = was.title
    ctx.textContent = was.ctx
    seqnav.hidden = was.nav
    this.classList.toggle('changes', was.changes)
    this.style.setProperty('--_title-h', `${Math.ceil(name)}px`)
    this.style.setProperty('--_about-h', `${Math.ceil(about)}px`)
  }

  // On a phone the step buttons leave the toolbar for a row of their own above the diagram, so they can
  // pin there while the rest scrolls away.
  placeSteps() {
    const compact = this.clientWidth < COMPACT
    this.classList.toggle('compact', compact)
    this.classList.toggle('tight', this.clientWidth < TIGHT)
    this.classList.toggle('roomy', this.clientWidth >= ROOMY && this.maxScale() > 1)
    const nav = this.$.seqnav
    if (compact === (nav.parentNode !== this.$.flowctl)) return
    if (compact) this.$.body.before(nav)
    else this.$.flowctl.prepend(nav)
  }

  // The part of the toolbar that pins with pin-steps.
  pinnedBar() {
    return this.classList.contains('compact') ? this.$.seqnav : this.$.bar
  }

  // ---- two points in time (a changes file): which side is on screen, and which model draws it

  // Reads a changes file: what changed, and one model per side. All of them hold the same parts and
  // connections, so every side lays out the same and nothing moves between them; they differ in whose
  // flows they have. Returns the document to load.
  openChanges(file, opt) {
    this.file = file
    this.cmp = opt ? opt.cmp : readChanges(file)
    this.models = {}
    let doc
    for (const side of ['then', 'now', 'both']) {
      const g = mergeModels(file, this.cmp, side, opt && this.prop.union)
      this.models[side] = parseModel(g.doc)
      this.marks = { nodes: g.nodes, edges: g.edges }
      this.others = g.others || null
      doc = g.doc
    }
    this.stops = stopsOf(file, this.cmp)
    this._opened = new Set() // flows whose changed steps have been unfolded once
    const fixed = this.getAttribute('diff')
    // With nothing to walk through, it opens on the map. A proposal's options take the tabs' place, on the map.
    this._firstDiff = this.stops.length && !opt ? DIFFS[0][0] : 'all'
    if (opt) {
      this.s.diff = 'all'
      return doc
    }
    this.s.diff = DIFFS.some(([id]) => id === fixed) ? fixed : this._firstDiff
    return doc
  }

  // Reads a proposals file and opens one option, as a changes file whose parts all options share. The option is
  // the one the reader picked, else calmview-option in the link, else option="…", else the first.
  openProposals(doc, keep) {
    if (!this.prop || this.prop.doc !== doc) {
      const { options, union, problems } = proposalOptions(doc)
      const marked = new Set([...union.nodes.keys()].filter((id) => options.some((o) => !o.cmp.B.N.has(id) || (o.cmp.nodes.get(id) && o.cmp.nodes.get(id).status !== 'reworded'))))
      this.prop = { doc, options, union, problems, marked, flows: optionFlows(doc.base, options), current: null }
    }
    const P = this.prop
    const known = (id) => (id && P.options.some((o) => o.id === id) ? id : null)
    const hash = (q) => new URLSearchParams(q).get('calmview-option')
    const id =
      known(this._option) ||
      known(keep && hash(keep.state)) ||
      known(this.hasAttribute('deep-links') ? hash(location.hash.slice(1)) : null) ||
      known(this.getAttribute('option')) ||
      P.options[0].id
    this._option = null
    P.current = id
    const opt = P.options.find((o) => o.id === id)
    return { ...opt.file, opt }
  }
  // Switches to another option, keeping the place: the same parts are where they were, so only the marks change.
  setOption(id) {
    if (!this.prop || this.prop.current === id) return
    this._option = id
    this.swap(this._model).then(() => this.writeHash())
    this.dispatchEvent(new CustomEvent('calmview-option', { detail: { id }, bubbles: true, composed: true }))
  }
  get option() {
    return this.prop ? this.prop.current : null
  }
  set option(id) {
    this.setOption(id)
  }

  // Whose side the diagram shows: 'then', 'now', or 'both' for now with what is gone put back and marked.
  side() {
    if (!this.cmp) return null
    const s = this.s
    const status = s.flow && (this.cmp.flows.get(s.flow) || {}).status
    // Only a flow that changed has two sides to switch between. Any other shows as it is, and one that is gone
    // as it was, with or without its marks.
    if (s.flow ? status === 'changed' && s.flowAt === 'then' : s.diff === 'all' && s.at === 'then') return 'then'
    return this.changesOn() || status === 'removed' ? 'both' : 'now'
  }
  // Whether changes are marked in what is on screen: a flow and the map each have their own toggle. The map's
  // is only there for All changes; the walkthrough always marks them.
  changesOn() {
    const s = this.s
    return s.flow ? s.flowChanges : s.diff === 'tour' || s.changes
  }
  // Picks the model for what is about to be drawn. Switching sides in a flow stays at the same point of it.
  pickModel() {
    if (!this.cmp) return
    const s = this.s
    // A flow opens on the side the map shows, and then has its own: switching it leaves the map's alone.
    if (s.flow !== this._flowWas) {
      this._flowWas = s.flow
      s.flowAt = s.diff === 'all' ? s.at : 'now'
    }
    const next = this.models[this.side()]
    if (next !== this.m) {
      const f = this.curFlow()
      const at = f && f.steps[s.step] ? f.steps[s.step].pair : 0
      this.m = next
      if (s.flow) this.goPair(at)
      if (s.node && !next.N.has(s.node)) s.node = null
      this.fillPicker()
    }
    // A changed flow opens with its changed steps showing, however deep they are.
    if (s.flow && !this._opened.has(s.flow)) {
      this._opened.add(s.flow)
      const full = this.fullFlow()
      const set = new Set(s.unfold.get(s.flow) || [])
      for (const st of full.steps) if (st.change) for (let p = st.parent; p >= 0; p = full.steps[p].parent) set.add(full.steps[p].num)
      const cur = this.curFi()
      s.unfold.set(s.flow, set)
      this.goStep(cur)
    }
  }
  goPair(pair) {
    const full = this.fullFlow()
    let fi = 0
    for (const st of full.steps) if (st.pair <= pair) fi = st.fi
    this.goStep(fi)
  }

  // Not on the side on screen: the place is kept, but nothing is drawn there. A container takes its parts with it.
  gone(id) {
    const side = this.side()
    if (!side) return false
    const off = (x) => {
      // Another option's part keeps its place in this one, empty.
      if (this.others && this.others.nodes.has(x)) return true
      const m = this.marks.nodes.get(x)
      return side !== 'both' && !!m && !!m.side && m.side !== side
    }
    if (this.m.path(id).some(off)) return true
    const n = this.m.N.get(id)
    return !!n.meta['category-group'] && n.children.every(off)
  }
  edgeGone(e) {
    if (this.others && this.others.rels.has(e.relId)) return true
    const m = this.marks.edges.get(e.id)
    if (!m || !m.side) return false
    return this.side() !== 'both' && m.side !== this.side()
  }
  // Takes what isn't on this side out of a view laid out for both.
  trim(view) {
    if (!this.cmp) return view
    view.ids = view.ids.filter((id) => !this.gone(id))
    view.frames = view.frames.filter((f) => !this.gone(f.id))
    view.links = view.links.map((l) => ({ ...l, edges: l.edges.filter((e) => !this.edgeGone(e)) })).filter((l) => l.edges.length && !this.gone(l.a) && !this.gone(l.b))
    return view
  }

  // The map has a panel that lists the changes, where there is room for one and it says more than the view does.
  listsChanges() {
    return !!this.cmp && this.s.diff === 'all'
  }
  // ---- one change at a time: the stop of the walkthrough, or the one picked from the list of changes
  stop() {
    const s = this.s
    if (!this.cmp || s.flow) return null
    const i = s.diff === 'tour' ? s.stop : s.spot
    return i == null ? null : this.stops[i] || null
  }
  focused() {
    const st = this.stop()
    if (!st) return null
    if (this._focus && this._focus.st === st && this._focus.m === this.m) return this._focus
    return (this._focus = this.focusOf(st))
  }
  // The parts and connections a stop is about, in the model on screen.
  focusOf(st) {
    const nodes = new Set(st.ids.filter((id) => this.m.N.has(id)))
    const edges = new Set(st.edges.flatMap((id) => [id, id.replace(/::/g, '--') + THEN]))
    for (const e of this.m.edges) {
      const m = this.marks.edges.get(e.id)
      if (m && (nodes.has(e.src) || nodes.has(e.dst) || edges.has(e.relId))) edges.add(e.id)
    }
    const ends = new Set(nodes)
    for (const e of this.m.edges) if (edges.has(e.id)) ends.add(e.src).add(e.dst)
    return { st, m: this.m, nodes: ends, edges }
  }
  // On a map wider than the page, scrolls sideways to what the stop is about, only as far as it takes.
  showStop() {
    const st = this.stop()
    if (st === this._shownStop) return
    this._shownStop = st
    const f = this.focused()
    const { stage, svg } = this.$
    if (!f || stage.scrollWidth <= stage.clientWidth + 1) return
    const main = new Set(st.ids.length ? st.ids : f.nodes)
    const rs = [...svg.querySelectorAll('.node')].filter((el) => main.has(el.dataset.id)).map((el) => el.getBoundingClientRect())
    if (!rs.length) return
    const box = stage.getBoundingClientRect()
    const left = Math.min(...rs.map((r) => r.left)) - box.left - 16
    const right = Math.max(...rs.map((r) => r.right)) - box.left + 16
    const by = left < 0 || right - left > box.width ? left : right > box.width ? right - box.width : 0
    if (by) stage.scrollTo({ left: stage.scrollLeft + by, behavior: reducedMotion() ? 'auto' : 'smooth' })
  }
  // Goes to a stop, opening whatever is closed around what it is about.
  goStop(i) {
    const s = this.s
    if (s.diff === 'tour') s.stop = Math.min(Math.max(0, i), this.stops.length - 1)
    else s.spot = s.spot === i ? null : i
    s.node = s.edge = null
    const f = this.focused()
    if (f) s.open = new Set([...s.open, ...this.around(f)])
  }
  around(f) {
    return [...f.nodes].flatMap((id) => this.m.path(id).slice(0, -1))
  }
  // The walkthrough opens with every container any of its stops needs, so the map is laid out once and stays
  // put: from stop to stop only what is lit changes.
  startTour() {
    this.s.open = new Set(this.stops.flatMap((st) => this.around(this.focusOf(st))))
    this.goStop(this.s.stop || 0)
  }
  setDiff(id) {
    const s = this.s
    if (s.diff === id || !DIFFS.some(([d]) => d === id)) return
    Object.assign(s, { node: null, edge: null, spot: null })
    // Each tab keeps the containers that were open in it, for when the reader comes back to it.
    this._openIn[s.diff] = s.open
    s.diff = id
    const kept = this._openIn[id]
    s.open = kept || this.startOpen()
    if (id === 'tour') kept ? this.goStop(s.stop || 0) : this.startTour()
  }

  // The toolbar's last part, on the map: how to show the changes, which side, and in the walkthrough the stop.
  renderDiffbar() {
    const { difftabs, diffbar, flowsides } = this.$
    const s = this.s
    // The tabs are about the map, so a flow has none. One that changed keeps the switch between its two sides.
    const twoSided = !!this.cmp && !!s.flow && (this.cmp.flows.get(s.flow) || {}).status === 'changed'
    diffbar.hidden = !this.cmp || !!s.flow
    this.classList.toggle('changes', !diffbar.hidden)
    flowsides.hidden = !twoSided
    if (!this.cmp) return
    const btn = (act, id, text, on, title) => `<button type="button" data-act="${act}" data-id="${id}" aria-pressed="${on}"${title ? ` title="${esc(title)}"` : ''} data-text="${esc(text)}">${esc(text)}</button>`
    const P = this.prop
    const cur = P && P.options.find((o) => o.id === P.current)
    const nowText = cur ? `With ${(/^([A-Z0-9]{1,3})[:.]\s/.exec(cur.name) || [, 'this option'])[1]}` : 'Now'
    const sides = (at) => btn('at', 'then', P ? 'Today' : 'Then', at === 'then', P ? 'The base, as it is' : '') + btn('at', 'now', nowText, at !== 'then', cur ? cur.name : '')
    if (twoSided) this.redraw(flowsides, sides(s.flowAt))
    // A proposal's options are the tabs; the map shows one at a time. They stay over a flow too, above its title,
    // so a flow can be compared option by option without leaving it.
    const options = () => P.options.map((o) => btn('option', o.id, o.name, o.id === P.current, firstSentence(o.summary) || o.name)).join('')
    this.classList.toggle('flowopts', !!s.flow && !!P && P.options.length > 1)
    if (s.flow) {
      difftabs.hidden = !this.classList.contains('flowopts')
      difftabs.setAttribute('aria-label', 'Options')
      if (!difftabs.hidden) this.redraw(difftabs, options())
      return
    }
    // A tab per way of showing changes, and under them the controls of the one that is open.
    difftabs.hidden = P ? P.options.length < 2 : this.hasAttribute('diff')
    difftabs.setAttribute('aria-label', P ? 'Options' : 'How to show the changes')
    this.redraw(difftabs, P ? options() : DIFFS.map(([id, text, title]) => btn('diff', id, text, s.diff === id, title)).join(''))
    const point = s.diff === 'all' ? `<div class="sides" role="group" aria-label="Point in time">${sides(s.at)}</div>` : ''
    let tour = ''
    if (s.diff === 'tour') {
      const st = this.stops[s.stop || 0]
      const i = s.stop || 0
      tour = st
        ? `<div class="tour"><div class="tour-text" aria-live="polite">${this.stops.map((x, k) => `<div${k === i ? ' class="on"' : ''}><p>${leadOf(x.text)}</p>${this.stopLinks(x)}</div>`).join('')}</div><div class="seqnav" role="group" aria-label="Changes">${stepButtons(`${i + 1} / ${this.stops.length}`, i === 0, i === this.stops.length - 1)}</div></div>`
        : `<p class="muted">Nothing to walk through: the architecture is the same.</p>`
    }
    this.redraw(diffbar, `<div class="diffrow">${point}${tour}</div>`)
  }
  // Puts new buttons in a bar, only when they differ. If one of the old ones had the focus, its successor gets it.
  redraw(bar, html) {
    if (bar._html === html) return
    bar._html = html
    const at = bar.contains(this.shadowRoot.activeElement) && this.shadowRoot.activeElement
    const label = at && at.getAttribute('aria-label')
    bar.innerHTML = html
    if (at) (label ? bar.querySelector(`[aria-label="${label}"]:not(:disabled)`) : bar.querySelector(`[data-act="${at.dataset.act}"][data-id="${at.dataset.id}"]`))?.focus({ preventScroll: true })
  }
  onDiffbar(e) {
    const b = e.target.closest('[data-act], [data-go]')
    if (!b) return
    e.preventDefault()
    const { act, id, go } = b.dataset
    if (go) this.goStop((this.s.stop || 0) + (go === '__next' ? 1 : -1))
    else if (act === 'diff') this.setDiff(id)
    else if (act === 'option') return this.setOption(id)
    else if (act === 'at') this.s[this.s.flow ? 'flowAt' : 'at'] = id
    else if (act === 'flow') this.openFlow(id)
    this.update()
  }

  // The containers the map opens with: the view="…" attribute, else metadata.start (which applyView
  // sets from the audience view's own start), opened in place along with every container around it.
  // Anything that isn't a container in the current view opens nothing.
  startOpen() {
    if (!this.m) return new Set()
    const set = new Set()
    for (const id of [this.getAttribute('view'), this.m.meta.start]) {
      if (id && this.m.N.has(id) && this.m.N.get(id).children.length) {
        for (const p of this.m.path(id)) set.add(p)
        break
      }
    }
    // A proposal opens every container that holds a change in any option, so every option's changes show and
    // switching options opens or closes nothing.
    if (this.prop) for (const p of this.optionsOpen()) set.add(p)
    return set
  }
  optionsOpen() {
    const set = new Set()
    const M = this.models.both
    const around = (id) => (M.N.has(id) ? M.path(id).slice(0, -1) : [])
    for (const o of this.prop.options) {
      for (const [id, c] of o.cmp.nodes) if (c.status !== 'reworded') for (const p of around(id)) set.add(p)
      for (const [, c] of o.cmp.edges) {
        if (c.status === 'reworded') continue
        const e = c.after || c.before
        const b = around(e.dst)
        for (const p of around(e.src)) if (b.includes(p)) set.add(p)
        // A connection between two containers' parts is drawn when both ends are: open the containers of both.
        for (const p of [...around(e.src), ...b]) set.add(p)
      }
    }
    return set
  }

  // The flow the embed opens on: the flow="…" attribute, when the current view has that flow.
  startFlow() {
    const f = this.getAttribute('flow')
    return f && this.m && this.m.flows.some((x) => x.id === f) ? f : null
  }

  // Opens the containers around a node, so it is on screen.
  reveal(id) {
    if (id && this.m.N.has(id)) for (const p of this.m.path(id).slice(0, -1)) this.s.open.add(p)
  }

  // ---- the view as a string, for the URL hash and for hosts
  get state() {
    return this.m ? this.stateParams().toString() : ''
  }
  set state(v) {
    if (!this.m) return
    // Another option of a proposal is another model: open it in that place.
    const o = this.prop && new URLSearchParams(v).get('calmview-option')
    if (o && o !== this.prop.current && this.prop.options.some((x) => x.id === o)) {
      this._option = o
      this.load({ state: String(v), edge: null })
      return
    }
    this.readState(new URLSearchParams(v))
    if (this.others && this.others.nodes.has(this.s.node)) this.s.node = null
    this.update(false)
  }
  swap(model) {
    const keep = this.m ? { state: this.state, edge: this.s.edge } : undefined
    this._model = model
    return this.load(keep)
  }
  set touched(v) {
    this._touched = v
    if (this.m) this.update(false)
  }
  get touched() {
    return this._touched || null
  }
  // The changed files of a part, when they are to be marked. A map with changes of its own marks only those.
  touchedFiles(id) {
    if (this.cmp || !this._touched || !this.s.branch || !this.m.N.has(id)) return []
    return (this.m.N.get(id).from || []).flatMap((x) => this._touched.parts[x] || [])
  }
  // What is selected, as the model file names it.
  get selection() {
    const s = this.s
    if (s.flow) {
      const f = this.curFlow()
      const st = f && f.steps[s.step]
      return { id: s.flow, ...(st ? { step: st.at } : {}) }
    }
    const n = s.node && this.m.N.get(s.node)
    if (n) return n.from ? { id: n.from[0] } : null
    const t = s.edge && this.view && this.view.strands && this.view.strands.find((x) => x.key === s.edge)
    return t ? { id: t.links[0].edges[0].from[0] } : null
  }
  select(id, step) {
    const { m, s } = this
    if (!m) return false
    s.spot = null
    if (m.flows.some((f) => f.id === id)) {
      if (s.flow !== id) this.openFlow(id)
      this.pickModel()
      const full = this.fullFlow()
      const st = step != null && full.steps.find((x) => x.at === step)
      if (st) this.showStep(full, st)
      this.update()
      return true
    }
    const has = (x) => x.from && x.from.includes(id)
    const group = (m.rels.get(id) || {})['relationship-type']
    const held = group && (group['composed-of'] || group['deployed-in'])
    const n = m.N.get(held ? held.container : id) || [...m.N.values()].find((x) => has(x) || x.interfaces.some((i) => i['unique-id'] === id))
    const e = !n && m.edges.find(has)
    if (!n && !e) return false
    const ids = n ? [n.id] : [e.src, e.dst]
    Object.assign(s, { flow: null, node: n || e.src === e.dst ? ids[0] : null, edge: null })
    for (const x of ids) {
      this.reveal(x)
      if (m.path(x).some((p) => !this.shown(p))) s.infra = true
    }
    this.update()
    if (!s.node) {
      // Which arrow stands for it is only known once the map is drawn.
      const t = this.view.strands.find((x) => x.links.some((l) => l.edges.includes(e)))
      if (!t) return false
      s.edge = t.key
      this.update()
    }
    return true
  }
  // Tells the host the view changed, once per change.
  tellState() {
    const selection = this.selection
    const key = JSON.stringify([this.state, this.s.edge, selection])
    if (key === this._told) return
    this._told = key
    const view = this.views.find((v) => v['unique-id'] === this.s.audience)
    this.ask('state', { state: this.state, audience: this.s.audience, audienceName: view ? view.name || view['unique-id'] : this.views.length ? 'All details' : '', selection })
  }
  // Fires calmview-<name>; false when the host cancelled it.
  ask(name, detail) {
    return this.dispatchEvent(new CustomEvent(`calmview-${name}`, { bubbles: true, composed: true, cancelable: true, detail }))
  }

  readHash() {
    if (!this.hasAttribute('deep-links') || !this.m) return false
    return this.readState(new URLSearchParams(location.hash.slice(1)))
  }
  readState(p) {
    if (![...p.keys()].some((k) => k.startsWith('calmview-'))) return false
    const aud = this.askedAudience(p)
    if (!this.getAttribute('audience') && aud !== undefined && aud !== this.s.audience) this.setAudience(aud)
    const id = (k) => {
      const v = p.get(k)
      return v && this.m.N.has(v) ? v : null
    }
    if (this.cmp) {
      // A link to the map's Then side can only mean All changes.
      const d = p.get('calmview-diff') || (p.get('calmview-at') === 'then' && !p.get('calmview-flow') ? 'all' : '')
      this._openIn = {} // a link says what is open
      if (d && !this.hasAttribute('diff')) this.setDiff(d)
      // Under an open flow it is the flow's side, else the map's.
      this.s[p.get('calmview-flow') ? 'flowAt' : 'at'] = p.get('calmview-at') === 'then' ? 'then' : 'now'
      if (this.s.diff === 'tour') this.goStop((parseInt(p.get('calmview-stop'), 10) || 1) - 1)
    }
    const opened = this.s.open
    this.s.node = id('calmview-node')
    const f = p.get('calmview-flow')
    this.s.flow = f && this.m.flows.some((x) => x.id === f) ? f : null
    if (this.cmp) {
      // Steps are numbered apart on each side, so read the number on the one it was written for.
      this._flowWas = this.s.flow
      this.m = this.models[this.side()]
      this.fillPicker()
    }
    this.readSteps(p.get('calmview-step'), p.get('calmview-unfold'))
    // Containers opened in place on the map; without calmview-open, the opening ones. Older links
    // still work: calmview-view=<id> (a drilled-into level) opens that container and the ones around
    // it, and calmview-expand=1 (Expand all) opens every container.
    this.s.open = p.has('calmview-open') ? new Set((p.get('calmview-open') || '').split(',').filter(Boolean)) : this.cmp ? opened : this.startOpen()
    const view = id('calmview-view')
    if (view && this.m.N.get(view).children.length) for (const c of this.m.path(view)) this.s.open.add(c)
    if (p.get('calmview-expand') === '1') for (const n of this.m.N.values()) if (n.children.length) this.s.open.add(n.id)
    // A linked node is shown: the containers around it open.
    this.reveal(this.s.node)
    // The reader's squashing on top of each flow's own list: "a,-b" squashes a and opens b. Ids this
    // model lacks are kept, so they still apply in a view that has them.
    const sq = (p.get('calmview-squash') || '').split(',').filter(Boolean)
    this.s.squash = { on: new Set(sq.filter((x) => !x.startsWith('-'))), off: new Set(sq.filter((x) => x.startsWith('-')).map((x) => x.slice(1))) }
    return true
  }
  // The open flow's folds and current step, from a link: calmview-unfold lists the unfolded steps (or
  // "all"); calmview-step is the step's number as shown (2.3), and unfolds the steps above it.
  readSteps(stepParam, unfoldParam) {
    const full = this.fullFlow()
    this.s.step = Math.max(0, (parseInt(stepParam, 10) || 1) - 1)
    if (!full || !full.deep) return
    this.s.allSteps = unfoldParam === 'all'
    const set = new Set(unfoldParam && unfoldParam !== 'all' ? unfoldParam.split(',').filter(Boolean) : [])
    this.s.unfold.set(full.id, set)
    const st = full.steps.find((x) => x.num === stepParam) || full.steps.find((x) => x.depth === 1 && x.num === String(this.s.step + 1))
    if (!st) return void (this.s.step = 0)
    this.showStep(full, st)
  }
  // Goes to a step, unfolding the ones above it.
  showStep(full, st) {
    if (full.deep && !this.s.allSteps) {
      const set = this.s.unfold.get(full.id) || new Set()
      for (let q = st.parent; q >= 0; q = full.steps[q].parent) set.add(full.steps[q].num)
      this.s.unfold.set(full.id, set)
    }
    this.goStep(st.fi)
  }
  writeHash() {
    if (!this.hasAttribute('deep-links')) return
    // Keep the page's own hash parts (e.g. a heading anchor, say) exactly
    // as they were; only rewrite the calmview-* keys the map owns.
    const own = /^calmview-(audience|view|node|flow|step|unfold|expand|open|squash|diff|at|stop|option)(=|$)/
    const keep = location.hash.slice(1).split('&').filter((part) => part && !own.test(part))
    const h = [...keep, this.stateParams().toString()].filter(Boolean).join('&')
    const url = location.pathname + location.search + (h ? '#' + h : '')
    // Some hosts (sandboxed frames, data: URLs) refuse URL changes; the map still works, without deep links.
    if (url !== location.pathname + location.search + location.hash)
      try {
        history.replaceState(history.state, '', url)
      } catch {}
  }
  stateParams() {
    const p = new URLSearchParams()
    // Empty for All details, where another view is the one it opens with.
    if (this.views.length && !this.getAttribute('audience')) p.set('calmview-audience', this.s.audience || '')
    if (this.s.node) p.set('calmview-node', this.s.node)
    if (this.prop) p.set('calmview-option', this.prop.current)
    if (this.cmp) {
      if (this.s.diff !== this._firstDiff && !this.hasAttribute('diff')) p.set('calmview-diff', this.s.diff)
      if (this.side() === 'then') p.set('calmview-at', 'then')
      if (this.s.diff === 'tour') p.set('calmview-stop', String((this.s.stop || 0) + 1))
    }
    if (this.s.flow) {
      p.set('calmview-flow', this.s.flow)
      const f = this.curFlow()
      const st = f && f.steps[this.s.step]
      p.set('calmview-step', st ? st.num : String(this.s.step + 1))
      const set = f && f.deep && this.s.unfold.get(f.id)
      if (f && f.deep && this.s.allSteps) p.set('calmview-unfold', 'all')
      else if (set && set.size) p.set('calmview-unfold', [...set].join(','))
    }
    // Written only when it differs from the opening containers; empty when the reader closed them all.
    const start = this.startOpen()
    const same = start.size === this.s.open.size && [...start].every((c) => this.s.open.has(c))
    if (!same && !(this.cmp && this.s.diff === 'tour')) p.set('calmview-open', [...this.s.open].join(','))
    const sq = [...this.s.squash.on, ...[...this.s.squash.off].map((x) => '-' + x)]
    if (sq.length) p.set('calmview-squash', sq.join(','))
    return p
  }

  // Opens a flow at its first step, or with none goes back to the map.
  openFlow(id) {
    Object.assign(this.s, { flow: id, step: 0, node: null, edge: null })
    this._shownStep = null
    this.s.spot = null
  }

  // The step buttons, the exit button and, with a single flow, the button that opens it.
  onGo(e) {
    const b = e.target.closest('button[data-go]')
    if (!b) return
    const go = b.dataset.go
    if (go === '__exit-flow') this.s.flow = null
    else if (go === '__start') this.openFlow(this.m.flows[0].id)
    else if (go === '__prev') this.s.step--
    else if (go === '__next') this.s.step++
    this.update()
  }

  // ---- what changed, as marked on the diagram
  marked() {
    return !!this.cmp && this.changesOn()
  }
  // The part's own change only (all an unsquashed lifeline in the sequence view marks): added, removed or changed.
  dOwn(id) {
    if (!this.marked()) return this.touchedFiles(id).length ? 'changed' : null
    const m = this.marks.nodes.get(id)
    return (m && m.status) || null
  }
  // Closed containers on the map and squashed ones in the sequence view also mark a change somewhere inside.
  dNode(id) {
    if (!this.marked()) return this.dOwn(id) || (this.touchedInside(id) ? 'inside' : null)
    return this.dOwn(id) || (this.marked() && !this.focused() && this.dInside().has(id) ? 'inside' : null)
  }
  touchedInside(id) {
    return !this.cmp && !!this._touched && [...this.m.N.keys()].some((x) => x !== id && this.touchedFiles(x).length && this.m.path(x).includes(id))
  }
  dInside() {
    if (this.m._dInside) return this.m._dInside
    const set = new Set()
    for (const id of this.marks.nodes.keys()) if (this.m.N.has(id)) for (const p of this.m.path(id).slice(0, -1)) set.add(p)
    for (const e of this.m.edges) {
      if (!(this.marks.edges.get(e.id) || {}).status) continue
      const b = this.m.path(e.dst)
      for (const p of this.m.path(e.src)) if (b.includes(p)) set.add(p)
    }
    return (this.m._dInside = set)
  }
  dEdges(es) {
    if (!this.marked()) return null
    const f = this.focused()
    if (f) es = es.filter((e) => f.edges.has(e.id))
    if (!es.length) return 'away'
    const sts = es.map((e) => (this.marks.edges.get(e.id) || {}).status)
    if (sts.every((x) => x === 'added')) return 'added'
    if (sts.every((x) => x === 'removed')) return 'removed'
    return sts.some(Boolean) ? 'changed' : null
  }

  // ---- visibility helpers
  isInfra(id) {
    const n = this.m.N.get(id)
    return INFRA_TYPES.has(n.type) || this.m.brokers.has(id)
  }
  // A group counts as external when every part of it is external (e.g. the systems of one outside party),
  // so it keeps the outer columns and the grey fill.
  isExternal(n) {
    if (n.type === 'actor' || n.meta['view-internal']) return false
    if (n.children.length) return n.children.every((c) => this.isExternal(this.m.N.get(c)))
    if (n.details['detailed-architecture']) return true
    return this.m.anySources ? !(Array.isArray(n.meta.sources) && n.meta.sources.length) : false
  }
  shown(id) {
    // On a proposal, a part any option changes is shown in every option, so all of them lay out the same.
    const changed = this.cmp && (this.marks.nodes.has(id) || (!!this.prop && this.prop.marked.has(id)))
    return this.s.infra || changed || !this.isInfra(id)
  }

  // ---------------------------------------------------------------------------------------------
  // Views

  // The map: every top-level box, with the open containers drawn in place.
  buildLevel() {
    const { N, edges, roots } = this.m
    const ids = roots.filter((id) => this.shown(id))
    // Inside a container opened in place, a connection runs on to the part it reaches, as deep as
    // the open containers go. The layout uses the links between the top-level boxes; the drawing these.
    const deep = (id) => {
      const p = this.m.path(id)
      let i = 0
      while (this.isOpen(p[i]) && i + 1 < p.length && this.shown(p[i + 1])) i++
      return p[i]
    }
    const agg = new Map()
    const drawn = new Map()
    for (const e of edges) {
      if (!this.shown(e.src) || !this.shown(e.dst)) continue
      const a = this.m.path(e.src)[0]
      const b = this.m.path(e.dst)[0]
      if (!this.shown(a) || !this.shown(b)) continue
      const da = deep(e.src)
      const db = deep(e.dst)
      if (da !== db) {
        const key = `${da}>${db}`
        if (!drawn.has(key)) drawn.set(key, { key, a: da, b: db, edges: [] })
        drawn.get(key).edges.push(e)
      }
      if (a !== b) agg.set(`${a}>${b}`, { a, b })
    }
    const links = [...agg.values()]
    const side = this.outerSides(ids, links)
    const { subs, sizes } = this.sizeBoxes(ids)
    const size = (id) => sizes.get(id)
    // The arrows of an open container may need more room beside its frame (see makeRoom); count it when
    // choosing the direction, or a map that only just fits would end up scrolling.
    const fanned = new Set()
    for (const id of subs.keys()) {
      const out = [...drawn.values()].map((l) => [l.a, l.b].map((x) => this.m.path(x).includes(id) && x !== id)).map(([a, b], i) => (a !== b ? { l: [...drawn.values()][i], a } : null)).filter(Boolean)
      if (!isFan(out.map((x) => (x.a ? x.l.a : x.l.b)))) continue
      for (const x of out) fanned.add(side.get(this.m.path(x.a ? x.l.b : x.l.a)[0]) === 'left' ? 'left' : 'right')
    }
    const L = this.layLevel(this.levelDir(ids, links, size, side, fanned.size * (FAN_PAD + FAN_GAP)), ids, links, size, side)
    // Containers opened in place: a frame each, outermost first, with their parts placed inside.
    const opened = []
    const all = [...ids]
    const place = (id, b) => {
      opened.push({ id, x: b.x, y: b.y, w: b.w, h: b.h })
      const sub = subs.get(id)
      const ox = b.x + (b.w - sub.w) / 2
      const oy = b.y + NEST_TITLE
      for (const k of sub.kids) {
        const kb = sub.box.get(k)
        const abs = { x: ox + kb.x, y: oy + kb.y, w: kb.w, h: kb.h }
        L.box.set(k, abs)
        sizes.set(k, sub.sizes.get(k))
        all.push(k)
        if (sub.subs.has(k)) {
          subs.set(k, sub.subs.get(k))
          place(k, abs)
        }
      }
    }
    for (const id of ids) if (subs.has(id)) place(id, L.box.get(id))
    const view = { kind: 'level', ids: all, framed: new Set(opened.map((f) => f.id)), links: [...drawn.values()], sizes, L, frames: opened }
    this.makeRoom(view)
    return view
  }

  // Room for the arrows to sweep in and out of a frame's exits: FAN_PAD more inside the frame on that side,
  // and FAN_GAP more between it and what lies beyond. Frames side by side on the same side share the shift.
  makeRoom(view) {
    const { L } = view
    const done = new Set()
    const groups = this.fans(view)
    for (const g of groups) {
      if (done.has(g)) continue
      const horiz = g.side === 'L' || g.side === 'R'
      const [ax, dim] = horiz ? ['x', 'w'] : ['y', 'h']
      const after = g.side === 'R' || g.side === 'B'
      const end = (f) => (after ? f[ax] + f[dim] : f[ax])
      const peers = groups.filter((x) => !done.has(x) && x.side === g.side && (x === g || (!this.m.path(x.f.id).includes(g.f.id) && !this.m.path(g.f.id).includes(x.f.id) && x.f[ax] < g.f[ax] + g.f[dim] && g.f[ax] < x.f[ax] + x.f[dim])))
      for (const x of peers) done.add(x)
      const at = (after ? Math.max : Math.min)(...peers.map((x) => end(x.f)))
      const own = new Set(peers.map((x) => x.f.id))
      const around = new Set([...own].flatMap((id) => this.m.path(id).slice(0, -1)))
      const by = FAN_PAD + FAN_GAP
      const boxes = new Map([...view.frames.map((f) => [f, f.id]), ...[...L.box].map(([id, b]) => [b, id])])
      // A box moves with the outermost open frame it is in, so no frame is torn from its parts.
      const open = new Map(view.frames.map((f) => [f.id, { ...f }]))
      const moves = new Map()
      for (const [b, id] of boxes) {
        const path = this.m.path(id)
        const unit = path.some((p) => own.has(p)) ? null : open.get(path.find((p) => open.has(p) && !around.has(p))) || b
        const beyond = unit && (after ? unit[ax] + unit[dim] / 2 > at : unit[ax] + unit[dim] / 2 < at)
        moves.set(b, after ? beyond : !beyond)
      }
      for (const [b, id] of boxes) {
        if (around.has(id)) b[dim] += by
        else if (own.has(id)) {
          b[dim] += FAN_PAD
          if (!after) b[ax] += FAN_GAP
        } else if (moves.get(b)) b[ax] += by
      }
      if (L.routes) for (const pts of L.routes.values()) for (const p of pts) if (p[ax] > at) p[ax] += by
      L[dim] += by
    }
  }

  // ---- containers opened in place on the map (the + before a container's name)
  canOpen(id) {
    const n = this.m.N.get(id)
    return !!n && n.children.some((c) => this.shown(c))
  }
  isOpen(id) {
    return this.s.open.has(id) && this.canOpen(id)
  }

  // The kind a box names on the map, if it is one worth naming. An outside system's is not ours to explain.
  ownKind(n) {
    return NAMED_KINDS.has(n.meta.kind) && n.type !== 'database' && n.type !== 'actor' && !this.isExternal(n) && !this.m.brokers.has(n.id) ? n.meta.kind : null
  }
  // "5 modules" for an open container whose parts, stores and brokers aside, are all of one such kind. It says so
  // once, in place of every part.
  partKinds(id) {
    const { N } = this.m
    const kids = N.get(id).children.filter((c) => this.shown(c) && !this.isInfra(c)).map((c) => N.get(c))
    const kind = kids.length > 1 && this.ownKind(kids[0])
    return kind && kids.every((c) => this.ownKind(c) === kind) ? `${kids.length} ${KIND_PLURALS[kind]}` : null
  }
  kindOn(n) {
    return n.parent && this.isOpen(n.parent) && this.partKinds(n.parent) ? null : this.ownKind(n)
  }

  // The size of each box, and the layout inside the ones that are open: a container opened in place is a
  // block holding its parts' own layout.
  sizeBoxes(ids) {
    const { N } = this.m
    const subs = new Map()
    const sizes = new Map()
    for (const id of ids) {
      if (this.isOpen(id)) {
        const sub = this.nestIn(id)
        subs.set(id, sub)
        sizes.set(id, blockSize(N.get(id), sub, this.partKinds(id)))
      } else sizes.set(id, withKind(nodeSize(N.get(id)), this.kindOn(N.get(id))))
    }
    return { subs, sizes }
  }

  // The parts of a container opened in place, laid out on their own, with its open parts nested the same way.
  nestIn(C) {
    const { N, edges } = this.m
    const kids = N.get(C).children.filter((id) => this.shown(id))
    const { subs, sizes } = this.sizeBoxes(kids)
    const kidSet = new Set(kids)
    const toKid = (id) => this.m.path(id).find((p) => kidSet.has(p))
    const seen = new Set()
    const links = []
    for (const e of edges) {
      if (!this.shown(e.src) || !this.shown(e.dst)) continue
      const a = toKid(e.src)
      const b = toKid(e.dst)
      if (!a || !b || a === b || seen.has(`${a}>${b}`)) continue
      seen.add(`${a}>${b}`)
      links.push({ a, b })
    }
    const L = layered(kids, links, { dir: 'LR', size: (id) => sizes.get(id), gapRank: 56, gapNode: 14 })
    return { ...L, subs, kids, sizes }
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

  // The width the map has to fit. Measure the whole body, not the stage: the details panel narrows
  // the stage while it is open, and the layout must not change when something is selected or deselected.
  mapWidth() {
    const body = this.$.stage.closest('.body')
    return Math.max(320, ((body && body.clientWidth) || this.clientWidth || 800) - 24)
  }

  layLevel(dir, ids, links, size, side) {
    const wide = this.s.protocols ? 40 : 0 // room for labels between columns
    return layered(ids, links, { side, dir, size, gapRank: dir === 'LR' ? 64 + wide : 44 + wide / 2 })
  }

  // The level's direction: left to right, unless that would not fit the width even shrunk as far as a
  // map goes (MAP_MIN_SCALE), so it would scroll sideways, and top to bottom fits better. Checked on every
  // draw, so opening a container that makes the map too wide turns it, and anything that leaves left to
  // right fitting (selecting a node, opening a container that still fits) never does. A level that went
  // top to bottom turns back only once left to right fits with room to spare (MAP_MIN_SCALE + 0.1), so a
  // width or a container near the edge doesn't flip it back and forth.
  levelDir(ids, links, size, side, extra = 0) {
    const avail = this.mapWidth()
    const fit = (dir) => Math.min(1, avail / Math.max(1, this.layLevel(dir, ids, links, size, side).w + (dir === 'LR' ? extra : 0)))
    const lr = fit('LR')
    const dir = this._lastDir === 'TB' ? (lr >= MAP_MIN_SCALE + 0.1 ? 'LR' : 'TB') : lr < MAP_MIN_SCALE && fit('TB') > lr ? 'TB' : 'LR'
    this._lastDir = dir
    return dir
  }

  // The containers drawn as one lifeline in this flow: the reader's choice for it, else the flow's own list.
  // The reader's choices are not tied to one flow, so they hold across flows, audiences and both
  // sides of a change: a band squashed or opened stays that way wherever it shows up.
  squashed(flow) {
    const { on, off } = this.s.squash
    return new Set([...(flow.squash || []), ...on].filter((id) => !off.has(id) && this.m.N.has(id) && this.m.N.get(id).children.length))
  }

  // Folding: a flow with depth opens with its depth-1 steps only. A step's children show when it is
  // unfolded (kept by step number, per flow) or All steps is on. The view draws the flow returned
  // here, with only the steps on screen and its phases moved onto them; s.step indexes it.
  fullFlow() {
    return (this.s.flow && this.m.flows.find((f) => f.id === this.s.flow)) || null
  }
  curFlow() {
    return this.shownFlow(this.fullFlow())
  }
  shownFlow(full) {
    if (!full || !full.deep) return full
    const open = this.s.allSteps ? null : this.s.unfold.get(full.id) || new Set()
    const shown = (st) => {
      for (let p = st.parent; p >= 0; p = full.steps[p].parent) if (open && !open.has(full.steps[p].num)) return false
      return true
    }
    const steps = full.steps.filter(shown).map((st) => ({ ...st, open: !open || open.has(st.num) }))
    const phases = []
    for (const p of full.phases) {
      const a = steps.findIndex((st) => st.fi >= p.at)
      if (a < 0 || (phases.length && a <= phases[phases.length - 1].at)) continue
      phases.push({ ...p, at: a })
    }
    return { ...full, steps, phases }
  }
  // Makes the step at full index fi current, or the nearest step above it on screen.
  goStep(fi) {
    const full = this.fullFlow()
    const f = this.curFlow()
    if (!full || fi == null) return
    for (let x = fi; x >= 0; x = full.steps[x].parent) {
      const i = f.steps.findIndex((st) => st.fi === x)
      if (i >= 0) return void (this.s.step = i)
    }
    this.s.step = 0
  }
  curFi() {
    const f = this.curFlow()
    return f && f.steps[this.s.step] ? f.steps[this.s.step].fi : 0
  }
  // Details is one button for two panels: the list of changes, shown from the start, and a flow
  // step's details, hidden until asked for so that opening a flow doesn't shift the diagram.
  // Changes is two settings as well: hiding the marks in a flow leaves them on the map, and the other way round.
  toggleKey(b) {
    if (b.dataset.t === 'changes' && !this.cmp) return 'branch'
    return (this.s.flow && { details: 'stepDetails', changes: 'flowChanges' }[b.dataset.t]) || b.dataset.t
  }
  // A step's details mark: shows that step's details, or hides them when they are the ones showing.
  toggleStepDetails(i) {
    const s = this.s
    s.stepDetails = !(s.stepDetails && s.step === i)
    s.step = i
    this.update()
    this.shadowRoot.querySelector(`[data-details="${i}"]`)?.focus({ preventScroll: true })
  }
  toggleFold(fi) {
    const full = this.fullFlow()
    if (!full || !full.steps[fi]) return
    const cur = this.curFi()
    // Folding one step after Expand all: every other step stays unfolded.
    if (this.s.allSteps) {
      this.s.allSteps = false
      this.s.unfold.set(full.id, new Set(full.steps.filter((x) => x.kids).map((x) => x.num)))
    }
    if (!this.s.unfold.has(full.id)) this.s.unfold.set(full.id, new Set())
    const set = this.s.unfold.get(full.id)
    const num = full.steps[fi].num
    // Unfolding a step makes it the current one, so stepping on walks into what it just showed.
    // Folding keeps the current step, or moves it up to the step folded when it was inside.
    const opening = !set.has(num)
    if (opening) set.add(num)
    else set.delete(num)
    this.goStep(opening ? fi : cur)
    this.update()
    this.shadowRoot.querySelector(`[data-unfold="${fi}"]`)?.focus({ preventScroll: true })
  }

  toggleSquash(id) {
    const flow = this.fullFlow()
    if (!flow) return
    this.setSquash(flow, id, !this.squashed(flow).has(id))
    this.update()
  }
  setSquash(flow, id, squash) {
    const { on, off } = this.s.squash
    // Back to a flow's own setting drops the override; otherwise record which way the reader went.
    on.delete(id)
    off.delete(id)
    const dflt = (flow.squash || []).includes(id)
    if (squash && !dflt) on.add(id)
    if (!squash && dflt) off.add(id)
  }

  // Every container a flow can draw as a band: those around its stops, on folded steps too.
  flowBands(flow) {
    const stops = this.flowHops(flow).flatMap((h) => [h.from, h.to])
    return [...new Set(stops.flatMap((id) => this.m.path(id).slice(0, -1)))].filter((id) => !this.m.N.get(id).meta['category-group'])
  }
  // With anything open, squashes every band of the open flow and folds all its steps; with nothing
  // open, opens them all. The current step stays, or moves up to the step it was folded into.
  toggleAll() {
    const full = this.fullFlow()
    if (!full) return
    const cur = this.curFi()
    const collapse = this.seqOpen(this.view)
    for (const id of this.flowBands(full)) this.setSquash(full, id, collapse)
    this.s.allSteps = !collapse && full.deep
    this.s.unfold.delete(full.id)
    this.goStep(cur)
    this.update()
  }
  // Whether a sequence view has a band or a step that can still be collapsed.
  seqOpen(view) {
    return view.frames.length > 0 || view.rows.some((r) => r.fold && r.fold.open)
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
  // parts are stops too: then it becomes a frame around them (`framed`) and the first item inside
  // its own frame, where it gets its own lifeline.
  flowGroups(ids) {
    const { N } = this.m
    const inFlow = new Set(ids)
    const root = { id: null, title: '', items: [] }
    const groups = new Map([[null, root]])
    const framed = new Set(ids.filter((id) => ids.some((o) => o !== id && this.m.path(o).slice(0, -1).includes(id))))
    for (const id of ids) {
      let g = root
      for (const a of framed.has(id) ? this.m.path(id) : this.m.path(id).slice(0, -1)) {
        if ((inFlow.has(a) && !framed.has(a)) || N.get(a).meta['category-group']) continue
        if (!groups.has(a)) {
          const ng = { id: a, title: N.get(a).name, items: framed.has(a) ? [a] : [], stop: framed.has(a) }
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

  // A flow is drawn as a sequence diagram: one lifeline per stop, left to right in order of first
  // appearance, and one row per step, top to bottom. Containers become nested titled bands over
  // their parts' lifelines. Message brokers are ordinary lifelines here.
  buildSeq(flow) {
    const { N } = this.m
    // A squashed container stands in for everything inside it: its parts' hops start and end on its
    // lifeline, and hops between two of its parts become calls to itself, so step numbers stay put.
    const sq = this.squashed(flow)
    const up = (id) => this.m.path(id).find((a) => sq.has(a)) || id
    const hops = this.flowHops(flow).map((h) => ({ ...h, from: up(h.from), to: up(h.to) }))
    const firstUse = (id) => hops.findIndex((h) => h.from === id || h.to === id)
    const own = [...new Set(hops.flatMap((h) => [h.from, h.to]))].sort((x, y) => firstUse(x) - firstUse(y))
    // On a proposal, a flow has a lifeline for every part any option's version of it calls, in one order, so
    // switching option moves none; those this option doesn't call are drawn faint (idle).
    const PF = this.prop && this.prop.flows.get(flow.id)
    let ids = own
    if (PF) {
      const ends = PF.steps.flatMap(({ rel, reverse }) => {
        const e = this.m.edges.find((x) => x.relId === rel)
        return e ? [up(reverse ? e.dst : e.src), up(reverse ? e.src : e.dst)] : []
      })
      ids = [...new Set([...ends, ...own])]
    }
    const used = new Set(own)
    const { root, framed } = this.flowGroups(ids)
    const GAP = 14 // between lifeline columns
    const PAD = 16 // a band's inset around its columns
    const TITLE = 30 // height of one band's title row, with the gap above the band nested in it
    const SQ = 16 // room for a band's squash toggle
    const sizes = new Map()
    for (const id of new Set([...ids, ...framed])) {
      sizes.set(id, nodeSize(N.get(id), HEAD_CHARS, 96))
    }
    let depth = 0
    const measure = (g, d) => {
      let w = 0
      for (const it of g.items) w += (typeof it === 'string' ? sizes.get(it).w : measure(it, d + 1)) + GAP
      w = Math.max(0, w - GAP)
      if (g.id) {
        depth = Math.max(depth, d)
        w = Math.max(w + PAD * 2, Math.round(g.title.length * 6.6) + 24 + SQ)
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
    const stepW = Math.max(120, Number(this.getAttribute('step-width')) || 270)
    let y = headTop + headH + 22
    // A phase is a header row before its first step: its name over a rule across the whole width.
    const phases = []
    const PH = 40
    // A step every option has, word for word, is drawn faint, so what this option does differently stands out.
    // Only with two options or more to compare, and on the option's side, not on Today's.
    const keys = PF && PF.differs && this.side() !== 'then' ? [...PF.keys.values()] : []
    const sameStep = (st) => keys.length > 1 && keys.every((k) => k.has(stepKey(this.m.edges.find((e) => e.id === st.rel)?.relId || st.rel, st.reverse, st.desc)))
    const rows = hops.map((h) => {
      const ph = (flow.phases || []).findIndex((p) => p.at === h.i)
      if (ph >= 0) {
        const end = ph + 1 < flow.phases.length ? flow.phases[ph + 1].at : hops.length
        phases.push({ y, h: PH, name: flow.phases[ph].name, at: h.i, end })
        y += PH
      }
      const a = cols.get(h.from)
      const b = cols.get(h.to)
      const span = Math.abs(a.cx - b.cx)
      // At least step-width wide, so short hops still read in one or two lines; never wider than the diagram.
      const lw = Math.min(Math.max(stepW, span - 16), Math.max(270, W - 4))
      const text = `${h.step.change === 'removed' ? '' : `${h.step.num || h.i + 1}. `}${h.step.desc || `${N.get(h.from).name} → ${N.get(h.to).name}`}`
      // Step text gets three lines; node names stay at two.
      const lines = wrap(text, Math.floor(lw / STEP_CH), Math.floor(lw / STEP_CH), 3)
      const tw = Math.max(...lines.map((l) => l.length)) * STEP_CH
      // A call to itself (a squashed container's inner hop) centres its text on the lifeline, above the loop.
      const mid = h.from === h.to ? a.cx : (a.cx + b.cx) / 2
      const lx = Math.min(Math.max(mid, tw / 2 + 2), W - tw / 2 - 2)
      // With Protocols on, the step's relationship names its protocol under the arrow. A hop to or from a
      // broker whose name already says it (a "Kafka" lifeline) leaves it out.
      let proto = this.s.protocols ? protocolLabel([h.e]) : ''
      const broker = [h.from, h.to].find((id) => this.m.brokers.has(id))
      if (proto && broker && N.get(broker).name.toLowerCase().includes(proto.toLowerCase())) proto = ''
      const under = proto && h.from !== h.to ? 12 : 0
      // A step with steps under it: a button at the end of its arrow shows and hides them.
      const fold = h.step.kids ? { open: !!h.step.open, n: h.step.kids } : null
      const row = { ...h, y, lines, fold, full: text, proto, lx, ax: a.cx, bx: b.cx, h: 12 + lines.length * LINE + (h.from === h.to ? 28 : 14) + under, same: sameStep(h.step) }
      y += row.h
      return row
    })
    const bottom = y + 8
    // Bands are drawn only in the heads strip, open at the bottom: they run past its edge and are cut
    // off there, so below the heads only the lifelines run down (a band's sides would read as more lifelines).
    for (const f of frames) {
      f.y = f.d * TITLE
      f.h = headTop + headH + HEAD_GAP + 20 - f.y
    }
    const gap = HEAD_GAP
    const H = bottom
    return { kind: 'seq', ids: [...cols.keys()], cols, sizes, frames, framed, idle: new Set(ids.filter((id) => !used.has(id))), squashed: new Set([...cols.keys()].filter((id) => sq.has(id))), rows, phases, headTop, headH, gap, bottom, W, H }
  }

  renderSeq(view, flow) {
    const { N } = this.m
    const s = this.s
    const out = []
    const pad = 12
    const active = view.rows[s.step]
    out.push(MARKERS)
    // Bands, outermost first, so nested ones draw on top.
    for (const f of view.frames) {
      const n = N.get(f.id)
      out.push(`<g class="frame band" data-id="${esc(f.id)}" data-frame="1" aria-hidden="true"><rect x="${r1(f.x)}" y="${r1(f.y)}" width="${r1(f.w)}" height="${r1(f.h)}" rx="14"/><text x="${r1(f.x + 26)}" y="${r1(f.y + 16)}">${esc(f.title)}</text></g>`)
      // The toggle that squashes the band into one lifeline.
      out.push(`<g class="squash" data-squash="${esc(f.id)}" tabindex="0" role="button" aria-label="${esc(`Squash ${n.name} into one lifeline`)}"><title>Squash ${esc(n.name)} into one lifeline</title>${collapseIcon(f.x + 14, f.y + 11.75)}</g>`)
    }
    // The heads go in their own strip above the diagram, so they can stay pinned while the steps
    // scroll under them. The bands are drawn there only, cut off at the strip's bottom edge.
    const heads = out.splice(1)
    // Lifelines and their heads; the current step's two stay at full strength.
    const lifeTop = view.headTop + view.headH
    for (const [id, c] of view.cols) {
      const on = (active && (active.from === id || active.to === id) ? ' on' : '') + (view.idle.has(id) ? ' idle' : '')
      out.push(`<line class="life${on}" x1="${r1(c.cx)}" y1="${r1(lifeTop)}" x2="${r1(c.cx)}" y2="${r1(view.bottom)}"/>`)
      // The stub of it in the heads strip's bottom gap, so the line runs on unbroken.
      heads.push(`<line class="life${on}" x1="${r1(c.cx)}" y1="${r1(lifeTop)}" x2="${r1(c.cx)}" y2="${r1(lifeTop + view.gap)}"/>`)
    }
    // Active row: a tinted stripe across the whole width, over the lifelines so none run through it.
    if (active) out.push(`<rect class="seq-cur" x="${-pad / 2}" y="${r1(active.y)}" width="${r1(view.W + pad)}" height="${r1(active.h)}" rx="10"/>`)
    for (const [id, c] of view.cols) {
      const n = N.get(id)
      const z = view.sizes.get(id)
      const b = { x: c.x, y: view.headTop, w: z.w, h: z.h }
      const squashed = view.squashed.has(id)
      // A squashed container's head is drawn as a stack, and clicking it opens the band again.
      heads.push(this.nodeMarkup(n, b, z.lines, {
        cls: [view.framed.has(id) && 'container', squashed && 'squashed', active && (active.from === id || active.to === id) && 'active', view.idle.has(id) && 'idle'],
        change: squashed ? this.dNode(id) : this.dOwn(id),
        attrs: squashed ? ` data-squash="${esc(id)}" tabindex="0" role="button"` : '',
        label: n.name + (squashed ? ', squashed; press to show its parts' : ''),
        title: squashed ? `${n.name}: click to show its parts` : '',
        stacked: squashed
      }))
    }
    // Phase headers: a plain heading; the one the current step is in is drawn in accent.
    for (const p of view.phases) {
      const cur = s.step >= p.at && s.step < p.end
      const base = p.y + p.h - 12
      out.push(`<g class="seq-phase${cur ? ' current' : ''}" data-step="${p.at}" role="heading" aria-level="3" aria-label="${esc(`Phase: ${p.name}, steps ${view.rows[p.at].step.num} to ${view.rows[p.end - 1].step.num}`)}"><rect class="hit-row" x="${-pad / 2}" y="${r1(p.y)}" width="${r1(view.W + pad)}" height="${r1(p.h)}"/><text x="0" y="${r1(base)}">${esc(p.name)}</text></g>`)
    }
    // Messages.
    for (const r of view.rows) {
      const ay = r.y + r.h - 12 - (r.proto && r.from !== r.to ? 12 : 0)
      const async = this.m.brokers.has(r.from) || this.m.brokers.has(r.to)
      let cls = 'edge seq-msg' + (async ? ' async' : '') + (r.same ? ' same' : '')
      const chg = this.marked() ? { gone: 'removed' }[r.step.change] || r.step.change : ''
      if (chg) cls += ` c-${chg}`
      let marker = 'mk'
      if (r.i === s.step) {
        cls += ' active'
        marker = 'mk-accent'
      } else if (r.i < s.step) {
        cls += ' done'
      } else cls += ' todo'
      const lx = r.ax + 30 // a self-call's far side
      // Every point is an absolute x,y pair, which trimEnd needs to stop the line short of its arrowhead.
      const d =
        r.from === r.to
          ? `M${r1(r.ax)},${r1(ay - 20)} L${r1(lx - 6)},${r1(ay - 20)} Q${r1(lx)},${r1(ay - 20)} ${r1(lx)},${r1(ay - 14)} L${r1(lx)},${r1(ay - 6)} Q${r1(lx)},${r1(ay)} ${r1(lx - 6)},${r1(ay)} L${r1(r.ax + 2)},${r1(ay)}`
          : `M${r1(r.ax)},${r1(ay)} L${r1(r.bx)},${r1(ay)}`
      const ty = r.y + 17
      const label = r.lines.map((l, k) => `<tspan x="${r1(r.lx)}" y="${r1(ty + k * LINE)}">${esc(l)}</tspan>`).join('')
      // A chevron button past the arrowhead: right while the steps under this one are folded, down once they show.
      // No count on it: next to numbered steps it reads as a step number, so only the tip has it.
      let fold = ''
      if (r.fold) {
        const self = r.from === r.to
        const right = self || r.bx > r.ax
        const cx = self ? r.ax + 46 : right ? r.bx + 16 : r.bx - 16
        const cy = self ? ay - 10 : ay
        const chev = r.fold.open ? `M${r1(cx - 3.5)},${r1(cy - 1.75)} l3.5,3.5 l3.5,-3.5` : `M${r1(cx - 1.75)},${r1(cy - 3.5)} l3.5,3.5 l-3.5,3.5`
        const what = `${r.fold.open ? 'Hide' : 'Show'} the ${r.fold.n > 1 ? `${r.fold.n} steps` : 'step'} under step ${r.step.num}`
        fold = `<g class="seq-fold${r.fold.open ? ' open' : ''}" data-unfold="${r.step.fi}" tabindex="0" role="button" aria-expanded="${r.fold.open}" aria-label="${esc(what)}"><title>${esc(what)}</title><rect class="hit" x="${r1(cx - 12)}" y="${r1(cy - 12)}" width="24" height="24"/><circle cx="${r1(cx)}" cy="${r1(cy)}" r="8"/><path class="chev" d="${chev}"/></g>`
      }
      // A mark after the label's last word on a step that has details; clicking it shows them. Drawn
      // around 0,0 and put in place below, once the text is measured.
      let info = ''
      if (hasDetails(r.step)) {
        const open = s.stepDetails && r.i === s.step
        const what = `${open ? 'Hide' : 'Show'} the details of step ${r.step.num}`
        const x = r.lx + (r.lines[r.lines.length - 1].length * STEP_CH) / 2 + INFO / 2 + INFO_GAP
        info = `<g class="seq-info${open ? ' open' : ''}" data-details="${r.i}" transform="translate(${r1(x)},${r1(ty + (r.lines.length - 1) * LINE - 4)})" tabindex="0" role="button" aria-pressed="${open}" aria-label="${esc(what)}"><title>${esc(what)}</title><rect class="hit" x="-9" y="-10" width="22" height="20"/><rect class="box" x="${-INFO / 2}" y="-7" width="${INFO}" height="14" rx="3.5"/><path d="M-3.5,-3 h7 M-3.5,0 h7 M-3.5,3 h4"/></g>`
      }
      // The plate's size is estimated here and fitted to the drawn text below.
      const tw = Math.max(...r.lines.map((l) => l.length)) * STEP_CH
      out.push(`<g class="${cls}" data-step="${r.i}" tabindex="-1" aria-label="${esc(r.lines.join(' '))}">
        <title>${esc(chg ? `${r.full} (${chg})` : r.full)}</title>${chg ? `<rect class="chg-row" x="${-pad / 2}" y="${r1(r.y)}" width="${r1(view.W + pad)}" height="${r1(r.h)}" rx="4"/><rect class="chg" x="${-pad / 2}" y="${r1(r.y)}" width="3" height="${r1(r.h)}"/>` : ''}<rect class="hit-row" x="${-pad / 2}" y="${r1(r.y)}" width="${r1(view.W + pad)}" height="${r1(r.h)}"/>
        <rect class="plate" x="${r1(r.lx - tw / 2 - PLATE)}" y="${r1(ty - 11 - PLATE / 2)}" width="${r1(tw + PLATE * 2)}" height="${r1(r.lines.length * LINE + PLATE)}" rx="4"/>
        <path class="line" d="${trimEnd(d, MK_TRIM)}" marker-end="url(#${marker})"/>${fold}
        <text class="seq-label" text-anchor="middle">${label}</text>${info}${r.proto ? (r.from === r.to ? `<text class="seq-proto" x="${r1(r.ax + (fold ? 60 : 38))}" y="${r1(ay - 6)}">${esc(r.proto)}</text>` : `<text class="seq-proto" x="${r1((r.ax + r.bx) / 2)}" y="${r1(ay + 14)}" text-anchor="middle">${esc(r.proto)}</text>`) : ''}</g>`)
    }
    const cut = lifeTop + view.gap // where the heads strip ends and the diagram below it begins
    // Little room above the heads, so they sit close under the flow's description: bands start at the
    // top and need only their stroke; with no band, the heads' badges stick up a few pixels.
    const top = view.headTop ? 2 : 8
    this.$.hsvg.setAttribute('viewBox', `${-pad} ${-top} ${view.W + pad * 2} ${cut + top}`)
    this.$.hsvg.innerHTML = heads.join('')
    this.$.heads.hidden = false
    this.$.svg.setAttribute('viewBox', `${-pad} ${cut} ${view.W + pad * 2} ${view.H + pad - cut}`)
    this.$.svg.setAttribute('aria-label', `${flow.name}, sequence diagram`)
    this._dims = { w: view.W + pad * 2, h: view.H + pad - cut, head: cut + top }
    this.$.svg.innerHTML = out.join('')
    // Fit each label plate to its text as drawn (getBBox is empty while hidden; the estimate stays then).
    for (const t of this.$.svg.querySelectorAll('.seq-msg .seq-label')) {
      const b = t.getBBox()
      if (!b.width) continue
      const r = t.parentNode.querySelector('.plate')
      r.setAttribute('x', r1(b.x - PLATE))
      r.setAttribute('y', r1(b.y - PLATE / 2))
      r.setAttribute('width', r1(b.width + PLATE * 2))
      r.setAttribute('height', r1(b.height + PLATE))
      const info = t.parentNode.querySelector('.seq-info')
      if (!info) continue
      const last = t.lastElementChild
      const x = Number(last.getAttribute('x')) + last.getComputedTextLength() / 2 + INFO / 2 + INFO_GAP
      info.setAttribute('transform', `translate(${r1(x)},${r1(Number(last.getAttribute('y')) - 4)})`)
      // The plate reaches under the mark too, so no lifeline runs through it.
      r.setAttribute('width', r1(Math.max(b.x + b.width, x + INFO / 2) + PLATE - (b.x - PLATE)))
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Render

  update(write = true) {
    labelFont = getComputedStyle(this).fontFamily || labelFont
    if (!this.m) return
    this.hideTip()
    this.pickModel()
    const hadFocus = !!this.shadowRoot.activeElement
    const before = this.place()
    const wasDocked = this.docked()
    const wasPinned = this.classList.contains('long')
    const s = this.s
    for (const b of this.$.toggles.querySelectorAll('button[data-t]')) b.setAttribute('aria-pressed', String(!!s[this.toggleKey(b)]))
    this.$.flows.value = s.flow || ''
    const full = this.fullFlow()
    const flow = this.shownFlow(full)
    if (flow) s.step = Math.min(Math.max(0, s.step), flow.steps.length - 1)

    this.renderTitle(flow)
    const seq = !!flow
    this.classList.toggle('seq', seq)
    const view = seq ? this.buildSeq(flow) : this.trim(this.buildLevel())
    this.view = view
    this.renderDiffbar()
    // A flow draws every stop it uses, so Infrastructure does nothing there and doesn't show.
    this.$.toggles.querySelector('button[data-t="infra"]').hidden = !!flow
    // Details only shows where there is a side panel to hide: a flow whose steps have details, or
    // a map with changes on it, whose panel lists them.
    const det = this.$.toggles.querySelector('button[data-t="details"]')
    det.hidden = flow ? !full.steps.some(hasDetails) : !this.listsChanges()
    this.$.toggles.querySelector('button[data-t="changes"]').hidden = this.cmp ? this.s.diff !== 'all' && !flow : !this._touched
    // Collapse all only shows for a flow with bands or deeper steps. With nothing left open it
    // turns into Expand all.
    this.$.collapse.hidden = !(flow && (flow.deep || this.flowBands(full).length))
    const open = seq && this.seqOpen(view)
    this.$.collapse.classList.toggle('open', open)
    this.$.collapse.title = open ? 'Squash every band into one lifeline and fold every step' : 'Open every band and unfold every step'
    det.title = flow ? "Show the current step's details in a side panel: what it sends" : 'Show the side panel that lists what changed'
    if (seq) this.renderSeq(view, flow)
    else this.renderSvg(view)
    this.renderPanel(view, flow)
    this.fit()
    // Keep the current step on screen when stepping through a tall sequence, and bring it there when
    // a link or the URL hash opens the flow at a later step.
    if (seq && this._shownStep !== s.step && (write || s.step > 0)) {
      const row = this.$.svg.querySelector(`.seq-msg[data-step="${s.step}"]`)
      // With pin-steps, the step goes to the top, under the pinned heads, so the steps after it show below.
      // Opening a flow at its first step leaves the page where it is, unless the heads would cover that step.
      const opened = this._shownStep == null && s.step === 0
      if (row && this.classList.contains('long') && !(opened && row.getBoundingClientRect().top >= this.$.heads.getBoundingClientRect().bottom)) this.scrollStepToTop(row)
      else if (row && row.scrollIntoView) {
        // Up or down only: showSelection() below sees to sideways.
        const x = this.$.stage.scrollLeft
        row.scrollIntoView({ block: 'nearest' })
        this.$.stage.scrollLeft = x
      }
    }
    this.showSelection()
    this.showStop()
    this.renderCard(view, write)
    this.glide(before)
    if (before) this.openPanel(wasDocked)
    // Leaving a flow scrolled down: its toolbar was pinned, so bring the map's to the same place.
    if (!seq && wasPinned && write) this.scrollToStart()
    this._shownStep = seq ? s.step : null
    // Re-rendering replaces the clicked step row, node or arrow; if it held focus, focus would fall
    // to the page body and the arrow keys would stop reaching onKey. Keep it on the viewer instead.
    // The same when the button clicked is one the new view hides, such as the exit button on the map.
    const at = this.shadowRoot.activeElement
    if (hadFocus && !(at && at.getClientRects().length)) this.focus({ preventScroll: true })
    if (write) this.writeHash()
    this.tellState()
  }

  // Sideways, brings the current step or what is selected on the map out from behind the panel, or in from
  // past the edge of a diagram wider than the page, moving the diagram no further than that takes. Only when
  // the step, the selection or the panel changes, so it doesn't undo the reader's own scrolling.
  showSelection(force) {
    const s = this.s
    const key = JSON.stringify([s.flow, s.flow ? s.step : s.node || s.edge, this.docked()])
    if (key === this._shownSel && !force) return
    this._shownSel = key
    const st = this.$.stage
    if (st.scrollWidth <= st.clientWidth) return
    const els = this.$.svg.querySelectorAll(s.flow ? `.seq-msg[data-step="${s.step}"] :is(.line, .seq-label)` : s.node ? '.node.selected .shape, .frame.selected rect' : '.wire.selected')
    if (!els.length) return
    const boxes = [...els].map((e) => e.getBoundingClientRect())
    const view = st.getBoundingClientRect()
    const left = Math.min(...boxes.map((b) => b.left)) - view.left
    const right = Math.max(...boxes.map((b) => b.right)) - view.left
    const M = 24
    if (right - left > st.clientWidth - 2 * M || left < M) st.scrollLeft += left - M
    else if (right > st.clientWidth - M) st.scrollLeft += right - st.clientWidth + M
  }

  // Whether a panel is open beside the diagram, rather than under it.
  docked() {
    return !this.$.resize.hidden && !this.classList.contains('narrow')
  }

  // Where the diagram is on screen, mid-glide included, and what it shows. Ends a glide under way, so that
  // whatever is measured next is measured where the diagram comes to rest.
  place() {
    const { svg } = this.$
    const at = this.view && { x: svg.getBoundingClientRect().left - this.getBoundingClientRect().left, what: this.drawn() }
    for (const a of this._glides || []) a.cancel()
    this._glides = null
    return at
  }
  drawn() {
    return `${this.s.flow} ${this._dims && this._dims.w} ${this.$.svg.getAttribute('width')}`
  }

  // Opening or closing the panel, or selecting something, can put the diagram elsewhere sideways: it glides
  // there from where it was. Not when the drawing itself changed, as there is nothing to follow then.
  glide(from) {
    if (!from || from.what !== this.drawn() || reducedMotion()) return
    const { svg, hsvg } = this.$
    const by = from.x - (svg.getBoundingClientRect().left - this.getBoundingClientRect().left)
    if (Math.abs(by) < 1) return
    this._glides = [svg, hsvg].map((el) => el.animate([{ transform: `translateX(${by}px)` }, { transform: 'none' }], { duration: SLIDE, easing: SLIDE_EASE }))
  }

  // Whether the diagram goes on behind the panel, which its edge then shows.
  markMore() {
    const st = this.$.stage
    this.classList.toggle('more', st.scrollWidth - st.clientWidth - st.scrollLeft > 1)
  }

  // What scrolls the page: a scrolling box around the map, or null for the window. With `fits`, a box
  // that could scroll counts even while its content fits it: the panel sticks to that box all the same.
  scroller(fits = false) {
    for (let el = this.parentElement || this.getRootNode().host; el; el = el.parentElement || (el.getRootNode() && el.getRootNode().host)) {
      const oy = getComputedStyle(el).overflowY
      if (/(auto|scroll|overlay)/.test(oy) && (fits || el.scrollHeight > el.clientHeight)) return el
    }
    return null
  }

  // How far down the window or the box around the map the toolbar pins: --calmview-sticky-top, in px.
  stickyTop() {
    return parseFloat(getComputedStyle(this.pinnedBar()).top) || 0
  }

  // Scrolls back up to the toolbar, when the page is past it.
  scrollToStart() {
    const sc = this.scroller()
    const sticky = parseFloat(getComputedStyle(this).getPropertyValue('--calmview-sticky-top')) || 0
    const past = this.getBoundingClientRect().top - (sc ? sc.getBoundingClientRect().top : 0) - sticky
    if (past < 0) (sc || window).scrollBy({ top: past, behavior: 'auto' })
  }

  // Scrolls whatever scrolls the page (the window, or a scrolling box around the map) so the step
  // sits just under the pinned toolbar, heads and phase name. A step that opens a phase scrolls its
  // heading up into the pinned strip, so the new phase name takes the strip over on that same step
  // instead of the old one covering the heading until the next step.
  scrollStepToTop(row) {
    const step = Number(row.dataset.step)
    const phase = this.$.svg.querySelector(`.seq-phase[data-step="${step}"]`)
    const sc = this.scroller()
    const top = sc ? sc.getBoundingClientRect().top : 0
    // Where the pinned heads end, and how tall the pinned phase name is when it shows.
    const heads = this.stickyTop() + this.pinnedBar().offsetHeight + this.$.heads.offsetHeight
    const strip = this.pinnedPhaseHeight()
    // pinPhase pins a heading once its bottom is within 4 px of the strip's end; land it 2 px inside.
    const delta = phase
      ? phase.getBoundingClientRect().bottom - top - (heads + strip - 2)
      : row.getBoundingClientRect().top - top - (heads + ((this.view.phases || []).some((p) => p.at < step) ? strip : 0) + 8)
    if (Math.abs(delta) < 2) return
    const smooth = !reducedMotion()
    ;(sc || window).scrollBy({ top: delta, behavior: smooth ? 'smooth' : 'auto' })
  }

  // The pinned phase name's height, measured even while it is hidden.
  pinnedPhaseHeight() {
    const pp = this.$.pphase
    if (pp.classList.contains('on')) return pp.offsetHeight
    // Before any phase has pinned it holds no text, which would measure only its padding.
    const empty = !pp.textContent
    if (empty) pp.textContent = 'X'
    pp.classList.add('on')
    const h = pp.offsetHeight
    pp.classList.remove('on')
    if (empty) pp.textContent = ''
    return h
  }

  renderTitle(flow) {
    this.$.seqnav.hidden = !flow
    const one = this.m.flows.length === 1 && !flow
    this.$.start.hidden = !one
    this.$.flows.hidden = one
    // In a flow the list's first entry is the way back, so it says where it goes.
    this.$.flows.options[0].textContent = flow ? 'Overview' : PICK_FLOW
    if (flow) {
      // With depth: the current step's number (2.3) out of the depth-1 steps.
      const total = flow.steps.filter((st) => st.depth === 1).length
      const last = flow.steps.length
      const cur = flow.steps[this.s.step]
      this.$.seqnav.innerHTML = stepButtons(`${cur ? cur.num : this.s.step + 1} / ${total}`, this.s.step === 0, this.s.step >= last - 1)
      this.$.title.innerHTML = `<span class="here">${esc(flow.name)}</span>`
      this.$.ctx.textContent = firstSentence(flow.desc, 220)
      return
    }
    this.$.title.innerHTML = `<span class="here">${esc(this.m.name)}</span>`
    this.$.ctx.textContent = firstSentence(this.m.desc, 220)
  }

  renderSvg(view) {
    const { N } = this.m
    const s = this.s
    const out = []
    const { box } = view.L
    const pad = 12
    const W = view.L.w
    const H = view.L.h

    // Highlight sets
    const sel = s.node
    const selEdge = s.edge
    const neighbours = new Set()
    if (sel) {
      for (const l of view.links) {
        if (l.a === sel || l.b === sel) {
          neighbours.add(l.a)
          neighbours.add(l.b)
        }
      }
    }

    // An open container has no arrows of its own, so selecting one brings out what is in it instead: its
    // parts stay as they are, the arrows between them light up and everything outside it steps back.
    const focus = this.focused()
    const opened = !!sel && view.frames.some((f) => f.id === sel)
    const inside = (id) => opened && id !== sel && this.m.path(id).includes(sel)

    out.push(MARKERS)

    // Frames: every container opened in place
    for (const f of view.frames) {
      const n = N.get(f.id)
      let cls = 'frame'
      if (sel === f.id) cls += ' selected'
      const fd = this.dOwn(f.id)
      if (fd) cls += ` d-${fd}`
      if (focus && ![...focus.nodes].some((id) => this.m.path(id).includes(f.id))) cls += ' away'
      out.push(`<g class="${cls}" data-id="${esc(f.id)}" data-frame="1" tabindex="0" role="button" aria-label="${esc(n.name)}">
          <rect x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" rx="22"/></g>`)
    }
    // Frame titles go above the edges, so an arrow crossing into a frame doesn't cover its name.
    // The icon before a name closes the container again.
    const frameTitles = view.frames.map((f) => {
      const { name } = N.get(f.id)
      const kinds = this.partKinds(f.id)
      const title = `<g class="frame${sel === f.id ? ' selected' : ''}" data-id="${esc(f.id)}" data-frame="1" aria-hidden="true"><text x="${f.x + 31}" y="${f.y + 24}">${esc(name)}${kinds ? `<tspan class="kind" dx="8">${kinds}</tspan>` : ''}</text></g>`
      return title + foldToggle(f.id, name, f.x + 19, f.y + 19.25)
    })

    // Edges
    const placed = [] // label boxes already drawn, to skip overlapping ones
    const fits = (x, y, w) => {
      const b = { x: x - w / 2 - 2, y: y - 12, w: w + 4, h: 14 }
      if (placed.some((p) => b.x < p.x + p.w && p.x < b.x + b.w && b.y < p.y + p.h && p.y < b.y + b.h)) return false
      placed.push(b)
      return true
    }
    const before = this.looks()
    const strands = (view.strands = this.strands(view))
    const async = (l) => l.edges.every((e) => this.m.brokers.has(e.dst) || this.m.brokers.has(e.src))
    const rest = new Map() // the resting lines, by how their change is marked
    const wires = []
    const hits = []
    for (const t of strands) {
      const es = t.links.flatMap((l) => l.edges)
      const d = this.dEdges(es) || ''
      if (!rest.has(d)) rest.set(d, [])
      rest.get(d).push(`<path${t.links.every(async) ? ' class="async"' : ''} d="${t.d}"${t.start ? ' marker-start="url(#mk)"' : ''}${t.end ? ' marker-end="url(#mk)"' : ''}/>`)
      for (const l of t.links) {
        const on = selEdge === t.key || (sel && (l.a === sel || l.b === sel)) || (inside(l.a) && inside(l.b))
        wires.push(`<path class="wire${async(l) ? ' async' : ''}${on ? ' selected' : ''}" data-link="${esc(l.key)}" d="${t.paths.get(l.key)}" marker-end="url(#mk-accent)"/>`)
      }
      let label = s.protocols ? protocolLabel(es) : ''
      if (label && !fits(t.mx, t.my - 4, label.length * 6.2)) label = ''
      hits.push(`<g class="edge${selEdge === t.key ? ' selected' : ''}" data-edge="${esc(t.key)}" tabindex="-1" aria-label="${esc(this.strandName(t, ' to ', ' and '))}">
        <path class="hit" d="${t.hit}"/>${label ? `<text x="${r1(t.mx)}" y="${r1(t.my - 4)}" text-anchor="middle">${esc(label)}</text>` : ''}</g>`)
    }
    for (const [d, lines] of rest) out.push(`<g class="rest${d ? ` d-${d}` : ''}">${lines.join('')}</g>`)
    out.push(...wires, ...hits)

    out.push(...frameTitles)

    // Nodes
    for (const id of view.ids) {
      const b = box.get(id)
      if (!b || view.framed.has(id)) continue
      const n = N.get(id)
      const lines = (view.sizes.get(id) || {}).lines || nodeSize(n).lines
      const container = n.children.some((c) => this.shown(c))
      const away = !!focus && !focus.nodes.has(id)
      // A container opens in place on click (its stacked box says it has parts).
      out.push(this.nodeMarkup(n, b, lines, {
        cls: [container && 'container', sel === id ? 'selected' : opened ? !inside(id) && 'outside' : sel && !neighbours.has(id) && 'dim', away && 'away'],
        change: this.dNode(id),
        attrs: ` tabindex="0" role="button"${container ? ' aria-expanded="false"' : ''}`,
        label: container ? `${n.name}, ${n.children.length} parts, open here` : n.name,
        stacked: container,
        kind: this.kindOn(n),
        badged: !away
      }))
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
    this.light()
    this.fade(before)
  }

  // A box on the map or at the head of a lifeline, with how it changed marked on it. `cls` holds the classes
  // only that view gives it; the falsy ones are left out.
  nodeMarkup(n, b, lines, { cls, change, attrs, label, title, stacked, kind, badged = true }) {
    const whose = this.isExternal(n) ? 'external' : n.type === 'actor' && 'actor'
    const all = ['node', whose, ...cls, change ? `d-${change}` : this.marked() && 'd-same'].filter(Boolean).join(' ')
    const name = label + (kind ? `, ${kind}` : '') + (change ? `, ${DIFF_WORDS[change]}` : '')
    return `<g class="${all}" data-id="${esc(n.id)}"${attrs} aria-label="${esc(name)}">${title ? `<title>${esc(title)}</title>` : ''}${shape(n, b, stacked, this.m.brokers.has(n.id))}${text(n, b, lines, kind)}${change && badged ? badge(change, b) : ''}</g>`
  }

  // The names at the two ends of an arrow on the map: "A → B", or "A ⇄ B" when it runs both ways.
  strandName(t, to = ' → ', both = ' ⇄ ') {
    const name = (id) => this.m.N.get(id).name
    if (t.outer) return t.start && t.end ? `${name(t.frame)}${both}${name(t.outer)}` : t.end ? `${name(t.frame)}${to}${name(t.outer)}` : `${name(t.outer)}${to}${name(t.frame)}`
    return `${name(t.links[0].a)}${t.start ? both : to}${name(t.links[0].b)}`
  }

  // Lights the arrows of the node or arrow under the pointer, and lets the rest step back. Kept across a
  // redraw, which replaces the element under the pointer without the pointer moving.
  light(over = this._over) {
    this._over = over || null
    const svg = this.$.svg
    const wires = [...svg.querySelectorAll('.wire')]
    const on = new Set()
    if (over && this.view && this.view.strands) {
      for (const t of this.view.strands) for (const l of t.links) if (over.edge ? t.key === over.edge : l.a === over.id || l.b === over.id) on.add(l.key)
    }
    let lit = false
    for (const w of wires) {
      w.classList.toggle('on', on.has(w.dataset.link))
      if (on.has(w.dataset.link) || w.classList.contains('selected')) lit = true
    }
    svg.classList.toggle('lit', lit)
  }

  // A selection redraws the map, so CSS alone has nothing to fade from: looks() notes how each arrow looks
  // before the redraw and fade() animates from there. Read mid-fade it gives the in-between look, so quick
  // clicks stay smooth.
  looks() {
    const out = new Map()
    // In the walkthrough the boxes fade too, as it goes from one stop to the next.
    for (const el of this.$.svg.querySelectorAll(this.s.diff === 'tour' ? '.wire, .rest, .node, .frame' : '.wire, .rest')) {
      const c = getComputedStyle(el)
      out.set(el.dataset.link || (el.dataset.id ? `${el.classList[0]} ${el.dataset.id} ${el.childElementCount}` : el.getAttribute('class')), { el, opacity: c.opacity, stroke: c.stroke })
    }
    return out
  }
  fade(before) {
    if (!before.size || reducedMotion()) return
    for (const [k, to] of this.looks()) {
      const from = before.get(k)
      if (!from || (from.opacity === to.opacity && from.stroke === to.stroke)) continue
      to.el.animate([{ opacity: from.opacity, stroke: from.stroke }, { opacity: to.opacity, stroke: to.stroke }], { duration: FADE, easing: 'ease-out' })
    }
  }

  // Links between the parts of an open container and boxes outside it, grouped by the side of its frame they
  // cross. Only where it saves a tangle (isFan); each group is drawn by fan().
  fans(view) {
    const { box } = view.L
    const frames = [...view.frames].sort((x, y) => y.w * y.h - x.w * x.h)
    const groups = new Map()
    for (const l of view.links) {
      const A = box.get(l.a)
      const B = box.get(l.b)
      if (!A || !B) continue
      for (const f of frames) {
        const inA = l.a !== f.id && this.m.path(l.a).includes(f.id)
        const inB = l.b !== f.id && this.m.path(l.b).includes(f.id)
        if (inA === inB || l.a === f.id || l.b === f.id) continue
        const O = inA ? B : A
        const ox = O.x + O.w / 2
        const oy = O.y + O.h / 2
        const side = ox >= f.x + f.w ? 'R' : ox <= f.x ? 'L' : oy >= f.y + f.h ? 'B' : oy <= f.y ? 'T' : null
        if (!side) break
        const key = `${f.id}|${side}`
        if (!groups.has(key)) groups.set(key, { f, side, links: [] })
        groups.get(key).links.push({ l, out: inA, inner: inA ? l.a : l.b, outer: inA ? l.b : l.a })
        break
      }
    }
    return [...groups.values()].filter((g) => isFan(g.links.map((x) => x.inner)))
  }

  // The map's arrows as drawn at rest, each standing for one or more links: a link on its own, a pair of
  // links both ways between two boxes (one line, a head at each end), or a frame's arrow to or from an outside
  // box, for all its parts. Hover, click and the details panel work on these; `paths` has each link's own path.
  strands(view) {
    const { N } = this.m
    const { box } = view.L
    const framed = (id) => view.framed.has(id)
    // Where arrows meet a box: at the middle of its front layer, but stopping at the layer behind when it
    // holds parts, or that layer would cover their heads.
    const port = (id, horiz) => {
      const b = box.get(id)
      const stacked = !this.m.brokers.has(id) && !framed(id) && N.get(id).children.some((c) => this.shown(c))
      return !stacked ? b : horiz ? { ...b, w: b.w + STACK } : { ...b, h: b.h + STACK }
    }
    // The boxes and frames an arrow between these has no business behind: all but the ones they are in or hold.
    const solid = new Map([...box.keys()].map((id) => [id, { ...port(id, false), w: port(id, true).w }]))
    const others = (...ends) => {
      const own = new Set(ends.flatMap((e) => this.m.path(e)))
      const clear = new Set([...solid.keys()].filter((id) => !own.has(id) && !this.m.path(id).some((p) => ends.includes(p))))
      // A frame in the way covers its parts.
      return [...clear].filter((id) => !this.m.path(id).some((p) => p !== id && clear.has(p))).map((id) => solid.get(id))
    }
    const used = {} // lanes taken so far, so arrows going round the same box run side by side
    const out = []
    const taken = new Set()
    for (const g of this.fans(view)) {
      for (const x of g.links) taken.add(x.l)
      const { f } = g
      const held = (b) => b.x < f.x + f.w && b.x + b.w > f.x && b.y < f.y + f.h && b.y + b.h > f.y
      out.push(...fan(g, port, (id) => others(id).filter(held), (id) => others(id, g.f.id), used))
    }
    const byKey = new Map(view.links.map((l) => [l.key, l]))
    for (const l of view.links) {
      if (taken.has(l) || !box.get(l.a) || !box.get(l.b)) continue
      taken.add(l)
      const back = byKey.get(`${l.b}>${l.a}`)
      const two = !!back && !taken.has(back)
      if (two) taken.add(back)
      const route = view.L.routes && view.L.routes.get(l.key)
      const [a, b] = [box.get(l.a), box.get(l.b)]
      const horiz = route && route.length ? view.L.dir === 'LR' : b.x >= a.x + a.w - 1 || b.x + b.w <= a.x + 1
      const [A, B] = [port(l.a, horiz), port(l.b, horiz)]
      const direct = route && route.length ? routedPath(A, B, route, view.L.dir) : edgePath(A, B)
      const inWay = others(l.a, l.b)
      const g = (crosses(direct.d, inWay) && wayRound((h) => [port(l.a, h), port(l.b, h)], inWay, horiz, used)) || direct
      const d = trimEnd(g.d, MK_TRIM)
      const rev = two && (/C/.test(g.d) ? trimEnd(reversed(g.d), MK_TRIM) : g.d)
      out.push({ key: l.key, links: two ? [l, back] : [l], paths: new Map(two ? [[l.key, d], [back.key, rev]] : [[l.key, d]]), hit: g.d, d: two ? reversed(trimEnd(reversed(d), MK_TRIM)) : d, start: two, end: true, mx: g.mx, my: g.my })
    }
    return out
  }

  // A diagram is drawn no larger than its natural size, unless max-scale lets it grow into a wider viewer.
  maxScale() {
    return Math.max(1, Number(this.getAttribute('max-scale')) || 1)
  }

  fit() {
    if (!this._dims) return
    this.placeSteps()
    this.sizePicker()
    this.reserveText()
    // A flow is read one row at a time, so it keeps its text readable and scrolls sideways instead;
    // a map is read at a glance and may shrink further.
    const floor = this.classList.contains('seq') ? 0.85 : MAP_MIN_SCALE
    // The panel stays docked beside the diagram, where the reader sees it while stepping, whenever the
    // diagram at its smallest scale and a panel of the least width (260 px) fit side by side. Only then
    // does it drop under the diagram, below the fold of a tall flow. Below 1080 px the panel narrows as
    // far as that to leave the diagram its room; wider viewers keep the panel's own width.
    const room = this.clientWidth - 16 - this._dims.w * floor
    const small = this.clientWidth < 1080
    this.classList.toggle('narrow', small && (this.$.resize.hidden || room < 260))
    if (small && !this.$.resize.hidden && room >= 260) this.$.panel.style.setProperty('--_pfit', `${Math.floor(room)}px`)
    else this.$.panel.style.removeProperty('--_pfit')
    // The diagram is sized and centred in the width it has with no panel open, so opening or closing one
    // changes neither its size nor its place: the panel covers its right side (see showSelection and showStop).
    const docked = this.docked()
    this.sizeList()
    const stage = this.$.stage
    const beside = this.$.body.clientWidth - this.$.panel.offsetWidth - 16
    const full = docked ? this.$.body.clientWidth : stage.clientWidth
    const avail = Math.max(200, full - 2)
    const scale = Math.max(floor, Math.min(this.maxScale(), avail / this._dims.w))
    const w = String(Math.round(this._dims.w * scale))
    this.$.svg.setAttribute('width', w)
    this.$.svg.setAttribute('height', String(Math.round(this._dims.h * scale)))
    const left = Math.max(0, Math.floor((full - w) / 2))
    for (const el of [this.$.svg, this.$.hsvg]) el.style.margin = `0 0 0 ${left}px`
    this.classList.toggle('xscroll', docked && left + Number(w) > beside)
    this.markMore()
    this.placeCard()
    const head = this._dims.head || 0
    if (!head) {
      this.$.heads.hidden = true
      this.$.hsvg.innerHTML = ''
      this.classList.remove('long')
      this.sizeTail()
      return
    }
    this.$.hsvg.setAttribute('width', w)
    this.$.hsvg.setAttribute('height', String(Math.round(head * scale)))
    // With pin-steps, every flow pins the toolbar and heads and scrolls each step up to just under them,
    // even one that fits the window, so the current step always reads from the same place.
    const vh = window.innerHeight || 800
    this.classList.toggle('long', this.hasAttribute('pin-steps'))
    // Rounded down, not to the nearest pixel as offsetHeight is: each pinned piece then overlaps the one
    // above by a fraction of a pixel instead of leaving a seam the steps show through as they scroll.
    const pinH = (el) => `${Math.floor(el.getBoundingClientRect().height)}px`
    this.style.setProperty('--_bar-h', pinH(this.pinnedBar()))
    this.style.setProperty('--_heads-h', pinH(this.$.heads))
    // The pinned phase name keeps the size its heading is drawn at in the diagram, which scales.
    this.style.setProperty('--_pp-fs', `${(15 * scale).toFixed(2)}px`)
    this.$.heads.scrollLeft = this.$.stage.scrollLeft
    this.sizeTail(vh)
    this.pinPhase()
  }

  // The list of changes beside the map is as tall as the window has room for under the toolbar, whatever is in
  // it, and scrolls on its own. Measured from where the panel starts in the page, so scrolling doesn't change it.
  sizeList() {
    const p = this.$.panel
    if (!p.classList.contains('list') || this.classList.contains('narrow')) return p.style.removeProperty('--_list-h')
    if (!this.docked()) return // sliding out: it keeps its height
    // Measured against the box whether or not it overflows yet: the list's own height decides that, and
    // switching between the box and the window as it does would resize the list back and forth forever.
    const box = this.scroller(true)
    const top = p.getBoundingClientRect().top + (box ? box.scrollTop - box.getBoundingClientRect().top : window.scrollY)
    p.style.setProperty('--_list-h', `${Math.max(320, Math.floor((box ? box.clientHeight : window.innerHeight) - top - 24))}px`)
  }

  // Room below the steps, so the last step can still scroll up to just under the pinned heads. Beside a
  // docked panel the room goes inside the diagram's column, so the panel stretches over it and stays
  // pinned at the top to the last step; with the panel underneath, it goes after the panel.
  sizeTail(vh) {
    const tail = this.$.tail
    const col = this.$.stage.closest('.col')
    // Nothing measured below depends on the room already there, so it is not cleared first: that
    // would shorten the page for a moment and pull the scroll position up near its end.
    const rows = this.$.svg.querySelectorAll('.seq-msg')
    if (!this.classList.contains('long') || !rows.length) {
      tail.style.height = ''
      col.style.paddingBottom = ''
      return
    }
    const pinned = this.stickyTop() + this.pinnedBar().offsetHeight + this.$.heads.offsetHeight
    const strip = (this.view && (this.view.phases || []).length) ? this.pinnedPhaseHeight() : 0
    const last = rows[rows.length - 1].getBoundingClientRect().top
    const need = vh - pinned - strip - 8
    // With the panel underneath, the room is sized from the diagram alone: the panel's height changes
    // from step to step, and a page that shrank with it would pull the scroll position up.
    if (this.classList.contains('narrow')) {
      col.style.paddingBottom = ''
      tail.style.height = `${Math.max(0, Math.ceil(need - (this.$.stage.getBoundingClientRect().bottom - last)))}px`
      return
    }
    tail.style.height = ''
    // From the diagram's own end, not the column's: the column stretches to a taller panel's height.
    const colEnd = this.$.stage.getBoundingClientRect().bottom
    const after = tail.getBoundingClientRect().top - col.closest('.body').getBoundingClientRect().bottom
    col.style.paddingBottom = `${Math.max(0, Math.ceil(need - (colEnd - last) - after))}px`
  }

  // Pins the phase whose heading has scrolled up under the pinned heads: the last heading at or
  // above where the pinned strip ends. None while the flow is short or its first heading still shows.
  pinPhase() {
    const pp = this.$.pphase
    let at = null
    let name = ''
    let head = null
    if (this.classList.contains('long') && !this.$.heads.hidden) {
      const line = this.$.heads.getBoundingClientRect().bottom + (pp.classList.contains('on') ? pp.offsetHeight : 0)
      for (const g of this.$.svg.querySelectorAll('.seq-phase')) {
        if (g.getBoundingClientRect().bottom - 4 > line) break
        at = g.dataset.step
        head = g.querySelector('text')
        name = head.textContent
      }
    }
    pp.classList.toggle('on', at != null)
    if (at == null) return
    // The name starts where its heading does in the diagram, however the diagram is centred, scaled
    // down or scrolled sideways.
    // Measured from the drawing's own edge, so that a glide under way doesn't count.
    const svg = this.$.svg
    const x = head.getBoundingClientRect().left - svg.getBoundingClientRect().left + parseFloat(svg.style.marginLeft || 0) - this.$.stage.scrollLeft
    pp.style.paddingLeft = `${Math.max(0, x).toFixed(1)}px`
    const p = this.view && this.view.phases && this.view.phases.find((x) => String(x.at) === at)
    pp.classList.toggle('current', !!p && this.s.step >= p.at && this.s.step < p.end)
    pp.dataset.step = at
    if (pp.textContent !== name) pp.textContent = name
    pp.title = `Phase: ${name}`
  }

  // ---------------------------------------------------------------------------------------------
  // Panel

  renderPanel(view, flow) {
    const p = this.$.panel
    const seq = view.kind === 'seq'
    const same = p.classList.contains('steps') === seq
    p.classList.toggle('steps', seq)
    let html = ''
    if (seq) {
      if (this.s.stepDetails && flow && this.fullFlow().steps.some(hasDetails)) html = this.stepPanel(flow)
    } else if (this.listsChanges() && this.s.details) html = this.changesPanel()
    if (!html && same && this.docked()) return this.closePanel()
    if (!html && this._leaving && same) return
    this.endSlide()
    p.hidden = this.$.resize.hidden = !html
    p.parentElement.classList.toggle('docked', !!html)
    const list = !seq && !!html
    const old = list && p.classList.contains('list') ? p.querySelector('.pin') : null
    p.classList.toggle('list', list)
    // The list of changes keeps where it was scrolled, and the focus on the row or link that was used.
    const at = old && { top: old.scrollTop, focus: old.contains(this.shadowRoot.activeElement) && [...old.querySelectorAll('button, a')].indexOf(this.shadowRoot.activeElement) }
    p.innerHTML = html && `<div class="pin">${html}</div>`
    const head = list && p.querySelector('.phead')
    if (head) p.firstElementChild.style.setProperty('--_head', `${head.offsetHeight}px`)
    if (at) {
      p.firstElementChild.scrollTop = at.top
      if (at.focus !== false) p.querySelectorAll('button, a')[at.focus]?.focus({ preventScroll: true })
    }
    // A new step starts at the top of its details.
    if (html && seq) p.firstElementChild.scrollTop = 0
  }

  // Slides a panel in that has just opened beside the diagram.
  openPanel(wasDocked) {
    if (wasDocked || !this.docked() || reducedMotion()) return
    const p = this.$.panel
    const { body } = this.$
    body.style.setProperty('--_in', `${p.offsetWidth + 16}px`)
    body.classList.add('entering')
    this._entering = p.animate([{ transform: 'translateX(100%)' }, { transform: 'none' }], { duration: SLIDE, easing: SLIDE_EASE })
    this._entering.onfinish = () => this.endSlide()
  }
  // Closes a docked panel: the diagram gets the full width back at once, and the panel, now lying over it,
  // slides out to the right.
  closePanel() {
    const p = this.$.panel
    this.endSlide()
    const w = p.offsetWidth
    // Its buttons are going, so they can't keep the focus; update() moves it to the viewer.
    if (p.contains(this.shadowRoot.activeElement)) this.shadowRoot.activeElement.blur()
    this.$.resize.hidden = true
    this.$.body.classList.remove('docked')
    if (reducedMotion()) return this.endSlide(true)
    this.$.body.classList.add('leaving')
    p.classList.add('leaving')
    p.style.width = `${w}px`
    p.inert = true
    this._leaving = p.animate([{ transform: 'none' }, { transform: 'translateX(100%)' }], { duration: SLIDE, easing: SLIDE_EASE, fill: 'forwards' })
    this._leaving.onfinish = () => this.endSlide(true)
  }
  // Clears up after a panel that slid in or out: emptied when it is gone, or kept for one opened meanwhile.
  endSlide(gone) {
    const p = this.$.panel
    for (const a of [this._entering, this._leaving]) {
      if (!a) continue
      a.onfinish = null
      a.cancel()
    }
    this._entering = this._leaving = null
    this.$.body.classList.remove('entering', 'leaving')
    p.classList.remove('leaving')
    p.style.width = ''
    p.inert = false
    if (gone) {
      p.hidden = true
      p.innerHTML = ''
    }
  }

  // Step details: in a flow whose steps have details, the panel follows the current step: the
  // longer account the short step label leaves out, then each message with its format, a link to where
  // it is defined and an example.
  stepPanel(flow) {
    const st = flow.steps[this.s.step]
    // Headed by the step's number, so the panel names the step it describes; its label and its two ends
    // are already on screen (the highlighted row and lifeline heads), so the rest says only what they leave out.
    const parts = [cardHead(`Step ${st.num}`, 'hide-details')]
    const account = st.detail.split(/\n\s*\n/).filter((x) => x.trim()).map((para) => `<p>${inlineCode(para)}</p>`).join('')
    if (account) parts.push(`<section class="sect">${account}</section>`)
    if (!hasDetails(st)) parts.push(`<section class="sect"><p class="muted">No details for this step.</p></section>`)
    for (const msg of st.messages) {
      const href = this.docHref(msg.doc)
      parts.push(`<section class="sect msg"><h4>${esc(msg.name)}</h4>`)
      if (msg.format || href != null) parts.push(`<p class="msg-meta">${msg.format ? `<span class="chip">${esc(msg.format)}</span>` : ''}${href != null ? this.sourceLink(flow.id, msg.doc, href, 'Definition') : ''}</p>`)
      if (msg.description) parts.push(`<p>${esc(msg.description)}</p>`)
      if (msg.example !== undefined) parts.push(`<pre class="code"><code>${codeBlock(msg.example)}</code></pre>`)
      parts.push(`</section>`)
    }
    if (this.hasAttribute('reveal')) parts.push(`<section class="sect">${this.revealLink(flow.id, st.at)}</section>`)
    return parts.join('')
  }

  // ---- links a host can take over (see onHostLink)
  sourceLink(id, path, href, text, old) {
    return `<a href="${esc(href || '#')}"${href ? ' target="_blank" rel="noopener"' : ''} data-ask="source" data-id="${esc(id)}" data-path="${esc(path)}"${old ? ' data-old' : ''}>${esc(text)}</a>`
  }
  revealLink(id, step) {
    const label = this.getAttribute('reveal')
    return label ? `<a href="#" data-ask="reveal" data-id="${esc(id)}"${step != null ? ` data-step="${esc(step)}"` : ''}>${esc(label)}</a>` : ''
  }
  onHostLink(a, e) {
    const { ask, id, path, step } = a.dataset
    const href = a.getAttribute('href')
    const plain = href === '#' ? '' : href
    const detail = ask === 'reveal' ? { id, ...(step ? { step: Number(step) } : {}) } : ask === 'model' ? { id, path } : { id, path, href: plain, old: 'old' in a.dataset }
    if (!this.ask(ask, detail) || !plain) e.preventDefault()
  }

  // The side panel's width: dragged by its edge, or by the arrow keys when the edge has focus, between
  // 260 px and 60% of the viewer; a double-click puts each kind of panel back to its own width. One width
  // for every panel, kept in localStorage, so it holds across views, flows, reloads and every viewer on
  // the site. The diagram keeps its size, and once the edge is let go what is selected is brought back into view.
  initResize() {
    const KEY = 'calmview:panel-width'
    const h = this.$.resize
    const p = this.$.panel
    const max = () => Math.max(260, Math.round(((p.parentElement && p.parentElement.clientWidth) || 1000) * 0.6))
    let frame = 0
    const set = (w, save) => {
      w = Math.round(Math.min(max(), Math.max(260, w)))
      p.style.setProperty('--_pw', `${w}px`)
      h.setAttribute('aria-valuenow', String(w))
      h.setAttribute('aria-valuemin', '260')
      h.setAttribute('aria-valuemax', String(max()))
      if (!frame) frame = requestAnimationFrame(() => ((frame = 0), this.fit()))
      if (save) try { localStorage.setItem(KEY, String(w)) } catch {}
    }
    let stored = NaN
    try { stored = Number(localStorage.getItem(KEY)) } catch {}
    if (stored > 0) p.style.setProperty('--_pw', `${Math.max(260, Math.round(stored))}px`)
    h.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      e.preventDefault()
      h.setPointerCapture(e.pointerId)
      h.classList.add('drag')
      const x0 = e.clientX
      const w0 = p.getBoundingClientRect().width
      const move = (ev) => set(w0 + x0 - ev.clientX, false)
      const up = (ev) => {
        h.classList.remove('drag')
        h.removeEventListener('pointermove', move)
        h.removeEventListener('pointerup', up)
        h.removeEventListener('pointercancel', up)
        set(w0 + x0 - ev.clientX, true)
        const before = this.place()
        this.fit()
        this.showSelection(true)
        this.glide(before)
      }
      h.addEventListener('pointermove', move)
      h.addEventListener('pointerup', up)
      h.addEventListener('pointercancel', up)
    })
    h.addEventListener('dblclick', () => {
      p.style.removeProperty('--_pw')
      h.removeAttribute('aria-valuenow')
      try { localStorage.removeItem(KEY) } catch {}
      this.fit()
    })
    h.addEventListener('keydown', (e) => {
      const d = { ArrowLeft: 16, ArrowRight: -16 }[e.key]
      if (!d) return
      e.preventDefault()
      e.stopPropagation()
      set(p.getBoundingClientRect().width + d, true)
    })
  }

  // A message's doc: a URL as given, or a path in the model's repository (with an optional #anchor).
  docHref(doc) {
    if (!doc) return null
    if (/^https?:\/\//.test(doc)) return doc
    const repo = repoUrl(this.m.meta)
    if (!repo) return this.hasAttribute('open-sources') ? '' : null
    const [path, anchor] = doc.replace(/^\.\//, '').split('#')
    const ref = this.m.meta['generated-from'] || 'HEAD'
    return `${repo}/blob/${encodeURIComponent(ref)}/${path.split('/').map(encodeURIComponent).join('/')}${anchor ? '#' + anchor : ''}`
  }

  // ---- what changed, in words

  // A commit of the range as a link, with its pull request when its subject names one.
  commitLink(hash) {
    const c = (this.file.commits || {})[hash] || {}
    const repo = repoUrl(metaOf(this.file.now))
    const a = (path, text) => (repo ? `<a href="${esc(`${repo}/${path}`)}" target="_blank" rel="noopener"${c.subject ? ` title="${esc(c.subject)}"` : ''}>${esc(text)}</a>` : `<span title="${esc(c.subject || '')}">${esc(text)}</span>`)
    return c.pr ? a(`pull/${c.pr}`, `#${c.pr}`) : a(`commit/${hash}`, hash.slice(0, 7))
  }
  stopLinks(st) {
    const flows = st.flows.map((id) => `<a href="#" data-act="flow" data-id="${esc(id)}">Flow: ${esc(this.flowName(id))}</a>`)
    const links = [...flows, ...st.commits.map((h) => this.commitLink(h))]
    return links.length ? `<p class="links">${links.join('')}</p>` : ''
  }
  flowName(id) {
    const c = this.cmp.flows.get(id)
    const f = (c && (c.after || c.before)) || this.cmp.B.flows.find((x) => x.id === id)
    return f ? f.name : id
  }

  // With nothing selected, the side panel lists the changes: the headlines, the flows, and how much
  // changed outside the map.
  changesPanel() {
    const { cmp, file, stops } = this
    const s = this.s
    const opt = file.opt
    const parts = [cardHead(opt ? esc(opt.name) : 'All changes', 'hide-details')]
    if (opt) parts.push(this.optionText(opt))
    // A flow that changed has its own line under Flows, so the list leaves it out; the walkthrough keeps it.
    const listed = stops.map((st, i) => [st, i]).filter(([st]) => st.ids.length || st.edges.length || !st.flows.length)
    if (!stops.length) parts.push(`<p class="same">${opt ? 'This option changes nothing on the map.' : 'The architecture is the same at both points.'}</p>`)
    else if (listed.length) parts.push(`<ol class="stops">${listed.map(([st, i]) => `<li><button type="button" data-act="stop" data-id="${i}" aria-pressed="${s.spot === i}">${leadOf(st.text)}</button>${this.stopLinks(st)}</li>`).join('')}</ol>`)
    const flows = [...cmp.flows].filter(([, c]) => c.status !== 'reworded')
    if (flows.length) parts.push(`<h4>Flows</h4><ul class="plain">${flows.map(([id, c]) => `<li>${statusChip(c.status)}<a href="#" data-act="flow" data-id="${esc(id)}">${esc(this.flowName(id))}</a> <span class="muted">${esc(stepCount(c))}</span></li>`).join('')}</ul>`)
    const n = (x, w) => `${x} ${w}${x === 1 ? '' : 's'}`
    const off = Object.entries(file.unplaced || {}).sort((a, b) => b[1] - a[1])
    if (off.length) {
      const total = off.reduce((t, [, k]) => t + k, 0)
      parts.push(`<h4>Not on the map</h4><p>${n(total, 'changed file')}: ${off.slice(0, 4).map(([k, v]) => `${esc(k)} (${v})`).join(', ')}${off.length > 4 ? ' and others' : ''}.</p>`)
    }
    if (cmp.corrections.length) parts.push(`<p class="muted">${n(cmp.corrections.length, 'difference')} left unmarked: no changed file explains ${cmp.corrections.length === 1 ? 'it, so it comes' : 'them, so they come'} from the model being corrected.</p>`)
    if (opt && opt.questions.length) parts.push(`<h4>Open questions</h4><ul class="plain questions">${opt.questions.map((q) => `<li>${inlineCode(q)}</li>`).join('')}</ul>`)
    if (opt && this.prop.problems.length) parts.push(`<p class="muted">${esc(this.prop.problems.join('; '))}</p>`)
    return parts.join('')
  }
  // A proposal option's pitch, then its pros, cons and risks as sections of their own, above what it changes.
  // Trade-offs start "Pro:", "Con:" or "Risk:"; any other is a note.
  optionText(opt) {
    const kind = (t) => (/^pro:/i.test(t) ? 'pro' : /^con:/i.test(t) ? 'con' : /^risk:/i.test(t) ? 'risk' : 'note')
    const heads = { pro: 'Pros', con: 'Cons', risk: 'Risks', note: 'Notes' }
    const sections = Object.keys(heads).map((k) => {
      const items = opt.tradeoffs.filter((t) => kind(t) === k)
      return items.length ? `<h4>${heads[k]}</h4><ul class="tradeoffs">${items.map((t) => `<li class="${k}">${inlineCode(t.replace(/^(pro|con|risk):\s*/i, '').replace(/^[a-z]/, (c) => c.toUpperCase()))}</li>`).join('')}</ul>` : ''
    })
    const brief = (opt.summary ? `<p class="pitch">${inlineCode(opt.summary)}</p>` : '') + sections.join('')
    return (brief ? `<div class="brief">${brief}</div>` : '') + `<h3 class="subhead">What it changes</h3>`
  }

  // What happened to a part, at the top of its card, with the old value of each fact that changed.
  diffNote(id) {
    const m = this.marks.nodes.get(id)
    if (!m) return this.dInside().has(id) ? `<p>${statusChip('changed', 'changes inside')}</p>` : ''
    return `<p>${statusChip(m.status)}</p>${this.factRows(m.what)}`
  }
  factRows(what) {
    const rows = what.filter((w) => w.field !== 'steps')
    // A description that only gained words shows those words.
    const text = (w) => (w.field === 'description' && newWords(w) ? `<ins>${esc(newWords(w))}</ins>` : changeText(w))
    return rows.length ? `<dl class="facts">${rows.map((w) => `<dt>${esc(w.field === 'description' && newWords(w) ? 'adds' : w.field)}</dt><dd>${text(w)}</dd>`).join('')}</dl>` : ''
  }
  kindLabel(n) {
    if (n.meta.kind === 'domain') return 'domain'
    if (n.meta['view-internal']) return `${n.meta['hidden-components']} components combined`
    if (n.meta['category-group']) return `${n.children.length} external services`
    if (this.isExternal(n)) return 'external'
    if (this.m.brokers.has(n.id)) return 'message broker'
    return n.meta.kind || n.type
  }

  // What is selected on the map, in a card beside it. Redrawn only when it says something else, so it keeps
  // its tab and where it was scrolled; it fades in for a new selection and out when nothing is selected.
  renderCard(view, write) {
    const { card } = this.$
    const s = this.s
    const edge = !s.flow && !s.node && s.edge && view.strands && view.strands.find((x) => x.key === s.edge)
    const key = s.flow ? null : s.node && this.m.N.has(s.node) ? `node ${s.node}` : edge ? `edge ${s.edge}` : null
    const still = reducedMotion()
    if (!key) {
      const shown = this._cardKey
      this._cardKey = this._cardHtml = null
      if (!shown) return
      if (card.contains(this.shadowRoot.activeElement)) this.shadowRoot.activeElement.blur()
      const gone = () => {
        card.hidden = true
        card.innerHTML = ''
        this.$.body.style.minHeight = ''
      }
      if (s.flow || still) return gone()
      card.inert = true
      this._fade = card.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease-out', fill: 'forwards' })
      this._fade.onfinish = gone
      return
    }
    const fresh = key !== this._cardKey
    if (fresh) {
      if (this._fade) this._fade.onfinish = null
      if (this._fade) this._fade.cancel()
      this._fade = null
      this._tab = 0
      this._cardKey = key
      card.inert = false
    }
    const html = s.node ? this.nodeCard(this.m.N.get(s.node)) : this.edgeCard(edge)
    if (html !== this._cardHtml) {
      this._cardHtml = html
      card.innerHTML = `<div class="tick"></div><div class="pin">${html}</div>`
    }
    card.hidden = false
    this.placeCard()
    // Where no side had room for it in the window, as on a phone, the page scrolls just enough to show it.
    if (fresh && write) card.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: still ? 'auto' : 'smooth' })
    if (fresh && !still) this._fade = card.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' })
  }

  // Puts the card on the side of the selection where it covers the least: the selection itself above all,
  // then the boxes it is connected to, then the others, and never out of the window if it can be helped.
  // `keep` holds the side it is on, for when only its height or the sideways scroll changed.
  placeCard(keep) {
    const { card, svg, stage, body } = this.$
    if (!this._cardKey || card.hidden || !this.view || this.view.kind === 'seq') return
    const s = this.s
    const q = globalThis.CSS.escape
    const el = svg.querySelector(s.node ? `.node[data-id="${q(s.node)}"] .shape, .frame[data-id="${q(s.node)}"] rect` : `.edge[data-edge="${q(s.edge)}"] .hit`)
    card.style.visibility = el ? '' : 'hidden' // selected, but not on screen: in a closed container, say
    if (!el) return
    const o = body.getBoundingClientRect()
    const st = stage.getBoundingClientRect()
    // Where things come to rest, whatever a glide under way makes of them.
    const dx = st.left + parseFloat(svg.style.marginLeft || 0) - stage.scrollLeft - svg.getBoundingClientRect().left - o.left
    const rel = (r) => ({ x: r.left + dx, y: r.top - o.top, w: r.width, h: r.height })
    let a = rel(el.getBoundingClientRect())
    if (!s.node) {
      const p = el.getPointAtLength(el.getTotalLength() / 2).matrixTransform(el.getScreenCTM())
      a = { x: p.x + dx - 4, y: p.y - o.top - 4, w: 8, h: 8 }
    }
    const W = card.offsetWidth
    const H = card.offsetHeight
    card.style.setProperty('--_head', `${card.querySelector('.phead').offsetHeight}px`)
    const GAP = 12
    const maxX = st.right - o.left - W - 4
    // The part of the map in the window, below a pinned toolbar.
    const top = Math.max(0, -o.top + 8)
    const bottom = Math.max(top + H, (window.innerHeight || 800) - o.top - 8)
    const x = clamp(a.x + a.w / 2 - W / 2, 4, maxX)
    const y = clamp(a.y + a.h / 2 - Math.min(H / 2, 90), top, bottom - H)
    const at = { right: [a.x + a.w + GAP, y], left: [a.x - W - GAP, y], below: [x, a.y + a.h + GAP], above: [x, a.y - H - GAP] }
    if (!keep || !this._side) {
      const ends = s.node ? [s.node] : this.view.strands.filter((t) => t.key === s.edge).flatMap((t) => t.links.flatMap((l) => [l.a, l.b]))
      const near = new Set(this.view.links.flatMap((l) => (ends.includes(l.a) || ends.includes(l.b) ? [l.a, l.b] : [])))
      const over = (x, y, b) => overlapArea({ x, y, w: W, h: H }, b)
      const boxes = [...svg.querySelectorAll('.node')].filter((e) => e.dataset.id !== s.node).map((e) => [rel(e.querySelector('.shape').getBoundingClientRect()), ends.includes(e.dataset.id) ? 12 : near.has(e.dataset.id) ? 4 : 1])
      const cost = ([cx, cy]) => {
        const put = clamp(cx, 4, maxX)
        const out = Math.max(0, top - cy) + Math.max(0, cy + H - bottom)
        return over(put, cy, a) * 400 + out * W * 4 + (cy < 0 ? 1e7 : 0) + boxes.reduce((n, [b, k]) => n + k * over(put, cy, b), 0)
      }
      this._side = Object.keys(at).reduce((m, k) => (cost(at[k]) < cost(at[m]) ? k : m))
    }
    const side = this._side
    const px = Math.round(clamp(at[side][0], 4, maxX))
    const py = Math.round(Math.max(0, at[side][1]))
    card.style.left = `${px}px`
    card.style.top = `${py}px`
    // Room for a card that runs past the end of the map.
    body.style.minHeight = py + H + 8 > stage.offsetHeight ? `${py + H + 8}px` : ''
    const tick = card.querySelector('.tick').style
    const along = side === 'left' || side === 'right'
    tick.left = `${side === 'right' ? -7 : side === 'left' ? W - 6 : clamp(a.x + a.w / 2 - px - 6, 14, W - 27)}px`
    tick.top = `${along ? clamp(a.y + a.h / 2 - py - 6, 14, H - 27) : side === 'below' ? -7 : H - 6}px`
  }

  onCardClick(e) {
    const b = e.target.closest('[data-tab]')
    if (!b) return this.onPanelClick(e)
    this._tab = Number(b.dataset.tab)
    const was = this.$.card.querySelector('.pin').scrollTop
    this.renderCard(this.view)
    // Scrolled past the description, the new list starts right under the pinned tabs.
    const pin = this.$.card.querySelector('.pin')
    const head = pin.querySelector('.phead').offsetHeight
    pin.scrollTop = Math.min(was, Math.max(0, pin.querySelector('.tabs').offsetTop - head))
    this.$.card.querySelector(`[data-tab="${this._tab}"]`)?.focus({ preventScroll: true })
  }

  // Lists of [name, items] as tabs, one visible at a time.
  tabs(lists) {
    const shown = lists.filter((l) => l[1].length)
    if (!shown.length) return ''
    const on = Math.min(this._tab || 0, shown.length - 1)
    return `<div class="tabs" role="tablist">${shown.map(([name], i) => `<button type="button" role="tab" data-tab="${i}" aria-selected="${i === on}">${esc(name)}<span class="n">${shown[i][1].length}</span></button>`).join('')}</div><div class="lists">${shown.map(([, items], i) => `<ul role="tabpanel"${i === on ? ' class="on"' : ''}>${items.join('')}</ul>`).join('')}</div>`
  }

  nodeCard(n) {
    const { N, edges } = this.m
    const parts = [cardHead(`${esc(n.name)}<span class="chip">${esc(this.kindLabel(n))}</span>`)]
    if (this.marked()) parts.push(this.diffNote(n.id))
    const files = this.touchedFiles(n.id)
    if (files.length) parts.push(`<p>${statusChip('changed', `${files.length} file${files.length === 1 ? '' : 's'} changed since ${esc(this._touched.since)}`)}</p>`)
    else if (this.touchedInside(n.id)) parts.push(`<p>${statusChip('changed', 'changes inside')}</p>`)
    if (n.meta['category-group']) {
      // A category group has no connections of its own: list its services, each with who calls it.
      parts.push(`<h4>Services</h4><ul>`)
      for (const c of n.children) {
        const k = N.get(c)
        const callers = [...new Set(edges.filter((e) => e.dst === c).map((e) => N.get(e.src).name))]
        parts.push(`<li><a href="#" data-act="select" data-id="${esc(c)}">${esc(k.name)}</a>${callers.length ? ` <span class="muted">from ${esc(callers.join(', '))}</span>` : ''}</li>`)
      }
      parts.push(`</ul>`)
      return parts.join('')
    }
    if (n.desc) parts.push(`<p>${esc(n.desc)}</p>`)
    const detailed = n.details['detailed-architecture']
    if (detailed) parts.push(`<p><a href="${esc(detailed)}"${/^[a-z][a-z0-9+.-]*:/i.test(detailed) ? '' : ` data-ask="model" data-id="${esc(n.id)}" data-path="${esc(detailed)}"`}>Open its architecture</a></p>`)
    const ifaces = n.interfaces.map((i) => {
      return `<li>${esc(ifaceText(i))}${i.description ? ` <span class="muted">${esc(i.description)}</span>` : ''}</li>`
    })
    const link = (e, id) => {
      const proto = protocolLabel([e])
      const c = this.marked() && this.marks.edges.get(e.id)
      return `<li>${c && c.status ? statusChip(c.status) : ''}<a href="#" data-act="select" data-id="${esc(id)}">${esc(N.get(id).name)}</a>${proto ? ` <span class="muted">${esc(proto)}</span>` : ''}${e.desc ? `<br><span class="muted">${esc(e.desc)}</span>` : ''}</li>`
    }
    const seen = (e) => !this.cmp || !this.edgeGone(e)
    const callers = edges.filter((e) => e.dst === n.id && seen(e)).map((e) => link(e, e.src))
    const calls = edges.filter((e) => e.src === n.id && seen(e)).map((e) => link(e, e.dst))
    const sources = this.sourceLinks(n).map((l) => `<li>${this.sourceLink(n.id, l.text, l.href, l.text, l.old)}</li>`)
    const changed = files.slice(0, 50).map((f) => `<li>${f.deleted ? `<del>${esc(f.path)}</del>` : this.sourceLink(n.id, f.path, '', f.path)}</li>`)
    if (files.length > 50) changed.push(`<li class="muted">${files.length - 50} more</li>`)
    parts.push(this.tabs([['Changed', changed], ['Called by', callers], ['Calls', calls], ['Interfaces', ifaces], ['Source', sources]]))
    if (n.from && this.hasAttribute('reveal')) parts.push(`<p class="reveal">${this.revealLink(n.from[0])}</p>`)
    return parts.join('')
  }

  sourceLinks(n) {
    const sources = Array.isArray(n.meta.sources) ? n.meta.sources : []
    const repo = repoUrl(this.m.meta)
    if (!repo && !this.hasAttribute('open-sources')) return []
    // The files of a part that is gone are only there at the old commit.
    const old = this.cmp && (this.marks.nodes.get(n.id) || {}).side === 'then' && this.file.from && this.file.from.commit
    const ref = old || this.m.meta['generated-from'] || 'HEAD'
    return sources.map((src) => {
      const clean = String(src).replace(/^\.\//, '')
      const head = clean.split(/[*?[]/)[0]
      const dir = (head === clean ? clean : head.slice(0, head.lastIndexOf('/') + 1)).replace(/\/$/, '')
      const href = repo && `${repo}/tree/${encodeURIComponent(ref)}/${dir.split('/').map(encodeURIComponent).join('/')}`
      return { text: clean, href, old: !!old }
    })
  }

  // An arrow's connections, one entry each: who to whom, what for, over which protocol. What they all share,
  // a protocol or what happened to them, is said once under the title instead.
  edgeCard(t) {
    const { N } = this.m
    const all = t.links.flatMap((l) => l.edges)
    const ends = (e) => `${N.get(e.src).name} → ${N.get(e.dst).name}`
    const title = this.strandName(t)
    const items = all.map((e) => {
      const c = (this.marked() && this.marks.edges.get(e.id)) || {}
      const what = c.what || []
      // A fact that changed shows its old value in its usual place.
      const fact = (field, now) => {
        const w = what.find((x) => x.field === field)
        return w ? changeText(w) : esc(now)
      }
      return { who: fact('ends', ends(e)), moved: what.some((w) => w.field === 'ends'), proto: fact('protocol', protocolLabel([e])), chip: c.status ? statusChip(c.status) : '', desc: esc(e.desc || 'No description'), reveal: this.revealLink(e.from[0]) }
    })
    const shared = (k) => (items.every((i) => i[k] === items[0][k]) ? items[0][k] : '')
    const proto = shared('proto')
    const chip = shared('chip')
    // The names are only repeated where they say more than the title, or have a mark to carry.
    const named = all.some((e) => ends(e) !== title) || items.some((i) => i.moved || (i.chip && !chip))
    const parts = [cardHead(esc(title))]
    if (proto || chip) parts.push(`<p class="shared">${chip}${proto}</p>`)
    parts.push(`<ul class="entries">`)
    for (const i of items.slice(0, 20)) {
      const who = named ? `<div class="who"><span>${i.who}</span>${chip ? '' : i.chip}</div>` : ''
      parts.push(`<li>${who}${i.desc}${!proto && i.proto ? `<div class="muted">${i.proto}</div>` : ''}${i.reveal && `<div class="reveal">${i.reveal}</div>`}</li>`)
    }
    if (items.length > 20) parts.push(`<li class="muted">${items.length - 20} more</li>`)
    parts.push(`</ul>`)
    return parts.join('')
  }

  // ---------------------------------------------------------------------------------------------
  // Interaction

  onCanvasClick(e) {
    const s = this.s
    const nodeEl = e.target.closest('[data-id]')
    const edgeEl = e.target.closest('[data-edge]')
    const foldEl = !s.flow && e.target.closest('[data-fold]')
    if (foldEl) return this.toggleOpen(foldEl.dataset.fold)
    if (s.flow) {
      const sqEl = e.target.closest('[data-squash]')
      if (sqEl) {
        this.toggleSquash(sqEl.dataset.squash)
        return
      }
      const foldEl = e.target.closest('[data-unfold]')
      if (foldEl) return this.toggleFold(parseInt(foldEl.dataset.unfold, 10))
      const detEl = e.target.closest('[data-details]')
      if (detEl) return this.toggleStepDetails(parseInt(detEl.dataset.details, 10))
      const rowEl = e.target.closest('[data-step]')
      if (rowEl) {
        s.step = parseInt(rowEl.dataset.step, 10)
        this.update()
      }
      return
    }
    if (nodeEl) {
      const id = nodeEl.dataset.id
      const n = this.m.N.get(id)
      s.edge = null
      if (!nodeEl.dataset.frame && n.children.some((c) => this.shown(c))) {
        // A container at this level: open it where it stands.
        return this.toggleOpen(id)
      } else s.node = s.node === id ? null : id
      this.hideTip()
      this.update()
      return
    }
    if (edgeEl) {
      s.node = null
      s.edge = s.edge === edgeEl.dataset.edge ? null : edgeEl.dataset.edge
      this.hideTip()
      this.update()
      return
    }
    if (s.node || s.edge || s.spot != null) {
      s.node = s.edge = s.spot = null
      this.update()
    }
  }

  // Opens a container in place on the map, or closes it, keeping focus on its toggle.
  toggleOpen(id) {
    const s = this.s
    if (s.open.has(id)) {
      s.open.delete(id)
      // Closing takes the parts inside off screen, and regroups the connections.
      if (s.node && s.node !== id && this.m.path(s.node).includes(id)) s.node = null
    } else s.open.add(id)
    s.edge = null
    this.update()
    // Focus stays on the container: the collapse icon of its open frame, or its box again once closed.
    const q = globalThis.CSS.escape(id)
    this.shadowRoot.querySelector(`[data-fold="${q}"], .node[data-id="${q}"]`)?.focus({ preventScroll: true })
  }

  onPanelClick(e) {
    const a = e.target.closest('a[data-ask]')
    if (a && a.dataset.ask) return this.onHostLink(a, e)
    const t = e.target.closest('[data-act]')
    if (!t) return
    e.preventDefault()
    const s = this.s
    if (t.dataset.act === 'close') s.node = s.edge = null
    else if (t.dataset.act === 'hide-details') s[s.flow ? 'stepDetails' : 'details'] = false
    else if (t.dataset.act === 'flow') this.openFlow(t.dataset.id)
    else if (t.dataset.act === 'select') {
      const id = t.dataset.id
      this.reveal(id)
      s.spot = null
      s.node = id
    } else if (t.dataset.act === 'stop') this.goStop(Number(t.dataset.id))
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
    } else if (step && this.cmp && s.diff === 'tour') {
      e.preventDefault()
      this.goStop((s.stop || 0) + (e.key === 'ArrowRight' ? 1 : -1))
      this.update()
    } else if (e.key === 'Escape') {
      if (s.spot != null) s.spot = null
      else if (s.node || s.edge) s.node = s.edge = null
      else if (s.flow) s.flow = null
      else return
      this.update()
    }
  }

  // ---- tooltip
  showTip(e) {
    const el = e.target.closest('[data-id],[data-edge]')
    if (!el || !this.m) return
    // A box or arrow whose card is open has nothing to add: the card says it all.
    if (!this.s.flow && (el.dataset.id ? el.dataset.id === this.s.node : el.dataset.edge === this.s.edge)) return this.hideTip()
    let text = ''
    if (el.dataset.id) text = firstSentence(this.m.N.get(el.dataset.id).desc)
    else {
      const t = this.view.strands && this.view.strands.find((x) => x.key === el.dataset.edge)
      if (t && t.outer) text = this.partsTip(t)
      else if (t) {
        const es = t.links.flatMap((l) => l.edges)
        text = es.length > 1 ? `${es.length} connections. ${firstSentence(es[0].desc)}` : firstSentence(es[0].desc)
      }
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
    this._tipFor = null
    this.moveTip(e)
  }
  // Which parts a frame's arrow stands for, one line each way.
  partsTip(t) {
    const name = (id) => this.m.N.get(id).name
    const list = (ids) => (ids.length < 2 ? ids.map(name).join('') : `${ids.slice(0, -1).map(name).join(', ')} and ${name(ids[ids.length - 1])}`)
    return [t.parts.out.length && `${list(t.parts.out)} → ${name(t.outer)}`, t.parts.in.length && `${name(t.outer)} → ${list(t.parts.in)}`].filter(Boolean).join('\n')
  }
  hideTip() {
    const tip = this.$.tip
    tip.classList.remove('on')
    if (tip.hidePopover && tip.matches(':popover-open')) {
      try { tip.hidePopover() } catch {}
    }
  }
  // Place the tip below-right of the pointer, flipping to the other side when it would leave the viewport.
  // On the map, a box's tip and a frame arrow's stay put instead, clear of the arrows they light (dockTip).
  moveTip(e) {
    const tip = this.$.tip
    if (!tip.classList.contains('on')) return
    const el = !this.s.flow && this.view && this.view.strands && e.target.closest('.node, .edge')
    const t = el && el.dataset.edge && this.view.strands.find((x) => x.key === el.dataset.edge)
    if (el && (!t || t.outer)) {
      if (this._tipFor !== el) this.dockTip(el, t)
      this._tipFor = el
      return
    }
    const { vw, vh } = windowSize()
    const w = tip.offsetWidth
    const h = tip.offsetHeight
    let x = e.clientX + 12
    let y = e.clientY + 16
    if (x + w > vw - TIP_GAP) x = e.clientX - 12 - w
    if (y + h > vh - TIP_GAP) y = e.clientY - 12 - h
    ;[x, y] = clampToWindow(x, y, w, h)
    tip.style.left = `${Math.round(x)}px`
    tip.style.top = `${Math.round(y)}px`
  }

  // Puts the tip beside its box, or by the point where a frame's arrow crosses the frame, or above or
  // below the frame, wherever it covers the least of what it explains: first the arrows it lights, then
  // the boxes they join, then any other box.
  dockTip(el, t) {
    const { svg, tip } = this.$
    const id = el.dataset.id
    const links = t ? t.links : this.view.strands.flatMap((x) => x.links).filter((l) => l.a === id || l.b === id)
    const keys = new Set(links.map((l) => l.key))
    const joined = new Set(links.flatMap((l) => [l.a, l.b]))
    const lines = [...svg.querySelectorAll('.wire')].filter((w) => keys.has(w.dataset.link)).map((w) => {
      const m = w.getScreenCTM()
      const len = w.getTotalLength()
      const n = Math.max(1, Math.ceil(len / 8))
      return Array.from({ length: n + 1 }, (_, i) => {
        const q = w.getPointAtLength((len * i) / n)
        return [q.x * m.a + m.e, q.y * m.d + m.f]
      })
    })
    const pts = lines.flat()
    const boxes = [...svg.querySelectorAll('.node')].map((n) => {
      const r = n.getBoundingClientRect()
      return { b: { x: r.left, y: r.top, w: r.width, h: r.height }, k: n === el ? 8 : joined.has(n.dataset.id) ? 3 : 1 }
    })
    const w = tip.offsetWidth
    const h = tip.offsetHeight
    const gap = TIP_GAP
    const own = el.getBoundingClientRect()
    const spots = []
    const outside = (r) => spots.push([r.left, r.bottom + gap], [r.right - w, r.bottom + gap], [r.left, r.top - gap - h], [r.right - w, r.top - gap - h])
    if (!t) {
      outside(own)
      spots.push([own.left - gap - w, own.top], [own.right + gap, own.top])
    }
    let at = null // where the arrow crosses its frame
    const around = t ? [t.frame] : this.m.path(id).slice(0, -1)
    for (const g of svg.querySelectorAll('.frame')) {
      const rect = g.querySelector('rect')
      if (!rect || !around.includes(g.dataset.id)) continue
      const r = rect.getBoundingClientRect()
      outside(r)
      if (!t || at) continue
      const inside = ([x, y]) => x > r.left && x < r.right && y > r.top && y < r.bottom
      for (const l of lines) {
        const i = l.findIndex((q, i) => i && inside(q) !== inside(l[i - 1]))
        if (i > 0) at = l[i]
        if (at) break
      }
    }
    if (at) {
      for (const d of [gap, gap * 3, gap * 6]) {
        for (const x of [at[0] - w / 2, at[0] - w - d, at[0] + d]) spots.push([x, at[1] - d - h], [x, at[1] + d])
      }
    }
    const [cx, cy] = at || [(own.left + own.right) / 2, (own.top + own.bottom) / 2]
    let best = null
    for (const [x0, y0] of spots) {
      const [x, y] = clampToWindow(x0, y0, w, h)
      let cost = Math.hypot(x + w / 2 - cx, y + h / 2 - cy) / 100
      for (const [px, py] of pts) if (px > x - 4 && px < x + w + 4 && py > y - 4 && py < y + h + 4) cost += 60
      for (const { b, k } of boxes) cost += (overlapArea({ x, y, w, h }, b) / 100) * k
      if (!best || cost < best.cost) best = { x, y, cost }
    }
    tip.style.left = `${Math.round(best.x)}px`
    tip.style.top = `${Math.round(best.y)}px`
  }
}

// The heading of a card or a panel (`title` is HTML), with the button that closes it.
function cardHead(title, act = 'close') {
  const name = act === 'close' ? 'aria-label="Close"' : 'aria-label="Hide details" title="Hide details"'
  return `<div class="phead"><h3>${title}</h3><button type="button" class="close" data-act="${act}" ${name}>${CROSS}</button></div>`
}

// What happened to a part, a connection or a flow: added, changed or removed, each in its own colour.
const statusChip = (status, text = status) => `<span class="dchip ${status}">${text}</span>`

// A fact's old value and its new one, or the only one there is.
function changeText(w) {
  return `${w.before ? `<del>${esc(w.before)}</del>` : ''}${w.before && w.after ? ' → ' : ''}${w.after ? `<ins>${esc(w.after)}</ins>` : ''}`
}

function protocolLabel(es) {
  const set = new Set(es.map((e) => e.detail || e.protocol).filter(Boolean))
  return [...set].join(', ')
}

// The collapse arrow (a chevron pointing down at the open contents) centred on a point, over a larger transparent
// hit area. Drawn rather than typed, so it lines up with the title whatever font the page falls back to.
function collapseIcon(x, y) {
  return `<rect x="${r1(x - 10)}" y="${r1(y - 10)}" width="20" height="20" fill="transparent"/><path d="M${r1(x - 4)},${r1(y - 2)} l4,4 l4,-4"/>`
}

// The icon before the title of a container opened in place on the map, which closes it: the same one
// as the sequence view's band toggle.
function foldToggle(id, name, x, y) {
  const what = `Close ${name}`
  return `<g class="fold" data-fold="${esc(id)}" tabindex="0" role="button" aria-label="${esc(what)}" aria-expanded="true"><title>${esc(what)}</title>${collapseIcon(x, y)}</g>`
}

function shape(n, b, container, broker) {
  const { x, y, w, h } = b
  if (n.type === 'database') {
    const e = CAP
    return `<path class="shape" d="M${x},${y + e} a${w / 2},${e} 0 0 1 ${w},0 v${h - 2 * e} a${w / 2},${e} 0 0 1 ${-w},0 z"/><path class="cap" d="M${x},${y + e} a${w / 2},${e} 0 0 0 ${w},0"/>`
  }
  const box = `<rect class="shape" x="${x}" y="${y}" width="${w}" height="${h}" rx="${broker ? h / 2 : 14}"/>`
  if (n.type === 'actor') {
    const gx = x + PAD_X + 6
    const gy = y + h / 2
    return `${box}<circle class="glyph" cx="${r1(gx)}" cy="${gy - 4}" r="3.5"/><path class="glyph" d="M${r1(gx - 6)},${gy + 7} a6,6 0 0 1 12,0"/>`
  }
  // A second layer behind a box says it holds parts.
  return (container && !broker ? `<rect class="stack" x="${x + STACK}" y="${y + STACK}" width="${w}" height="${h}" rx="14"/>` : '') + box
}

const DIFF_WORDS = { added: 'added', changed: 'changed', removed: 'removed', inside: 'changes inside' }
// The mark on a changed box's corner. Drawn, not typed, so it sits at the disc's exact centre in any font.
function badge(st, b) {
  const cx = r1(b.x + b.w - 3)
  const cy = r1(b.y + 3)
  const a = 3.5
  const glyph = {
    added: `M${cx - a} ${cy}H${cx + a}M${cx} ${cy - a}V${cy + a}`,
    removed: `M${cx - a} ${cy}H${cx + a}`,
    changed: `M${cx - 3} ${cy - 1.75}H${cx + 3}M${cx - 3} ${cy + 1.75}H${cx + 3}`,
  }[st === 'inside' ? 'changed' : st]
  return `<g class="dbadge ${st}" aria-hidden="true"><circle class="disc" cx="${cx}" cy="${cy}" r="8"/><path class="glyph" d="${glyph}"/></g>`
}

// A change's text with its first sentence as the lead, and the rest under it.
function leadOf(text) {
  const m = /^(.+?[.!?])\s+(?=[^\s\p{Ll}])([\s\S]+)$/u.exec(text)
  return m ? `<b>${esc(m[1])}</b><span>${esc(m[2])}</span>` : `<b>${esc(text)}</b>`
}

function text(n, b, lines, kind) {
  // Labels start at the left padding; a cylinder's is centred in its body, below the top cap.
  const db = n.type === 'database'
  const x = db ? b.x + b.w / 2 : b.x + PAD_X + (n.type === 'actor' ? GLYPH : 0)
  const cy = b.y + b.h / 2 + (db ? CAP : 0) - (kind ? KIND_UP : 0)
  const top = cy - ((lines.length - 1) * LINE) / 2 + FONT / 3
  return `<text text-anchor="${db ? 'middle' : 'start'}">${lines.map((l, i) => `<tspan x="${r1(x)}" y="${r1(top + i * LINE)}">${esc(l)}</tspan>`).join('')}</text>${kind ? `<text class="kind" x="${r1(x)}" y="${r1(top + (lines.length - 1) * LINE + 18)}">${esc(kind)}</text>` : ''}`
}

if (globalThis.customElements && !customElements.get('calmview-map')) customElements.define('calmview-map', CalmviewMap)
export { optionFlows, CalmviewMap, parseModel, layered, viewsOf, applyView, exportView, compareModels, readChanges, mergeModels, isChanges, isProposals, isPatch, applyPatch, proposalOptions }
