import {
  NodeRange,
  Fragment,
  type Node as ProseNode,
  type ResolvedPos,
} from '@milkdown/kit/prose/model'
import {
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type EditorState,
  type Command,
  type Transaction,
} from '@milkdown/kit/prose/state'
import { Mapping, liftTarget } from '@milkdown/kit/prose/transform'
import { splitBlock } from '@milkdown/kit/prose/commands'
import { isHistoryTransaction } from '@milkdown/kit/prose/history'
import { undoInputRule } from '@milkdown/kit/prose/inputrules'
import { keymap } from '@milkdown/kit/prose/keymap'
import { liftListItem, splitListItem } from '@milkdown/kit/prose/schema-list'
import { $prose } from '@milkdown/kit/utils'
import { textInputPlugin } from './text-input'
import { formatInput } from './format-input'
import { continuesParagraph } from './html-syntax'

const quotes = new Set(['blockquote', 'inkkit_callout'])

// A list item opening with a quote holds an empty first paragraph; once a paragraph leaves the quote it would write as `<br />`, so it goes. An authored `<br />` line stays.
export function liftQuote(
  state: EditorState,
  range: NodeRange,
  target: number,
): Transaction {
  const tr = state.tr.lift(range, target)
  const { depth } = range
  const item = range.$from.node(depth - 1)
  const spacer = item.firstChild
  if (
    item.type.name === 'list_item' &&
    range.$from.index(depth - 1) === 1 &&
    spacer?.type.name === 'paragraph' &&
    spacer.content.size === 0
  ) {
    const from = range.$from.start(depth - 1)
    if (tr.doc.nodeAt(from + spacer.nodeSize)?.type === spacer.type)
      tr.delete(from, from + spacer.nodeSize)
  }
  return tr
}

// Backspace after an input rule takes it back, so this runs before the handlers that would delete beside a hidden comment, or lift or join the rule's block.
export const undoTypedRule = $prose(() => keymap({ Backspace: undoInputRule }))

// Without this, Backspace at a quote's first block joins it into the block above, or does nothing when the quote opens the document; leave the quote instead. A callout's only block stays while it holds text, since lifting it would remove the title.
export const quoteBackspace = $prose(() =>
  keymap({
    Backspace: (state, dispatch) => {
      const { $from, empty } = state.selection
      if (!empty || $from.parentOffset > 0 || $from.depth < 2) return false
      const quote = $from.node($from.depth - 1)
      if (!quotes.has(quote.type.name) || $from.index($from.depth - 1) > 0)
        return false
      if (
        quote.type.name === 'inkkit_callout' &&
        quote.childCount === 1 &&
        $from.parent.content.size > 0
      )
        return true
      const range = $from.blockRange($from, (node) =>
        quotes.has(node.type.name),
      )
      const target = range && liftTarget(range)
      if (!range || target == null) return false
      dispatch?.(liftQuote(state, range, target).scrollIntoView())
      return true
    },
  }),
)

// Two joins would drop a footnote that its references still name, so the key leaves both sides as they are: one that moves a definition's only paragraph into another block, and one that takes a block holding a definition into the end of another definition.
export const footnoteJoin = $prose(() =>
  keymap({
    Backspace: (state) => footnoteEdge(state, -1),
    Delete: (state) => footnoteEdge(state, 1),
  }),
)

const isDefinition = (node: ProseNode) =>
  node.type.name === 'footnote_definition'

function footnoteEdge(state: EditorState, direction: -1 | 1): boolean {
  const { $from, empty } = state.selection
  if (!empty || !$from.parent.isTextblock) return false
  if ($from.parentOffset !== (direction < 0 ? 0 : $from.parent.content.size))
    return false
  const other = Selection.findFrom(
    state.doc.resolve(direction < 0 ? $from.before() : $from.after()),
    direction,
    true,
  )
  if (!other) return false
  const [moving, staying] =
    direction < 0 ? [$from, other.$from] : [other.$from, $from]
  const shared = $from.sharedDepth(other.from)
  if (moving.depth <= shared) return false
  const only = moving.node(-1)
  if (isDefinition(only) && only.childCount === 1 && moving.depth - 1 > shared)
    return true
  let into = false
  for (let depth = staying.depth - 1; depth > shared; depth--)
    into ||= isDefinition(staying.node(depth))
  let held = false
  moving.node(shared + 1).descendants((node) => {
    held ||= isDefinition(node)
    return !held
  })
  return into && held
}

