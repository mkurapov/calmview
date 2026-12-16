// The preview: the same <calmview-map> as the rendered page, in a custom editor that follows the file.
import { randomBytes } from 'node:crypto'
import * as vscode from 'vscode'
import { ownersOf } from '../shared/paths.mjs'
import { branchChanges } from './branch.js'
import { codeOf } from './checkouts.js'
import { basesOf, besideColumn, debounce, DELAY, isModel, resolve, sourceBases } from './files.js'
import { anchorOf, findElement, parseTree } from './json.js'
import { partsOf } from './parts.js'

export const VIEW_TYPE = 'calmview.preview'

export class Previews {
  /** @param {vscode.Uri} extension */
  constructor(extension) {
    this.media = vscode.Uri.joinPath(extension, 'media')
    /** @type {Set<Preview>} */
    this.all = new Set()
    this.waiting = new Map() // document uri -> what to select once its preview is up
    this.status = vscode.window.createStatusBarItem('calmview.audience', vscode.StatusBarAlignment.Right, 100)
    this.status.name = 'Calmview Audience'
  }

  register() {
    return vscode.Disposable.from(
      this.status,
      vscode.window.registerCustomEditorProvider(VIEW_TYPE, this, {
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: true,
      }),
    )
  }

  /** @returns {Preview | undefined} */
  get active() {
    return [...this.all].find((p) => p.panel.active)
  }

  async open(uri, column) {
    await vscode.commands.executeCommand('vscode.openWith', uri, VIEW_TYPE, column)
  }
  /** Shows the file's preview beside it, the one there is or a new one. */
  async openToSide(uri) {
    const there = this.of(uri)
    if (there) there.front()
    else await this.open(uri, vscode.ViewColumn.Beside)
  }
  of(uri) {
    return [...this.all].find((p) => p.document.uri.toString() === uri.toString())
  }
  /** Selects an element in the file's preview, opening one beside it when there is none. */
  async select(uri, element) {
    const there = this.of(uri)
    if (!there) {
      this.waiting.set(uri.toString(), element)
      return this.open(uri, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true })
    }
    there.front(true)
    there.select(element)
  }

  resolveCustomTextEditor(document, panel) {
    const preview = new Preview(this, document, panel)
    this.all.add(preview)
    const key = document.uri.toString()
    if (this.waiting.has(key)) preview.select(this.waiting.get(key))
    this.waiting.delete(key)
    panel.onDidDispose(() => {
      this.all.delete(preview)
      preview.dispose()
      this.showStatus()
    })
  }

  // The audience view the preview in front is in.
  showStatus() {
    const name = this.active?.shown?.audienceName
    if (!name) return this.status.hide()
    this.status.text = `$(eye) ${name.replace(/\$\(/g, '$ (')}`
    this.status.tooltip = 'Audience view shown in the Calmview preview'
    this.status.show()
  }
}

