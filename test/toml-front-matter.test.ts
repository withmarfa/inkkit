import { expect, test } from 'vitest'
import { editorViewCtx, parserCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { InkKitEditor, type KeyInput } from '../src/core'
import { semanticSignature } from '../src/preserve'
import { ctxOf } from './editor-access'

const front = '+++\ntitle = "x"\n+++\n'
const unicode = '+++\ntitle = "Café 日本"\n+++\n'

const sources: [string, string][] = [
  ['text on the next line', `${front}Text\n`],
  ['a byte order mark', `﻿${front}Text\n`],
  ['CRLF line endings', `${front}Text\n`.replaceAll('\n', '\r\n')],
  ['a byte order mark and CRLF', `﻿${front}Text\n`.replaceAll('\n', '\r\n')],
  ['Unicode', `${unicode}Café 日本\n`],
  ['several lines of text', `${front}One\nTwo *three*\nFour\n`],
  ['text and a later paragraph', `${front}Text\n\nNext\n`],
  ['a heading on the next line', `${front}# Head\n\nText\n`],
  ['a list on the next line', `${front}- a\n- b\n`],
  ['a blank line after the front matter', `${front}\nText\n`],
  [
    'emphasis and a character reference in the front matter',
    '+++\ntitle = *a* &amp; b\n+++\nText\n',
  ],
  ['no trailing newline', `${front}Text`],
]

const presses: { name: string; at: 'end' | 'start'; input: KeyInput }[] = [
  {
    name: 'Enter at the end of the front matter',
    at: 'end',
    input: { key: 'Enter' },
  },
  {
    name: 'Delete at the end of the front matter',
    at: 'end',
    input: { key: 'Delete' },
  },
  {
    name: 'Enter at the start of the text',
    at: 'start',
    input: { key: 'Enter' },
  },
  {
    name: 'Backspace at the start of the text',
    at: 'start',
    input: { key: 'Backspace' },
  },
]

function edge(view: EditorView, at: 'end' | 'start'): number {
  const first = view.state.doc.child(0)
  if (at === 'end') return first.nodeSize - 1
  let start = 0
  view.state.doc.descendants((node, pos) => {
    if (!start && pos >= first.nodeSize && node.isTextblock) start = pos + 1
  })
  return start
}

async function withEditor<T>(
  run: (editor: InkKitEditor, errors: Error[]) => T | Promise<T>,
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
    return await run(editor, errors)
  } finally {
    await editor.destroy()
    root.remove()
  }
}

let generation = 0
const load = (editor: InkKitEditor, text: string) =>
  editor.loadDocument({
    documentId: 'toml',
    generation: ++generation,
    format: 'md',
    text,
  })

test.each(sources)(
  'opening and saving returns the same bytes with %s',
  async (_name, source) => {
    await withEditor((editor) => {
      load(editor, source)
      expect(editor.snapshot().text).toBe(source)
    })
  },
)

for (const [name, source] of sources)
  for (const press of presses)
    test(`${press.name} is never refused with ${name}`, async () => {
      await withEditor((editor, errors) => {
        load(editor, source)
        const view = ctxOf(editor).get(editorViewCtx)
        view.dispatch(
          view.state.tr.setSelection(
            TextSelection.create(view.state.doc, edge(view, press.at)),
          ),
        )
        const before = editor.snapshot()
        editor.keyDown(press.input, before.generation)
        expect(errors).toEqual([])
        const saved = editor.snapshot().text
        const parse = ctxOf(editor).get(parserCtx)
        expect(semanticSignature(parse(saved))).toBe(
          semanticSignature(view.state.doc),
        )
        const lead = source.startsWith('﻿') ? '﻿' : ''
        const header = source.includes('Café')
          ? unicode
          : source.includes('*a*')
            ? '+++\ntitle = *a* &amp; b\n+++\n'
            : front
        const eol = source.includes('\r\n') ? '\r\n' : '\n'
        expect(saved.startsWith(lead + header.replaceAll('\n', eol))).toBe(true)
        load(editor, saved)
        expect(editor.snapshot().text).toBe(saved)

        if (saved === source) return
        load(editor, source)
        const again = ctxOf(editor).get(editorViewCtx)
        again.dispatch(
          again.state.tr.setSelection(
            TextSelection.create(again.state.doc, edge(again, press.at)),
          ),
        )
        editor.keyDown(press.input, editor.snapshot().generation)
        const edited = editor.snapshot().text
        expect(editor.undo()).toBe(true)
        expect(editor.snapshot().text).toBe(source)
        expect(editor.redo()).toBe(true)
        expect(editor.snapshot().text).toBe(edited)
      })
    })

test('typing in the text after TOML front matter changes only that text', async () => {
  await withEditor((editor, errors) => {
    const source = `\uFEFF${front}Text\n`.replaceAll('\n', '\r\n')
    load(editor, source)
    const view = ctxOf(editor).get(editorViewCtx)
    view.dispatch(view.state.tr.insertText('!', edge(view, 'start') + 4))
    expect(errors).toEqual([])
    expect(editor.snapshot().text).toBe(source.replace('Text', 'Text!'))
  })
})
