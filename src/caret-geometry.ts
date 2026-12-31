import type { ResolvedPos } from '@milkdown/kit/prose/model'
import type { EditorView } from '@milkdown/kit/prose/view'

export interface Rect {
  left: number
  top: number
  bottom: number
}

export type Side = -1 | 1

interface Neighbour {
  kind: 'text' | 'break' | 'object'
  // The end facing the caret, and the other.
  near: number
  far: number
}

interface Edge extends Rect {
  display: string
}

export function caretRect(
  view: EditorView,
  $head: ResolvedPos,
  wrap: (end: Rect, start: Rect) => Side,
): Rect | null {
  const before = neighbour(view, $head, $head.pos, -1)
  const after = neighbour(view, $head, $head.pos, 1)
  if (before?.kind === 'text' || after?.kind === 'text') {
    if (after?.kind !== 'text') return view.coordsAtPos(before!.near, -1)
    if (before?.kind !== 'text') return view.coordsAtPos(after.near, 1)
    const end = view.coordsAtPos(before.near, -1)
    const start = view.coordsAtPos(after.near, 1)
    if (Math.abs(end.top - start.top) < (start.bottom - start.top) / 2)
      return start
    return wrap(end, start) === -1 ? end : start
  }
  if (before?.kind === 'object') {
    const edge = edgeRect(view, $head, before, -1)
    const next = after?.kind === 'object' ? null : breakRect(view, $head, after)
    // Text typed after a file card or a full-width image starts the line below it.
    if (edge && next && !sameLine(next, edge)) return next
    // The break marks the end of the line's text even where its direction turns.
    if (edge && next) edge.left = next.left
    return edge && besideObject(view, $head, before, edge, -1)
  }
  if (after?.kind === 'object') {
    const edge = edgeRect(view, $head, after, 1)
    return edge && besideObject(view, $head, after, edge, 1)
  }
  return breakRect(view, $head, after)
}

function element(view: EditorView, pos: number): Element | null {
  const node = view.nodeDOM(pos)
  return node?.nodeType === 1 ? (node as Element) : null
}

function neighbour(
  view: EditorView,
  $head: ResolvedPos,
  from: number,
  dir: Side,
): Neighbour | null {
  for (let near = from; ;) {
    const $pos = $head.doc.resolve(near)
    const node = dir < 0 ? $pos.nodeBefore : $pos.nodeAfter
    if (!node) return null
    const far = near + dir * node.nodeSize
    // Code holds its line breaks in its text, and the caret after one is on the next line.
    if (node.isText)
      return {
        kind: dir < 0 && node.text!.endsWith('\n') ? 'break' : 'text',
        near,
        far,
      }
    if (node.type.name === 'hardbreak') return { kind: 'break', near, far }
    // A hidden comment takes no room, so the caret stands on what is past it.
    if (element(view, Math.min(near, far))?.getClientRects().length)
      return { kind: 'object', near, far }
    near = far
  }
}

// The document's own break, or the one ProseMirror adds to a textblock that doesn't end in text.
function breakRect(
  view: EditorView,
  $head: ResolvedPos,
  after: Neighbour | null,
): Rect | null {
  const node = after
    ? element(view, after.near)
    : element(view, $head.before())?.querySelector(
        'br.ProseMirror-trailingBreak',
      )
  return node?.getBoundingClientRect() ?? null
}

function edgeRect(
  view: EditorView,
  $head: ResolvedPos,
  object: Neighbour,
  dir: Side,
): Edge | null {
  const node = element(view, Math.min(object.near, object.far))
  const block = element(view, $head.before())
  if (!node || !block) return null
  const rects = node.getClientRects()
  const rect = rects[dir < 0 ? rects.length - 1 : 0]
  if (!rect) return null
  const rtl = getComputedStyle(block).direction === 'rtl'
  return {
    left: dir < 0 === rtl ? rect.left : rect.right,
    top: rect.top,
    bottom: rect.bottom,
    display: getComputedStyle(node).display,
  }
}

function sameLine(a: Rect, b: Rect): boolean {
  const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
  return overlap >= Math.min(a.bottom - a.top, b.bottom - b.top) / 2
}

function besideObject(
  view: EditorView,
  $head: ResolvedPos,
  object: Neighbour,
  edge: Edge,
  dir: Side,
): Rect | null {
  const { left, display } = edge
  const text = textOnLine(view, $head, object, edge, dir)
  if (text) return { left, top: text.top, bottom: text.bottom }
  if (display === 'inline') return edge
  const block = element(view, $head.before())
  const last = neighbour(view, $head, $head.end(), -1)
  const sample =
    last?.kind === 'text'
      ? view.coordsAtPos(last.near, -1)
      : breakRect(view, $head, null)
  if (!block || !sample) return null
  const height = sample.bottom - sample.top
  const lineHeight = Number.parseFloat(getComputedStyle(block).lineHeight)
  const spare = lineHeight > height ? (lineHeight - height) / 2 : 0
  // Text typed before a file card opens a line where the card's top is; an image stands on the bottom of its line.
  const top =
    display === 'block' ? edge.top + spare : edge.bottom - spare - height
  return { left, top, bottom: top + height }
}

// Prefers text in the block's own size, so a superscript beside the object doesn't shrink the caret.
function textOnLine(
  view: EditorView,
  $head: ResolvedPos,
  object: Neighbour,
  edge: Edge,
  dir: Side,
): Rect | null {
  const [start, end] =
    dir < 0 ? [object.far, object.near] : [object.near, object.far]
  const block = element(view, $head.before())
  const size = block && getComputedStyle(block).fontSize
  let small: Rect | null = null
  for (const [from, way] of [
    [end, 1],
    [start, -1],
  ] as const) {
    for (let pos = from; ;) {
      const next = neighbour(view, $head, pos, way)
      if (next?.kind === 'object') {
        const rect = edgeRect(view, $head, next, way)
        if (!rect || !sameLine(rect, edge)) break
        pos = next.far
        continue
      }
      if (next?.kind === 'text') {
        const rect = view.coordsAtPos(next.near, way)
        if (!sameLine(rect, edge)) break
        const holder = view.domAtPos(next.near, way).node.parentElement
        if (holder && getComputedStyle(holder).fontSize === size) return rect
        small ??= rect
      } else if (way > 0) {
        const rect = breakRect(view, $head, next)
        if (rect && sameLine(rect, edge)) return rect
      }
      break
    }
  }
  return small
}
