// Tests for comparing a system at two points in time. Run with: node --test dev/*.test.mjs
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { compareModels, mergeModels, parseModel, readChanges } from '../viewer/calmview.js'
import { makeShop, nowDoc, thenDoc } from './fixtures/shop.mjs'

const root = new URL('..', import.meta.url).pathname
const changes = (...a) => spawnSync('node', [join(root, 'scripts/changes.mjs'), ...a], { encoding: 'utf8' })
const byStatus = (m, st) => [...m].filter(([, c]) => c.status === st).map(([id]) => id).sort()
let shop
let file
before(() => {
  shop = makeShop()
  shop.run('--from', shop.from, '--to', 'main', '--then', shop.at('then.json'), '--now', shop.at('now.json'), '--headlines', shop.at('headlines.json'), '-o', shop.at('c.json'))
  file = JSON.parse(readFileSync(shop.at('c.json'), 'utf8'))
})
after(() => rmSync(shop.dir, { recursive: true, force: true }))

test('finds every planted change, and only those', () => {
  const c = compareModels(thenDoc(), nowDoc())
  assert.deepEqual(byStatus(c.nodes, 'added'), ['event-bus', 'fraud-check', 'refunds', 'refunds-db'])
  assert.deepEqual(byStatus(c.nodes, 'removed'), ['back-office', 'fx-rates', 'rates-feed', 'reports'])
  assert.deepEqual(byStatus(c.nodes, 'changed'), ['gateway', 'mailer'])
  assert.deepEqual(c.nodes.get('mailer').what, [{ field: 'container', before: 'Back office', after: 'Shop' }])
  assert.deepEqual(c.nodes.get('gateway').what, [{ field: 'interface', before: 'port 8080', after: 'port 8443' }])
  assert.deepEqual(byStatus(c.edges, 'changed'), ['gateway-to-catalogue'])
})

test('rewording is not a change', () => {
  const c = compareModels(thenDoc(), nowDoc())
  assert.deepEqual(byStatus(c.nodes, 'reworded'), ['catalogue', 'money'])
})

test('sources, views, category and element order are ignored', () => {
  const a = thenDoc()
  const b = thenDoc()
  b.nodes.reverse()
  b.relationships.reverse()
  for (const n of b.nodes) n.metadata = { ...n.metadata, sources: ['elsewhere/**'], category: 'Things' }
  b.metadata.views = [{ 'unique-id': 'x' }]
  const c = compareModels(a, b)
  assert.equal(c.nodes.size + c.edges.size + c.flows.size, 0)
})

test('flow steps line up by who calls whom, not by number', () => {
  const c = compareModels(thenDoc(), nowDoc())
  const w = c.flows.get('flow-place-order').what[0]
  assert.deepEqual([w.added, w.removed], [3, 2])
  assert.deepEqual(byStatus(c.flows, 'added'), ['flow-refund-order'])
  assert.deepEqual(byStatus(c.flows, 'removed'), ['flow-refresh-rates'])
  assert.equal(c.flows.has('flow-browse'), false)
})

test('a connection that goes somewhere else is changed', () => {
  const b = thenDoc()
  b.relationships.find((r) => r['unique-id'] === 'orders-to-mailer')['relationship-type'].connects.destination.node = 'reports'
  assert.deepEqual(compareModels(thenDoc(), b).edges.get('orders-to-mailer').what, [{ field: 'ends', before: 'Orders → Mailer', after: 'Orders → Reports' }])
})

test('two models of the same commit leave nothing marked', () => {
  const out = shop.at('same.json')
  const r = changes('--repo', shop.dir, '--from', 'main', '--to', 'main', '--then', shop.at('then.json'), '--now', shop.at('now.json'), '-o', out)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stderr, /no changed file explains/)
  const c = readChanges(JSON.parse(readFileSync(out, 'utf8')))
  assert.equal([...c.nodes, ...c.edges, ...c.flows].filter(([, x]) => x.status !== 'reworded').length, 0)
  assert.ok(c.corrections.length > 10)
})

test('every real change in the range has evidence', () => {
  assert.deepEqual(readChanges(file).corrections, [])
  assert.deepEqual(file.evidence['fraud-check'], ['services/money/payments/fraud.ts', 'services/money/payments/main.ts'])
})

test('a worked-out earlier model may not differ without evidence', () => {
  const r = changes('--repo', shop.dir, '--from', 'main', '--to', 'main', '--walked', '--then', shop.at('then.json'), '--now', shop.at('now.json'), '-o', shop.at('x.json'))
  assert.equal(r.status, 1)
})

test('named evidence has to be in the range', () => {
  const f = shop.at('e.json')
  const run = () => changes('--repo', shop.dir, '--from', shop.from, '--to', 'main', '--then', shop.at('then.json'), '--now', shop.at('now.json'), '--evidence', f, '-o', shop.at('x.json'))
  writeFileSync(f, JSON.stringify({ refunds: ['nope.ts'] }))
  assert.match(run().stderr, /nope\.ts did not change/)
  writeFileSync(f, JSON.stringify({ refunds: ['services/lib/log.ts'] }))
  assert.equal(run().status, 0)
})

test('changed files no part owns are counted by folder', () => {
  assert.deepEqual(file.unplaced, { 'docs/guide': 3, docs: 1 })
})

test('commits carry their pull request, and nobody’s name', () => {
  assert.equal(Object.values(file.commits).find((c) => c.subject.startsWith('Refunds')).pr, 212)
  const { then, now, ...rest } = file
  assert.doesNotMatch(JSON.stringify(rest), /dev@example|"Dev"|author/)
})

