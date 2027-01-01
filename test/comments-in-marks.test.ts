import { ctxOf } from './editor-access'
import { expect, test, vi } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { TextSelection } from '@milkdown/kit/prose/state'
import { AddMarkStep, RemoveMarkStep } from '@milkdown/kit/prose/transform'
import {
  InkKitEditor,
  type EditorOptions,
  type FormatCommand,
} from '../src/index'

async function run(
  callback: (
    editor: InkKitEditor,
    ctx: Ctx,
    root: HTMLElement,
    errors: Error[],
  ) => void | Promise<void>,
  options: EditorOptions = {},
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
    options,
  )
  const ctx = ctxOf(editor)
  try {
    await callback(editor, ctx, root, errors)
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

function select(editor: InkKitEditor, text: string) {
  const { snapshotId, text: shown } = editor.textSnapshot()
  const from = shown.indexOf(text)
  expect(from).toBeGreaterThanOrEqual(0)
  editor.selectTextRange({ snapshotId, from, to: from + text.length })
}

function format(editor: InkKitEditor, command: FormatCommand, text: string) {
  select(editor, text)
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

const repeated: Array<
  [string, (editor: InkKitEditor) => void, string, string]
> = [
  [
    'removing bold around a comment',
    (editor) => format(editor, 'bold', 'a  b'),
    '**a <!-- c --> b**\r\n',
    'a <!-- c --> b\r\n',
  ],
  [
    'replacing subscript with superscript',
    (editor) => format(editor, 'superscript', 'b'),
    'a <sub>b</sub> c\r\n',
    'a <sup>b</sup> c\r\n',
  ],
  [
    'typing in an address',
    (editor) => {
      const { snapshotId, text } = editor.textSnapshot()
      const at = text.indexOf('bc')
      editor.selectTextRange({ snapshotId, from: at, to: at })
      editor.insertText('x', 1)
    },
    'https://example.com/abc\r\n',
    'https://example.com/axbc\r\n',
  ],
]

test.each(repeated)(
  'undoing and redoing takes the same work each time after %s',
  (_label, edit, source, edited) =>
    run((editor, _ctx, _root, errors) => {
      editor.loadDocument({ ...input, text: source })
      edit(editor)
      const added = vi.spyOn(AddMarkStep.prototype, 'apply')
      const removed = vi.spyOn(RemoveMarkStep.prototype, 'apply')
      const calls: number[] = []
      for (let round = 0; round < 6; round++) {
        added.mockClear()
        removed.mockClear()
        editor.undo()
        expect(editor.snapshot()).toMatchObject({ text: source, dirty: false })
        editor.redo()
        expect(editor.snapshot().text).toBe(edited)
        calls.push(added.mock.calls.length + removed.mock.calls.length)
      }
      added.mockRestore()
      removed.mockRestore()
      expect(calls[0]).toBeGreaterThan(0)
      expect(new Set(calls).size).toBe(1)
      expect(errors).toEqual([])
    }),
)

// A space at the end of formatted text is saved, and reopens, outside it.
function words(ctx: Ctx): string[] {
  const found: string[] = []
  ctx.get(editorViewCtx).state.doc.descendants((node) => {
    if (node.isText && node.text!.trim())
      found.push(
        [node.text!.trim(), ...node.marks.map((mark) => mark.type.name)].join(),
      )
    return node.type.name !== 'comment_inline'
  })
  return found
}

const relink = (editor: InkKitEditor) =>
  editor.format('link', { destination: '/v' })
const pasteAddress = (editor: InkKitEditor) =>
  editor.paste({ text: 'https://x.test' })

const addresses: Array<
  [string, (editor: InkKitEditor) => unknown, string, string, string]
> = comments.flatMap((comment) => [
  [
    `changing the address of a link around ${comment}`,
    relink,
    'a  b',
    `[a ${comment} b](/u "T") c`,
    `[a ${comment} b](/v "T") c`,
  ],
  [
    `linking more than a link around ${comment}`,
    relink,
    'a  b c',
    `[a ${comment} b](/u) c`,
    `[a ${comment} b c](/v)`,
  ],
  [
    `linking text around ${comment}`,
    relink,
    'a  b',
    `a ${comment} b c`,
    `[a](/v) ${comment} [b](/v) c`,
  ],
  [
    `pasting an address over a link around ${comment}`,
    pasteAddress,
    'a  b',
    `[a ${comment} b](/u) c`,
    `[a ${comment} b](https://x.test) c`,
  ],
  [
    `pasting an address over text around ${comment}`,
    pasteAddress,
    'a  b',
    `a ${comment} b c`,
    `[a](https://x.test) ${comment} [b](https://x.test) c`,
  ],
  [
    `changing the definition of a link around ${comment}`,
    (editor) => editor.editReferenceDefinition('r', '/v'),
    'a  b',
    `[a ${comment} b][r] [r]\r\n\r\n[r]: /u "T"`,
    `[a ${comment} b][r] [r]\r\n\r\n[r]: /v "T"`,
  ],
])

test.each(addresses)('%s saves one change', (_label, edit, text, line, saved) =>
  run(async (editor, ctx, _root, errors) => {
    const source = `${line}\r\n`
    editor.loadDocument({ ...input, text: source })
    select(editor, text)
    await edit(editor)
    expect(editor.snapshot().text).toBe(`${saved}\r\n`)
    const edited = words(ctx)
    expect(editor.undo()).toBe(true)
    expect(editor.snapshot()).toMatchObject({ text: source, dirty: false })
    expect(editor.redo()).toBe(true)
    expect(editor.snapshot().text).toBe(`${saved}\r\n`)
    editor.loadDocument({ ...input, generation: 2, text: `${saved}\r\n` })
    expect(words(ctx)).toEqual(edited)
    expect(errors).toEqual([])
  }),
)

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

const typed: Array<[string, string, FormatCommand]> = [
  ['**', '**', 'bold'],
  ['__', '__', 'bold'],
  ['*', '*', 'italic'],
  ['_', '_', 'italic'],
  ['~~', '~~', 'strikethrough'],
  ['==', '==', 'highlight'],
  ['`', '`', 'code'],
  ['<u>', '</u>', 'underline'],
  ['<sup>', '</sup>', 'superscript'],
  ['<sub>', '</sub>', 'subscript'],
]

// Formatted text is between « and ». A code span also takes the spaces at its ends.
const lines: Array<[string, string, string]> = [
  ['a <!-- c --> b', '«a» <!-- c --> «b»', '«a »<!-- c -->« b»'],
  ['a %%c%% b', '«a» %%c%% «b»', '«a »%%c%%« b»'],
  ['a<!-- c -->b', '«a»<!-- c -->«b»', '«a»<!-- c -->«b»'],
  ['a <!-- c -->', '«a» <!-- c -->', '«a »<!-- c -->'],
  ['%%c%% b', '%%c%% «b»', '%%c%%« b»'],
  [
    'a <!-- c --> b %%d%% e',
    '«a» <!-- c --> «b» %%d%% «e»',
    '«a »<!-- c -->«  b  »%%d%%« e»',
  ],
  [
    'a %%**__~~==`<u><sup><sub>%% b',
    '«a» %%**__~~==`<u><sup><sub>%% «b»',
    '«a »%%**__~~==`<u><sup><sub>%%« b»',
  ],
  ['a[^1] b', '«a[^1] b»', ''],
]

test.each(typed)(
  '%s typed around a hidden comment formats as the command does',
  (open, close, command) =>
    run((editor, ctx, _root, errors) => {
      for (const [line, marked, code] of lines) {
        const expected = command === 'code' ? code : marked
        if (!expected) continue
        const source = `${line}\r\n\r\n[^1]: Note\r\n`
        const saved = source.replace(
          line,
          expected
            .replaceAll('«', open.replaceAll('_', '*'))
            .replaceAll('»', close.replaceAll('_', '*')),
        )
        load(editor, source)
        const [shown] = editor.textSnapshot().text.split('\n')
        typeAround(editor, ctx, open, close)
        expect(editor.snapshot().text).toBe(saved)
        const read = words(ctx)
        editor.keyDown({ key: 'Backspace', code: 'Backspace' }, generation)
        expect(editor.textSnapshot().text.split('\n')[0]).toBe(
          open + shown + close,
        )
        while (editor.undo());
        expect(editor.snapshot().text).toBe(source)
        format(editor, command, shown!)
        expect(editor.snapshot().text).toBe(saved)
        load(editor, saved)
        expect(words(ctx)).toEqual(read)
      }
      expect(errors).toEqual([])
    }),
)

test.each(['**', '*'])(
  '%s typed around text that already has the format changes nothing',
  (delimiter) =>
    run((editor, ctx, _root, errors) => {
      for (const line of ['a b', 'a[^1] b', 'a %%c%% b', '<!-- c --> b']) {
        const source = `${delimiter}${line}${delimiter}\r\n\r\n[^1]: Note\r\n`
        load(editor, source)
        typeAround(editor, ctx, delimiter, delimiter)
        expect(editor.snapshot().text).toBe(source)
      }
      expect(errors).toEqual([])
    }),
)

const unformatted: Array<[string, string, string]> = [
  ...typed.map(([open, close]): (typeof unformatted)[number] => [
    open,
    close,
    '%%c%% <!-- d -->',
  ]),
  ['[', '](/u)', 'a <!-- c --> b'],
  ['`', '`', '[^1]'],
  ['`', '`', '[[Note]] %%c%%'],
  ['`', '`', '![p](p.png) [^1]'],
]

const adapters: EditorOptions = {
  wikiLinks: { open() {} },
  images: {
    presentation: () => ({ url: 'blob:p' }),
    importImage: async () => ({ reference: 'p.png' }),
    exportImage: async () => ({
      bytes: new Uint8Array([1]),
      mimeType: 'image/png',
    }),
  },
}

test.each(unformatted)(
  '%s and %s around %s stay as typed',
  (open, close, line) =>
    run((editor, ctx, _root, errors) => {
      load(editor, `${line}\n\n[^1]: Note\n`)
      const [shown] = editor.textSnapshot().text.split('\n')
      typeAround(editor, ctx, open, close)
      expect(editor.textSnapshot().text.split('\n')[0]).toBe(
        open + shown + close,
      )
      expect(editor.snapshot().text.replaceAll('\\', '')).toBe(
        `${open}${line}${close}\n\n[^1]: Note\n`,
      )
      expect(errors).toEqual([])
    }, adapters),
)

test.each(typed)('%s in a hidden comment does not pair', (open, close) =>
  run((editor, ctx, _root, errors) => {
    load(editor, `a %%${open}x%% b\n`)
    typeAround(editor, ctx, '', `${close} `)
    expect(editor.textSnapshot().text).toBe(`a  b${close} `)
    load(editor, `a%%${open}x%%\n`)
    typeAround(editor, ctx, '', `${open}b${close}`)
    expect(editor.snapshot().text).toBe(
      `a%%${open}x%%${`${open}b${close}`.replaceAll('_', '*')}\n`,
    )
    expect(errors).toEqual([])
  }),
)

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

test('strikethrough typed in a long paragraph keeps the text around a hidden comment', () =>
  run((editor, ctx, _root, errors) => {
    // The rule reads 500 positions before the caret, so the comment meets that limit at some of these lengths.
    for (let length = 490; length < 500; length++) {
      const text = `a%%c%%${'b'.repeat(length)} `
      load(editor, `${text}%%d%%\n`)
      typeAround(editor, ctx, '', '~~e~~')
      expect(editor.snapshot().text).toBe(`${text}%%d%%~~e~~\n`)
    }
    expect(errors).toEqual([])
  }))
