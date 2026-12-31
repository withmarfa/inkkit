import { editorViewCtx } from '@milkdown/kit/core'
import { expect, test } from 'vitest'
import type { InkKitEditor } from '../src/core'
import { ctxOf, facadeFixture } from './editor-access'

const editor = facadeFixture('')
let generation = 1

function type(editor: InkKitEditor, text: string): string {
  editor.loadDocument({
    documentId: 'typing',
    generation: ++generation,
    format: 'md',
    text: '',
  })
  const view = ctxOf(editor).get(editorViewCtx)
  for (const character of text) {
    const { from, to } = view.state.selection
    const plain = () => view.state.tr.insertText(character, from, to)
    if (
      !view.someProp('handleTextInput', (handle) =>
        handle(view, from, to, character, plain),
      )
    )
      view.dispatch(plain())
  }
  return view.state.doc.textContent
}

test.each(['*', '_', '**', '__', '~', '~~', '=='])(
  '%s typed beside a space stays text',
  (mark) => {
    for (const text of [
      `5 ${mark} 3 ${mark} 2 `,
      `5 ${mark}3 ${mark} 2 `,
      `5 ${mark} 3${mark} 2 `,
      `5 ${mark}\u00a03\u00a0${mark} 2 `,
    ])
      expect(type(editor(), text)).toBe(text)
  },
)

test.each([
  ['*word* ', '*word*\n'],
  ['_word_ ', '*word*\n'],
  ['**two words** ', '**two words**\n'],
  ['__two words__ ', '**two words**\n'],
  ['~~two words~~ ', '~~two words~~\n'],
  ['==two words== ', '==two words==\n'],
  ['un*believ*able ', 'un*believ*able\n'],
  ['5 * 3 *two* ', '5 \\* 3 *two*\n'],
  ['` a ` ', '`  a  `\n'],
])('%s still formats, and undo takes it back', (text, saved) => {
  type(editor(), text)
  expect(editor().snapshot().text).toBe(saved)
  while (editor().undo());
  expect(editor().snapshot().text).toBe('')
  while (editor().redo());
  expect(editor().snapshot().text).toBe(saved)
})
