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

const enter: Command = (state, dispatch) => {
  if (
    !atEndOfCode(state) ||
    !state.selection.$head.parent.textContent.endsWith('\n')
  )
    return false
  if (dispatch) {
    const { $head } = state.selection
    const tr = state.tr.delete($head.pos - 1, $head.pos)
    const after = tr.mapping.map($head.after())
    dispatch(
      (after < tr.doc.content.size
        ? tr.setSelection(Selection.near(tr.doc.resolve(after), 1))
        : startParagraphAfter(tr, after)
      ).scrollIntoView(),
    )
  }
  return true
}

const modEnter: Command = (state, dispatch) => {
  const { $head } = state.selection
  if (
    $head.depth !== 1 ||
    $head.parent.type.name !== 'code_block' ||
    $head.after() < state.doc.content.size
  )
    return false
  if (dispatch)
    dispatch(startParagraphAfter(state.tr, $head.after()).scrollIntoView())
  return true
}

export const codeExit = $prose(() =>
  keymap({ ArrowDown: down, Enter: enter, 'Mod-Enter': modEnter }),
)
