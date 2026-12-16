// Runs in the webview: feeds the viewer what the extension sends, and tells the extension what was clicked.
import './calmview.js'

const vscode = acquireVsCodeApi()
const map = document.querySelector('calmview-map')
const banner = document.getElementById('banner')

// ---- theme: the viewer's light or dark, from VS Code's
const applyTheme = () => {
  const { classList } = document.body
  const dark = classList.contains('vscode-dark') || (classList.contains('vscode-high-contrast') && !classList.contains('vscode-high-contrast-light'))
  map.setAttribute('theme', dark ? 'dark' : 'light')
}
new MutationObserver(applyTheme).observe(document.body, { attributes: true, attributeFilter: ['class'] })
applyTheme()

// ---- from the extension
const warn = (text) => {
  const was = banner.offsetHeight
  const scrolled = scrollY > 0
  banner.textContent = text
  banner.hidden = !text
  // The viewer's own pinned toolbar stops under the banner, and what was below it stays in sight.
  map.style.setProperty('--calmview-sticky-top', `${banner.offsetHeight}px`)
  if (scrolled) scrollBy(0, was - banner.offsetHeight)
}

let good = null // the last model that could be drawn
async function draw({ model, reveal }) {
  // After a window reload, back to the view it was in. Read first: drawing saves the view anew.
  const saved = !good && vscode.getState()?.state
  map.toggleAttribute('reveal', false)
  if (reveal) map.setAttribute('reveal', 'Reveal in model')
  try {
    await map.swap(model)
    good = model
    warn('')
  } catch (e) {
    if (good) await map.swap(good)
    return warn(`Could not draw this model: ${e.message}`)
  }
  if (saved) map.state = saved
}

// One at a time, so a selection waits for the model it is about.
let last = Promise.resolve()
addEventListener('message', ({ data }) => {
  last = last.then(async () => {
    if (data.type === 'model') await draw(data)
    else if (data.type === 'touched') map.touched = data.touched
    else if (data.type === 'error') warn(good ? `${data.text}. Showing the last version that could be drawn.` : data.text)
    else if (data.type === 'select' && good && !map.select(data.id, data.step)) vscode.postMessage({ type: 'missing', id: data.id })
  })
})

// ---- to the extension
map.addEventListener('calmview-state', ({ detail }) => {
  vscode.setState({ state: detail.state })
  document.body.dataset.vscodeContext = JSON.stringify({ calmviewSelected: Boolean(detail.selection) && map.hasAttribute('reveal') })
  vscode.postMessage({ type: 'state', ...detail })
})
for (const type of ['source', 'model', 'reveal'])
  map.addEventListener(`calmview-${type}`, (e) => {
    e.preventDefault()
    vscode.postMessage({ type, ...e.detail })
  })
// VS Code follows every link clicked in a webview, and scrolls up for "#". The viewer has dealt with these.
map.addEventListener('click', (e) => {
  if (e.defaultPrevented) e.stopPropagation()
})

vscode.postMessage({ type: 'ready' })