test('headlines must name a changed element and a commit of the range', () => {
  const f = shop.at('h.json')
  const run = (h) => (writeFileSync(f, JSON.stringify([h])), changes('--repo', shop.dir, '--from', shop.from, '--to', 'main', '--then', shop.at('then.json'), '--now', shop.at('now.json'), '--headlines', f, '-o', shop.at('x.json')).stderr)
  assert.match(run({ text: 'x', ids: ['orders'], commits: [shop.to] }), /orders did not change/)
  assert.match(run({ text: 'x', ids: ['refunds'], commits: ['fffffff'] }), /not in this range/)
  assert.match(run({ text: 'x', ids: ['refunds'] }), /names no commit/)
})

test('points in time: dates, refs, words that are neither', () => {
  const at = (from) => JSON.parse(shop.run('--resolve', '--from', from)).from
  assert.equal(at('2026-09-30').date, '2026-09-24')
  assert.equal(at('main~1').date, '2026-11-12')
  const bad = changes('--repo', shop.dir, '--resolve', '--from', 'lunchtime')
  assert.equal(bad.status, 2)
  assert.match(bad.stderr, /not a commit, tag, ref or date/)
})

test('with no start given, your own last commit; if that is the tip, it suggests one', () => {
  const git = (...a) => execFileSync('git', ['-C', shop.dir, ...a], { encoding: 'utf8' })
  git('config', 'user.email', 'dev@example.com')
  const r = changes('--repo', shop.dir, '--resolve')
  assert.equal(r.status, 3)
  assert.match(r.stderr, /already the end point/)
  git('config', 'user.email', 'other@example.com')
  assert.match(changes('--repo', shop.dir, '--resolve').stderr, /no commit on this branch/)
})

test('a local branch that is behind its remote gives way to it', () => {
  const git = (...a) => execFileSync('git', ['-C', shop.dir, ...a], { encoding: 'utf8' })
  git('update-ref', 'refs/remotes/origin/main', 'main')
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  const tip = () => JSON.parse(shop.run('--resolve', '--from', shop.from)).to
  git('checkout', '-q', '--detach')
  git('update-ref', 'refs/heads/main', 'main~2')
  assert.equal(tip().input, 'origin/main')
  git('update-ref', 'refs/heads/main', 'refs/remotes/origin/main')
  git('checkout', '-q', 'main')
  git('symbolic-ref', '-d', 'refs/remotes/origin/HEAD')
})

test('without a repository, every difference counts', () => {
  const r = changes('--no-git', '--then', shop.at('then.json'), '--now', shop.at('now.json'), '-o', shop.at('n.json'))
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(readChanges(JSON.parse(readFileSync(shop.at('n.json'), 'utf8'))).corrections, [])
})

test('a model committed at the start is used when it matched the code there', () => {
  const git = (...a) => execFileSync('git', ['-C', shop.dir, '-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim()
  git('checkout', '-q', '-b', 'modelled', shop.from)
  const model = join(shop.dir, 'shop.architecture.json')
  writeFileSync(model, JSON.stringify(thenDoc(shop.from)))
  git('add', '-A')
  git('commit', '-q', '-m', 'Model')
  const start = git('rev-parse', 'HEAD')
  writeFileSync(join(shop.dir, 'services/gateway/main.go'), 'x')
  git('commit', '-qam', 'Gateway')
  const say = (from) => JSON.parse(shop.run('--resolve', '--from', from, '--to', 'modelled', '--now', model))
  assert.equal(say(start).then, 'committed')
  assert.match(say('modelled').why, /already behind the code/)
  assert.match(say(shop.from).why, /no model is committed/)
  git('checkout', '-q', 'main')
})

test('the validator catches edits to what the changed paths do not touch', () => {
  const run = (doc, paths) => {
    writeFileSync(shop.at('v.json'), JSON.stringify(doc))
    writeFileSync(shop.at('paths.txt'), paths)
    return spawnSync('node', [join(root, 'skills/model/scripts/check-calm.mjs'), shop.at('v.json'), '--base', shop.at('then.json'), '--changed', shop.at('paths.txt')], { encoding: 'utf8' }).stdout
  }
  const doc = thenDoc(shop.from)
  assert.doesNotMatch(run(doc, 'docs/readme.md'), /^error/m)
  doc.nodes.find((n) => n['unique-id'] === 'orders').description = 'Edited.'
  assert.match(run(doc, 'docs/readme.md'), /node orders: none of its sources changed, but it was edited/)
  assert.doesNotMatch(run(doc, 'services/sales/orders/main.ts'), /^error/m)
})

test('the page is self-contained and opens the changes', () => {
  const html = shop.at('c.html')
  execFileSync('node', [join(root, 'scripts/render.mjs'), shop.at('c.json'), '-o', html])
  const text = readFileSync(html, 'utf8')
  assert.match(text, /Shop: changes since 1 Sept? 2026/)
  assert.match(text, /8 commits, 23 files/)
  assert.doesNotMatch(text, /<script[^>]+src=/)
})

test('both sides have the same parts, with each in one place', () => {
  const c = readChanges(file)
  const [then, now, both] = ['then', 'now', 'both'].map((side) => parseModel(mergeModels(file, c, side).doc))
  for (const m of [then, now]) assert.deepEqual([...m.N.keys()].sort(), [...both.N.keys()].sort())
  assert.equal([...both.N.keys()].filter((id) => id.startsWith('mailer')).length, 1)
  assert.equal(both.N.get('mailer').parent, 'shop')
  assert.equal(both.N.get('reports').parent, 'back-office')
  assert.deepEqual(then.flows.find((f) => f.id === 'flow-place-order').steps.length, 9)
})
