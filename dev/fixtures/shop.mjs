// A made-up shop at two points in time, with every kind of change the changes page can show: parts and
// connections added, removed and changed, a part in a new container, a removed container whose part survives, a new
// outside system, flows changed, added and removed, and wording that must not count as a change.
//
// Run it to write the changes file and page for the preview:
//   node dev/fixtures/shop.mjs [out-dir]     (default examples/shop, which dev/serve.mjs picks up)
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scripts = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts')

const node = (id, type, name, description, sources, extra = {}) => ({ 'unique-id': id, 'node-type': type, name, description, ...extra, metadata: { ...(sources ? { sources } : {}), ...(extra.metadata || {}) } })
const port = (id, p) => ({ interfaces: [{ 'unique-id': `${id}-http`, port: p }] })
const calls = (a, b, description, protocol = 'HTTPS', detail) => ({ 'unique-id': `${a}-to-${b}`, description, protocol, 'relationship-type': { connects: { source: { node: a }, destination: { node: b } } }, ...(detail ? { metadata: { 'protocol-detail': detail } } : {}) })
const uses = (a, nodes, description) => ({ 'unique-id': `${a}-uses`, description, 'relationship-type': { interacts: { actor: a, nodes } } })
const parts = (container, nodes) => ({ 'unique-id': `${container}-composed-of`, 'relationship-type': { 'composed-of': { container, nodes } } })
const flow = (id, name, description, steps, metadata = {}) => ({
  'unique-id': id, name, description, metadata,
  transitions: steps.map(([rel, text, o = {}], i) => ({ 'relationship-unique-id': rel, 'sequence-number': i + 1, description: text, direction: o.back ? 'destination-to-source' : 'source-to-destination', ...(o.depth ? { metadata: { depth: o.depth } } : {}) }))
})
const doc = (commit, nodes, relationships, flows) => ({
  $schema: 'https://calm.finos.org/release/1.3/meta/calm.json', 'unique-id': 'shop', name: 'Shop', description: 'An online shop: storefront, orders, payments and what they call.',
  metadata: { repository: 'https://github.com/example/shop', 'generated-from': commit, start: 'shop' }, nodes, relationships, flows
})

