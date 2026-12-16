// Copies in what the extension shares with the rest of the repo: the viewer, so it draws exactly what the
// rendered page does, and the validator's checks. Runs before packaging; run it by hand before trying the
// extension from source.
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const copies = {
  'viewer/calmview.js': 'media/calmview.js',
  'scripts/lib/check.mjs': 'shared/check.mjs',
  'scripts/lib/paths.mjs': 'shared/paths.mjs',
}
for (const [from, to] of Object.entries(copies)) {
  mkdirSync(dirname(join(here, to)), { recursive: true })
  copyFileSync(join(here, '..', from), join(here, to))
  console.log(`${from} -> vscode/${to}`)
}
