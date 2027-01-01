import { ctxOf } from './editor-access'
import { edit } from './edit-source'
import { expect, test } from 'vitest'
import { editorViewCtx, parserCtx } from '@milkdown/kit/core'
import { undo } from '@milkdown/kit/prose/history'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { InkKitEditor, type KeyInput } from '../src/index'
import { semanticSignature } from '../src/preserve'

const documents = [
  '- A\n- B\n  - C\n  - D\n- E\n',
  '- A\n\n- B\n\n  - C\n\n  - D\n\n- E\n',
  '> - A\n> - B\n>   - C\n> - E\n',
  '1. A\n2. B\n   1. C\n   2. D\n3. E\n',
  '- [ ] A\n  - [x] B\n    - [ ] C\n- [ ] E\n',
  '- [ ] A\n- [ ] <br />\n  - [ ] C\n- [ ] E\n',
  '- A\n- - C\n- E\n',
  '1. A\n2. 1. C\n3. E\n',
  '- A\n- - C\n    - D\n  - E\n- B\n- G\n',
  '- A\n- B\n  - C\n- Ex\n',
  '- A\n- - C\n- B\n  - D\n',
]

const joins: KeyInput[] = [
  { key: 'Backspace' },
  { key: 'Delete' },
  { key: 'Enter' },
]
const indents: KeyInput[] = [{ key: 'Tab' }, { key: 'Tab', shiftKey: true }]
const keys = [...joins, ...indents]

function edges(view: EditorView): number[] {
  const found: number[] = []
  view.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return
    found.push(pos + 1, pos + 1 + node.content.size)
  })
  return [...new Set(found)]
}

async function session<T>(
  markdown: string,
  run: (
    editor: InkKitEditor,
    view: EditorView,
    reopens: () => void,
    place: (at: number) => void,
    reload: () => void,
  ) => T | Promise<T>,
) {
  const root = document.createElement('div')
  document.body.append(root)
  const errors: Error[] = []
  const editor = await InkKitEditor.mount(root, {
    changed() {},
    copy() {},
    openLink() {},
    error: (error) => errors.push(error),
  })
  let generation = 0
  const reload = () => {
    errors.length = 0
    editor.loadDocument({
      documentId: 'joins',
      generation: ++generation,
      format: 'md',
      text: markdown,
    })
  }
  reload()
  const ctx = ctxOf(editor)
  const view = ctx.get(editorViewCtx)
  try {
    return await run(
      editor,
      view,
      () => {
        expect(errors).toEqual([])
        expect(
          semanticSignature(ctx.get(parserCtx)(editor.snapshot().text)),
        ).toBe(semanticSignature(view.state.doc))
      },
      (at) =>
        view.dispatch(
          view.state.tr.setSelection(TextSelection.create(view.state.doc, at)),
        ),
      reload,
    )
  } finally {
    await editor.destroy()
    root.remove()
  }
}

const press = (editor: InkKitEditor, input: (typeof keys)[number]) =>
  editor.keyDown(input, editor.snapshot().generation)

test.each(documents)(
  'no key at the edge of a list line is refused in %j, and the result reopens the same',
  async (markdown) => {
    const refused: string[] = []
    await session(markdown, (editor, view, reopens, place, reload) => {
      for (const at of edges(view))
        for (const input of keys) {
          reload()
          place(at)
          const label = `at ${at}: ${input.shiftKey ? 'Shift-' : ''}${input.key}`
          try {
            press(editor, input)
            reopens()
          } catch (error) {
            refused.push(`${label}: ${(error as Error).message.slice(0, 60)}`)
          }
        }
    })
    expect(refused).toEqual([])
  },
)