export const thenDoc = (commit = 'then') =>
  doc(commit, [
    node('shopper', 'actor', 'Shopper', 'Buys things.'),
    node('shop', 'system', 'Shop', 'The shop itself.', ['services/**', 'deploy/compose.yaml']),
    node('storefront', 'webclient', 'Storefront', 'The web shop.', ['services/storefront/**']),
    node('gateway', 'service', 'API gateway', 'Routes requests to the services.', ['services/gateway/**'], port('gateway', 8080)),
    node('sales', 'system', 'Sales', 'Catalogue and orders.', ['services/sales/**'], { metadata: { kind: 'domain' } }),
    node('catalogue', 'service', 'Catalogue', 'Products and prices.', ['services/sales/catalogue/**'], port('catalogue', 3001)),
    node('orders', 'service', 'Orders', 'Takes orders and tracks them.', ['services/sales/orders/**'], port('orders', 3002)),
    node('orders-db', 'database', 'Orders DB', 'Orders and their state.', ['services/sales/orders/migrations/**']),
    node('money', 'system', 'Money', 'Charging customers.', ['services/money/**'], { metadata: { kind: 'domain' } }),
    node('payments', 'service', 'Payments', 'Charges cards.', ['services/money/payments/**'], port('payments', 3003)),
    node('fx-rates', 'service', 'FX rates', 'Caches exchange rates.', ['services/money/fx-rates/**']),
    node('back-office', 'system', 'Back office', 'Tools for staff.', ['services/back-office/**'], { metadata: { kind: 'domain' } }),
    node('mailer', 'service', 'Mailer', 'Sends order emails.', ['services/back-office/mailer/**', 'services/mailer/**']),
    node('reports', 'service', 'Reports', 'Nightly sales reports.', ['services/back-office/reports/**'], { metadata: { kind: 'cron' } }),
    node('card-processor', 'system', 'Card processor', 'Charges cards for us.'),
    node('rates-feed', 'system', 'Rates feed', 'Publishes exchange rates.'),
    node('email-provider', 'system', 'Email provider', 'Delivers email.')
  ], [
    uses('shopper', ['storefront'], 'Browses and buys.'),
    parts('shop', ['storefront', 'gateway', 'sales', 'money', 'back-office']),
    parts('sales', ['catalogue', 'orders', 'orders-db']),
    parts('money', ['payments', 'fx-rates']),
    parts('back-office', ['mailer', 'reports']),
    calls('storefront', 'gateway', 'Every request from the browser.'),
    calls('gateway', 'catalogue', 'Product pages.', 'HTTP'),
    calls('gateway', 'orders', 'Placing and reading orders.', 'HTTP'),
    calls('orders', 'orders-db', 'Reads and writes orders.', 'TCP', 'PostgreSQL'),
    calls('orders', 'payments', 'Charges for an order.', 'HTTP'),
    calls('orders', 'mailer', 'Asks for a confirmation email.', 'HTTP'),
    calls('payments', 'fx-rates', 'Converts prices.', 'HTTP'),
    calls('payments', 'card-processor', 'Charges the card.'),
    calls('fx-rates', 'rates-feed', 'Polls the latest rates.'),
    calls('mailer', 'email-provider', 'Sends the email.'),
    calls('reports', 'orders-db', 'Reads the day’s orders.', 'TCP', 'PostgreSQL')
  ], [
    flow('flow-place-order', 'Place an order', 'A shopper buys something.', [
      ['shopper-uses', 'Shopper checks out'],
      ['storefront-to-gateway', 'Storefront submits the order'],
      ['gateway-to-orders', 'Gateway passes it to Orders', { depth: 2 }],
      ['orders-to-orders-db', 'Orders saves it as pending', { depth: 2 }],
      ['orders-to-payments', 'Orders asks Payments to charge the card'],
      ['payments-to-fx-rates', 'Payments looks up the exchange rate', { depth: 2 }],
      ['payments-to-card-processor', 'Payments charges the card'],
      ['orders-to-mailer', 'Orders asks for a confirmation email'],
      ['mailer-to-email-provider', 'Mailer sends it']
    ]),
    flow('flow-refresh-rates', 'Refresh rates', 'Exchange rates are kept fresh.', [['fx-rates-to-rates-feed', 'FX rates polls the feed']]),
    flow('flow-browse', 'Browse products', 'A shopper looks around.', [['shopper-uses', 'Shopper opens a product'], ['storefront-to-gateway', 'Storefront asks for it'], ['gateway-to-catalogue', 'Gateway reads the catalogue']])
  ])