// A table cannot take the text of the item after it, and the list handlers do not apply, so Backspace at that item's start does nothing.
export const tableItemBackspace = $prose(() =>
  keymap({
    Backspace: (state) => {
      const { $from, empty } = state.selection
      if (!empty || $from.parentOffset > 0 || $from.depth < 2) return false
      const item = $from.node(-1)
      const index = $from.index(-2)
      if (!isItem(item) || $from.index(-1) !== 0 || index === 0) return false
      const previous = $from.node(-2).child(index - 1)
      return !previous.attrs.spread && previous.lastChild?.type.name === 'table'
    },
  }),
)

// A tag alone on the line after a paragraph belongs to it: a split before it would start a paragraph with the tag, which Markdown reads as an HTML block. A task item keeps the ordinary split.
export const lazyTagEnter = $prose(() =>
  keymap({
    Enter: (state, dispatch, view) => {
      const { $from, empty } = state.selection
      const paragraph = $from.parent
      if (
        !empty ||
        paragraph.type.name !== 'paragraph' ||
        $from.parentOffset === 0
      )
        return false
      const item = $from.node(-1)
      if (item.type.name === 'list_item' && item.attrs.checked != null)
        return false
      const after = paragraph.content.cut($from.parentOffset)
      let tagLines = 0
      let expecting: 'break' | 'tag' = 'break'
      let valid = after.childCount > 0
      after.forEach((child) => {
        if (expecting === 'break') {
          valid &&= child.type.name === 'hardbreak'
          expecting = 'tag'
        } else if (child.isText && !/\S/.test(child.text!)) {
          // The spaces before the tag.
        } else {
          valid &&=
            child.type.name === 'html' &&
            continuesParagraph(String(child.attrs.value))
          expecting = 'break'
          tagLines++
        }
      })
      if (!valid || !tagLines || expecting !== 'break') return false
      view?.dispatch(
        state.tr.setSelection(TextSelection.create(state.doc, $from.end())),
      )
      return false
    },
  }),
)

// In an empty block that is not the last of a callout or a footnote, prosemirror-commands 1.7.3 `liftEmptyBlock` splits the container and repeats its header or label; add a paragraph instead and leave only from the last block.
export const labelledEnter = $prose(() =>
  keymap({
    Enter: (state, dispatch) => {
      const { $from, empty } = state.selection
      if (
        !empty ||
        $from.depth < 2 ||
        !$from.parent.isTextblock ||
        $from.parent.type.spec.code ||
        $from.parent.content.size > 0
      )
        return false
      const container = $from.node($from.depth - 1)
      if (
        (container.type.name !== 'inkkit_callout' &&
          !isDefinition(container)) ||
        $from.index($from.depth - 1) === container.childCount - 1
      )
        return false
      return splitBlock(state, dispatch)
    },
  }),
)

// With `continueLists` off, Return splits the paragraph inside the item (RTF, with one paragraph per item, takes a line break). Return in an empty paragraph still leaves the list.
export const listItemEnter = (continueLists: () => boolean) =>
  $prose((ctx) =>
    keymap({
      Enter: (state, dispatch) => {
        const { $from } = state.selection
        if (
          continueLists() ||
          $from.depth < 3 ||
          $from.node(-1).type.name !== 'list_item' ||
          $from.parent.type.name !== 'paragraph' ||
          $from.parent.content.size === 0
        )
          return false
        if (formatInput(ctx).richText()) {
          dispatch?.(
            state.tr
              .replaceSelectionWith(
                state.schema.nodes.hardbreak!.create({
                  isInline: false,
                  isHTML: false,
                }),
              )
              .scrollIntoView(),
          )
          return true
        }
        return splitBlock(state, dispatch)
      },
    }),
  )

export const taskItemEnter = $prose(() =>
  keymap({
    Enter: (state, dispatch) => {
      const { $from } = state.selection
      if (
        $from.depth < 3 ||
        $from.node(-1).type.name !== 'list_item' ||
        $from.node(-1).attrs.checked == null ||
        $from.parent.type.name !== 'paragraph' ||
        $from.parent.content.size === 0
      )
        return false
      return splitListItem(state.schema.nodes.list_item!)(
        state,
        dispatch &&
          ((tr) => {
            const $at = tr.selection.$from
            const item = $at.node(-1)
            tr.setNodeMarkup($at.before(-1), undefined, {
              ...item.attrs,
              checked: false,
            })
            dispatch(tr)
          }),
      )
    },
  }),
)

