// The standalone page for a model or changes file: the viewer and the model inlined in one HTML file, with
// no network calls. Shared by render.mjs and the VS Code extension, so the two write the same page.
//
// `viewer` is the viewer module and `viewerSource` its text, which the page carries. Throws an Error that says
// what is wrong with the input.

const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const day = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`

/**
 * @param {object} model a parsed model or changes file
 * @param {{ viewer: object, viewerSource: string, name: string, title?: string, audience?: string, diff?: string, stepWidth?: string, themeCss?: string }} options
 *   name: the file's name, for a model without one
 * @returns {{ html: string, title: string, model: object, summary: string }} model: what the page shows, an audience's view applied
 */
const bad = (msg) => {
  throw new Error(msg)
}

export function pageOf(model, { viewer, viewerSource, name, title: titleArg, audience, diff, stepWidth = '480', themeCss = '' }) {
  const changes = model.basis === 'changes' ? model : null
  const proposals = model.basis === 'proposals' ? model : null
  for (const m of changes ? [changes.then, changes.now] : proposals ? [proposals.base] : [model]) if (!Array.isArray(m?.nodes) || !m.nodes.length) bad(`${name} has no nodes`)
  // Headlines and commit subjects could name parts a view hides, so a changes page is for readers of the full model.
  if (changes && audience) bad('a changes page takes no --audience')
  if (proposals && audience) bad('a proposals page takes no --audience')
  if (diff && !changes) bad('--diff only applies to a changes file')
  let viewName = ''
  if (audience) {
    const { viewsOf, exportView } = viewer
    const ids = viewsOf(model).map((v) => v['unique-id'])
    if (!ids.includes(audience)) bad(`${name} has no view "${audience}"${ids.length ? ` (views: ${ids.join(', ')})` : ' (no metadata.views)'}`)
    viewName = viewsOf(model).find((v) => v['unique-id'] === audience).name || audience
    model = exportView(model, audience)
  }
  if (/<\/script/i.test(viewerSource)) bad('viewer source contains "</script" and cannot be inlined')

  const title =
    titleArg ||
    (changes
      ? `${changes.now.name || 'Architecture'}: changes${changes.from ? ` since ${day(changes.from.day || changes.from.date)}` : ''}`
      : proposals
      ? `${proposals.feature ? `${proposals.feature.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase())}: ` : ''}${count(proposals.options.length, 'option')} for ${proposals.base.name || 'the system'}`
      : `${model.name || name} architecture${viewName ? ` for ${viewName.toLowerCase()}s` : ''}`)
  // Linked when the model names its repository by URL, as the viewer does for the commits it lists.
  const repo = String(Object.assign({}, ...[changes?.now.metadata || {}].flat()).repository || '').replace(/\/$/, '')
  const commit = (hash) => (/^https?:\/\//.test(repo) ? `<a href="${escHtml(`${repo}/commit/${hash}`)}" target="_blank" rel="noopener">${escHtml(hash)}</a>` : escHtml(hash))
  const about = changes?.from
    ? [`From ${day(changes.from.date)} (${commit(changes.from.commit)}) to ${day(changes.to.date)} (${commit(changes.to.commit)}), ${count(changes.range.commits, 'commit')}, ${count(changes.range.files, 'file')} changed`, ...(changes.notes || []).map(escHtml)].join('. ')
    : proposals?.brief
    ? escHtml(proposals.brief)
    : ''
  const attrs = `deep-links pin-steps step-width="${stepWidth}"${diff ? ` diff="${diff}"` : ''}`
  // Inside <script type="application/json">, escape "<" so no "</script>" or "<!--" can end the block early.
  const modelJson = JSON.stringify(model).replace(/</g, '\\u003c')

  const shown = changes ? changes.now : proposals ? proposals.base : model
  const summary = `${shown.nodes.length} nodes, ${(shown.relationships || []).length} relationships, ${(shown.flows || []).length} flows`
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(title)}</title>
<style>
  :root { color-scheme: light dark; scrollbar-gutter: stable; } /* a flow is taller than its map: the scrollbar it brings must not shift the page */
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: Canvas; color: CanvasText; }
  main { max-width: 1600px; margin: 0 auto; padding: 24px 20px; }
  h1 { font-size: 20px; margin: 0 0 12px; }
  h1 + p { font-size: 13px; margin: -6px 0 12px; color: color-mix(in srgb, CanvasText 62%, Canvas); }
  h1 + p a { color: inherit; }
  /* The map pins its toolbar and flow heads over the page while stepping a long flow: same colour as the page. */
  calmview-map { --calmview-bg: Canvas; }
  ${themeCss}
</style>
</head>
<body>
<main>
<h1>${escHtml(title)}</h1>
${about ? `<p>${about}</p>\n` : ''}<calmview-map ${attrs}><script type="application/json">${modelJson}</script></calmview-map>
</main>
<script type="module">
${viewerSource}
</script>
</body>
</html>
`
  return { html, title, model, summary }
}
