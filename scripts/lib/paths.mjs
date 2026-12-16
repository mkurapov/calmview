// Matching file paths against metadata.sources globs. Shared by the validator and the compare script,
// so "which part does this file belong to" has one answer.

const cache = new Map()
function globToRegex(g) {
  if (!cache.has(g))
    cache.set(
      g,
      new RegExp(
        '^' +
          g
            .replace(/[.+^${}()|[\]\\]/g, '\\$&')
            .replace(/\*\*\/?/g, '\u0000')
            .replace(/\*/g, '[^/]*')
            .replace(/\?/g, '[^/]')
            .replace(/\u0000/g, '.*') +
          '$'
      )
    )
  return cache.get(g)
}
const clean = (glob) => glob.replace(/^\.\//, '').replace(/\/$/, '')

// A path matches a source glob if the glob matches it, or the glob is a plain folder containing it.
export function matches(glob, path) {
  const g = clean(glob)
  return globToRegex(g).test(path) || (!/[*?]/.test(g) && (path === g || path.startsWith(g + '/')))
}
