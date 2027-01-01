import { ctxOf } from './editor-access'
import { expect, test, vi } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { TextSelection } from '@milkdown/kit/prose/state'
import { AddMarkStep } from '@milkdown/kit/prose/transform'
import { InkKitEditor, type FormatCommand } from '../src/index'

async function run(
  callback: (
    editor: InkKitEditor,
    ctx: Ctx,
    root: HTMLElement,
    errors: Error[],
  ) => void,
) {
  const root = document.createElement('div')
  document.body.append(root)
  const errors: Error[] = []
  const editor = await InkKitEditor.mount(
    root,
    {
      changed() {},
      copy() {},
      openLink() {},
      error: (error) => errors.push(error),
    },
    {},
  )
  const ctx = ctxOf(editor)
  try {
    callback(editor, ctx, root, errors)
  } finally {
    await editor.destroy()
    root.remove()
  }
}

const input = { documentId: 'marks', generation: 1, format: 'md' as const }

// A reference link's record of its authored text is refreshed on reopening.
const content = (doc: ProseNode) =>
  JSON.stringify(doc.toJSON(), (key, value) =>
    key === 'id' || key === 'referenceContent' ? undefined : value,
  )

function typeAfter(ctx: Ctx, word: string, text: string) {
  const view = ctx.get(editorViewCtx)
  let at = -1
  view.state.doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text!.includes(word))
      at = pos + node.text!.indexOf(word) + word.length
  })
  expect(at).toBeGreaterThan(0)
  view.dispatch(view.state.tr.insertText(text, at))
}

function marksBeside(doc: ProseNode): string[][] {
  const found: string[][] = []
  doc.descendants((node) => {
    if (node.isText && /Inline|here/.test(node.text!))
      found.push(node.marks.map((mark) => mark.type.name))
    return node.type.name !== 'comment_inline'
  })
  return found
}

const marks: Array<[string, string, string, string, string]> = [
  ['emphasis', '*', '*', 'emphasis', 'em'],
  ['emphasis with underscores', '_', '_', 'emphasis', 'em'],
  ['strong', '**', '**', 'strong', 'strong'],
  ['strong with underscores', '__', '__', 'strong', 'strong'],
  ['strikethrough', '~~', '~~', 'strike_through', 'del'],
  ['highlight', '==', '==', 'highlight', 'mark'],
  ['a link', '[', '](/u)', 'link', 'a'],
  ['a reference link', '[', '][r]', 'link', 'a'],
]
const comments = ['<!-- secret -->', '%%secret%%']

for (const [name, open, close, mark, element] of marks)
  for (const comment of comments) {
    const definitions = close === '][r]' ? '\n[r]: /u\n' : ''
    const source = `${open}Inline ${comment} here.${close}\n${definitions}`
    const label = `${comment.startsWith('<') ? 'an HTML' : 'an Obsidian'} comment inside ${name}`

    test(`${label} keeps the mark on both sides`, () =>
      run((editor, ctx, root) => {
        editor.loadDocument({ ...input, text: source })
        expect(marksBeside(ctx.get(editorViewCtx).state.doc)).toEqual([
          [mark],
          [mark],
        ])
        const after = [...root.querySelectorAll(element)].filter((node) =>
          node.textContent?.includes('here.'),
        )
        expect(after).toHaveLength(1)
        expect(editor.snapshot().text).toBe(source)
      }))

    for (const [where, word] of [
      ['before', 'Inl'],
      ['after', 'he'],
    ] as const)
      test(`${label} keeps its source when typing ${where} it`, () =>
        run((editor, ctx, _root, errors) => {
          editor.loadDocument({ ...input, text: source })
          typeAfter(ctx, word, 'X')
          expect(errors).toEqual([])
          const edited = content(ctx.get(editorViewCtx).state.doc)
          const text = editor.snapshot().text
          expect(text).toBe(source.replace(word, `${word}X`))
          editor.loadDocument({ ...input, generation: 2, text })
          expect(content(ctx.get(editorViewCtx).state.doc)).toBe(edited)
        }))
  }

test('a comment between formatted words in a longer paragraph keeps the source around it', () =>
  run((editor, ctx, _root, errors) => {
    const source = 'Start **bold <!-- a --> more** then *one %%b%% two* end.\n'
    editor.loadDocument({ ...input, text: source })
    typeAfter(ctx, 'Start', '!')
    typeAfter(ctx, 'end', '!')
    expect(errors).toEqual([])
    expect(editor.snapshot().text).toBe(
      'Start! **bold <!-- a --> more** then *one %%b%% two* end!.\n',
    )
  }))

test('a comment at the edge of formatting stays outside it', () =>
  run((editor, ctx, _root, errors) => {
    const source = '**bold** <!-- a --> plain and <!-- b -->*em*\n'
    editor.loadDocument({ ...input, text: source })
    typeAfter(ctx, 'plain', '!')
    expect(errors).toEqual([])
    expect(editor.snapshot().text).toBe(
      '**bold** <!-- a --> plain! and <!-- b -->*em*\n',
    )
  }))