export const nowDoc = (commit = 'now') =>
  doc(commit, [
    node('shopper', 'actor', 'Shopper', 'Buys things.'),
    node('shop', 'system', 'Shop', 'The shop itself.', ['services/**', 'deploy/compose.yaml']),
    node('storefront', 'webclient', 'Storefront', 'The web shop.', ['services/storefront/**']),
    node('gateway', 'service', 'API gateway', 'Routes requests to the services.', ['services/gateway/**'], port('gateway', 8443)), // port changed
    node('sales', 'system', 'Sales', 'Catalogue and orders.', ['services/sales/**'], { metadata: { kind: 'domain' } }),
    node('catalogue', 'service', 'Catalogue', 'Every product, with its price and stock.', ['services/sales/catalogue/**'], port('catalogue', 3001)), // only reworded
    node('orders', 'service', 'Orders', 'Takes orders and tracks them.', ['services/sales/orders/**'], port('orders', 3002)),
    node('orders-db', 'database', 'Orders DB', 'Orders and their state.', ['services/sales/orders/migrations/**']),
    node('money', 'system', 'Money', 'Charging and refunding customers.', ['services/money/**'], { metadata: { kind: 'domain' } }),
    node('payments', 'service', 'Payments', 'Charges cards.', ['services/money/payments/**'], port('payments', 3003)),
    node('refunds', 'service', 'Refunds', 'Pays money back for returned orders.', ['services/money/refunds/**'], port('refunds', 3005)), // added
    node('refunds-db', 'database', 'Refunds DB', 'Refunds and their approvals.', ['services/money/refunds/migrations/**']), // added
    node('mailer', 'service', 'Mailer', 'Sends order emails.', ['services/mailer/**']), // moved out of the removed Back office
    node('event-bus', 'service', 'Event bus', 'Order events.', ['deploy/kafka/**']), // added broker
    node('card-processor', 'system', 'Card processor', 'Charges cards for us.'),
    node('fraud-check', 'system', 'Fraud check', 'Scores payments for risk.'), // added, outside the shop
    node('email-provider', 'system', 'Email provider', 'Delivers email.')
  ], [
    uses('shopper', ['storefront'], 'Browses and buys.'),
    parts('shop', ['storefront', 'gateway', 'sales', 'money', 'mailer', 'event-bus']),
    parts('sales', ['catalogue', 'orders', 'orders-db']),
    parts('money', ['payments', 'refunds', 'refunds-db']),
    calls('storefront', 'gateway', 'Every request from the browser.'),
    calls('gateway', 'catalogue', 'Product pages.', 'HTTP', 'gRPC'), // protocol changed
    calls('gateway', 'orders', 'Placing and reading orders.', 'HTTP'),
    calls('gateway', 'refunds', 'Asking for a refund.', 'HTTP'),
    calls('orders', 'orders-db', 'Reads and writes orders.', 'TCP', 'PostgreSQL'),
    calls('orders', 'payments', 'Charges for an order.', 'HTTP'),
    calls('orders', 'event-bus', 'Publishes order events.', 'TCP', 'Kafka'),
    calls('mailer', 'event-bus', 'Consumes order events.', 'TCP', 'Kafka'),
    calls('refunds', 'refunds-db', 'Reads and writes refunds.', 'TCP', 'PostgreSQL'),
    calls('refunds', 'card-processor', 'Returns the money.'),
    calls('payments', 'card-processor', 'Charges the card.'),
    calls('payments', 'fraud-check', 'Asks for a risk score.'),
    calls('mailer', 'email-provider', 'Sends the email.')
  ], [
    flow('flow-place-order', 'Place an order', 'A shopper buys something.', [
      ['shopper-uses', 'Shopper checks out'],
      ['storefront-to-gateway', 'Storefront submits the order'],
      ['gateway-to-orders', 'Gateway passes it to Orders', { depth: 2 }],
      ['orders-to-orders-db', 'Orders saves it as pending', { depth: 2 }],
      ['orders-to-payments', 'Orders asks Payments to charge the card'],
      ['payments-to-fraud-check', 'Payments asks for a risk score', { depth: 2 }],
      ['payments-to-card-processor', 'Payments charges the card'],
      ['orders-to-event-bus', 'Orders publishes that the order is paid'],
      ['mailer-to-event-bus', 'Mailer picks the event up', { back: true }],
      ['mailer-to-email-provider', 'Mailer sends the confirmation']
    ]),
    flow('flow-refund-order', 'Refund an order', 'A shopper gets their money back.', [
      ['shopper-uses', 'Shopper asks for a refund'], ['storefront-to-gateway', 'Storefront submits it'], ['gateway-to-refunds', 'Gateway passes it to Refunds'], ['refunds-to-refunds-db', 'Refunds records it'], ['refunds-to-card-processor', 'Refunds returns the money']
    ]),
    flow('flow-browse', 'Browse products', 'A shopper looks around.', [['shopper-uses', 'Shopper opens a product'], ['storefront-to-gateway', 'Storefront asks for it'], ['gateway-to-catalogue', 'Gateway reads the catalogue']])
  ])

