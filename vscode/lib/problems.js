// The validator's checks in the Problems panel, each on the element it is about.
import * as vscode from 'vscode'
import { checkModel, sourceFinder } from '../shared/check.mjs'
import { debounce, DELAY, isModel, sourceBases } from './files.js'
import { anchorOf, nodeAt, parseTree } from './json.js'

// Not git: and the like: the other side of a diff is not a file to fix.
const SCHEMES = ['file', 'vscode-remote', 'untitled']
const covers = (doc) => isModel(doc.uri) && SCHEMES.includes(doc.uri.scheme)

export function watchProblems() {
  const problems = vscode.languages.createDiagnosticCollection('calmview')
  const open = new Map() // document uri -> { check, found: source path -> whether it exists }

  const check = async (doc, found) => {
    const { version } = doc
    const text = doc.getText()
    let model
    let tree
    try {
      model = JSON.parse(text)
      tree = parseTree(text)
    } catch {
      return problems.delete(doc.uri) // VS Code's own JSON support reports this one
    }
    if (!model || typeof model !== 'object') return problems.delete(doc.uri)
    const at = (path) => {
      const { start, end } = anchorOf(text, nodeAt(tree, path))
      return new vscode.Range(doc.positionAt(start), doc.positionAt(end))
    }
    const entry = (severity) => ({ message, at: path }) => {
      const d = new vscode.Diagnostic(at(path), message, severity)
      d.source = 'Calmview'
      return d
    }
    const bases = await sourceBases(doc.uri, model)
    if (doc.isClosed || doc.version !== version) return // a later check is on its way
    let result
    try {
      result = checkModel(model, { root: 'the code this model describes', found: sourceCheck(doc, model, bases, found) })
    } catch (e) {
      // Half-typed entries (a null in a list, say) can be of a shape the checks don't expect.
      return problems.set(doc.uri, [entry(vscode.DiagnosticSeverity.Error)({ message: `Could not check this model: ${e.message}`, at: [] })])
    }
    problems.set(doc.uri, [
      ...result.errors.map(entry(vscode.DiagnosticSeverity.Error)),
      ...result.warnings.map(entry(vscode.DiagnosticSeverity.Warning)),
      ...result.questions.map((q, i) => entry(vscode.DiagnosticSeverity.Information)({ message: `Open question: ${q}`, at: ['metadata', 'open-questions', i] })),
    ])
  }

  const opened = (doc) => {
    const key = doc.uri.toString()
    if (!covers(doc) || open.has(key)) return
    const found = new Map()
    open.set(key, { check: debounce(() => check(doc, found), DELAY), found })
    check(doc, found)
  }
  const closed = (doc) => {
    open.get(doc.uri.toString())?.check.dispose()
    open.delete(doc.uri.toString())
    problems.delete(doc.uri)
  }
  vscode.workspace.textDocuments.forEach(opened)
  return vscode.Disposable.from(
    problems,
    vscode.workspace.onDidOpenTextDocument(opened),
    vscode.workspace.onDidCloseTextDocument(closed),
    vscode.workspace.onDidChangeTextDocument((e) => open.get(e.document.uri.toString())?.check()),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      const entry = open.get(doc.uri.toString())
      if (!entry) return
      entry.found.clear() // files may have come or gone since
      entry.check()
    }),
    { dispose: () => open.forEach((e) => e.check.dispose()) },
  )
}

// Whether a source path exists, remembered between edits. Undefined, for no check, when none of the model's
// paths do: then it describes code that isn't in this workspace.
function sourceCheck(doc, model, bases, known) {
  if (doc.uri.scheme === 'untitled') return undefined
  const finders = bases.map((uri) => sourceFinder(uri.fsPath))
  const found = (source) => {
    if (typeof source !== 'string') return true
    if (!known.has(source)) known.set(source, finders.some((find) => find(source)))
    return known.get(source)
  }
  const list = (x) => (Array.isArray(x) ? x : [])
  const sources = list(model.nodes).flatMap((n) => [n?.metadata].flat().flatMap((m) => list(m?.sources)))
  return sources.some(found) ? found : undefined
}
