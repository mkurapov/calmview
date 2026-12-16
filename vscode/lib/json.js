// Where things are in a JSON text. JSON.parse gives the values; this gives their places, so a problem can be
// put on the element it is about and the preview can point into the file.

/**
 * @typedef {{ start: number, end: number, value?: unknown, items?: Node[], props?: Map<string, Node> }} Node
 */

export class JsonError extends Error {
  constructor(message, offset) {
    super(message)
    this.offset = offset
  }
}

/** Parses strict JSON into a tree of places. Throws a JsonError with the offset of the first mistake. */
export function parseTree(text) {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0
  const fail = (message, at = i) => {
    throw new JsonError(at >= text.length ? 'The file ends too early' : message, Math.min(at, text.length))
  }
  const space = () => {
    while (i < text.length && ' \t\n\r'.includes(text[i])) i++
  }
  const scalar = (re, what) => {
    re.lastIndex = i
    const m = re.exec(text)
    if (!m) fail(what)
    const start = i
    i += m[0].length
    try {
      return { start, end: i, value: JSON.parse(m[0]) }
    } catch {
      return fail(what, start)
    }
  }
  const string = (what) => scalar(/"(?:[^"\\\n\r]|\\.)*"/y, what)
  // The entries of an object or array, up to and including the closing bracket.
  const list = (close, entry) => {
    i++
    space()
    if (text[i] === close) return void i++
    for (;;) {
      entry()
      space()
      if (text[i] === close) return void i++
      if (text[i] !== ',') fail(`Expected "," or "${close}"`)
      const comma = i++
      space()
      if (text[i] === close) fail(`Nothing follows this ","`, comma)
    }
  }
  /** @returns {Node} */
  const value = () => {
    space()
    const start = i
    if (text[i] === '{') {
      const props = new Map()
      list('}', () => {
        const key = string('Expected a property name in double quotes')
        space()
        if (text[i] !== ':') fail('Expected ":" after the property name')
        i++
        props.set(key.value, value())
      })
      return { start, end: i, props }
    }
    if (text[i] === '[') {
      const items = []
      list(']', () => items.push(value()))
      return { start, end: i, items }
    }
    if (text[i] === '"') return string('This string is not closed or has a bad escape')
    return scalar(/-?\d[\d.eE+-]*|[a-zA-Z]+/y, 'Expected a value')
  }
  const tree = value()
  space()
  if (i < text.length) fail('Nothing may follow the end of the document')
  return tree
}

/** The node at a path, or the deepest one on the way there. Metadata may be a list of objects (CALM allows both). */
export function nodeAt(tree, path) {
  let node = tree
  for (const key of path) {
    const next =
      typeof key === 'number' ? node.items?.[key] : (node.props?.get(key) ?? node.items?.find((x) => x.props?.has(key))?.props.get(key))
    if (!next) break
    node = next
  }
  return node
}

/** A short range that stands for a node: the id of an object rather than all of it. */
export function anchorOf(text, node) {
  if (!node.props && !node.items) return node
  for (const key of ['unique-id', 'relationship-unique-id', 'name']) {
    const id = node.props?.get(key)
    if (id) return id
  }
  const line = text.indexOf('\n', node.start)
  return { start: node.start, end: Math.min(node.end, line === -1 ? text.length : line) }
}

const LISTS = ['nodes', 'relationships', 'flows']

/** The node, relationship, flow or flow step with this id, or null. */
export function findElement(tree, id, step) {
  for (const list of LISTS) {
    const found = tree.props?.get(list)?.items?.find((x) => x.props?.get('unique-id')?.value === id)
    if (!found) continue
    const steps = step == null ? [] : (found.props.get('transitions')?.items ?? [])
    return steps.find((x) => x.props?.get('sequence-number')?.value === step) ?? found
  }
  return null
}

/** What is at an offset: { id } of a node, relationship or flow, with { step } inside a flow's transition; or null. */
export function elementAt(tree, offset) {
  const holds = (x) => x.start <= offset && offset <= x.end
  for (const list of LISTS) {
    const found = tree.props?.get(list)?.items?.find(holds)
    const id = found?.props?.get('unique-id')?.value
    if (typeof id !== 'string') continue
    const step = found.props.get('transitions')?.items?.find(holds)?.props?.get('sequence-number')?.value
    return typeof step === 'number' ? { id, step } : { id }
  }
  return null
}
