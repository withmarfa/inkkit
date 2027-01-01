import type { Nodes, Root } from 'mdast'
import type { Extension } from 'mdast-util-from-markdown'
import { gfmTaskListItemFromMarkdown } from 'mdast-util-gfm-task-list-item'

/** micromark starts a setext heading where its paragraph started, before any link reference definitions the paragraph opened with, so this moves each block starting inside the previous one to its own first line, after container markers, unless a lazy line starts further left. */
export function ownStarts(tree: Root): undefined {
  const visit = (node: Nodes) => {
    if (!('children' in node)) return
    let previousEnd: number | undefined
    for (const child of node.children) {
      const start = child.position?.start
      const own =
        'children' in child ? child.children[0]?.position?.start : undefined
      if (
        start?.offset != null &&
        previousEnd != null &&
        start.offset < previousEnd &&
        own?.offset != null &&
        own.offset >= previousEnd
      ) {
        // micromark counts a tab as one column, so on one line columns and offsets move together.
        const column = Math.min(start.column, own.column)
        child.position!.start = {
          line: own.line,
          column,
          offset: own.offset - (own.column - column),
        }
      }
      visit(child)
      previousEnd = child.position?.end.offset ?? previousEnd
    }
  }
  visit(tree)
  return undefined
}

// mdast-util-gfm-task-list-item 2.0.1 takes one character off the text after a task's box, which would leave the second half of a CRLF there.
export function taskItemsFromMarkdown(): Extension {
  const { exit } = gfmTaskListItemFromMarkdown()
  return {
    exit: {
      ...exit,
      paragraph(token) {
        const node = this.stack.at(-1)
        const head = node?.type === 'paragraph' ? node.children[0] : undefined
        const start = head?.position?.start
        if (
          head?.type === 'text' &&
          head.value.startsWith('\r\n') &&
          start!.offset! > token.start.offset
        ) {
          head.value = head.value.slice(1)
          start!.offset!++
        }
        exit!.paragraph!.call(this, token)
      },
    },
  }
}