const isItem = (node: ProseNode | null | undefined) =>
  node?.type.name === 'list_item'

function lineAbove(
  $x: ResolvedPos,
): { pos: number; node: ProseNode; deeper: boolean } | null {
  const above = $x.nodeBefore
  if (above) {
    let node = above
    let at = $x.pos - above.nodeSize
    let deeper = false
    while (isItem(node)) {
      const last = node.lastChild
      if (!last) return null
      const lastAt = at + node.nodeSize - 1 - last.nodeSize
      if (last.type.name === 'paragraph')
        return { pos: lastAt, node: last, deeper }
      if (!isList(last) || !last.lastChild) return null
      node = last.lastChild
      at = lastAt + last.nodeSize - 1 - node.nodeSize
      deeper = true
    }
    return null
  }
  const parent = $x.depth > 0 ? $x.node(-1) : null
  const index = $x.index(-1)
  const line = parent && isItem(parent) && index > 0 && parent.child(index - 1)
  return line && line.type.name === 'paragraph'
    ? { pos: $x.before() - line.nodeSize, node: line, deeper: false }
    : null
}

// A tight item cannot save a paragraph after a nested list.
function joinItems(
  state: EditorState,
  dispatch: ((tr: Transaction) => void) | undefined,
  at: number,
  key: 'Backspace' | 'Delete',
  caretLine: number,
): boolean {
  const { doc } = state
  const $x = doc.resolve(at)
  const item = $x.nodeAfter
  const list = $x.parent
  const first = item?.firstChild
  if (
    !item ||
    !isItem(item) ||
    !isList(list) ||
    first?.type.name !== 'paragraph'
  )
    return false
  const extra: ProseNode[] = []
  for (let index = 1; index < item.childCount; index++)
    extra.push(item.child(index))
  const tail = extra.length && isList(extra.at(-1)!) ? extra.pop()! : null
  const hasExtra = extra.length > 0 || tail !== null
  const above = lineAbove($x)
  if ($x.nodeBefore && !above) return false
  const topLevel = !above && !isItem($x.depth > 0 ? $x.node(-1) : null)
  const needed = $x.nodeBefore
    ? hasExtra || above?.deeper
    : key === 'Delete'
      ? !topLevel
      : hasExtra && first.content.size === 0
  if (!needed || (above && above.pos !== caretLine)) return false
  if (topLevel && (key !== 'Backspace' || !tail || extra.length)) return false
  if (!dispatch) return true
  const end = at + item.nodeSize
  const tr = state.tr
  if ($x.nodeBefore) {
    tr.delete(at, end)
    const last = $x.nodeBefore.lastChild
    if (tail && last && isList(last) && last.type === tail.type)
      tr.insert(at - 2, tail.content)
    else if (tail) tr.insert(at - 1, tail)
  } else if (tail) tr.replaceWith(at, end, tail.content)
  else if (list.childCount === 1) tr.delete($x.before(), $x.after())
  else tr.delete(at, end)
  if (!above) {
    const $list = tr.doc.resolve($x.before())
    tr.setSelection(
      Selection.findFrom($list, -1, true) ??
        Selection.findFrom($list, 1, true) ??
        Selection.near($list, 1),
    )
    dispatch(tr.scrollIntoView())
    return true
  }
  if (extra.length) tr.insert(above.pos + above.node.nodeSize, extra)
  const tailAt = above.pos + 1 + above.node.content.size
  if (first.content.size) tr.insert(tailAt, first.content)
  tr.setSelection(TextSelection.create(tr.doc, tailAt))
  dispatch(tr.scrollIntoView())
  return true
}

export const joinListItems = $prose(() =>
  keymap({
    Backspace: (state, dispatch) => {
      const $cursor = (state.selection as TextSelection).$cursor
      if (
        !$cursor ||
        $cursor.parentOffset > 0 ||
        $cursor.depth < 2 ||
        $cursor.index(-1) > 0 ||
        !isItem($cursor.node(-1))
      )
        return false
      const $x = state.doc.resolve($cursor.before(-1))
      const above = lineAbove($x)
      return joinItems(state, dispatch, $x.pos, 'Backspace', above?.pos ?? -1)
    },
    Delete: (state, dispatch) => {
      const $cursor = (state.selection as TextSelection).$cursor
      if (
        !$cursor ||
        $cursor.parent.type.name !== 'paragraph' ||
        $cursor.parentOffset < $cursor.parent.content.size ||
        $cursor.depth < 2 ||
        !isItem($cursor.node(-1))
      )
        return false
      let depth = $cursor.depth - 1
      let at: number
      if ($cursor.index(depth) < $cursor.node(depth).childCount - 1) {
        if (!isList($cursor.node(depth).child($cursor.index(depth) + 1)))
          return false
        at = $cursor.after() + 1
      } else
        for (;;) {
          if ($cursor.index(depth) < $cursor.node(depth).childCount - 1)
            return false
          if (
            $cursor.index(depth - 1) <
            $cursor.node(depth - 1).childCount - 1
          ) {
            at = $cursor.after(depth)
            break
          }
          if (depth < 2 || !isItem($cursor.node(depth - 2))) return false
          depth -= 2
        }
      return joinItems(state, dispatch, at, 'Delete', $cursor.before())
    },
  }),
)

