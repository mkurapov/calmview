// Tests for a proposal's options on one shared layout. Run with: node --test dev/*.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { applyPatch, compareModels, isPatch, mergeModels, optionFlows, parseModel, proposalOptions } from '../viewer/calmview.js'

const root = new URL('..', import.meta.url).pathname
const render = (...a) => spawnSync('node', [join(root, 'scripts/render.mjs'), ...a], { encoding: 'utf8' })
const node = (id, extra = {}) => ({ 'unique-id': id, 'node-type': 'service', name: id, description: `${id}.`, ...extra })
const link = (id, a, b) => ({ 'unique-id': id, 'relationship-type': { connects: { source: { node: a }, destination: { node: b } } } })
const parts = (container, nodes) => ({ 'unique-id': `${container}-parts`, 'relationship-type': { 'composed-of': { container, nodes } } })
const base = () => ({
  name: 'Shop',
  nodes: [node('shop', { 'node-type': 'system' }), node('web'), node('orders'), node('db', { 'node-type': 'database' })],
  relationships: [parts('shop', ['web', 'orders', 'db']), link('web-orders', 'web', 'orders'), link('orders-db', 'orders', 'db')],
  flows: [],
})
const option = (id, body) => ({ metadata: { basis: 'proposal', proposal: { option: { id, name: id }, summary: `${id}.`, tradeoffs: ['Pro: one.', 'Con: two.'] } }, ...body })
const optA = () =>
  option('a', {
    nodes: { add: [node('cache', { 'node-type': 'database' })], change: { orders: { description: 'orders. Caches the stock.' } } },
    containers: { shop: ['cache'] },
    relationships: { add: [link('orders-cache', 'orders', 'cache')] },
  })
const optB = () =>
  option('b', {
    nodes: { add: [node('stock')], remove: ['db'] },
    containers: { shop: ['stock'] },
    relationships: { add: [link('orders-stock', 'orders', 'stock')], remove: ['orders-db'] },
  })

test('a patch applies by id, and says what no longer fits', () => {
  assert.ok(isPatch(optA()))
  const { doc, problems } = applyPatch(base(), optB())
  assert.deepEqual(problems, [])
  assert.deepEqual(doc.nodes.map((n) => n['unique-id']), ['shop', 'web', 'orders', 'stock'])
  assert.deepEqual(doc.relationships[0]['relationship-type']['composed-of'].nodes, ['web', 'orders', 'stock'])
  const stale = applyPatch(base(), option('x', { nodes: { change: { gone: { name: 'x' } }, add: [node('web')] } }))
  assert.deepEqual(stale.problems, ['node gone: to change, but not in the base', 'node web: to add, but already in the base'])
})

test('on a proposal, a new description is a change', () => {
  const now = applyPatch(base(), optA()).doc
  assert.equal(compareModels(base(), now).nodes.get('orders').status, 'reworded')
  assert.equal(compareModels(base(), now, { descriptions: true }).nodes.get('orders').status, 'changed')
  const [a] = proposalOptions({ basis: 'proposals', base: base(), options: [optA()] }).options
  assert.equal(a.cmp.nodes.get('orders').status, 'changed')
  assert.deepEqual(a.tradeoffs, ['Pro: one.', 'Con: two.'])
})

// What decides where things go: the parts, their containers and the connections, in order.
const shape = (g) => {
  const M = parseModel(g.doc)
  return JSON.stringify([[...M.N.values()].map((n) => `${n.id}<${n.parent}`), g.doc.relationships.map((r) => JSON.stringify(r['relationship-type']))])
}
const shapes = (doc) => {
  const { options, union } = proposalOptions(doc)
  return options.map((o) => ['then', 'now', 'both'].map((side) => shape(mergeModels(o.file, o.cmp, side, union))))
}

