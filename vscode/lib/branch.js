// What a branch changes: every file that differs from where it left the default branch, committed or not.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** @returns {Promise<{ base: string, files: { path: string, deleted: boolean }[] } | null>} null without a branch to compare with */
export async function branchChanges(root, gitPath = 'git') {
  const git = async (...args) => {
    // No optional locks: looking must not write to the index, or it would set off whoever watches that.
    const { stdout } = await run(gitPath, ['-C', root, '-c', 'core.fsmonitor=false', ...args], { maxBuffer: 1 << 28, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } })
    return stdout
  }
  const ask = (...args) => git(...args).then((s) => s.trim(), () => null)
  const exists = (ref) => ask('rev-parse', '--verify', '--quiet', `${ref}^{commit}`)

  const remotes = ((await ask('remote')) ?? '').split('\n').filter(Boolean).sort((a, b) => Number(b === 'origin') - Number(a === 'origin'))
  let remote
  for (const r of remotes) {
    for (const ref of [await ask('symbolic-ref', '--short', `refs/remotes/${r}/HEAD`), `${r}/main`, `${r}/master`]) if (!remote && ref && (await exists(ref))) remote = { ref, name: ref.slice(r.length + 1) }
    if (remote) break
  }
  const current = await ask('symbolic-ref', '--short', 'HEAD')
  // The local default branch may have commits the remote one lacks. On it, those are the changes.
  const local = (remote ? [remote.name] : ['main', 'master']).filter((b) => !remote || b !== current)
  const bases = []
  for (const ref of [remote?.ref, ...local]) {
    const at = ref && (await exists(`refs/heads/${ref}`).then((c) => c ?? exists(ref))) && (await ask('merge-base', ref, 'HEAD'))
    if (at) bases.push({ name: remote && ref === remote.ref ? remote.name : ref, at })
  }
  if (!bases.length) return null
  let base = bases[0]
  for (const b of bases.slice(1)) if ((await ask('merge-base', '--is-ancestor', base.at, b.at)) !== null) base = b

  const files = new Map()
  const rows = (await git('diff', '--name-status', '--no-renames', '--no-ext-diff', '-z', base.at, '--')).split('\0')
  for (let i = 0; i + 1 < rows.length; i += 2) files.set(rows[i + 1], rows[i] === 'D')
  for (const path of (await git('ls-files', '--others', '--exclude-standard', '-z')).split('\0')) if (path) files.set(path, false)
  return { base: base.name, files: [...files].map(([path, deleted]) => ({ path, deleted })) }
}
