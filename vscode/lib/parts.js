// Which part of which model a file belongs to, and that part's name in the status bar.
import { relative, sep } from 'node:path'
import * as vscode from 'vscode'
import { parseModel } from '../media/calmview.js'
import { ownersOf } from '../shared/paths.mjs'
import { codeOf, forgetCheckouts } from './checkouts.js'
import { debounce, DELAY, isOurs } from './files.js'

/** The parts of a model that name their files: { id, name, path, names, sources }. */
export function partsOf(model) {
  const m = parseModel(model, { categories: false })
  return [...m.N.values()]
    .map((n) => {
      const path = m.path(n.id)
      const sources = (Array.isArray(n.meta.sources) ? n.meta.sources : []).filter((s) => typeof s === 'string')
      return { id: n.id, name: n.name, path, names: path.map((id) => m.N.get(id).name), sources }
    })
    .filter((p) => p.sources.length)
}

/** A file's path inside a folder, with forward slashes, or null when it is outside. */
export function pathIn(root, file) {
  const path = relative(root, file)
  return !path || path.startsWith('..') || path === file ? null : path.split(sep).join('/')
}

const PATTERN = '**/*.architecture.json'

export class Parts {
  constructor(previews) {
    this.previews = previews
    this.models = [] // { uri, root, parts }
    this.here = null // { uri, owners } for the file in front
    this.status = vscode.window.createStatusBarItem('calmview.part', vscode.StatusBarAlignment.Left, 50)
    this.status.name = 'Calmview Part'
    this.status.command = 'calmview.showPart'
  }

  register() {
    const reload = debounce(() => this.load(), DELAY)
    const again = () => {
      forgetCheckouts()
      reload()
    }
    const watcher = vscode.workspace.createFileSystemWatcher(PATTERN)
    this.load()
    return vscode.Disposable.from(
      this.status,
      reload,
      watcher,
      watcher.onDidCreate(reload),
      watcher.onDidChange(reload),
      watcher.onDidDelete(reload),
      vscode.workspace.onDidChangeWorkspaceFolders(again),
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('calmview.repositories') && again()),
      vscode.window.onDidChangeActiveTextEditor(() => this.show()),
    )
  }

  async load() {
    const turn = (this.turn = (this.turn ?? 0) + 1)
    const uris = await vscode.workspace.findFiles(PATTERN, '**/node_modules/**', 200)
    const models = await Promise.all(
      uris.map(async (uri) => {
        try {
          const model = JSON.parse(new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)))
          const { checkout } = await codeOf(uri, model)
          return checkout && { uri, root: checkout.root, parts: partsOf(model) }
        } catch {
          return null // not readable right now, or not a model
        }
      }),
    )
    if (turn !== this.turn) return
    // A copy of a model, such as a published one, is kept deeper than the model itself.
    const depth = (m) => m.uri.path.split('/').length
    this.models = models.filter(Boolean).sort((a, b) => depth(a) - depth(b) || a.uri.path.localeCompare(b.uri.path))
    this.show()
  }

  /** The closest model that has a part for this file, as { uri, owners }, or null. */
  find(uri) {
    for (const { uri: model, root, parts } of this.models) {
      const path = pathIn(root, uri.fsPath)
      const owners = path ? ownersOf(parts, path) : []
      if (owners.length) return { uri: model, owners }
    }
    return null
  }

  show() {
    const doc = vscode.window.activeTextEditor?.document
    this.here = doc && ['file', 'vscode-remote'].includes(doc.uri.scheme) && !isOurs(doc.uri) ? this.find(doc.uri) : null
    vscode.commands.executeCommand('setContext', 'calmview.hasPart', Boolean(this.here))
    if (!this.here) return this.status.hide()
    const { owners, uri } = this.here
    const more = owners.length > 1 ? ` +${owners.length - 1}` : ''
    this.status.text = `$(type-hierarchy-sub) ${owners[0].names.slice(-2).join(' › ').replace(/\$\(/g, '$ (')}${more}`
    this.status.tooltip = `${owners.map((o) => o.names.join(' › ')).join('\n')}\n\nShow in ${vscode.workspace.asRelativePath(uri)}`
    this.status.show()
  }

  async open() {
    if (!this.here) return
    const { uri, owners } = this.here
    const items = owners.map((o) => ({ label: o.name, description: o.names.slice(0, -1).join(' › '), id: o.id }))
    const one = items.length === 1 ? items[0] : await vscode.window.showQuickPick(items, { placeHolder: 'This file belongs to several parts' })
    if (one) await this.previews.select(uri, { id: one.id })
  }
}