for (const [key, saved] of [
  ['Backspace', '**a<!-- c --> b**\n'],
  ['Delete', '**a <!-- c -->b**\n'],
] as const)
  test(`${key} beside a hidden comment inside formatting keeps the comment and the formatting`, () =>
    run((editor, ctx, _root, errors) => {
      const source = '**a <!-- c --> b**\n'
      editor.loadDocument({ ...input, text: source })
      const { snapshotId, text } = editor.textSnapshot()
      expect(text).toBe('a  b')
      editor.selectTextRange({ snapshotId, from: 2, to: 2 })
      expect(editor.keyDown({ key, code: key }, 1)).toBe(true)
      expect(errors).toEqual([])
      expect(editor.snapshot().text).toBe(saved)
      const marks: string[][] = []
      ctx.get(editorViewCtx).state.doc.descendants((node) => {
        if (node.isText) marks.push(node.marks.map((mark) => mark.type.name))
        return node.type.name !== 'comment_inline'
      })
      expect(marks).toEqual([['strong'], ['strong']])
    }))

function format(editor: InkKitEditor, command: FormatCommand, text: string) {
  const { snapshotId, text: shown } = editor.textSnapshot()
  const from = shown.indexOf(text)
  expect(from).toBeGreaterThanOrEqual(0)
  editor.selectTextRange({ snapshotId, from, to: from + text.length })
  expect(editor.format(command)).toBe(true)
}

const formats: Array<[FormatCommand, string, string]> = [
  ['link', '[', '](/u)'],
  ['bold', '**', '**'],
  ['italic', '*', '*'],
  ['strikethrough', '~~', '~~'],
  ['highlight', '==', '=='],
  ['underline', '<u>', '</u>'],
]

const reversed: Array<[string, FormatCommand, string, string, string]> = [
  ...comments.flatMap((comment) => [
    ...formats.map(([command, open, close]): (typeof reversed)[number] => [
      `removing ${command} around ${comment}`,
      command,
      'a  b',
      `Title\r\n\r\nSay ${open}a ${comment} b${close} now.\r\n`,
      `Title\r\n\r\nSay a ${comment} b now.\r\n`,
    ]),
    [
      `adding bold across ${comment}`,
      'bold',
      'a  b',
      `Say a ${comment} b now.\r\n`,
      `Say **a** ${comment} **b** now.\r\n`,
    ] satisfies (typeof reversed)[number],
  ]),
  [
    'adding bold across a comment inside italic',
    'bold',
    'a  b',
    '*a <!-- c --> b*\n',
    '***a** <!-- c --> **b***\n',
  ],
  [
    'removing bold around two comments',
    'bold',
    'a  b  d',
    '**a <!-- c --> b %%e%% d**\n',
    'a <!-- c --> b %%e%% d\n',
  ],
  [
    'removing bold inside italic',
    'bold',
    'a  b',
    '***a <!-- c --> b***\n',
    '*a <!-- c --> b*\n',
  ],
  [
    'removing italic around bold',
    'italic',
    'a  b',
    '***a <!-- c --> b***\n',
    '**a <!-- c --> b**\n',
  ],
  [
    'removing bold from part of the formatted text',
    'bold',
    'a  b',
    '**a <!-- c --> b d**\n',
    'a <!-- c --> b **d**\n',
  ],
]

test.each(reversed)(
  'undo and redo after %s are exact',
  (_label, command, text, source, formatted) =>
    run((editor, _ctx, _root, errors) => {
      editor.loadDocument({ ...input, text: source })
      format(editor, command, text)
      expect(editor.snapshot()).toMatchObject({ text: formatted, dirty: true })
      for (let round = 0; round < 2; round++) {
        expect(editor.undo()).toBe(true)
        expect(editor.snapshot()).toMatchObject({ text: source, dirty: false })
        expect(editor.redo()).toBe(true)
        expect(editor.snapshot().text).toBe(formatted)
      }
      expect(errors).toEqual([])
    }),
)

test('undoing and redoing a removal around a comment takes the same work each time', () =>
  run((editor) => {
    editor.loadDocument({ ...input, text: '**a <!-- c --> b**\n' })
    format(editor, 'bold', 'a  b')
    const added = vi.spyOn(AddMarkStep.prototype, 'apply')
    const calls: number[] = []
    for (let round = 0; round < 4; round++) {
      added.mockClear()
      editor.undo()
      calls.push(added.mock.calls.length)
      editor.redo()
    }
    added.mockRestore()
    expect(calls[0]).toBeGreaterThan(0)
    expect(new Set(calls).size).toBe(1)
  }))

let generation = 1
const load = (editor: InkKitEditor, text: string) =>
  editor.loadDocument({ ...input, generation: ++generation, text })

function typeAround(
  editor: InkKitEditor,
  ctx: Ctx,
  open: string,
  close: string,
) {
  const view = ctx.get(editorViewCtx)
  const type = (text: string, at: number) => {
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, at)),
    )
    for (const character of text)
      expect(editor.insertText(character, generation)).toBe(true)
  }
  type(open, 1)
  type(close, 1 + view.state.doc.firstChild!.content.size)
}

test.each(['a <!-- c --> b', 'a[^1] b', 'a **b** c'])(
  'tildes typed at the end and then the start of %s stay as typed',
  (line) =>
    run((editor, ctx, _root, errors) => {
      const source = `${line}\r\n\r\n[^1]: Note\r\n`
      load(editor, source)
      const { text } = editor.textSnapshot()
      typeAround(editor, ctx, '', '~~')
      typeAround(editor, ctx, '~~', '')
      const saved = source.replace(line, `\\~\\~${line}\\~\\~`)
      expect(editor.snapshot().text).toBe(saved)
      load(editor, saved)
      expect(editor.textSnapshot().text).toBe(`~~${text.replace('\n', '~~\n')}`)
      expect(errors).toEqual([])
    }),
)
