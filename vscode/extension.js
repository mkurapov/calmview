// Calmview for VS Code: previews CALM architecture models with the same viewer as the rendered page.
import * as vscode from 'vscode'
import { exportHtml } from './lib/export.js'
import { isModel, isOurs } from './lib/files.js'
import { elementAt, parseTree } from './lib/json.js'
import { Parts } from './lib/parts.js'
import { Previews } from './lib/preview.js'
import { watchProblems } from './lib/problems.js'

/** @param {vscode.ExtensionContext} context */
export function activate(context) {
  const previews = new Previews(context.extensionUri)
  const parts = new Parts(previews)

  // The file a command is about: the one clicked, or the one in front, whatever kind of editor shows it.
  const target = (uri) => {
    const front = vscode.window.tabGroups.activeTabGroup.activeTab?.input?.uri
    const found = uri instanceof vscode.Uri ? uri : (front ?? vscode.window.activeTextEditor?.document.uri)
    if (found && isOurs(found)) return found
    vscode.window.showInformationMessage('Open a *.architecture.json or *.changes.json file first.')
  }
  const command = (name, run) => vscode.commands.registerCommand(`calmview.${name}`, run)

  context.subscriptions.push(
    previews.register(),
    parts.register(),
    watchProblems(),
    command('openPreview', async (uri) => {
      const file = target(uri)
      if (file) await previews.open(file, vscode.ViewColumn.Active)
    }),
    command('openPreviewToSide', async (uri) => {
      const file = target(uri)
      if (file) await previews.openToSide(file)
    }),
    command('showInPreview', async () => {
      const editor = vscode.window.activeTextEditor
      if (!editor || !isModel(editor.document.uri)) return
      let element
      try {
        element = elementAt(parseTree(editor.document.getText()), editor.document.offsetAt(editor.selection.active))
      } catch {
        return void vscode.window.showWarningMessage('The model is not valid JSON right now.')
      }
      if (element) await previews.select(editor.document.uri, element)
      else vscode.window.setStatusBarMessage('$(info) Put the cursor in a node, relationship or flow first', 4000)
    }),
    command('showPart', () => parts.open()),
    command('exportHtml', async (uri) => {
      // From the preview in front, it starts from what that shows; from a file, from the model's own start.
      const front = previews.active
      const file = uri instanceof vscode.Uri ? uri : front ? front.document.uri : target(uri)
      if (!file) return
      const preview = front && front.document.uri.toString() === file.toString() ? front : previews.of(file)
      const document = preview?.document ?? (await vscode.workspace.openTextDocument(file))
      return exportHtml(context.extensionUri, document, preview?.shown ?? {})
    }),
    command('revealInModel', () => previews.active?.reveal()),
    command('copyLink', () => previews.active?.copyLink()),
  )
  return { previews, parts } // for the tests
}