// At an item's first line, preset-commonmark 7.22.3 Backspace only joins backward, which cannot leave while the item holds more: lift the whole item, and a nested list joins the items that followed.
export const listItemBackspace = $prose(() =>
  keymap({
    Backspace: (state, dispatch) => {
      const { $from, empty } = state.selection
      if (!empty || $from.parentOffset > 0 || $from.depth < 3) return false
      const item = $from.node(-1)
      if (
        item.type.name === 'list_item' &&
        item.attrs.checked != null &&
        item.childCount === 1 &&
        $from.parent.content.size === 0
      )
        return liftItem(state, dispatch)
      if (
        item.type.name !== 'list_item' ||
        item.childCount < 2 ||
        $from.index(-1) > 0 ||
        $from.index(-2) > 0
      )
        return false
      const { doc } = state
      const range = new NodeRange(
        doc.resolve($from.start(-1)),
        doc.resolve($from.end(-1)),
        $from.depth - 1,
      )
      const target = liftTarget(range)
      if (target == null) return false
      const tr = state.tr.lift(range, target)
      const $line = tr.doc.resolve(tr.mapping.map($from.pos))
      joinLists(tr, $line.start(-1), $line.index(-1) + item.childCount)
      dispatch?.(tr.scrollIntoView())
      return true
    },
  }),
)

export const liftItem: Command = (state, dispatch) => {
  const itemType = state.schema.nodes.list_item!
  const { $from, $to } = state.selection
  const range = $from.blockRange(
    $to,
    (node) => node.firstChild?.type === itemType,
  )
  const lift = liftListItem(itemType)
  if (!range || !dispatch || $from.node(range.depth - 1).type === itemType)
    return lift(state, dispatch)
  let lifted: Transaction | undefined
  if (!lift(state, (tr) => (lifted = tr)) || !lifted) return false
  let count = 0
  for (let index = range.startIndex; index < range.endIndex; index++)
    count += range.parent.child(index).childCount
  const start = range.$from.start(range.depth - 1)
  const first =
    range.$from.index(range.depth - 1) + (range.startIndex > 0 ? 1 : 0)
  joinLists(lifted, start, first + count)
  joinLists(lifted, start, first)
  dispatch(lifted)
  return true
}

// Backspace in the empty line left by ending a list mid-way rejoins the lists.
export const rejoinLists = $prose(() =>
  keymap({
    Backspace: (state, dispatch) => {
      const { $from, empty } = state.selection
      if (
        !empty ||
        $from.parent.type.name !== 'paragraph' ||
        $from.parent.content.size > 0
      )
        return false
      const index = $from.index(-1)
      const container = $from.node(-1)
      const before = container.maybeChild(index - 1)
      const after = container.maybeChild(index + 1)
      if (!before || !after || !isList(before) || after.type !== before.type)
        return false
      if (dispatch) {
        const at = $from.before()
        const tr = state.tr.delete(at, $from.after())
        joinLists(tr, $from.start(-1), index)
        tr.setSelection(Selection.near(tr.doc.resolve(at), -1))
        dispatch(tr.scrollIntoView())
      }
      return true
    },
  }),
)

// Enter in an empty mid-list nested item would split the list around a line Markdown cannot write, so the edit was refused; the item moves out a level instead.
export const nestedItemEnter = $prose(() =>
  keymap({
    Enter: (state, dispatch) => {
      const { $from, empty } = state.selection
      const itemType = state.schema.nodes.list_item!
      if (
        !empty ||
        $from.depth < 5 ||
        $from.parent.content.size > 0 ||
        $from.node(-1).type !== itemType ||
        $from.node(-1).childCount !== 1 ||
        $from.node(-3).type !== itemType ||
        $from.indexAfter(-2) === $from.node(-2).childCount
      )
        return false
      return liftListItem(itemType)(state, dispatch)
    },
  }),
)