test.each([
  [
    'Backspace in an empty item moves its sub-items under the item above',
    '- [ ] A\n- [ ] <br />\n  - [x] C\n    - [ ] D\n- [ ] E\n',
    [1, 'start', 'Backspace'],
    '- [ ] A\n  - [x] C\n    - [ ] D\n- [ ] E\n',
  ],
  [
    'Backspace in an empty item adds its sub-items after those above',
    '- A\n  - B\n- - C\n- E\n',
    [2, 'start', 'Backspace'],
    '- A\n  - B\n  - C\n- E\n',
  ],
  [
    'Backspace in an empty first item moves its sub-items up a level',
    '- - C\n  - D\n- E\n',
    [0, 'start', 'Backspace'],
    '- C\n- D\n- E\n',
  ],
  [
    'Backspace at the start of an item after sub-items joins the last line',
    '- A\n- B\n  - C\n  - D\n- E\n',
    [4, 'start', 'Backspace'],
    '- A\n- B\n  - C\n  - DE\n',
  ],
  [
    'Delete at the end of the last sub-item does the same',
    '- A\n- B\n  - C\n  - D\n- E\n',
    [3, 'end', 'Delete'],
    '- A\n- B\n  - C\n  - DE\n',
  ],
  [
    "Backspace after sub-items keeps the item's own sub-items below the join",
    '1. A\n2. B\n   1. C\n3. E\n   1. F\n',
    [3, 'start', 'Backspace'],
    '1. A\n2. B\n   1. CE\n   1. F\n',
  ],
  [
    'Delete in an empty item brings up the first sub-item',
    '- A\n- - C\n    - D\n- E\n',
    [1, 'end', 'Delete'],
    '- A\n- C\n  - D\n- E\n',
  ],
  [
    'Backspace joins an item with a second paragraph onto the line above',
    '- A\n- B\n  - D\n- E\n\n  more\n',
    [3, 'start', 'Backspace'],
    '- A\n- B\n  - DE\n\n    more\n',
  ],
  [
    'Delete after a sub-item joins the next item with a second paragraph',
    '- A\n- B\n  - D\n- E\n\n  more\n',
    [2, 'end', 'Delete'],
    '- A\n- B\n  - DE\n\n    more\n',
  ],
  [
    "Delete in an empty item keeps the first sub-item's later paragraphs in place",
    '- A\n- - C\n\n    more\n- E\n',
    [1, 'end', 'Delete'],
    '- A\n- C\n\n  more\n- E\n',
  ],
  [
    'Shift-Tab on the last item of a quoted list moves it out of the list, inside the quote',
    '> - A\n> - B\n>   - C\n> - E\n',
    [3, 'start', 'ShiftTab'],
    '> - A\n> - B\n>   - C\n>\n> E\n',
  ],
  [
    'Tab nests an item with sub-items under an empty item that has sub-items',
    '- A\n- - C\n- B\n  - D\n',
    [3, 'start', 'Tab'],
    '- A\n- - C\n  - B\n    - D\n',
  ],
] as const)('%s', async (_name, markdown, [index, edge, key], saved) => {
  await session(markdown, (editor, view, reopens, place) => {
    const blocks: ProseNode[] = []
    const starts: number[] = []
    view.state.doc.descendants((node, pos) => {
      if (!node.isTextblock) return
      blocks.push(node)
      starts.push(pos + 1)
    })
    place(starts[index]! + (edge === 'end' ? blocks[index]!.content.size : 0))
    press(editor, key === 'ShiftTab' ? { key: 'Tab', shiftKey: true } : { key })
    expect(editor.snapshot().text).toBe(saved)
    reopens()
    undo(view.state, view.dispatch)
    expect(editor.snapshot().text).toBe(markdown)
  })
})

test('Delete before the first character of the last item is left to the browser, not refused', async () => {
  await session('- A\n- B\n  - C\n- Ex\n', (editor, view, reopens, place) => {
    let at = 0
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === 'Ex') at = pos
    })
    place(at)
    expect(press(editor, { key: 'Delete' })).toBe(false)
    reopens()
  })
})

test('Backspace in an empty first item puts the caret at the end of the line above', async () => {
  await session('Intro\n\n- - C\n- E\n', (editor, view, reopens, place) => {
    place(edges(view)[2]!)
    expect(press(editor, { key: 'Backspace' })).toBe(true)
    expect(editor.snapshot().text).toBe('Intro\n\n- C\n- E\n')
    expect(view.state.selection.from).toBe(1 + 'Intro'.length)
    reopens()
  })
})

test.each([
  '1. a\n2. b\n\npara\n\n1. c\n2. d\n',
  '1. a\r\n2. b\r\n\r\npara\r\n\r\n5) c\r\n',
])(
  'undoing the deletion between two numbered lists keeps the number the second starts from: %j',
  async (source) => {
    const joined = await edit(source, ({ editor, key }) => {
      editor.find('para')
      key('Backspace')
      key('Backspace')
    })
    expect(joined).toMatch(/2\. b\r?\n\d\. c/)
  },
)
