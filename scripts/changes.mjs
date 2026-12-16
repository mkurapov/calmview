#!/usr/bin/env node
// Compares a system's architecture at two points in time and writes a changes file, which render.mjs turns
// into a page. No LLM involved: the models come in, git says what happened between them.
//
// Usage:
//   node changes.mjs --resolve [--from <point>] [--to <point>] [--repo <dir>] [--now <model>]
//       What the two points are, as JSON: commits, dates, counts, and whether a usable model is committed
//       at --from. --changed <file> also writes the changed paths, one per line.
//   node changes.mjs --now <model> [--then <model>] [--from <point>] [--to <point>] [--repo <dir>] -o <out.changes.json>
//       --then is left out when the model is committed at --from and still matched the code there.
//       --headlines <file>  [{ "text", "ids", "commits" }], written by hand or by Claude
//       --evidence <file>   { "<element id>": ["<changed path>"] }, for changes whose own sources didn't change
//       --walked            --then was worked out from --now: a difference without evidence is an error
//   node changes.mjs --then <model> --now <model> --no-git -o <out.changes.json>
//       Two models and no repository: every difference counts.
//
// A point is a commit, tag or ref, or a date ("2026-09-01", "3 months ago"), which means the default branch as
// it stood then. --from defaults to your last commit on the default branch, --to to that branch's tip.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { compareModels, parseModel } from '../viewer/calmview.js'
import { matches } from './lib/paths.mjs'

function fail(msg, code = 2) {
  console.error(`error ${msg}`)
  process.exit(code)
}
const args = process.argv.slice(2)
const flag = (name) => {
  const i = args.indexOf(name)
  if (i !== -1) args.splice(i, 1)
  return i !== -1
}
const opt = (...names) => {
  for (const name of names) {
    const i = args.indexOf(name)
    if (i === -1) continue
    const v = args[i + 1]
    if (!v || v.startsWith('--')) fail(`${name} needs a value`)
    args.splice(i, 2)
    return v
  }
}
const resolveOnly = flag('--resolve')
const noGit = flag('--no-git')
const walked = flag('--walked')
const repo = resolve(opt('--repo') ?? '.')
const [fromArg, toArg, thenFile, nowFile] = ['--from', '--to', '--then', '--now'].map((n) => opt(n))
const [headlinesFile, evidenceFile, changedOut, out] = [opt('--headlines'), opt('--evidence'), opt('--changed'), opt('-o', '--out')]
if (args.length) fail(`unknown argument ${args[0]}`)
if (!resolveOnly && (!nowFile || !out)) fail('usage: changes.mjs --now <model> [--then <model>] [--from <point>] [--to <point>] -o <out.changes.json>')
if (noGit && (!thenFile || resolveOnly)) fail('--no-git needs both --then and --now')

const readJson = (f, what) => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'))
  } catch (e) {
    fail(`cannot read ${what} ${f}: ${e.message}`)
  }
}
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const tryGit = (...a) => {
  try {
    return git(...a)
  } catch {
    return null
  }
}
const meta = (x) => (Array.isArray(x?.metadata) ? Object.assign({}, ...x.metadata) : x?.metadata) || {}
const list = (v) => (Array.isArray(v) ? v : [])

// ---- points in time

