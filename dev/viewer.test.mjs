// Tests for the viewer's own behaviour, without a browser. Run with: node --test dev/*.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CalmviewMap, parseModel } from '../viewer/calmview.js'
import { themeToCss } from '../scripts/lib/theme.mjs'

// A viewer with no page around it: only what the method under test reads.
const viewer = (parts) => Object.assign(Object.create(CalmviewMap.prototype), { update() {}, cmp: null, $: {}, shadowRoot: { contains: () => true }, hasAttribute: () => false, getAttribute: () => null }, parts)

test('a flow opened from the list of changes closes on the first Escape', () => {
  const v = viewer({ s: { flow: null, step: 3, node: null, edge: null, spot: 2 } })
  v.onPanelClick({ target: { closest: () => ({ dataset: { act: 'flow', id: 'checkout' } }) }, preventDefault() {} })
  assert.equal(v.s.flow, 'checkout')
  assert.equal(v.s.step, 0)
  v.onKey({ key: 'Escape', target: v, composedPath: () => [{}], preventDefault() {} })
  assert.equal(v.s.flow, null)
})

test("a part's card shows an interface's path and protocol", () => {
  const m = parseModel({ nodes: [{ 'unique-id': 'api', name: 'API', interfaces: [{ 'unique-id': 'api-http', path: '/graphql', protocol: 'HTTPS' }, { 'unique-id': 'bare' }] }] })
  const html = viewer({ m, s: {} }).nodeCard(m.N.get('api'))
  assert.match(html, /<li>\/graphql, HTTPS<\/li>/)
  assert.match(html, /<li>bare<\/li>/)
})

test('a theme becomes CSS, with dark values apart and nothing that could end the rule', () => {
  const css = themeToCss({ accent: '#7c3aed', '--own': 4, bad: 'red; } body { x: y', skipped: true, dark: { accent: '#a78bfa' } })
  assert.equal(css, "calmview-map { --calmview-accent: #7c3aed; --own: 4; --calmview-bad: red  body  x: y; } calmview-map[data-theme='dark'] { --calmview-accent: #a78bfa; }")
})

test('the map names modules, workers, cron jobs and functions, once for a container that holds only one kind', () => {
  const part = (id, kind, type = 'service', sources = ['src']) => ({ 'unique-id': id, name: id, 'node-type': type, metadata: { sources, ...(kind ? { kind } : {}) } })
  const holds = (container, nodes) => ({ 'unique-id': `${container}-parts`, 'relationship-type': { 'composed-of': { container, nodes } } })
  const m = parseModel({
    nodes: [
      part('app'), part('cart', 'module'), part('checkout', 'module'), part('db', null, 'database'),
      part('jobs'), part('mailer', 'worker'), part('nightly', 'cron'), part('resize', 'function'), part('api'), part('lib', 'library'),
      part('site', null, 'webclient'), part('theirs', 'worker', 'service', [])
    ],
    relationships: [holds('app', ['cart', 'checkout', 'db']), holds('jobs', ['mailer', 'nightly', 'resize', 'api', 'lib'])]
  })
  const v = viewer({ m, s: { infra: true, open: new Set(['app', 'jobs']) } })
  const on = (id) => v.kindOn(m.N.get(id))
  assert.deepEqual(['mailer', 'nightly', 'resize'].map(on), ['worker', 'cron', 'function'])
  assert.deepEqual(['api', 'lib', 'site', 'theirs', 'db', 'app'].map(on), [null, null, null, null, null, null])
  assert.equal(v.partKinds('app'), '2 modules')
  assert.equal(v.partKinds('jobs'), null)
  assert.deepEqual(['cart', 'checkout'].map(on), [null, null])
  // A long name still widens its box, with or without a kind under it.
  m.N.get('mailer').name = m.N.get('api').name = 'Confirmation mailer'
  const { sizes } = v.sizeBoxes(['mailer', 'api'])
  for (const id of ['mailer', 'api']) assert.ok(sizes.get(id).w > 150)
  assert.ok(sizes.get('mailer').h > sizes.get('api').h)
  const b = { x: 0, y: 0, w: 112, h: 50 }
  const html = v.nodeMarkup(m.N.get('mailer'), b, ['mailer'], { cls: [], attrs: '', label: 'mailer', kind: on('mailer') })
  assert.match(html, /aria-label="mailer, worker"/)
  assert.match(html, /<text class="kind"[^>]*>worker<\/text>/)
})
