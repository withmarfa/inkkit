import { gutterAt } from './gutter'
import {
  type SourceNode,
  type Reorder,
  type Neighbour,
  type Gutters,
} from './preserve-types'
import { inlineParents } from './preserve-shape'

export function delimiterRowEnd(text: string, headerEnd: number): number {
  const next = text.indexOf('\n', headerEnd)
  if (next < 0) return headerEnd
  const ending = /\r?\n/g
  ending.lastIndex = next + 1
  return ending.exec(text)?.index ?? text.length
}

// The bullet, or the delimiter after the number, decides which list an item belongs to: items with different ones start a new list.
export function markerAt(
  text: string,
  at: number,
): { at: number; marker: string } | undefined {
  const match = /^(?:[-*+]|\d{1,9}[.)])/.exec(text.slice(at, at + 10))
  return match
    ? { at: at + match[0].length - 1, marker: match[0].at(-1)! }
    : undefined
}

export function relabel(
  text: string,
  offsets: number[],
  marker: string,
): string {
  for (const offset of offsets) {
    const found = markerAt(text, offset)
    if (
      found &&
      found.marker !== marker &&
      /[-*+]/.test(found.marker) === /[-*+]/.test(marker)
    )
      text = text.slice(0, found.at) + marker + text.slice(found.at + 1)
  }
  return text
}

export const parentKey = (node: SourceNode): string =>
  `${node.type}:${node.position!.start.offset!}`

export function reorderedWithin(node: SourceNode, reorder?: Reorder): boolean {
  if (!reorder) return false
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  if (start == null || end == null) return false
  for (const key of reorder.keys()) {
    const at = Number(key.slice(key.lastIndexOf(':') + 1))
    if (at >= start && at < end) return true
  }
  return false
}

// A task's first child starts after its box, which can be on the line below; its content column is the box's.
export function contentStart(
  node: SourceNode,
  text: string,
): number | undefined {
  const start = node.position?.start.offset
  return node.type === 'listItem' &&
    typeof node.checked === 'boolean' &&
    start != null
    ? text.indexOf('[', start)
    : node.children?.[0]?.position?.start.offset
}

// A tab after a marker reaches to the next multiple of four columns.
const columns = (text: string): number =>
  [...text].reduce(
    (at, character) => at + (character === '\t' ? 4 - (at % 4) : 1),
    0,
  )

/** Lines indented to the item's content move with it when the number's width changes. */
export function renumberItem(
  text: string,
  source: string,
  original: SourceNode,
  place: SourceNode,
): string {
  const own = /^\d{1,9}/.exec(text)?.[0]
  const number = /^\d{1,9}/.exec(
    source.slice(place.position!.start.offset!),
  )?.[0]
  if (!own || !number || own === number) return text
  const start = original.position!.start.offset!
  const content = contentStart(original, source)
  if (content == null) return number + text.slice(own.length)
  const lines = text.split(/(?<=\n)/)
  const prefix = source.slice(source.lastIndexOf('\n', start - 1) + 1, start)
  const first = lines[0]!
  const marker = first.slice(0, content - start)
  if (marker.includes('\n')) return text
  const gutter = (marker: string) =>
    prefix + ' '.repeat(columns(prefix + marker) - columns(prefix))
  const from = gutter(marker)
  const to = gutter(number + marker.slice(own.length))
  return [
    number + first.slice(own.length),
    ...lines
      .slice(1)
      .map((line) =>
        line.startsWith(from) ? to + line.slice(from.length) : line,
      ),
  ].join('')
}

export function authoredMarker(
  list: SourceNode,
  source: string,
): string | undefined {
  const at = list.children?.[0]?.position?.start.offset
  return at == null ? undefined : markerAt(source, at)?.marker
}

export const sameList = (before: SourceNode, after: SourceNode): boolean =>
  before.type === 'list' &&
  after.type === 'list' &&
  before.ordered === after.ordered