class Preview {
  constructor(previews, document, panel) {
    this.previews = previews
    this.document = document
    this.panel = panel
    this.shown = null // the last calmview-state from the viewer
    this.ready = false
    this.queue = [] // messages for a viewer that isn't up yet
    panel.webview.options = { enableScripts: true, localResourceRoots: [previews.media] }
    this.model = null // the last one sent, when it is a model and not a changes file
    this.about = null // the model that names the repository, for either
    this.branch = null // what its checkout's branch changes
    this.send = debounce(() => this.sendModel(), DELAY)
    this.look = debounce(() => this.readBranch(), 2 * DELAY)
    this.watching = null // { root, disposable } for that checkout
    this.subscriptions = vscode.Disposable.from(
      this.send,
      this.look,
      vscode.workspace.onDidSaveTextDocument(this.look),
      vscode.window.onDidChangeWindowState((w) => w.focused && this.look()),
      vscode.workspace.onDidGrantWorkspaceTrust(this.look),
      { dispose: () => this.watching?.disposable.dispose() },
      panel.webview.onDidReceiveMessage((m) => this.receive(m)),
      panel.onDidChangeViewState(() => previews.showStatus()),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document.uri.toString() === document.uri.toString() && e.contentChanges.length) this.send()
      }),
    )
    panel.title = `Preview ${document.uri.path.split('/').pop()}`
    panel.webview.html = this.html()
  }
  dispose() {
    this.gone = true
    this.subscriptions.dispose()
  }

  // Where it already is: with no column named, VS Code moves it to the group in focus.
  front(preserveFocus = false) {
    this.panel.reveal(this.panel.viewColumn, preserveFocus)
  }

  post(message) {
    if (this.ready) this.panel.webview.postMessage(message)
    else this.queue.push(message)
  }
  select(element) {
    // An edit still waiting may be what brought the element in.
    if (this.ready) this.sendModel()
    this.post({ type: 'select', ...element })
  }

  sendModel() {
    this.send.dispose()
    const text = this.document.getText()
    let model
    try {
      model = JSON.parse(text)
    } catch (e) {
      const { message, line } = this.mistake(text, e)
      return this.post({ type: 'error', text: `Not valid JSON, line ${line}: ${message}` })
    }
    const changes = model?.basis === 'changes'
    const sides = changes ? [model.then, model.now] : [model]
    if (!sides.every((m) => Array.isArray(m?.nodes) && m.nodes.length)) return this.post({ type: 'error', text: 'Nothing to draw: the file has no "nodes"' })
    this.post({ type: 'model', model, reveal: !changes && isModel(this.document.uri) })
    this.model = changes ? null : model
    this.about = changes ? model.now : model
    this.sendTouched()
  }

  // ---- what the branch touches: the parts whose files it changes
  async readBranch() {
    // Running git in a folder that isn't trusted could run what its config names.
    if (!this.model || !vscode.workspace.isTrusted) return
    const { checkout } = await codeOf(this.document.uri, this.model)
    if (this.gone) return
    this.watch(checkout)
    const path = vscode.workspace.getConfiguration('git').get('path')
    this.branch = checkout && (await branchChanges(checkout.root, typeof path === 'string' && path ? path : undefined).catch(() => null))
    this.sendTouched()
  }
  watch(checkout) {
    if (this.watching?.root === checkout?.root) return
    this.watching?.disposable.dispose()
    this.watching = null
    if (!checkout) return
    const root = vscode.Uri.file(checkout.root)
    // Commits and branch switches, and in an open folder every file, whoever writes it.
    const watch = (base, glob, changed) => {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(base, glob))
      return [w, w.onDidCreate(changed), w.onDidChange(changed), w.onDidDelete(changed)]
    }
    const disposables = watch(vscode.Uri.file(checkout.gitDir), '{HEAD,index}', this.look)
    if (vscode.workspace.getWorkspaceFolder(root)) disposables.push(...watch(root, '**/*', (uri) => /\/(node_modules|\.git)(\/|$)/.test(uri.path) || this.look()))
    this.watching = { root: checkout.root, disposable: vscode.Disposable.from(...disposables) }
  }
  sendTouched() {
    const parts = {}
    if (this.model && this.branch) {
      const all = partsOf(this.model)
      for (const file of this.branch.files) for (const { id } of ownersOf(all, file.path)) (parts[id] ??= []).push(file)
    }
    const touched = Object.keys(parts).length ? { since: this.branch.base, parts } : null
    const key = JSON.stringify(touched)
    if (key === this.told) return
    this.told = key
    this.post({ type: 'touched', touched })
  }
  mistake(text, error) {
    try {
      parseTree(text)
    } catch (e) {
      if (typeof e.offset === 'number') return { message: e.message, line: this.document.positionAt(e.offset).line + 1 }
    }
    return { message: error.message, line: 1 }
  }

  receive(m) {
    switch (m.type) {
      case 'ready': {
        this.ready = true
        this.told = undefined // a reloaded webview knows nothing yet
        this.sendModel()
        this.look()
        for (const waiting of this.queue.splice(0)) this.post(waiting)
        return
      }
      case 'state':
        this.shown = m
        return this.previews.showStatus()
      case 'missing':
        return vscode.window.setStatusBarMessage(`$(info) "${m.id}" is not in the view shown`, 4000)
      case 'source':
        return this.openSource(m)
      case 'model':
        return this.openModel(m.path)
      case 'reveal':
        return this.reveal(m)
    }
  }

  /** Moves the cursor to what is selected, or to an element, in the JSON. */
  async reveal(element = this.shown?.selection) {
    if (!element) return
    const text = this.document.getText()
    let found
    try {
      found = findElement(parseTree(text), element.id, element.step)
    } catch {
      return vscode.window.showWarningMessage('The model is not valid JSON right now, so its elements cannot be found.')
    }
    if (!found) return vscode.window.showWarningMessage(`"${element.id}" is not in the model file.`)
    const { start, end } = anchorOf(text, found)
    const uri = this.document.uri.toString()
    const there = vscode.window.tabGroups.all.find((g) => g.tabs.some((t) => t.input instanceof vscode.TabInputText && t.input.uri.toString() === uri))
    const at = this.document.positionAt(start)
    const editor = await vscode.window.showTextDocument(this.document, {
      viewColumn: there?.viewColumn ?? besideColumn(this.panel),
      selection: new vscode.Range(at, at),
    })
    editor.revealRange(new vscode.Range(at, this.document.positionAt(end)), vscode.TextEditorRevealType.InCenterIfOutsideViewport)
  }

  async copyLink() {
    await vscode.env.clipboard.writeText(`#${this.shown?.state ?? ''}`)
    vscode.window.setStatusBarMessage('$(link) Copied. Paste it after the published page\'s URL.', 4000)
  }

  // A source path opens here when the workspace has it, and in the repository on the web when not.
  async openSource({ path, href, old }) {
    const web = /^https?:\/\//.test(href || '') ? () => vscode.env.openExternal(vscode.Uri.parse(href)) : null
    if (/^https?:\/\//.test(path) || (old && web)) return web?.()
    const bases = await sourceBases(this.document.uri, this.about)
    const [file, anchor] = path.replace(/^\.\//, '').split('#')
    if (/[*?[{]/.test(file)) {
      for (const base of bases) {
        const files = await vscode.workspace.findFiles(new vscode.RelativePattern(base, file), '**/node_modules/**', 500)
        if (files.length) return this.pick(file, files)
      }
    } else {
      const found = await resolve(bases, file)
      if (found) return this.show(found, anchor)
    }
    if (web) return web()
    vscode.window.showWarningMessage(`Nothing matches "${path}" in this workspace.`)
  }
  async pick(glob, files) {
    const items = files.map((uri) => ({ label: vscode.workspace.asRelativePath(uri), uri })).sort((a, b) => a.label.localeCompare(b.label))
    const one = items.length === 1 ? items[0] : await vscode.window.showQuickPick(items, { placeHolder: `Files in ${glob}` })
    if (one) await this.show({ uri: one.uri, folder: false })
  }
  async show({ uri, folder }, anchor) {
    if (folder && !vscode.workspace.getWorkspaceFolder(uri)) {
      // The explorer only shows folders that are open here.
      const files = await vscode.workspace.findFiles(new vscode.RelativePattern(uri, '**/*'), '**/node_modules/**', 500)
      if (files.length) return this.pick(vscode.workspace.asRelativePath(uri), files)
    }
    if (folder) return vscode.commands.executeCommand(vscode.workspace.getWorkspaceFolder(uri) ? 'revealInExplorer' : 'revealFileInOS', uri)
    const line = /^L(\d+)/.exec(anchor || '')
    const at = line && new vscode.Position(Math.max(0, Number(line[1]) - 1), 0)
    await vscode.commands.executeCommand('vscode.open', uri, { viewColumn: besideColumn(this.panel), ...(at ? { selection: new vscode.Range(at, at) } : {}) })
  }

  async openModel(path) {
    const found = await resolve(basesOf(this.document.uri), path.split('#')[0])
    if (found && !found.folder) return this.previews.open(found.uri, this.panel.viewColumn)
    vscode.window.showWarningMessage(`"${path}" is not in this workspace.`)
  }

  html() {
    const { webview } = this.panel
    const media = (file) => webview.asWebviewUri(vscode.Uri.joinPath(this.previews.media, file))
    const nonce = randomBytes(16).toString('base64')
    // Styles are inline because the viewer keeps its own inside its shadow root.
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${media('preview.css')}">
</head>
<body>
<div id="banner" role="status" hidden></div>
<calmview-map pin-steps open-sources max-scale="1.5" step-width="480"></calmview-map>
<script type="module" nonce="${nonce}" src="${media('preview.js')}"></script>
</body>
</html>`
  }
}
