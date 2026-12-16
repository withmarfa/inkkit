import { expect, test } from 'vitest'
import { editorViewCtx, parserCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { InkKitEditor, type KeyInput } from '../src/core'
import { sourceFrontmatter } from '../src/literals'
import { semanticSignature } from '../src/preserve'
import { ctxOf } from './editor-access'

const front = '+++\ntitle = "x"\n+++\n'
const unicode = '+++\ntitle = "Café 日本"\n+++\n'
const yaml = '---\ntitle: x\n---\n'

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
  [
    'a line break from a character reference in the header',
    '+++\ntitle = a&#10;b\n+++\nText\n',
  ],
  [
    'a carriage return from a character reference in the header',
    '+++\r\ntitle = a&#13;b\r\n+++\r\nText\r\n',
  ],
  ['a named line break in the header', '+++\ntitle = a&NewLine;b\n+++\nText\n'],
  [
    'a character reference in the header and several lines of text',
    '+++\ntitle = a&#10;b\n+++\nText *more*\nNext\n',
  ],
  ['a bare URL', `${front}http://a.com text\n`],
  ['inline HTML', `${front}<span>x</span> text\n`],
  ['a comment', `${front}%%c%% Text\n`],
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
        const header = sourceFrontmatter(source.replace('\uFEFF', ''))!
        expect(saved.startsWith(lead + header)).toBe(true)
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

test.each([
  ['a tab', `${front}\tText\n`],
  ['four spaces', `${front}    code\n`],
  ['an ordered list that cannot interrupt a paragraph', `${front}2. a\n`],
  ['an empty ordered item', `${front}1.\n`],
  ['a reference definition', `${front}[ref]: /url\n`],
  ['CRLF and a tab', `${front}\tText\n`.replaceAll('\n', '\r\n')],
])(
  'typing in text that opens with %s keeps its first line',
  async (_name, source) => {
    await withEditor((editor, errors) => {
      load(editor, source)
      expect(editor.snapshot().text).toBe(source)
      const view = ctxOf(editor).get(editorViewCtx)
      view.dispatch(
        view.state.tr.insertText('!', view.state.doc.content.size - 1),
      )
      expect(errors).toEqual([])
      const eol = source.includes('\r\n') ? '\r\n' : '\n'
      expect(editor.snapshot().text).toBe(
        source.slice(0, -eol.length) + '!' + eol,
      )
    })
  },
)

test.each([
  ['an image', '![a](b.png) text\n'],
  ['a wiki link', '[[a]] text\n'],
  ['plain text', 'Text\n'],
  ['a heading', '# Head\n'],
  ['a code block', '```\nx\n```\n'],
  ['a bare URL', 'http://a.com text\n'],
])(
  'Delete and Backspace beside front matter and %s never break the closing delimiter',
  async (_name, body) => {
    for (const head of [front, yaml, front.replaceAll('\n', '\r\n')])
      for (const press of presses.filter((entry) =>
        /Delete|Backspace/.test(entry.name),
      )) {
        const source =
          head + (head.includes('\r') ? body.replaceAll('\n', '\r\n') : body)
        await withEditor((editor, errors) => {
          load(editor, source)
          const view = ctxOf(editor).get(editorViewCtx)
          view.dispatch(
            view.state.tr.setSelection(
              TextSelection.create(view.state.doc, edge(view, press.at)),
            ),
          )
          const before = ctxOf(editor).get(editorViewCtx).state.doc.toString()
          try {
            editor.keyDown(press.input, editor.snapshot().generation)
          } catch {
            // A refusal changes nothing.
          }
          const saved = editor.snapshot().text
          if (errors.length) expect(saved).toBe(source)
          expect(sourceFrontmatter(saved)).toBe(head)
          expect(before).toBeTruthy()
          load(editor, saved)
          expect(editor.snapshot().text).toBe(saved)
        })
      }
  },
)

test('typing after a header and text that both hold character references changes only that text', async () => {
  await withEditor((editor, errors) => {
    const source = '+++\ntitle = a&#10;b\n+++\nText &amp; more\n'
    load(editor, source)
    expect(editor.snapshot().text).toBe(source)
    const view = ctxOf(editor).get(editorViewCtx)
    view.dispatch(
      view.state.tr.insertText('!', view.state.doc.content.size - 1),
    )
    expect(errors).toEqual([])
    expect(editor.snapshot().text).toBe(source.replace('more', 'more!'))
  })
})

const bodies: [string, string][] = [
  ['indented lines', 'a\n  more\n'],
  ['carriage returns only', 'a\rb\rc\r'],
  ['mixed line endings', 'a\r\nb\nc\n'],
  ['a character reference', 'x &copy; y\nz\n'],
  ['an escaped less-than reference', '&lt;b\nc\n'],
  ['a null character reference', '&#0;x\nb\n'],
  ['a named line break reference', 'a&Newline;\nb\n'],
]

test.each(bodies)(
  'typing at the end of text with %s after TOML front matter keeps every other byte',
  async (_name, body) => {
    const typed = async (source: string) =>
      withEditor((editor, errors) => {
        load(editor, source)
        expect(editor.snapshot().text).toBe(source)
        const view = ctxOf(editor).get(editorViewCtx)
        view.dispatch(
          view.state.tr.insertText('!', view.state.doc.content.size - 1),
        )
        expect(errors).toEqual([])
        return editor.snapshot().text
      })
    const eol = /[\r\n]+$/.exec(body)![0]
    const expected = (head: string) =>
      head + body.slice(0, -eol.length) + '!' + eol
    // The blank line makes the same text an ordinary block, which is the control.
    expect(await typed(`${front}\n${body}`)).toBe(expected(`${front}\n`))
    expect(await typed(`${front}${body}`)).toBe(expected(front))
  },
)

const presseOnce = (source: string, at: 'end' | 'start', key: string) =>
  withEditor((editor) => {
    load(editor, source)
    const view = ctxOf(editor).get(editorViewCtx)
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, edge(view, at)),
      ),
    )
    editor.keyDown({ key }, editor.snapshot().generation)
    return editor.snapshot().text
  })

test.each([front, yaml])(
  'Backspace at the start of a heading after %j turns it into a paragraph',
  async (head) => {
    expect(await presseOnce(`${head}# Head\n`, 'start', 'Backspace')).toBe(
      `${head}Head\n`,
    )
  },
)

test.each([
  ['a quote', '> q\n', 'q\n'],
  ['a bullet item', '- a\n', 'a\n'],
  ['an ordered item', '1. a\n', 'a\n'],
])(
  'Delete at the end of front matter before %s unwraps it and keeps the delimiter',
  async (_name, body, unwrapped) => {
    for (const head of [front, yaml])
      expect(await presseOnce(`${head}${body}`, 'end', 'Delete')).toBe(
        `${head}${unwrapped}`,
      )
  },
)

test('typing in text whose first line is indented one to three spaces is refused and changes nothing', async () => {
  await withEditor((editor, errors) => {
    const source = `${front}   Text\n  more\n`
    load(editor, source)
    const view = ctxOf(editor).get(editorViewCtx)
    view.dispatch(
      view.state.tr.insertText('!', view.state.doc.content.size - 1),
    )
    expect(errors).toHaveLength(1)
    expect(editor.snapshot().text).toBe(source)
  })
})
