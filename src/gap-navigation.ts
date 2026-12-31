import { GapCursor } from '@milkdown/kit/prose/gapcursor'
import { keydownHandler } from '@milkdown/kit/prose/keymap'
import type { Node as ProseNode, ResolvedPos } from '@milkdown/kit/prose/model'
import {
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Command,
  type EditorState,
} from '@milkdown/kit/prose/state'
import { CellSelection, isInTable } from '@milkdown/kit/prose/tables'
import { $prose } from '@milkdown/kit/utils'
import { commentsVisible, isComment } from './comments'
import { isImageBlock } from './image-blocks'
import { mac } from './modifier'

type Direction = -1 | 1

// prosemirror-gapcursor 1.4.1 leaves both out of its types.
const gaps = GapCursor as unknown as {
  valid($pos: ResolvedPos): boolean
  findGapCursorFrom(
    $pos: ResolvedPos,
    dir: Direction,
    mustMove?: boolean,
  ): ResolvedPos | null
}

const arrows = {
  ArrowUp: { side: 'up', dir: -1 },
  ArrowDown: { side: 'down', dir: 1 },
  ArrowLeft: { side: 'left', dir: -1 },
  ArrowRight: { side: 'right', dir: 1 },
} as const

type Arrow = (typeof arrows)[keyof typeof arrows]

function pastHiddenComments(
  state: EditorState,
  $pos: ResolvedPos,
  dir: Direction,
): ResolvedPos {
  if (commentsVisible(state)) return $pos
  for (;;) {
    const node = dir < 0 ? $pos.nodeBefore : $pos.nodeAfter
    if (!node || !isComment(node)) return $pos
    $pos = state.doc.resolve($pos.pos + dir * node.nodeSize)
  }
}

// Typing with a picture selected already starts a line below it, so the gap there needs no stop of its own unless it ends its container.
function passes(state: EditorState, $gap: ResolvedPos): boolean {
  return (
    isImageBlock(pastHiddenComments(state, $gap, -1).nodeBefore) &&
    pastHiddenComments(state, $gap, 1).nodeAfter !== null
  )
}

function beyond(
  state: EditorState,
  $from: ResolvedPos,
  dir: Direction,
  mustMove: boolean,
): Selection | null {
  let $gap = gaps.findGapCursorFrom($from, dir, mustMove)
  if (!$gap) return null
  while (passes(state, $gap)) {
    const $next = pastHiddenComments(state, $gap, dir)
    $gap = gaps.findGapCursorFrom($next, dir, true)
    if (!$gap) return Selection.findFrom($next, dir)
  }
  return new GapCursor($gap)
}

// The code controls sit above the first line, so `endOfTextblock` never sees its top, and WebKit moves Up from the line's start into them.
const leaveCodeUp: Command = (state, dispatch, view) => {
  const { selection, doc } = state
  const { $head } = selection
  if (
    !view ||
    !(selection instanceof TextSelection) ||
    !selection.empty ||
    $head.parent.type.name !== 'code_block'
  )
    return false
  const caret = view.coordsAtPos($head.pos, 1)
  const first = view.coordsAtPos($head.start(), 1)
  if (caret.top > first.top + 1) return false
  const $before = doc.resolve($head.before())
  let next =
    beyond(state, $before, -1, false) ?? Selection.findFrom($before, -1)
  if (!next || next instanceof TextSelection) {
    if ($head.parentOffset > 0) return false
    if (next) {
      const end = view.coordsAtPos(next.head, -1)
      const at = view.posAtCoords({
        left: caret.left,
        top: (end.top + end.bottom) / 2,
      })
      if (
        at &&
        at.pos < $before.pos &&
        doc.resolve(at.pos).parent.inlineContent
      )
        next = TextSelection.create(doc, at.pos)
    }
  }
  if (next) dispatch?.(state.tr.setSelection(next).scrollIntoView())
  return true
}

// The gap past a table's edge when only a gap cursor can stand there: beside another table, or at the end of the table's container.
function tableEdge(
  $head: ResolvedPos,
  { side, dir }: Arrow,
): ResolvedPos | null {
  let depth = $head.depth
  while (depth > 0 && $head.node(depth).type.spec.tableRole !== 'table') depth--
  const last = (level: number) =>
    $head.index(level) === (dir < 0 ? 0 : $head.node(level).childCount - 1)
  const across = side === 'left' || side === 'right'
  if (!last(depth) || (across && !last(depth + 1))) return null
  const $edge = $head.doc.resolve(
    dir < 0 ? $head.before(depth) : $head.after(depth),
  )
  const next = dir < 0 ? $edge.nodeBefore : $edge.nodeAfter
  return (!next || next.type.spec.tableRole === 'table') && gaps.valid($edge)
    ? $edge
    : null
}

function arrow(key: Arrow): Command {
  const { side, dir } = key
  return (state, dispatch, view) => {
    const { selection, doc } = state
    if (selection instanceof CellSelection) return false
    let $from = dir > 0 ? selection.$to : selection.$from
    let next: Selection | null
    if (selection instanceof TextSelection) {
      if ($from.depth === 0 || !view?.endOfTextblock(side)) return false
      if (isInTable(state)) {
        const $edge = selection.empty && tableEdge($from, key)
        next = $edge ? new GapCursor($edge) : null
      } else {
        $from = doc.resolve(dir > 0 ? $from.after() : $from.before())
        next = beyond(state, $from, dir, false)
      }
    } else next = beyond(state, $from, dir, selection.empty)
    if (next) {
      dispatch?.(state.tr.setSelection(next).scrollIntoView())
      return true
    }
    // With nowhere further to go, WebKit would put the caret back in the first block.
    return selection instanceof GapCursor && !Selection.findFrom($from, dir)
  }
}

function edgeLeaf(doc: ProseNode, dir: Direction): ProseNode {
  let node = doc
  for (;;) {
    const child = dir < 0 ? node.firstChild : node.lastChild
    if (!child || node.inlineContent) return node
    node = child
  }
}

// The browser's own key finds only text, and WebKit does not move at all from or towards a picture at the edge.
function documentEdge(dir: Direction): Command {
  return (state, dispatch) => {
    const { selection, doc } = state
    const $edge = doc.resolve(dir < 0 ? 0 : doc.content.size)
    const atText = edgeLeaf(doc, dir).inlineContent
    if (atText && selection instanceof TextSelection) return false
    const next =
      !atText && gaps.valid($edge)
        ? new GapCursor($edge)
        : dir < 0
          ? Selection.atStart(doc)
          : Selection.atEnd(doc)
    dispatch?.(state.tr.setSelection(next).scrollIntoView())
    return true
  }
}

const keys = keydownHandler({
  ArrowUp: (state, dispatch, view) =>
    leaveCodeUp(state, dispatch, view) ||
    arrow(arrows.ArrowUp)(state, dispatch, view),
  ArrowDown: arrow(arrows.ArrowDown),
  ArrowLeft: arrow(arrows.ArrowLeft),
  ArrowRight: arrow(arrows.ArrowRight),
  [mac ? 'Meta-ArrowUp' : 'Ctrl-Home']: documentEdge(-1),
  [mac ? 'Meta-ArrowDown' : 'Ctrl-End']: documentEdge(1),
})

// Goes before the table and gap cursor plugins, which bind the same arrow keys.
export const gapNavigation = $prose(
  () =>
    new Plugin({
      key: new PluginKey('inkkitGapNavigation'),
      props: {
        handleKeyDown: (view, event) =>
          !view.composing && view.editable && keys(view, event),
      },
    }),
)
