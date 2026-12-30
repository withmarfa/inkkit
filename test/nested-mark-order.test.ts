import { ctxOf } from './editor-access'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { InkKitEditor } from '../src/index'
import { semanticSignature } from '../src/preserve'

let root: HTMLElement
let editor: InkKitEditor
let reader: InkKitEditor
let readerRoot: HTMLElement
let view: EditorView

const viewOf = (target: InkKitEditor) => ctxOf(target).get(editorViewCtx)

beforeEach(async () => {
  const host = { changed() {}, copy() {}, openLink() {} }
  root = document.createElement('div')
  readerRoot = document.createElement('div')
  document.body.append(root, readerRoot)
  editor = await InkKitEditor.mount(root, host)
  reader = await InkKitEditor.mount(readerRoot, host)
  view = viewOf(editor)
})

afterEach(async () => {
  await editor.destroy()
  await reader.destroy()
  root.remove()
  readerRoot.remove()
})

let generation = 0
function load(text: string): number {
  editor.loadDocument({
    documentId: 'note',
    generation: ++generation,
    format: 'md',
    text,
  })
  expect(editor.snapshot().text).toBe(text)
  return generation
}

function caretAfter(text: string) {
  let found = -1
  view.state.doc.descendants((node, pos) => {
    if (found >= 0 || !node.isText) return found < 0
    const index = node.text!.indexOf(text)
    if (index >= 0) found = pos + index + text.length
    return false
  })
  if (found < 0) throw new Error(`No ${text}`)
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, found)),
  )
}

function saved(): string {
  const text = editor.snapshot().text
  reader.loadDocument({
    documentId: 'reader',
    generation: ++generation,
    format: 'md',
    text,
  })
  expect(semanticSignature(viewOf(reader).state.doc)).toEqual(
    semanticSignature(view.state.doc),
  )
  return text
}

const cases: [string, string, string, string][] = [
  [
    'a link in the shorter layer',
    'See **_https://example.com and_ more** end',
    'more',
    'See **_https://example.com and_ morex** end',
  ],
  [
    'the layers the other way round',
    'See _**https://example.com and** more_ end',
    'more',
    'See _**https://example.com and** morex_ end',
  ],
  [
    'no link in the shorter layer',
    'See **_one two_ more** end',
    'more',
    'See **_one two_ morex** end',
  ],
  [
    'no link and the layers the other way round',
    'See _**one two** more_ end',
    'more',
    'See _**one two** morex_ end',
  ],
  [
    'the shorter layer at the end of the longer one',
    'See **more _one two_** end',
    'two',
    'See **more _one twox_** end',
  ],
  [
    'three layers of different lengths',
    'See ~~**_one two_ more** last~~ end',
    'last',
    'See ~~**_one two_ more** lastx~~ end',
  ],
  [
    'inline code in the shorter layer',
    'See **_one `two`_ more** end',
    'more',
    'See **_one `two`_ morex** end',
  ],
  [
    'the shorter layer in the middle of the longer one',
    'See **one _two three_ four** end',
    'four',
    'See **one _two three_ fourx** end',
  ],
]

for (const [name, source, anchor, expected] of cases)
  for (const eol of ['\n', '\r\n'])
    test(`typing in ${name} keeps the longer layer outside (${eol === '\n' ? 'LF' : 'CRLF'})`, () => {
      const text = source + eol
      const at = load(text)
      caretAfter(anchor)
      expect(editor.insertText('x', at)).toBe(true)
      expect(saved()).toBe(expected + eol)
      expect(editor.undo(at)).toBe(true)
      expect(editor.snapshot().text).toBe(text)
    })

for (const source of [
  'See **_https://example.com and_ more** end\n',
  'See _**https://example.com and** more_ end\n',
  'See **_one two_ more** end\n',
  'See **more _one two_** end\n',
])
  test(`unedited ${source.trim()} saves byte for byte`, () => {
    load(source)
    expect(editor.snapshot().text).toBe(source)
  })

test('formatting part of a bold word writes no character references', () => {
  load('See **kept** end\n')
  const { snapshotId, text } = editor.textSnapshot()
  const from = text.indexOf('pt')
  editor.selectTextRange({ snapshotId, from, to: from + 2 })
  editor.format('italic')
  expect(saved()).toBe('See **ke*pt*** end\n')
})
