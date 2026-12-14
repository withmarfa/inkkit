import {
  AllSelection,
  TextSelection,
  Selection,
  type EditorState,
} from '@milkdown/kit/prose/state'
import {
  type Mark as ProseMark,
  type Node as ProseNode,
  type ResolvedPos,
} from '@milkdown/kit/prose/model'
import { GapCursor } from '@milkdown/kit/prose/gapcursor'
import {
  childEndOffsets,
  childOverlapping,
  topChildEnds,
} from './block-conversion'
import { isImageBlock } from './image-blocks'
import { InkKitError } from './types'
import type { Mark, Block, CaretState } from './editor-host-input'

const markNames: Record<string, Mark> = {
  strong: 'bold',
  emphasis: 'italic',
  strike_through: 'strikethrough',
  highlight: 'highlight',
  underline: 'underline',
  superscript: 'superscript',
  subscript: 'subscript',
  inlineCode: 'code',
  link: 'link',
}

export function textBounds(state: EditorState): {
  $from: ResolvedPos
  $to: ResolvedPos
} {
  const { selection, doc } = state
  if (selection instanceof AllSelection)
    return TextSelection.between(doc.resolve(0), doc.resolve(doc.content.size))
  return selection
}

export function markRun(
  doc: ProseNode,
  mark: ProseMark,
  from: number,
  to: number,
): { from: number; to: number } | undefined {
  const $from = doc.resolve(from)
  if (!$from.parent.inlineContent || to > $from.end()) return undefined
  const start = $from.start()
  let run: { from: number; to: number } | undefined
  let found: { from: number; to: number } | undefined
  $from.parent.forEach((child, offset) => {
    const childFrom = start + offset
    if (!mark.isInSet(child.marks)) {
      run = undefined
      return
    }
    if (run) run.to = childFrom + child.nodeSize
    else run = { from: childFrom, to: childFrom + child.nodeSize }
    if (run.from <= from && to <= run.to) found = run
  })
  return found
}

interface Edge {
  from: number
  to: number
}

interface MarkCensus {
  from: number
  to: number
  counts: Map<string, number>
  linkAt: number | null
  href: string | undefined
  startInline?: Edge
  endInline?: Edge
}

function inside(edge: Edge | undefined, pos: number): boolean {
  return !!edge && edge.from < pos && pos <= edge.to
}

const censuses = new WeakMap<ProseNode, MarkCensus>()

function overlaps(
  pos: number,
  size: number,
  from: number,
  to: number,
): boolean {
  return pos < to && pos + size > from
}

function noteInline(
  edge: Edge,
  point: number,
  current: Edge | undefined,
): Edge | undefined {
  return edge.from < point && point <= edge.to ? edge : current
}

function tally(doc: ProseNode, from: number, to: number): MarkCensus {
  const counts = new Map<string, number>()
  let linkAt: number | null = null
  let href: string | undefined
  let startInline: Edge | undefined
  let endInline: Edge | undefined
  if (to > from)
    doc.nodesBetween(from, to, (node, pos) => {
      if (node.isInline) {
        const edge = { from: pos, to: pos + node.nodeSize }
        startInline = noteInline(edge, from + 1, startInline)
        endInline = noteInline(edge, to, endInline)
      }
      for (const mark of node.marks) {
        if (!(mark.type.name in markNames)) continue
        counts.set(mark.type.name, (counts.get(mark.type.name) ?? 0) + 1)
        if (mark.type.name === 'link' && linkAt == null) {
          linkAt = pos
          href = mark.attrs.href as string
        }
      }
    })
  return { from, to, counts, linkAt, href, startInline, endInline }
}

