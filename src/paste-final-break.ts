import {
  Fragment,
  Slice,
  type Node as ProseNode,
  type ResolvedPos,
} from '@milkdown/kit/prose/model'
import { htmlBreakAt } from './hard-break'

/** True where the paste lands inside a line of text, so a pasted line break is not final. */
export function insideText($to: ResolvedPos): boolean {
  return $to.parent.isTextblock && $to.parentOffset < $to.parent.content.size
}

// A Markdown paragraph cannot end in a hard break, so a pasted final line break survives saving only as an empty paragraph, and only where the paste ends the note.
function endsNote($to: ResolvedPos): boolean {
  if ($to.parentOffset < $to.parent.content.size) return false
  for (let depth = 0; depth < $to.depth; depth++)
    if ($to.indexAfter(depth) !== $to.node(depth).childCount) return false
  const depth = $to.parent.isTextblock ? $to.depth - 1 : $to.depth
  const index = $to.indexAfter(depth)
  return $to
    .node(depth)
    .canReplaceWith(index, index, $to.doc.type.schema.nodes.paragraph!)
}

/**
 * Settles the final line breaks of content about to be inserted before `$to`: those that end the slice's deepest last textblock, plus `extra` from the pasted text,
 * become one empty paragraph each, after that textblock, where the paste ends the note, and stay hard breaks, as typed text leaves them, where another block follows.
 * A heading or table cell keeps them too, since it cannot hold an empty paragraph after its text.
 */
export function withFinalBreaks(
  slice: Slice,
  $to: ResolvedPos,
  extra = 0,
): Slice {
  if (insideText($to)) return slice
  const { schema } = $to.doc.type
  const paragraph = schema.nodes.paragraph!
  const keeps = endsNote($to)
  const pending =
    !keeps || ($to.parent.isTextblock && $to.parent.type !== paragraph)
  let changed = false
  let openEnd = slice.openEnd
  let openStart = slice.openStart
  const grow = (
    children: Fragment,
    last: ProseNode | null | undefined,
    content: Fragment,
  ) => {
    if (last)
      return children.replaceChild(children.childCount - 1, last.copy(content))
    openStart = openEnd = $to.parent.isTextblock ? 1 : 0
    return children.append(Fragment.from(paragraph.create(null, content)))
  }
  const settle = (children: Fragment, depth: number): Fragment => {
    const last = children.lastChild
    if (last && !last.isTextblock) {
      if (!last.lastChild || last.type.spec.isolating) return children
      const inner = settle(last.content, depth + 1)
      return inner === last.content
        ? children
        : children.replaceChild(children.childCount - 1, last.copy(inner))
    }
    let content = last?.content ?? Fragment.empty
    // An empty last paragraph is one blank line, which `extra` already counts when the text was a lone line break.
    let count =
      depth === 0
        ? Math.max(
            extra,
            !pending && last?.type === paragraph && !last.content.size ? 1 : 0,
          )
        : 0
    while (content.lastChild?.type.name === 'hardbreak') {
      content = content.cut(0, content.size - 1)
      count++
    }
    if (!count) return children
    changed = true
    if (pending) {
      const added = Array.from({ length: count }, () =>
        schema.nodes.hardbreak!.create({ isHTML: htmlBreakAt($to) }),
      )
      return grow(children, last, content.append(Fragment.fromArray(added)))
    }
    const blanks = keeps
      ? Array.from({ length: count }, () => paragraph.create())
      : []
    if (blanks.length) openEnd = Math.min(openEnd, depth)
    const emptied = last?.type === paragraph && content.size === 0
    const head = last
      ? children.cut(0, children.size - last.nodeSize)
      : children
    const stays = last && !(emptied && (blanks.length || depth === 0))
    if (depth === 0 && !stays && !head.childCount) openStart = 0
    return head
      .append(stays ? Fragment.from(last.copy(content)) : Fragment.empty)
      .append(Fragment.fromArray(blanks))
  }
  const content = settle(slice.content, 0)
  if (!changed) return slice
  return content.childCount
    ? new Slice(content, openStart, openEnd)
    : Slice.empty
}