// Items moved between lists keep attributes that disagree with their new list: take the list's kind, and number a list split from an ordered list from the items before it. Items are followed by position since relabelling replaces nodes.
export const movedListItems = $prose(
  () =>
    new Plugin({
      key: new PluginKey('movedListItems'),
      appendTransaction(transactions, oldState, newState) {
        if (
          transactions.some(isHistoryTransaction) ||
          !transactions.some((tr) => tr.docChanged)
        )
          return null
        const {
          bullet_list: bullet,
          ordered_list: ordered,
          list_item: itemType,
        } = newState.schema.nodes
        const maps = transactions.flatMap((tr) => tr.mapping.maps)
        const mapping = new Mapping(maps)
        const inverse = mapping.invert()
        const itemAt = (doc: ProseNode, pos: number) => {
          const $pos = doc.resolve(pos)
          return $pos.depth > 1 &&
            $pos.parent.type === itemType &&
            $pos.node(-1).type === ordered
            ? {
                list: $pos.node(-1),
                at: $pos.before(-1),
                index: $pos.index(-1),
              }
            : undefined
        }
        let ranges: Array<[number, number]> = []
        for (const map of maps) {
          ranges = ranges.map(([from, to]) => [map.map(from, -1), map.map(to)])
          map.forEach((_from, _to, from, to) => ranges.push([from, to]))
        }
        const tr = newState.tr
        const seen = new Set<number>()
        const { doc } = newState
        const continued = (list: ProseNode, pos: number) => {
          const back = inverse.mapResult(pos + 2, 1)
          const origin = back.deleted
            ? undefined
            : itemAt(oldState.doc, back.pos)
          if (!origin?.index || mapping.map(origin.at, 1) === pos) return
          const $list = doc.resolve(pos)
          let before = 0
          for (
            let index = 0, at = origin.at + 1;
            index < origin.index;
            at += origin.list.child(index++).nodeSize
          ) {
            const forward = mapping.mapResult(at + 1, 1)
            const now = forward.deleted ? undefined : itemAt(doc, forward.pos)
            if (
              now &&
              now.at < pos &&
              doc.resolve(now.at).start() === $list.start()
            )
              before++
          }
          // A list that follows an item's first line starts from 1, since Markdown reads a list after a line only then.
          const order = before
            ? Number(origin.list.attrs.order) + before
            : $list.parent.type === itemType
              ? 1
              : undefined
          if (order !== undefined && list.attrs.order !== order)
            tr.setNodeMarkup(pos, undefined, { ...list.attrs, order })
        }
        for (const [from, to] of ranges)
          doc.nodesBetween(
            Math.max(0, from - 1),
            Math.min(doc.content.size, to + 1),
            (node, pos, parent) => {
              if (seen.has(pos)) return
              seen.add(pos)
              if (node.type === ordered) continued(node, pos)
              const listType =
                parent?.type === ordered
                  ? 'ordered'
                  : parent?.type === bullet
                    ? 'bullet'
                    : undefined
              if (
                node.type === itemType &&
                listType &&
                node.attrs.listType !== listType
              )
                tr.setNodeMarkup(pos, undefined, {
                  ...node.attrs,
                  listType,
                  label: listType === 'ordered' ? node.attrs.label : '•',
                })
            },
          )
        return tr.docChanged ? tr : null
      },
    }),
)

export const textInputPolicy = $prose(() => textInputPlugin())

export function outermostListDepth($pos: ResolvedPos): number | null {
  for (let depth = 1; depth <= $pos.depth; depth++) {
    if (isList($pos.node(depth))) return depth
  }
  return null
}

export function innermostListDepth($pos: ResolvedPos): number | null {
  for (let depth = $pos.depth; depth >= 1; depth--) {
    if (isList($pos.node(depth))) return depth
  }
  return null
}

function isList(node: ProseNode): boolean {
  return node.type.name === 'bullet_list' || node.type.name === 'ordered_list'
}

// Two adjacent lists of one kind are written with a changed marker, so an edit that leaves them so joins them.
function joinLists(tr: Transaction, start: number, index: number): void {
  const $start = tr.doc.resolve(start)
  const before = $start.parent.maybeChild(index - 1)
  const after = $start.parent.maybeChild(index)
  if (before && after && isList(before) && after.type === before.type)
    tr.join($start.posAtIndex(index))
}
