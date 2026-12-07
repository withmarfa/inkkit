import { ctxOf, withFacade } from './editor-access'
import { expect, test } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'

const blocks = 200
const text = Array.from({ length: blocks }, (_, index) =>
  index === 0
    ? 'Start *with emphasis* here.'
    : index === blocks - 1
      ? 'End with **bold** here.'
      : `Paragraph ${index} of the note.`,
).join('\n\n')

function watch(doc: ProseNode): { visits: () => number; reset: () => void } {
  let visited = 0
  const nodesBetween = doc.nodesBetween.bind(doc)
  doc.nodesBetween = (from, to, callback, start) =>
    nodesBetween(
      from,
      to,
      (node, pos, parent, index) => {
        visited += 1
        return callback(node, pos, parent, index)
      },
      start,
    )
  const descendants = doc.descendants.bind(doc)
  doc.descendants = (callback) =>
    descendants((node, pos, parent, index) => {
      visited += 1
      return callback(node, pos, parent, index)
    })
  return {
    visits: () => visited,
    reset: () => {
      visited = 0
    },
  }
}

test('a one-character selection change does not read the whole note', () =>
  withFacade(text, (editor) => {
    const view = ctxOf(editor).get(editorViewCtx)
    const doc = view.state.doc
    const end = doc.content.size
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(doc, 1, end - 1)),
    )
    const wide = editor.commandState()
    expect(wide.caret.marks).toContain('italic')
    expect(wide.caret.marks).toContain('bold')
    const seen = watch(doc)
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(doc, 1, end - 2)),
    )
    seen.reset()
    const shrunk = editor.commandState()
    expect(shrunk.caret.marks).toEqual(wide.caret.marks)
    expect(seen.visits()).toBeLessThan(80)
    const first = TextSelection.create(doc, 1, doc.child(0).nodeSize - 1)
    view.dispatch(view.state.tr.setSelection(first))
    const opening = editor.commandState()
    expect(opening.caret.marks).toContain('italic')
    expect(opening.caret.marks).not.toContain('bold')
  }))
