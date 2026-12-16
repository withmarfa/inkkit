import { ctxOf } from './editor-access'
import { beforeAll, expect, test } from 'vitest'
import { editorViewCtx, parserCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { InkKitEditor, type KeyInput } from '../src/index'
import { loadPropertyReader } from '../src/front-matter'
import { semanticSignature } from '../src/preserve'

beforeAll(async () => {
  await loadPropertyReader()
})

const crlf = (text: string) => text.replaceAll('\n', '\r\n')

async function withEditor<T>(
  markdown: string,
  run: (editor: InkKitEditor, view: EditorView) => T,
): Promise<T> {
  const root = document.createElement('div')
  document.body.append(root)
  const errors: Error[] = []
  const editor = await InkKitEditor.mount(root, {
    changed() {},
    copy() {},
    openLink() {},
    error: (error) => errors.push(error),
  })
  try {
    editor.loadDocument({
      documentId: 'heading',
      generation: 1,
      format: 'md',
      text: markdown,
    })
    const result = run(editor, ctxOf(editor).get(editorViewCtx))
    expect(errors).toEqual([])
    return result
  } finally {
    await editor.destroy()
    root.remove()
  }
}

function caretIn(view: EditorView, text: string, side: 'start' | 'end') {
  let at = -1
  view.state.doc.descendants((node, pos) => {
    if (node.isTextblock && node.textContent === text)
      at = pos + 1 + (side === 'end' ? node.content.size : 0)
  })
  expect(at).toBeGreaterThan(-1)
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, at)),
  )
}

const cases: [string, string, string, string][] = [
  [
    'an item holding a paragraph then a heading',
    '- A\n  # H\n',
    'H',
    '- A\n\n  <br />\n\n  # H\n',
  ],
  [
    'an item opening with a heading',
    '- # H\n',
    'H',
    '- <br />\n\n  <br />\n\n  # H\n',
  ],
  [
    'the second of several items',
    '- A\n- B\n  # H\n- C\n',
    'H',
    '- A\n- B\n\n  <br />\n\n  # H\n- C\n',
  ],
  [
    'an ordered list with a dot',
    '1. A\n   # H\n',
    'H',
    '1. A\n\n   <br />\n\n   # H\n',
  ],
  [
    'an ordered list with a bracket',
    '1) A\n   # H\n',
    'H',
    '1) A\n\n   <br />\n\n   # H\n',
  ],
  ['a star marker', '* A\n  # H\n', 'H', '* A\n\n  <br />\n\n  # H\n'],
  ['a plus marker', '+ A\n  # H\n', 'H', '+ A\n\n  <br />\n\n  # H\n'],
  [
    'a nested tight list',
    '- A\n  - B\n    # H\n',
    'H',
    '- A\n  - B\n\n    <br />\n\n    # H\n',
  ],
  [
    'a tight list in a quote',
    '> - A\n>   # H\n',
    'H',
    '> - A\n>\n>   <br />\n>\n>   # H\n',
  ],
  [
    'a tight list in a callout',
    '> [!NOTE]\n> - A\n>   # H\n',
    'H',
    '> [!NOTE]\n> - A\n>\n>   <br />\n>\n>   # H\n',
  ],
  [
    'combining marks',
    '- A\n  # Café\n',
    'Café',
    '- A\n\n  <br />\n\n  # Café\n',
  ],
  [
    'CJK text',
    '- A\n  # 日本語\n',
    '日本語',
    '- A\n\n  <br />\n\n  # 日本語\n',
  ],
  ['emoji', '- A\n  # 😀 H\n', '😀 H', '- A\n\n  <br />\n\n  # 😀 H\n'],
]

const variants = cases.flatMap(([name, markdown, heading, saved]) => [
  [name, markdown, heading, saved],
  [`${name}, CRLF`, crlf(markdown), heading, crlf(saved)],
])

test.each(variants)(
  'Enter at the start of a heading in %s saves text that reopens the same',
  async (_name, markdown, heading, saved) => {
    await withEditor(markdown, (editor, view) => {
      caretIn(view, heading!, 'start')
      expect(editor.keyDown({ key: 'Enter' }, 1)).toBe(true)
      expect(editor.snapshot().text).toBe(saved)
      const edited = view.state.doc
      editor.loadDocument({
        documentId: 'reopened',
        generation: 2,
        format: 'md',
        text: saved!,
      })
      expect(editor.snapshot().text).toBe(saved)
      expect(semanticSignature(ctxOf(editor).get(parserCtx)(saved!))).toBe(
        semanticSignature(edited),
      )
    })
  },
)

test.each(variants)(
  'undo then redo of Enter at the start of a heading in %s returns the exact bytes',
  async (_name, markdown, heading, saved) => {
    await withEditor(markdown, (editor, view) => {
      caretIn(view, heading!, 'start')
      editor.keyDown({ key: 'Enter' }, 1)
      expect(editor.undo()).toBe(true)
      expect(editor.snapshot().text).toBe(markdown)
      expect(editor.redo()).toBe(true)
      expect(editor.snapshot().text).toBe(saved)
    })
  },
)

// Each key leaves the text it leaves on main, where no empty paragraph is involved.
test.each([
  ['Backspace', 'start', { key: 'Backspace' }, '- A\n\n  H\n'],
  ['Delete', 'end', { key: 'Delete' }, '- A\n  # H\n'],
  ['Tab', 'start', { key: 'Tab' }, '- A\n  # H\n'],
  ['Shift-Tab', 'start', { key: 'Tab', shiftKey: true }, 'A\n\n# H\n'],
  ['ArrowDown', 'end', { key: 'ArrowDown' }, '- A\n  # H\n'],
] as [string, 'start' | 'end', KeyInput, string][])(
  '%s at the edge of a heading in a tight item behaves as before',
  async (_name, side, input, saved) => {
    await withEditor('- A\n  # H\n', (editor, view) => {
      caretIn(view, 'H', side)
      editor.keyDown(input, 1)
      expect(editor.snapshot().text).toBe(saved)
    })
  },
)

test('Enter at the start of a heading in a loose list is unchanged', async () => {
  await withEditor('- A\n\n  # H\n', (editor, view) => {
    caretIn(view, 'H', 'start')
    editor.keyDown({ key: 'Enter' }, 1)
    expect(editor.snapshot().text).toBe('- A\n\n  <br />\n\n  # H\n')
  })
})

test('Enter at the end of a heading that ends a tight line in a spread item splits the item and reopens the same', async () => {
  await withEditor('- A\n  ## Head\n\n  Text\n- B\n', (editor, view) => {
    caretIn(view, 'Head', 'end')
    expect(editor.keyDown({ key: 'Enter' }, 1)).toBe(true)
    expect(editor.snapshot().text).toBe(
      '- A\n  ## Head\n- <br />\n\n  Text\n- B\n',
    )
    expect(editor.undo()).toBe(true)
    expect(editor.snapshot().text).toBe('- A\n  ## Head\n\n  Text\n- B\n')
  })
})
