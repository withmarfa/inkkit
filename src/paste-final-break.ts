import type {
  Node as ProseNode,
  ResolvedPos,
  Schema,
} from '@milkdown/kit/prose/model'

// A Markdown paragraph cannot end in a hard break, so a pasted final line break survives saving only as an empty paragraph, and only where the paste ends the note.
function endsNote($to: ResolvedPos): boolean {
  if ($to.parentOffset < $to.parent.content.size) return false
  for (let depth = 0; depth < $to.depth; depth++)
    if ($to.indexAfter(depth) !== $to.node(depth).childCount) return false
  return $to
    .node($to.depth - 1)
    .canReplaceWith(
      $to.indexAfter($to.depth - 1),
      $to.indexAfter($to.depth - 1),
      $to.doc.type.schema.nodes.paragraph!,
    )
}

export function finalBreakBlocks(
  schema: Schema,
  count: number,
  $to: ResolvedPos,
): ProseNode[] {
  return endsNote($to)
    ? Array.from({ length: count }, () => schema.nodes.paragraph!.create())
    : []
}
