// Tests for the VS Code extension's parts that need no editor, and the viewer and validator hooks it relies on.
// Run with: node --test dev/*.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkModel } from '../scripts/lib/check.mjs'
import { CalmviewMap, applyView, parseModel } from '../viewer/calmview.js'
import { anchorOf, elementAt, findElement, nodeAt, parseTree } from '../vscode/lib/json.js'

const connects = (id, a, b) => ({ 'unique-id': id, description: id, protocol: 'HTTP', 'relationship-type': { connects: { source: { node: a }, destination: { node: b } } } })
const model = {
  nodes: [
    { 'unique-id': 'app', 'node-type': 'system', name: 'App', description: 'x' },
    { 'unique-id': 'api', 'node-type': 'service', name: 'API', description: 'x', metadata: { public: true, sources: ['src/api'] } },
    { 'unique-id': 'worker', 'node-type': 'service', name: 'Worker', description: 'x', metadata: { sources: ['src/gone'] } },
    { 'unique-id': 'db', 'node-type': 'database', name: 'DB', description: 'x', metadata: { sources: ['db'] } },
    { 'unique-id': 'user', 'node-type': 'actor', name: 'User', description: 'x' },
  ],
  relationships: [
    { 'unique-id': 'app-parts', 'relationship-type': { 'composed-of': { container: 'app', nodes: ['api', 'worker', 'db'] } } },
    connects('worker-to-db', 'worker', 'db'),
    connects('user-to-api', 'user', 'api'),
    connects('api-to-worker', 'api', 'worker'),
  ],
  flows: [
    {
      'unique-id': 'flow-a',
      name: 'A',
      description: 'x',
      transitions: ['worker-to-db', 'user-to-api', 'api-to-worker'].map((r, i) => ({ 'relationship-unique-id': r, 'sequence-number': i + 1, description: r })),
    },
  ],
}
const text = JSON.stringify(model, null, 2)

test('finds elements in the text, and the element at a place', () => {
  const tree = parseTree(text)
  const step = findElement(tree, 'flow-a', 2)
  assert.match(text.slice(step.start, step.end), /"user-to-api"/)
  assert.deepEqual(elementAt(tree, step.start + 3), { id: 'flow-a', step: 2 })
  assert.deepEqual(elementAt(tree, text.indexOf('src/gone')), { id: 'worker' })
  assert.equal(elementAt(tree, 0), null)
  assert.equal(findElement(tree, 'nope'), null)
})

test('a mistake in the JSON is placed where it is', () => {
  const at = (t) => {
    try {
      parseTree(t)
    } catch (e) {
      return e.offset
    }
  }
  assert.equal(at('{"a": 1,}'), 7)
  assert.equal(at('{"a": [1 2]}'), 9)
  assert.equal(at('{"a": 1'), 7)
  assert.equal(at('{"a": 1}'), undefined)
})

test('each problem is on the element it is about, with metadata as an object or a list', () => {
  for (const wrap of [(m) => m, (m) => [{ other: 1 }, m]]) {
    const doc = structuredClone(model)
    doc.nodes[2].metadata = wrap(doc.nodes[2].metadata)
    doc.flows[0].transitions[1]['relationship-unique-id'] = 'missing'
    const t = JSON.stringify(doc, null, 2)
    const tree = parseTree(t)
    const { errors } = checkModel(doc, { root: 'here', found: (s) => s !== 'src/gone' })
    const placed = errors.map((e) => {
      const { start, end } = anchorOf(t, nodeAt(tree, e.at))
      return t.slice(start, end)
    })
    assert.deepEqual(placed, ['"src/gone"', '"missing"'])
  }
})

test('an audience view still knows the ids and steps in the file', () => {
  const shown = applyView(model, { 'unique-id': 'v', keep: ['public', 'external'] })
  const m = parseModel(shown)
  assert.deepEqual(m.N.get('app--internal').from, ['worker', 'db'])
  assert.deepEqual(m.edges.find((e) => e.id === 'api-to-app--internal').from, ['api-to-worker'])
  // The first step is internal and goes, so the rest are renumbered.
  assert.deepEqual(m.flows[0].steps.map((s) => [s.seq, s.at]), [[1, 2], [2, 3]])
  assert.doesNotMatch(JSON.stringify(shown), /worker-to-db/)
})

test('source links are only listed without a repository when the host opens them', () => {
  const m = parseModel(model)
  const viewer = (attrs) => Object.assign(Object.create(CalmviewMap.prototype), { m, s: {}, cmp: null, hasAttribute: (a) => attrs.includes(a), getAttribute: () => null })
  assert.deepEqual(viewer([]).sourceLinks(m.N.get('api')), [])
  assert.deepEqual(viewer(['open-sources']).sourceLinks(m.N.get('api')), [{ text: 'src/api', href: '', old: false }])
})