// A slice written from the block start carries its own markers, whose width the canonical text sets, so only the gutter holding the block is exchanged.
export function childGutters(
  before: SourceNode,
  after: SourceNode,
  source: string,
  canonical: string,
  fromStart = false,
): Gutters | undefined {
  if (inlineParents.has(before.type) || before.type === 'table')
    return undefined
  const at = (node: SourceNode, text: string) =>
    fromStart ? node.position?.start.offset : contentStart(node, text)
  const first = at(before, source)
  const now = at(after, canonical)
  return first == null || now == null
    ? undefined
    : [gutterAt(source, first), gutterAt(canonical, now)]
}

// A text that is `open` ends where more of the line follows, so its last line is only a gutter.
export function regutter(
  text: string,
  gutters?: Gutters,
  open = false,
): string {
  if (!gutters || gutters[0] === gutters[1]) return text
  const [authored, canonical] = gutters
  const bare = canonical.trimEnd()
  return text.replace(/(\r?\n)([^\r\n]*)/g, (match, ending, line, at) => {
    if (
      open &&
      at + match.length === text.length &&
      (line === bare || line === canonical)
    )
      return ending + authored
    if (line === bare) return ending + authored.trimEnd()
    return line.startsWith(canonical)
      ? ending + authored + line.slice(canonical.length)
      : match
  })
}

// Items written into an authored list take its marker, or they would split away; a list written beside one takes a marker it does not use, or they would merge.
export function canonicalSlice(
  marker: string | undefined,
  children: SourceNode[],
  canonical: string,
  from: number,
  to: number,
  previous?: Neighbour,
  next?: Neighbour,
  gutters?: Gutters,
  open = false,
  inherited?: string,
): string {
  let text = canonical.slice(from, to)
  const offsets = (list: SourceNode) =>
    (list.children ?? []).map((item) => item.position!.start.offset! - from)
  if (marker)
    return regutter(
      relabel(
        text,
        children.map((item) => item.position!.start.offset! - from),
        marker,
      ),
      gutters,
      open,
    )
  children.forEach((child, index) => {
    if (child.type !== 'list') {
      previous = undefined
      return
    }
    const avoid = [previous, index === children.length - 1 ? next : undefined]
      .filter((neighbour) => neighbour?.ordered === child.ordered)
      .map((neighbour) => neighbour!.marker)
    const own = markerAt(
      canonical,
      child.children![0]!.position!.start.offset!,
    )?.marker
    const choice = [
      inherited && /[.)]/.test(inherited) === !!child.ordered
        ? inherited
        : undefined,
      own,
      ...(child.ordered ? ['.', ')'] : ['-', '*', '+']),
    ].find((candidate) => candidate && !avoid.includes(candidate))
    if (choice) text = relabel(text, offsets(child), choice)
    previous = { ordered: child.ordered, marker: choice ?? own ?? '' }
  })
  return regutter(text, gutters, open)
}

export const itemMarker = (
  item: SourceNode,
  source: string,
): string | undefined =>
  item.type === 'listItem'
    ? markerAt(source, item.position!.start.offset!)?.marker
    : undefined

export function authoredNeighbour(
  before: SourceNode | undefined,
  after: SourceNode | undefined,
  source: string,
): Neighbour | undefined {
  if (!before || !after || !sameList(before, after)) return undefined
  const marker = authoredMarker(before, source)
  return marker ? { ordered: before.ordered, marker } : undefined
}

const blankBetween = (nodes: SourceNode[], text: string): boolean =>
  nodes.some((node, index) => {
    const from = nodes[index - 1]?.position?.end.offset
    const to = node.position?.start.offset
    return (
      from != null && to != null && /\n[ \t>]*\r?\n/.test(text.slice(from, to))
    )
  })

// A list's own spread can also count blank lines after its last item.
export const spaced = (list: SourceNode, text: string): boolean =>
  blankBetween(list.children ?? [], text)

export const loose = (list: SourceNode, text: string): boolean =>
  spaced(list, text) ||
  (list.children ?? []).some((item) => blankBetween(item.children ?? [], text))

// In a quote, a list's range takes in the `>` of the blank lines after it, and so does its last item's; the content ends where the last block inside does.
export function contentEnd(node: SourceNode): SourceNode {
  const last = node.children?.at(-1)
  return last && (node.type === 'list' || node.type === 'listItem')
    ? contentEnd(last)
    : node
}
