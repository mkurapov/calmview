// Export to HTML: the same standalone page render.mjs writes, from the model as it is in the editor.
import * as vscode from 'vscode'
import * as viewer from '../media/calmview.js'
import { pageOf } from '../shared/page.mjs'

/**
 * Asks where to save the page, and which audience it is for when the model has views.
 * @param {vscode.Uri} extension
 * @param {vscode.TextDocument} document
 * @param {{ audience?: string | null, state?: string }} shown what the preview shows, if one is open
 */
export async function exportHtml(extension, document, shown = {}) {
  let model
  try {
    model = JSON.parse(document.getText())
  } catch {
    return void vscode.window.showWarningMessage('Fix the JSON first: it isn\'t valid, so there is nothing to export.')
  }
  const changes = model?.basis === 'changes'
  const views = changes ? [] : viewer.viewsOf(model)
  let audience
  if (views.length) {
    // A view without "keep" shows the whole model, so it needs no choice of its own.
    const items = [
      ...views.map((v) => ({ label: v.name || v['unique-id'], description: Array.isArray(v.keep) ? 'leaves out the parts it hides' : 'the whole model', id: v['unique-id'] })),
      ...(views.some((v) => !Array.isArray(v.keep)) ? [] : [{ label: 'All details', description: 'the whole model, with an audience picker', id: null }]),
    ]
    const current = items.findIndex((i) => i.id === shown.audience)
    if (current > 0) items.unshift(...items.splice(current, 1))
    const one = await vscode.window.showQuickPick(items, { title: 'Export to HTML', placeHolder: 'Who is the page for?' })
    if (!one) return
    audience = one.id ?? undefined
  }

  const name = document.uri.path.split('/').pop().replace(/(\.architecture|\.changes)?\.json$/, '')
  const target = await vscode.window.showSaveDialog({
    title: 'Export to HTML',
    defaultUri: vscode.Uri.joinPath(document.uri, '..', `${name}${audience ? `.${audience}` : ''}.html`),
    filters: { 'Web page': ['html'] },
  })
  if (!target) return
  let page
  try {
    const viewerSource = new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(extension, 'media', 'calmview.js')))
    page = pageOf(model, { viewer, viewerSource, name: `${name}.json`, audience })
  } catch (e) {
    return void vscode.window.showErrorMessage(`Could not export: ${e.message}`)
  }
  await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(page.html))
  // The page opens on the view the preview is in, when it is the same audience.
  const same = !views.length || (audience ?? null) === (shown.audience ?? null)
  const link = same && shown.state ? target.with({ fragment: shown.state }) : target
  const open = await vscode.window.showInformationMessage(`Exported ${vscode.workspace.asRelativePath(target)}: ${page.summary}.`, 'Open in Browser')
  if (open) await vscode.env.openExternal(link)
  return target
}