function firstLink(
  doc: ProseNode,
  from: number,
  to: number,
): { at: number; href: string } | undefined {
  const under = (
    node: ProseNode,
    pos: number,
  ): { at: number; href: string } | undefined => {
    if (pos >= to || pos + node.nodeSize <= from) return
    if (node.isInline) {
      const mark = node.marks.find((item) => item.type.name === 'link')
      if (mark) return { at: pos, href: mark.attrs.href as string }
    }
    if (node.isLeaf) return
    const ends = childEndOffsets(node)
    const content = pos + 1
    for (
      let index = childOverlapping(ends, Math.max(0, from - content));
      index < ends.length;
      index++
    ) {
      const childPos = content + (index === 0 ? 0 : ends[index - 1]!)
      if (childPos >= to) return
      const found = under(node.child(index), childPos)
      if (found) return found
    }
  }
  const ends = topChildEnds(doc)
  for (let index = childOverlapping(ends, from); index < ends.length; index++) {
    const pos = index === 0 ? 0 : ends[index - 1]!
    if (pos >= to) return
    const found = under(doc.child(index), pos)
    if (found) return found
  }
}

function adjustSlice(
  doc: ProseNode,
  sliceFrom: number,
  sliceTo: number,
  previous: MarkCensus,
  from: number,
  to: number,
  counts: Map<string, number>,
  link: { at: number | null; href: string | undefined; lost: boolean },
): void {
  const adjust = (node: ProseNode, pos: number, knownSize?: number): void => {
    const size = knownSize ?? node.nodeSize
    if (pos >= sliceTo || pos + size <= sliceFrom) return
    const was = overlaps(pos, size, previous.from, previous.to)
    const now = overlaps(pos, size, from, to)
    if (was !== now)
      for (const mark of node.marks) {
        if (!(mark.type.name in markNames)) continue
        counts.set(
          mark.type.name,
          (counts.get(mark.type.name) ?? 0) + (now ? 1 : -1),
        )
        if (mark.type.name !== 'link') continue
        if (now && (link.at == null || pos < link.at)) {
          link.at = pos
          link.href = mark.attrs.href as string
        }
        if (!now && pos === link.at) link.lost = true
      }
    if (node.isLeaf) return
    const ends = childEndOffsets(node)
    const content = pos + 1
    for (
      let index = childOverlapping(ends, Math.max(0, sliceFrom - content));
      index < ends.length;
      index++
    ) {
      const previous = index === 0 ? 0 : ends[index - 1]!
      const childPos = content + previous
      if (childPos >= sliceTo) return
      adjust(node.child(index), childPos, ends[index]! - previous)
    }
  }
  const ends = topChildEnds(doc)
  for (
    let index = childOverlapping(ends, sliceFrom);
    index < ends.length;
    index++
  ) {
    const pos = index === 0 ? 0 : ends[index - 1]!
    if (pos >= sliceTo) return
    adjust(doc.child(index), pos)
  }
}

function markCensus(doc: ProseNode, from: number, to: number): MarkCensus {
  const previous = censuses.get(doc)
  if (previous && previous.from === from && previous.to === to) return previous
  const oneEnd =
    previous &&
    ((previous.from === from && previous.to !== to) ||
      (previous.to === to && previous.from !== from))
  if (!previous || !oneEnd) {
    const next = tally(doc, from, to)
    censuses.set(doc, next)
    return next
  }
  const movedEnd = previous.from === from
  const edge = movedEnd ? previous.endInline : previous.startInline
  const before = movedEnd ? previous.to : previous.from
  const after = movedEnd ? to : from
  // The end position is exclusive, so it still belongs to a node that stops there. The start has left a node once it reaches that node's end.
  const stillThere = movedEnd
    ? inside(edge, before) && inside(edge, after)
    : !!edge &&
      edge.from <= before &&
      before < edge.to &&
      edge.from <= after &&
      after < edge.to
  if (stillThere) {
    const next = { ...previous, from, to }
    censuses.set(doc, next)
    return next
  }
  const counts = new Map(previous.counts)
  const link = {
    at: previous.linkAt,
    href: previous.href,
    lost: false,
  }
  const sliceFrom = movedEnd
    ? Math.min(previous.to, to)
    : Math.min(previous.from, from)
  const sliceTo = movedEnd
    ? Math.max(previous.to, to)
    : Math.max(previous.from, from)
  if (sliceTo > sliceFrom)
    adjustSlice(doc, sliceFrom, sliceTo, previous, from, to, counts, link)
  if ([...counts.values()].some((count) => count < 0)) {
    const next = tally(doc, from, to)
    censuses.set(doc, next)
    return next
  }
  let linkAt = link.at
  let href = link.href
  if (link.lost) {
    const found = to > from ? firstLink(doc, from, to) : undefined
    linkAt = found?.at ?? null
    href = found?.href
  }
  const next = {
    ...previous,
    from,
    to,
    counts,
    linkAt,
    href,
    ...(movedEnd
      ? { endInline: inlineContaining(doc, to) }
      : { startInline: inlineContaining(doc, from + 1) }),
  }
  censuses.set(doc, next)
  return next
}

