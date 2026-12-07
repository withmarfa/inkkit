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

// A one-end change reads only the added or removed slice. Both ends, or a lost link, read the range.
interface MarkCensus {
  from: number
  to: number
  counts: Map<string, number>
  linkAt: number | null
  href: string | undefined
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

function tally(doc: ProseNode, from: number, to: number): MarkCensus {
  const counts = new Map<string, number>()
  let linkAt: number | null = null
  let href: string | undefined
  if (to > from)
    doc.nodesBetween(from, to, (node, pos) => {
      for (const mark of node.marks) {
        if (!(mark.type.name in markNames)) continue
        counts.set(mark.type.name, (counts.get(mark.type.name) ?? 0) + 1)
        if (mark.type.name === 'link' && linkAt == null) {
          linkAt = pos
          href = mark.attrs.href as string
        }
      }
    })
  return { from, to, counts, linkAt, href }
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
  const counts = new Map(previous.counts)
  let linkAt = previous.linkAt
  let href = previous.href
  let linkLost = false
  const sliceFrom =
    previous.from === from
      ? Math.min(previous.to, to)
      : Math.min(previous.from, from)
  const sliceTo =
    previous.from === from
      ? Math.max(previous.to, to)
      : Math.max(previous.from, from)
  if (sliceTo > sliceFrom)
    doc.nodesBetween(sliceFrom, sliceTo, (node, pos) => {
      const was = overlaps(pos, node.nodeSize, previous.from, previous.to)
      const now = overlaps(pos, node.nodeSize, from, to)
      if (was === now) return
      const sign = now ? 1 : -1
      for (const mark of node.marks) {
        if (!(mark.type.name in markNames)) continue
        counts.set(mark.type.name, (counts.get(mark.type.name) ?? 0) + sign)
        if (mark.type.name !== 'link') continue
        if (now && (linkAt == null || pos < linkAt)) {
          linkAt = pos
          href = mark.attrs.href as string
        }
        if (!now && pos === linkAt) linkLost = true
      }
    })
  if ([...counts.values()].some((count) => count < 0)) {
    const next = tally(doc, from, to)
    censuses.set(doc, next)
    return next
  }
  if (linkLost) {
    linkAt = null
    href = undefined
    if (to > from)
      doc.nodesBetween(from, to, (node, pos) => {
        const mark = node.marks.find((item) => item.type.name === 'link')
        if (!mark) return
        linkAt = pos
        href = mark.attrs.href as string
        return false
      })
  }
  const next = { from, to, counts, linkAt, href }
  censuses.set(doc, next)
  return next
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