test('every option, on either side, lays out the same parts', () => {
  const all = shapes({ basis: 'proposals', base: base(), options: [optA(), optB()] }).flat()
  for (const s of all) assert.equal(s, all[0])
  const { options, union } = proposalOptions({ basis: 'proposals', base: base(), options: [optA(), optB()] })
  // What only the other option has is there to keep its place, and is never drawn.
  const a = mergeModels(options[0].file, options[0].cmp, 'both', union)
  assert.deepEqual([...a.others.nodes], ['stock'])
  assert.deepEqual([...a.others.rels], ['orders-stock'])
  const b = mergeModels(options[1].file, options[1].cmp, 'both', union)
  assert.deepEqual([...b.others.nodes], ['cache'])
  assert.equal(b.nodes.get('db').status, 'removed')
})

test('a flow keeps its lanes across options, and knows which steps they share', () => {
  const step = (rel, n, description) => ({ 'relationship-unique-id': rel, 'sequence-number': n, description })
  const flow = (...transitions) => ({ flows: { add: [{ 'unique-id': 'buy', name: 'Buy', transitions }] } })
  const a = { ...optA(), ...flow(step('web-orders', 1, 'Order.'), step('orders-cache', 2, 'Check the cache.')) }
  const b = { ...optB(), ...flow(step('web-orders', 1, 'Order.'), step('orders-stock', 2, 'Check the stock.')) }
  const { options } = proposalOptions({ basis: 'proposals', base: base(), options: [a, b] })
  const F = optionFlows(base(), options).get('buy')
  // Every option's steps in one list, in tab order: they set the lanes' order, the same for both options.
  assert.deepEqual(F.steps.map((s) => s.rel), ['web-orders', 'orders-cache', 'web-orders', 'orders-stock'])
  assert.ok(F.differs)
  assert.ok(F.keys.get('a').has('web-orders|0|Order.') && F.keys.get('b').has('web-orders|0|Order.'))
  assert.ok(!F.keys.get('b').has('orders-cache|0|Check the cache.'))
  // A flow both options have the same way has nothing to compare.
  const same = { ...optB(), ...flow(step('web-orders', 1, 'Order.'), step('orders-cache', 2, 'Check the cache.')) }
  assert.ok(!optionFlows(base(), proposalOptions({ basis: 'proposals', base: base(), options: [a, { ...same, relationships: { add: [link('orders-cache', 'orders', 'cache')] }, nodes: { add: [node('cache', { 'node-type': 'database' })] }, containers: { shop: ['cache'] } }] }).options).get('buy').differs)
})

test('the example proposals lay out the same in every option', () => {
  for (const dir of ['grant-spent-amounts', 'dassie-connector']) {
    const d = join(root, 'examples/proposals', dir)
    const opts = readdirSync(d).filter((f) => f.endsWith('.proposal.json')).sort().map((f) => JSON.parse(readFileSync(join(d, f), 'utf8')))
    const b = JSON.parse(readFileSync(resolve(d, opts[0].metadata.proposal.base.path), 'utf8'))
    const all = shapes({ basis: 'proposals', base: b, options: opts }).flat()
    for (const s of all) assert.equal(s, all[0], dir)
  }
})

test('render.mjs writes one page for a folder of options, and refuses one that no longer fits', () => {
  const dir = mkdtempSync(join(tmpdir(), 'calmview-proposals-'))
  try {
    writeFileSync(join(dir, 'base.architecture.json'), JSON.stringify(base()))
    for (const o of [optA(), optB()]) {
      o.metadata.proposal.base = { path: 'base.architecture.json' }
      writeFileSync(join(dir, `${o.metadata.proposal.option.id}.proposal.json`), JSON.stringify(o))
    }
    const ok = render(dir, '-o', join(dir, 'p.html'))
    assert.equal(ok.status, 0, ok.stderr)
    const html = readFileSync(join(dir, 'p.html'), 'utf8')
    assert.match(html, /"basis":"proposals"/)
    assert.match(html, /<title>2 options for Shop<\/title>/)
    writeFileSync(join(dir, 'c.proposal.json'), JSON.stringify(option('c', { metadata: { basis: 'proposal', proposal: { option: { id: 'c' }, base: { path: 'base.architecture.json' } } }, nodes: { remove: ['nope'] } })))
    const bad = render(dir, '-o', join(dir, 'q.html'))
    assert.equal(bad.status, 2)
    assert.match(bad.stderr, /node nope: to remove, but not in the base/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
