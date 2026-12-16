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

// The parts a file belongs to most closely: of the parts ({ id, path, sources }, with `path` the ids from the
// top container down to the part) with a glob that matches it, the ones whose glob says the most before its
// first wildcard, without the containers around another of them. Usually one; several when parts name the same file.
export function ownersOf(parts, file) {
  let best = -1
  let found = []
  for (const part of parts) {
    const size = Math.max(-1, ...part.sources.filter((g) => matches(g, file)).map((g) => clean(g).split(/[*?[]/)[0].replace(/\/$/, '').length))
    if (size < 0 || size < best) continue
    if (size > best) found = []
    best = size
    found.push(part)
  }
  return found.filter((p) => !found.some((q) => q !== p && q.path.includes(p.id)))
}
