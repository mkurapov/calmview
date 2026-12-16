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
