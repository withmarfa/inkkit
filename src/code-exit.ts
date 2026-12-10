import { keymap } from '@milkdown/kit/prose/keymap'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import {
  Selection,
  TextSelection,
  type Command,
  type Transaction,
} from '@milkdown/kit/prose/state'
import { $prose } from '@milkdown/kit/utils'

// Empty paragraphs made by leaving a code block: one that ends the note is not saved while it stays empty.
export const exitParagraphs = new WeakSet<ProseNode>()

const atEndOfCode: Command = (state) => {
  const { $head, empty } = state.selection
  return (
    empty &&
    $head.depth === 1 &&
    $head.parent.type.name === 'code_block' &&
    $head.parentOffset === $head.parent.content.size
  )
}

function startParagraphAfter(tr: Transaction, after: number): Transaction {
  const paragraph = tr.doc.type.schema.nodes.paragraph!.create()
  exitParagraphs.add(paragraph)
  tr.insert(after, paragraph)
  return tr.setSelection(TextSelection.create(tr.doc, after + 1))
}

// Down moves into the block after a code block, or starts a paragraph when the code block ends the note.
const down: Command = (state, dispatch, view) => {
  if (!atEndOfCode(state) || (view && !view.endOfTextblock('down')))
    return false
  const after = state.selection.$head.after()
  if (dispatch)
    dispatch(
      (after < state.doc.content.size
        ? state.tr.setSelection(Selection.near(state.doc.resolve(after), 1))
        : startParagraphAfter(state.tr, after)
      ).scrollIntoView(),
    )
  return true
}

// Enter on an empty last line leaves the code block and drops that line.
const enter: Command = (state, dispatch) => {
  if (
    !atEndOfCode(state) ||
    !state.selection.$head.parent.textContent.endsWith('\n')
  )
    return false
  if (dispatch) {
    const { $head } = state.selection
    const tr = state.tr.delete($head.pos - 1, $head.pos)
    dispatch(
      startParagraphAfter(tr, tr.mapping.map($head.after())).scrollIntoView(),
    )
  }
  return true
}

export const codeExit = $prose(() => keymap({ ArrowDown: down, Enter: enter }))