function inlineContaining(doc: ProseNode, point: number): Edge | undefined {
  if (point <= 0) return
  const under = (
    node: ProseNode,
    pos: number,
    knownSize?: number,
  ): Edge | undefined => {
    const size = knownSize ?? node.nodeSize
    const edge = { from: pos, to: pos + size }
    if (node.isInline && edge.from < point && point <= edge.to) return edge
    if (node.isLeaf) return
    const ends = childEndOffsets(node)
    const content = pos + 1
    // The exclusive end still belongs to the child that stops there, so search one position earlier.
    const index = childOverlapping(ends, point - content - 1)
    if (index >= ends.length) return
    const previous = index === 0 ? 0 : ends[index - 1]!
    return under(node.child(index), content + previous, ends[index]! - previous)
  }
  const ends = topChildEnds(doc)
  const index = childOverlapping(ends, point - 1)
  if (index >= ends.length) return
  const pos = index === 0 ? 0 : ends[index - 1]!
  return under(doc.child(index), pos)
}

export function caretState(state: EditorState): CaretState {
  const { empty } = state.selection
  const { $from, $to } = textBounds(state)
  const active = new Set<Mark>()
  const marks = empty ? (state.storedMarks ?? $from.marks()) : []
  for (const mark of marks) {
    const name = markNames[mark.type.name]
    if (name) active.add(name)
  }
  const census = empty ? undefined : markCensus(state.doc, $from.pos, $to.pos)
  if (census)
    for (const [name, mark] of Object.entries(markNames))
      if ((census.counts.get(name) ?? 0) > 0) active.add(mark)
  const href = active.has('link')
    ? empty
      ? linkAddress(state, marks)
      : census?.href
    : undefined
  return {
    marks: [...active],
    block: blockAt($from.parent, $from),
    quoted: quoted($from, $to),
    ...(href != null ? { href } : {}),
  }
}

function linkAddress(
  state: EditorState,
  caretMarks: readonly ProseMark[],
): string | undefined {
  return state.schema.marks.link?.isInSet(caretMarks)?.attrs.href as
    string | undefined
}

export function terminalSelection(doc: ProseNode): Selection {
  const $end = doc.resolve(doc.content.size)
  const gap = GapCursor as unknown as { valid($pos: ResolvedPos): boolean }
  if (isImageBlock(doc.lastChild) && gap.valid($end)) return new GapCursor($end)
  const text = Selection.findFrom($end, -1, true)
  if (text) return text
  if (gap.valid($end)) return new GapCursor($end)
  throw new InkKitError('preservation', 'Document has no safe writing position')
}

export function quoted($from: ResolvedPos, $to: ResolvedPos): boolean {
  return (
    $from.blockRange($to, (node) => node.type.name === 'blockquote') != null
  )
}

function blockAt(
  parent: ProseNode,
  $from: EditorState['selection']['$from'],
): Block {
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth)
    switch (node.type.name) {
      case 'heading':
        return { type: 'heading', level: node.attrs.level }
      case 'code_block':
        return { type: 'codeBlock' }
      case 'literal_markdown':
        return { type: 'literalMarkdown' }
      case 'list_item':
        return node.attrs.checked == null
          ? {
              type:
                $from.node(depth - 1).type.name === 'ordered_list'
                  ? 'orderedList'
                  : 'bulletList',
            }
          : { type: 'taskList' }
    }
  }
  if (parent.type.name === 'heading')
    return { type: 'heading', level: parent.attrs.level }
  return { type: 'paragraph' }
}