function defaultBranch() {
  const head = tryGit('symbolic-ref', '--short', 'refs/remotes/origin/HEAD')
  const short = head && head.replace(/^origin\//, '')
  // The local branch may be ahead of what was last fetched, or behind it: take the one that has more.
  if (short && commitOf(short) && tryGit('merge-base', '--is-ancestor', short, head) !== null) return head
  for (const b of [short, head, 'main', 'master']) if (b && tryGit('rev-parse', '--verify', '--quiet', `${b}^{commit}`)) return b
  return 'HEAD'
}
const commitOf = (ref) => tryGit('rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`)
const dayOf = (c) => git('log', '-1', '--format=%cs', c)
// Git reads any words as a date, "now" when it understands none of them, so check that this looks like one.
const isDate = (s) => /^\d{4}-\d{2}(-\d{2})?([T ].*)?$/.test(s) || /^(yesterday|last (week|month|year)|\d+ (hour|day|week|month|year)s? ago)$/i.test(s)

function pointAt(input, branch) {
  const c = commitOf(input)
  if (c) return c
  if (!isDate(input)) {
    const hint = tryGit('rev-parse', '--is-shallow-repository') === 'true' ? ' This is a shallow clone: run "git fetch --unshallow" first.' : ''
    fail(`"${input}" is not a commit, tag, ref or date in ${repo}.${hint}`)
  }
  const date = /^\d{4}-\d{2}$/.test(input) ? `${input}-01` : input
  // A bare day means its start, not the current time of day on it, which is how git reads one.
  const at = tryGit('rev-list', '-1', '--first-parent', `--before=${/^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T00:00:00` : date}`, branch)
  if (!at) fail(`${branch} has no commit before ${input}`)
  return at
}

function points() {
  if (tryGit('rev-parse', '--git-dir') === null) fail(`${repo} is not a git repository`)
  const branch = defaultBranch()
  const to = pointAt(toArg ?? branch, branch)
  let from
  let mine = false
  if (fromArg) from = pointAt(fromArg, branch)
  else {
    const email = tryGit('config', 'user.email')
    from = email && tryGit('log', '-1', '--format=%H', '--fixed-strings', `--author=<${email}>`, to)
    mine = true
    if (!from || from === to) {
      const tag = tryGit('describe', '--tags', '--abbrev=0', `${to}^`)
      const month = tryGit('rev-list', '-1', '--first-parent', '--before=1 month ago', to)
      const ideas = [tag && `--from ${tag} (the latest tag)`, month && `--from "1 month ago" (${month.slice(0, 8)})`].filter(Boolean)
      fail(`${from ? 'your last commit is already the end point' : 'you have no commit on this branch'}, so say where to start${ideas.length ? `: ${ideas.join(', or ')}` : ' with --from'}`, 3)
    }
  }
  const notes = []
  if (tryGit('merge-base', '--is-ancestor', from, to) === null) {
    const base = tryGit('merge-base', from, to)
    if (!base) fail(`${fromArg} and ${toArg ?? branch} share no history`)
    notes.push(`${fromArg} is not part of ${toArg ?? branch}'s history, so this starts where they split, at ${base.slice(0, 8)}.`)
    from = base
  }
  // `day` is the day that was asked for, when it was one: the last commit before it can be days older.
  const point = (input, c) => ({ input, commit: c.slice(0, 8), date: dayOf(c), ...(/^\d{4}-\d{2}-\d{2}$/.test(input) && !commitOf(input) ? { day: input } : {}) })
  return {
    from: point(fromArg ?? 'your last commit', from),
    to: point(toArg ?? branch, to),
    mine,
    notes,
    range: [from, to],
    isTip: to === commitOf(branch),
    dirty: !!tryGit('status', '--porcelain', '--untracked-files=no')
  }
}

// ---- which files belong to which part

const sourcesOf = (doc) => list(doc?.nodes).map((n) => ({ id: n['unique-id'], sources: list(meta(n).sources).filter((s) => typeof s === 'string') })).filter((n) => n.sources.length)

// The model committed at `from`, when the code its parts own hadn't moved on from what it was made from.
function committedModel(from, file) {
  const path = relative(realpathSync(git('rev-parse', '--show-toplevel')), realpathSync(resolve(file)))
  const text = path.startsWith('..') ? null : tryGit('show', `${from}:${path}`)
  if (!text) return { why: 'no model is committed there' }
  let doc
  try {
    doc = JSON.parse(text)
  } catch {
    return { why: 'the model committed there is not valid JSON' }
  }
  const made = meta(doc)['generated-from']
  const at = made && commitOf(made)
  if (!at) return { why: 'the model committed there does not say which commit it was made from' }
  const own = sourcesOf(doc)
  const since = git('diff', '--no-renames', '--name-only', at, from).split('\n').filter((p) => p && own.some((n) => n.sources.some((g) => matches(g, p))))
  return since.length ? { why: `the model committed there was already behind the code (${since.length} files)` } : { doc }
}

const P = noGit ? null : points()
const files = P ? git('diff', '--no-renames', '--name-only', ...P.range).split('\n').filter(Boolean) : []
const total = P ? Number(git('rev-list', '--count', P.range.join('..'))) : 0
if (changedOut) writeFileSync(changedOut, files.join('\n') + '\n')

if (resolveOnly) {
  const c = nowFile ? committedModel(P.range[0], nowFile) : { why: 'no model given (--now)' }
  const { range, ...rest } = P
  console.log(JSON.stringify({ ...rest, commits: total, files: files.length, then: c.doc ? 'committed' : 'walk back', why: c.why }, null, 2))
  process.exit(0)
}

const now = readJson(nowFile, 'model')
let then = thenFile && readJson(thenFile, 'model')
if (!then) {
  const c = committedModel(P.range[0], nowFile)
  if (!c.doc) fail(`no model to compare with at ${P.from.commit}: ${c.why}. Work it out from the current one and pass it with --then.`, 3)
  then = c.doc
}
for (const [d, f] of [[now, nowFile], [then, thenFile]]) if (!list(d.nodes).length) fail(`${f} has no nodes`)
const cmp = compareModels(then, now)
const kinds = ['nodes', 'edges', 'flows']
const changedIds = new Map() // element id -> its kind; connections by relationship id
for (const k of kinds) for (const [id, c] of cmp[k]) if (c.status !== 'reworded') changedIds.set(k === 'edges' ? (c.after || c.before).relId : id, k)

const result = { basis: 'changes' }

if (P) {
  Object.assign(result, { from: P.from, to: P.to, range: { commits: total, files: files.length }, notes: P.notes })

  // ---- evidence: a changed file that explains each difference
  const inRange = new Set(files)
  const named = evidenceFile ? readJson(evidenceFile, 'evidence') : {}
  for (const [id, ps] of Object.entries(named)) {
    const wrong = list(ps).filter((p) => !inRange.has(p))
    if (wrong.length || !list(ps).length) fail(`evidence for ${id}: ${wrong.length ? `${wrong.join(', ')} did not change in this range` : 'no path given'}`)
  }
  const owned = new Map()
  for (const n of [...sourcesOf(then), ...sourcesOf(now)]) owned.set(n.id, [...(owned.get(n.id) || []), ...n.sources])
  const memo = new Map()
  const ofNode = (id) => {
    if (!memo.has(id)) memo.set(id, files.filter((p) => (owned.get(id) || []).some((g) => matches(g, p))))
    return memo.get(id)
  }
  const ofEdge = (c) => [c.before, c.after].filter(Boolean).flatMap((e) => [...ofNode(e.src), ...ofNode(e.dst)])
  const evidence = {}
  const give = (id, ps) => {
    const all = [...new Set([...list(named[id]), ...ps, ...(evidence[id] || [])])]
    if (all.length) evidence[id] = all.slice(0, 5)
  }
  for (const [, c] of cmp.edges) if (c.status !== 'reworded') give((c.after || c.before).relId, ofEdge(c))
  for (const [id, c] of cmp.nodes) {
    if (c.status === 'reworded') continue
    // Something outside the repo has no files of its own: the parts that started or stopped using it do.
    const links = owned.has(id) ? [] : [...cmp.edges.values()].filter((e) => e.status !== 'reworded' && [e.before, e.after].some((x) => x && (x.src === id || x.dst === id)))
    give(id, [...ofNode(id), ...links.flatMap(ofEdge)])
  }
  for (const [id, c] of cmp.flows) {
    if (c.status === 'reworded') continue
    const edges = [[c.before, cmp.A], [c.after, cmp.B]].flatMap(([f, M]) => (f ? f.steps.map((s) => M.edges.find((e) => e.id === s.rel)) : []))
    give(id, edges.flatMap((e) => [...ofNode(e.src), ...ofNode(e.dst)]))
  }
  result.evidence = evidence
  const bare = [...changedIds.keys()].filter((id) => !evidence[id])
  if (bare.length) {
    const what = `no changed file explains ${bare.length} difference(s): ${bare.join(', ')}`
    if (walked) fail(`${what}\nThe earlier model was worked out from the current one, so undo these, or name the file behind each with --evidence.`, 1)
    console.warn(`warn ${what}. Left off the map as corrections to the model, unless --evidence names a file.`)
  }

  // ---- what the map doesn't cover: changed files no part owns, by folder
  const globs = [...owned.values()].flat()
  const unplaced = {}
  for (const p of files) {
    if (globs.some((g) => matches(g, p))) continue
    const key = p.split('/').slice(0, -1).slice(0, 2).join('/') || 'top-level files'
    unplaced[key] = (unplaced[key] || 0) + 1
  }
  result.unplaced = unplaced
  const log = new Map()
  for (const row of git('log', '--format=%h%x1f%cs%x1f%s', P.range.join('..')).split('\n').filter(Boolean)) {
    const [hash, date, subject] = row.split('\x1f')
    const pr = /\(#(\d+)\)\s*$/.exec(subject) || /^Merge pull request #(\d+)/.exec(subject)
    log.set(hash, { subject, date, ...(pr ? { pr: Number(pr[1]) } : {}) })
  }

  // ---- headlines
  if (headlinesFile) result.headlines = checkHeadlines(readJson(headlinesFile, 'headlines'), log)
  const used = new Set(list(result.headlines).flatMap((h) => h.commits))
  result.commits = Object.fromEntries([...log].filter(([h]) => used.has(h)))
} else if (headlinesFile) result.headlines = checkHeadlines(readJson(headlinesFile, 'headlines'), null)

// Every headline has to point at something that changed and, with a repository, at a commit of the range.
function checkHeadlines(hs, log) {
  if (!Array.isArray(hs)) fail('headlines must be an array')
  const marked = new Set([...changedIds.keys()].filter((id) => !result.evidence || result.evidence[id]))
  return hs.map((h, i) => {
    const where = `headline ${i + 1}`
    if (typeof h.text !== 'string' || !h.text.trim()) fail(`${where} has no text`)
    const ids = list(h.ids)
    const wrong = ids.filter((id) => !marked.has(id))
    if (!ids.length || wrong.length) fail(`${where}: ${wrong.length ? `${wrong.join(', ')} did not change` : 'names no changed element'}`)
    const commits = list(h.commits).map((c) => {
      if (!log) return c
      const full = [...log.keys()].find((x) => x.startsWith(c) || String(c).startsWith(x))
      if (!full) fail(`${where}: commit ${c} is not in this range`)
      return full
    })
    if (log && !commits.length) fail(`${where} names no commit`)
    return { text: h.text.trim(), ids, commits }
  })
}

Object.assign(result, { then, now })
mkdirSync(dirname(resolve(out)), { recursive: true })
writeFileSync(out, JSON.stringify(result, null, 1))
const n = { added: 0, removed: 0, changed: 0 }
for (const k of kinds) for (const [id, c] of cmp[k]) if (c.status !== 'reworded' && (!result.evidence || result.evidence[k === 'edges' ? (c.after || c.before).relId : id])) n[c.status]++
console.log(`wrote ${out}: ${P ? `${P.from.commit} (${P.from.date}) to ${P.to.commit} (${P.to.date}), ${total} commits, ${files.length} files; ` : ''}${n.added} added, ${n.removed} removed, ${n.changed} changed`)
for (const note of P?.notes ?? []) console.log(`note ${note}`)
if (P?.dirty) console.log('note uncommitted changes are not included')
const both = parseModel(now).N.size
const gone = [...cmp.nodes.values()].filter((c) => c.status === 'removed' || c.status === 'added').length
if (both && gone > both / 2) console.log('note the two versions have little in common: more than half the parts came or went')