const FILES = {
  first: ['services/storefront/app.ts', 'services/gateway/main.go', 'services/sales/catalogue/main.ts', 'services/sales/orders/main.ts', 'services/sales/orders/migrations/1.sql', 'services/money/payments/main.ts', 'services/money/fx-rates/main.ts', 'services/back-office/mailer/main.ts', 'services/back-office/reports/main.ts', 'services/lib/log.ts', 'deploy/compose.yaml', 'docs/readme.md'],
  then: [
    ['2026-09-10', 'Refunds get their own service (#212)', { add: ['services/money/refunds/main.ts', 'services/money/refunds/migrations/1.sql', 'services/gateway/refunds.go'], edit: ['deploy/compose.yaml'] }],
    ['2026-09-24', 'Score payments for fraud before charging (#219)', { add: ['services/money/payments/fraud.ts'], edit: ['services/money/payments/main.ts'] }],
    ['2026-10-02', 'Publish order events instead of calling the mailer (#225)', { add: ['deploy/kafka/topics.yaml', 'services/mailer/main.ts'], edit: ['services/sales/orders/main.ts'], drop: ['services/back-office/mailer/main.ts'] }],
    ['2026-10-03', 'Drop the nightly reports (#226)', { drop: ['services/back-office/reports/main.ts'] }],
    ['2026-10-20', 'Let the card processor convert currencies (#231)', { edit: ['services/money/payments/main.ts'], drop: ['services/money/fx-rates/main.ts'] }],
    ['2026-11-05', 'Serve the gateway over TLS, and the catalogue over gRPC', { edit: ['services/gateway/main.go', 'services/sales/catalogue/main.ts'] }],
    ['2026-11-12', 'Redesign the product page (#240)', { add: ['services/storefront/product.ts', 'services/storefront/gallery.ts', 'services/storefront/price.ts'], edit: ['services/storefront/app.ts', 'services/lib/log.ts'] }],
    ['2026-11-20', 'Rewrite the docs', { add: ['docs/guide/start.md', 'docs/guide/refunds.md', 'docs/guide/events.md'], edit: ['docs/readme.md'] }]
  ]
}
const HEADLINES = [
  ['Refunds have their own service and database. Shoppers ask for one through the gateway, and the money goes back through the card processor.', ['refunds', 'refunds-db', 'flow-refund-order'], ['#212']],
  ['Orders no longer calls the mailer. It publishes events to a new event bus, which the mailer reads.', ['event-bus', 'orders-to-mailer', 'mailer', 'flow-place-order'], ['#225']],
  ['Payments are now checked for fraud. An outside service gives each one a risk score before the card is charged.', ['fraud-check', 'flow-place-order'], ['#219']],
  ['The shop stopped converting currencies itself. The card processor does it now, so FX rates and its feed are gone.', ['fx-rates', 'rates-feed', 'flow-refresh-rates'], ['#231']],
  ['Back office was dissolved. The nightly reports were dropped, and the mailer now stands on its own.', ['back-office', 'reports'], ['#226']],
  ['The gateway is now served over TLS. It listens on 8443, and talks to the catalogue over gRPC.', ['gateway', 'gateway-to-catalogue'], ['gateway over TLS']]
]

// Builds the shop's history in a throwaway repository and compares its two ends. Returns where things are;
// the caller removes `dir`.
export function makeShop(out) {
  const dir = mkdtempSync(join(tmpdir(), 'calmview-shop-'))
  const git = (date, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: `${date}T12:00:00Z`, GIT_COMMITTER_DATE: `${date}T12:00:00Z` } }).trim()
  const put = (f, text) => (mkdirSync(dirname(join(dir, f)), { recursive: true }), writeFileSync(join(dir, f), text))
  const commit = (date, subject) => (git(date, 'add', '-A'), git(date, 'commit', '-q', '-m', subject), git(date, 'rev-parse', '--short', 'HEAD'))
  git('2026-09-01', 'init', '-q', '-b', 'main')
  for (const f of FILES.first) put(f, `${f}\n`)
  const from = commit('2026-09-01', 'The shop')
  const hashes = new Map()
  for (const [date, subject, { add = [], edit = [], drop = [] }] of FILES.then) {
    for (const f of [...add, ...edit]) put(f, `${f} ${date}\n`)
    for (const f of drop) rmSync(join(dir, f))
    hashes.set(subject, commit(date, subject))
  }
  const to = [...hashes.values()].pop()
  const work = out ? resolve(out) : join(dir, '.git', 'out')
  mkdirSync(work, { recursive: true })
  const at = (f) => join(work, f)
  writeFileSync(at('then.json'), JSON.stringify(thenDoc(from), null, 2))
  writeFileSync(at('now.json'), JSON.stringify(nowDoc(to), null, 2))
  writeFileSync(at('headlines.json'), JSON.stringify(HEADLINES.map(([text, ids, cs]) => ({ text, ids, commits: cs.map((c) => [...hashes].find(([s]) => s.includes(c))[1]) })), null, 2))
  return { dir, from, to, hashes, at, run: (...a) => execFileSync('node', [join(scripts, 'changes.mjs'), '--repo', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = makeShop(process.argv[2] || 'examples/shop')
  console.log(s.run('--from', s.from, '--to', 'main', '--then', s.at('then.json'), '--now', s.at('now.json'), '--headlines', s.at('headlines.json'), '-o', s.at('shop.changes.json')).trim())
  console.log(execFileSync('node', [join(scripts, 'render.mjs'), s.at('shop.changes.json'), '-o', s.at('shop.html')], { encoding: 'utf8' }).trim())
  rmSync(s.dir, { recursive: true, force: true })
}
