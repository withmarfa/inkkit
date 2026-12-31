import { GapCursor } from '@milkdown/kit/prose/gapcursor'
import { keydownHandler } from '@milkdown/kit/prose/keymap'
import type { Node as ProseNode, ResolvedPos } from '@milkdown/kit/prose/model'
import {
  Plugin,
  PluginKey,
  NodeSelection,
  Selection,
  TextSelection,
  type Command,
  type EditorState,
} from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { CellSelection, isInTable } from '@milkdown/kit/prose/tables'
import { $prose } from '@milkdown/kit/utils'
import { inFoldedCallout } from './callouts'
import { commentsVisible, isComment } from './comments'
import { editingPosition, hiddenFrontMatter } from './front-matter'
import { shownEnd } from './heading-fold'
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

// `Selection.findFrom`, without stopping in a hidden comment, and at the last property of front matter whose source is hidden: no text goes after its closing fence.
function findShown(
  state: EditorState,
  $from: ResolvedPos,
  dir: Direction,
): Selection | null {
  for (;;) {
    const found = Selection.findFrom($from, dir)
    if (!(found instanceof TextSelection)) return found
    const { $head } = found
    const frontMatter = hiddenFrontMatter(state)
    if (frontMatter && $head.parent === frontMatter)
      return TextSelection.create(state.doc, editingPosition(frontMatter))
    if (commentsVisible(state) || !isComment($head.parent)) return found
    $from = state.doc.resolve(dir < 0 ? $head.before() : $head.after())
  }
}

// Whether a gap cursor fits with the hidden comments beside it left out: `createGapCursor` allows one next to any comment block.
function isGap(state: EditorState, $pos: ResolvedPos): boolean {
  return [
    $pos,
    pastHiddenComments(state, $pos, -1),
    pastHiddenComments(state, $pos, 1),
  ].every(($side) => gaps.valid($side))
}

// Typing with a picture selected already starts a line below it, so the gap there needs no stop of its own unless it ends its container.
function passes(state: EditorState, $gap: ResolvedPos): boolean {
  return (
    !isGap(state, $gap) ||
    (isImageBlock(pastHiddenComments(state, $gap, -1).nodeBefore) &&
      pastHiddenComments(state, $gap, 1).nodeAfter !== null)
  )
}

function beyond(
  state: EditorState,
  $from: ResolvedPos,
  dir: Direction,
  mustMove: boolean,
): Selection | null {
  if (mustMove) $from = pastHiddenComments(state, $from, dir)
  let $gap = gaps.findGapCursorFrom($from, dir, mustMove)
  if (!$gap) return null
  while (passes(state, $gap)) {
    const $next = pastHiddenComments(state, $gap, dir)
    $gap = gaps.findGapCursorFrom($next, dir, true)
    if (!$gap) return findShown(state, $next, dir)
  }
  return new GapCursor($gap)
}

// Where Up from `left` lands on the last line of the textblock holding `end`.
function onLastLine(
  view: EditorView,
  { $head: end }: Selection,
  left: number,
): number | undefined {
  if (inFoldedCallout(view, end.pos)) return undefined
  const line = view.coordsAtPos(end.pos, -1)
  const at = (left: number) => {
    const pos = view.posAtCoords({
      left,
      top: (line.top + line.bottom) / 2,
    })?.pos
    return pos != null &&
      pos <= end.end() &&
      view.state.doc.resolve(pos).parent.inlineContent
      ? pos
      : undefined
  }
  const found = at(left)
  if (found !== undefined) return found
  // Left of an indented block there is no text to find, only its container.
  const box = (view.nodeDOM(end.before()) as Element).getBoundingClientRect()
  return at(Math.min(Math.max(left, box.left + 1), box.right - 1))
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
  let next = beyond(state, $before, -1, false) ?? findShown(state, $before, -1)
  if (!next || next instanceof TextSelection) {
    if ($head.parentOffset > 0) return false
    const pos = next && onLastLine(view, next, caret.left)
    if (pos != null) next = TextSelection.create(doc, pos)
  }
  if (next) dispatch?.(state.tr.setSelection(next).scrollIntoView())
  return true
}

// The gap past a table's edge when only a gap cursor can stand there: beside another table, or at the end of the table's container.
function tableEdge(
  state: EditorState,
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
  const $past = pastHiddenComments(state, $edge, dir)
  const next = dir < 0 ? $past.nodeBefore : $past.nodeAfter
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
        const $edge = selection.empty && tableEdge(state, $from, key)
        next = $edge ? new GapCursor($edge) : null
      } else {
        $from = doc.resolve(dir > 0 ? $from.after() : $from.before())
        next = beyond(state, $from, dir, false)
        const $past = pastHiddenComments(state, $from, dir)
        if (!next && selection.empty && $past.pos !== $from.pos) {
          // The browser stops at the comment, so a picture or divider past it needs selecting here.
          const found = findShown(state, $past, dir)
          if (found instanceof NodeSelection) next = found
        }
      }
    } else {
      next = beyond(state, $from, dir, selection.empty)
      if (
        selection instanceof GapCursor ||
        (selection instanceof NodeSelection && selection.node.isBlock)
      )
        next ??= findShown(state, $from, dir)
    }
    if (next) {
      dispatch?.(state.tr.setSelection(next).scrollIntoView())
      return true
    }
    // With nowhere further to go, WebKit would put the caret back in the first block.
    return selection instanceof GapCursor
  }
}

function edgeLeaf(
  state: EditorState,
  $edge: ResolvedPos,
  dir: Direction,
): ProseNode | null {
  for (;;) {
    const node = dir < 0 ? $edge.nodeAfter : $edge.nodeBefore
    if (!node || node.inlineContent || !node.childCount) return node
    $edge = pastHiddenComments(
      state,
      state.doc.resolve($edge.pos - dir),
      dir < 0 ? 1 : -1,
    )
  }
}

// The browser's own key finds only text, and WebKit does not move at all from or towards a picture at the edge.
function documentEdge(dir: Direction): Command {
  return (state, dispatch, view) => {
    const { selection, doc } = state
    const inward = dir < 0 ? 1 : -1
    const $shown = doc.resolve(
      dir < 0 ? (hiddenFrontMatter(state)?.nodeSize ?? 0) : shownEnd(state),
    )
    const $past = pastHiddenComments(state, $shown, inward)
    // With nothing but comments, their outer edge is the document's.
    const $edge = (dir < 0 ? $past.nodeAfter : $past.nodeBefore)
      ? $past
      : $shown
    const atText = edgeLeaf(state, $edge, dir)?.inlineContent
    const next =
      !atText && isGap(state, $edge)
        ? new GapCursor($edge)
        : findShown(state, $edge, inward)
    if (!next) return false
    if (
      selection instanceof TextSelection &&
      next instanceof TextSelection &&
      !(view && inFoldedCallout(view, next.head))
    )
      return false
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
