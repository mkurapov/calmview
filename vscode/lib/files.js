// Which files are ours, and where the paths in a model lead.
import * as vscode from 'vscode'
import { codeOf } from './checkouts.js'

export const isModel = (uri) => uri.path.endsWith('.architecture.json')
export const isOurs = (uri) => isModel(uri) || uri.path.endsWith('.changes.json')

/** Folders a source path in the model is looked up in: the checkout it describes, then the ones around the model. */
export async function sourceBases(uri, model) {
  const { checkout, elsewhere } = await codeOf(uri, model)
  if (!checkout) return basesOf(uri)
  const code = uri.with({ path: vscode.Uri.file(checkout.root).path })
  // In another repository, a path that happens to exist around the model is some other file.
  return elsewhere ? [code] : [code, ...basesOf(uri).filter((b) => b.toString() !== code.toString())]
}

/** Folders around the model: the one holding it, then the workspace's. */
export function basesOf(uri) {
  if (uri.scheme === 'untitled') return (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri)
  const own = vscode.Uri.joinPath(uri, '..')
  const root = vscode.workspace.getWorkspaceFolder(uri)?.uri
  return root && root.toString() !== own.toString() ? [own, root] : [own]
}

const stat = async (uri) => {
  try {
    return await vscode.workspace.fs.stat(uri)
  } catch {
    return null
  }
}

/** The first file or folder a relative path names, as { uri, folder }, or null. */
export async function resolve(bases, path) {
  for (const base of bases) {
    const uri = vscode.Uri.joinPath(base, path)
    const found = await stat(uri)
    if (found) return { uri, folder: Boolean(found.type & vscode.FileType.Directory) }
  }
  return null
}

/** The column to open a file in, so it doesn't cover the preview: another group when there is one. */
export function besideColumn(panel) {
  return vscode.window.tabGroups.all.find((g) => g.viewColumn !== panel.viewColumn)?.viewColumn ?? vscode.ViewColumn.Beside
}

/** Calls `run` once things have been quiet for `ms`. */
export function debounce(run, ms) {
  let timer
  const later = () => {
    clearTimeout(timer)
    timer = setTimeout(run, ms)
  }
  later.dispose = () => clearTimeout(timer)
  return later
}

export const DELAY = 300
