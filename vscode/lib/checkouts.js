// Where the code a model describes is on this computer. A model names its repository; a checkout has it as a
// remote. The model's own checkout comes first, then the workspace's folders and the ones beside them.
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import * as vscode from 'vscode'

const LOCAL = ['file', 'vscode-remote']

/** "git@github.com:me/app.git" and "https://github.com/me/app" as the same "github.com/me/app". */
export function repoName(url) {
  return String(url || '')
    .trim()
    .replace(/^[a-z+]+:\/\//i, '')
    .replace(/^[^/@]+@/, '')
    .replace(/^([^/:]+):(?:\d+\/)?/, '$1/')
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .toLowerCase()
}

export const metaOf = (model) => Object.assign({}, ...[model?.metadata ?? {}].flat().filter((m) => m && typeof m === 'object'))

const read = (file) => readFile(file, 'utf8').catch(() => null)

/** The checkout with this root, as { root, gitDir, remotes }, or null when it isn't one. */
async function checkoutAt(root) {
  const dot = join(root, '.git')
  const kind = await stat(dot).catch(() => null)
  if (!kind) return null
  let gitDir = dot
  let shared = dot
  if (kind.isFile()) {
    // A worktree or submodule: the file says where its git folder is, and that where the shared one is.
    gitDir = resolve(root, ((await read(dot)) ?? '').replace(/^gitdir:\s*/, '').trim())
    shared = resolve(gitDir, ((await read(join(gitDir, 'commondir'))) ?? '.').trim())
  }
  const config = (await read(join(shared, 'config'))) ?? ''
  const remotes = [...config.matchAll(/^\s*url\s*=\s*(.+)$/gm)].map((m) => repoName(m[1]))
  return { root, gitDir, remotes }
}

async function checkoutAround(dir) {
  for (let d = dir; ; d = dirname(d)) {
    const found = await checkoutAt(d)
    if (found || d === dirname(d)) return found
  }
}

// The workspace's folders and the ones beside them, by repository. Read once, until something clears it.
let nearby
export const forgetCheckouts = () => (nearby = undefined)
async function findNearby() {
  const byRepo = new Map()
  const add = (c) => c && c.remotes.forEach((r) => byRepo.has(r) || byRepo.set(r, c))
  const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => LOCAL.includes(f.uri.scheme)).map((f) => f.uri.fsPath)
  const own = await Promise.all(folders.map(checkoutAround))
  own.forEach(add)
  const parents = new Set(own.map((c, i) => dirname(c?.root ?? folders[i])))
  for (const parent of parents) {
    const entries = await readdir(parent, { withFileTypes: true }).catch(() => [])
    const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).slice(0, 500)
    ;(await Promise.all(dirs.map((e) => checkoutAt(join(parent, e.name))))).forEach(add)
  }
  return byRepo
}

async function fromSettings(want) {
  const map = vscode.workspace.getConfiguration('calmview').get('repositories') ?? {}
  const path = Object.entries(map).find(([url]) => repoName(url) === want)?.[1]
  if (typeof path !== 'string') return null
  const dir = path.replace(/^~(?=$|[\\/])/, homedir())
  return isAbsolute(dir) ? checkoutAround(dir) : null
}

/**
 * The checkout a model describes: { checkout, elsewhere }. `elsewhere` means the model is kept in some other
 * repository; `checkout` is null when there is none here.
 */
export async function codeOf(uri, model) {
  if (!LOCAL.includes(uri.scheme)) return { checkout: null, elsewhere: false }
  const own = await checkoutAround(dirname(uri.fsPath))
  const want = repoName(metaOf(model).repository)
  // The same name under another owner is a fork.
  const same = (r) => r === want || basename(r) === basename(want)
  if (!want || !own || !own.remotes.length || own.remotes.some(same)) return { checkout: own, elsewhere: false }
  nearby ??= findNearby()
  const checkout = (await fromSettings(want)) ?? (await nearby).get(want) ?? null
  return { checkout, elsewhere: true }
}
