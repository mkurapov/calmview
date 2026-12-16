// A theme file's design tokens as CSS. Shared by the render script and the live preview, so a theme looks
// the same in both. Keys map to --calmview-<key> (or are full "--…" names); "dark" holds dark-mode values.

const tokenName = (k) => (k.startsWith('--') ? k : `--calmview-${k}`)
const cssValue = (v) => String(v).replace(/[;{}<>]/g, '')
const decls = (tokens) =>
  Object.entries(tokens || {})
    .filter(([k, v]) => k !== 'dark' && (typeof v === 'string' || typeof v === 'number'))
    .map(([k, v]) => `${tokenName(k)}: ${cssValue(v)};`)
    .join(' ')

export function themeToCss(theme) {
  const dark = theme.dark ? ` calmview-map[data-theme='dark'] { ${decls(theme.dark)} }` : ''
  return `calmview-map { ${decls(theme)} }${dark}`
}
