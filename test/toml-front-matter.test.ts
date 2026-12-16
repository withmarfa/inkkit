import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { editorViewCtx, parserCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { InkKitEditor, type KeyInput } from '../src/core'
import { sourceFrontmatter } from '../src/literals'
import { semanticSignature } from '../src/preserve'
import { ctxOf } from './editor-access'

const front = '+++\ntitle = "x"\n+++\n'
const yaml = '---\ntitle: x\n---\n'
const crlf = (text: string) => text.replace(/(?<!\r)\n/g, '\r\n')

const headers: [string, string][] = [
  ['a plain header', front],
  ['a line break reference in the header', '+++\ntitle = a&#10;b\n+++\n'],
  ['a carriage return reference in the header', '+++\ntitle = a&#13;b\n+++\n'],
  ['a named line break in the header', '+++\ntitle = a&NewLine;b\n+++\n'],
  ['a byte order mark', `\uFEFF${front}`],
  ['CRLF', crlf(front)],
  ['a blank line in the header', '+++\ntitle = "x"\n\n+++\n'],
  ['a comment line in the header', '+++\n# comment\ntitle = "x"\n+++\n'],
  ['a thematic break in the header', '+++\ntitle = "x"\n***\n+++\n'],
  ['a blank line in the header and CRLF', crlf('+++\ntitle = "x"\n\n+++\n')],
  [
    'a comment line in the header and CRLF',
    crlf('+++\n# comment\ntitle = "x"\n+++\n'),
  ],
  [
    'a thematic break in the header and CRLF',
    crlf('+++\ntitle = "x"\n***\n+++\n'),
  ],
]

const bodies: [string, string][] = [
  ['a trailing space', 'a \nb\n'],
  ['a spaced asterisk', 'a * b\nc\n'],
  ['intraword underscores', 'a_b_ c\nd\n'],
  ['a lone less-than sign', 'x <y\nz\n'],
  ['trailing spaces on a middle line', 'a\nb   \nc\n'],
  ['an indented second line', 'a\n  more\n'],
  ['a tab-indented second line', 'a\n\tmore\n'],
  ['a character reference', 'x &copy; y\nz\n'],
  ['an escaped less-than reference', '&lt;b\nc\n'],
  ['a null character reference', '&#0;x\nb\n'],
  ['a named line break reference', 'a&Newline;\nb\n'],
  ['a first line indented three spaces', '   Text\n'],
  ['indented lines', '  Text\n  more\n'],
  ['a backslash hard break', 'a\\\nb\n'],
  ['emphasis across lines', 'one *two\nthree* four\n'],
  ['a line break tag', 'a<br>b\nc\n'],
  ['a link', '[x](y) z\nw\n'],
  ['carriage returns only', 'a\rb\rc\r'],
  ['mixed line endings', 'a\nb\r\nc\rd\n'],
  ['no final newline', 'a\nb'],
  ['Unicode', 'Café 日本\n'],
  ['a bare URL', 'http://a.com text\n'],
  ['inline HTML', '<span>x</span> text\n'],
  ['a tag followed by text', '<a href="u"> text\nmore\n'],
  ['an unclosed tag', '<a href="u"\nmore\n'],
  ['a comment', '%%c%% Text\n'],
  ['a later paragraph', 'Text\n\nNext\n'],
  ['a heading', '# Head\n\nText\n'],
  ['a list', '- a\n- b\n'],
]

const documents = headers.flatMap(([headName, head]) =>
  bodies.map(([bodyName, body]) => {
    const text = head.includes('\r') ? crlf(body) : body
    const blank = head.includes('\r') ? '\r\n' : '\n'
    return {
      name: `${bodyName} after ${headName}`,
      head,
      source: head + text,
      // The blank line makes the same text an ordinary block, which is the control.
      control: { source: head + blank + text, cut: head.length + blank.length },
    }
  }),
)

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

let editor: InkKitEditor
let root: HTMLElement
const errors: Error[] = []
let generation = 0

beforeAll(async () => {
  root = document.createElement('div')
  document.body.append(root)
  editor = await InkKitEditor.mount(root, {
    changed() {},
    copy() {},
    openLink() {},
    error: (error) => errors.push(error),
  })
})

afterAll(async () => {
  await editor.destroy()
  root.remove()
})

beforeEach(() => {
  errors.length = 0
})

const view = (): EditorView => ctxOf(editor).get(editorViewCtx)

function load(text: string) {
  editor.loadDocument({
    documentId: 'toml',
    generation: ++generation,
    format: 'md',
    text,
  })
  errors.length = 0
}

// The first text block after the front matter.
function body(): { pos: number; size: number } {
  const doc = view().state.doc
  const after = doc.child(0).nodeSize
  let found: { pos: number; size: number } | undefined
  doc.descendants((node, pos) => {
    if (!found && pos >= after && node.isTextblock)
      found = { pos: pos + 1, size: node.content.size }
    return !found
  })
  return found!
}

function caret(at: 'end' | 'start') {
  const pos = at === 'end' ? view().state.doc.child(0).nodeSize - 1 : body().pos
  view().dispatch(
    view().state.tr.setSelection(TextSelection.create(view().state.doc, pos)),
  )
}

const positions: [string, (size: number) => number][] = [
  ['the start', () => 0],
  ['the second character', (size) => Math.min(1, size)],
  ['the middle', (size) => Math.floor(size / 2)],
  ['the end', (size) => size],
]

function typed(source: string, where: (size: number) => number) {
  load(source)
  const { pos, size } = body()
  view().dispatch(view().state.tr.insertText('!', pos + where(size)))
  return { text: editor.snapshot().text, refused: errors.length > 0 }
}

describe.each(documents)('$name', ({ head, source, control }) => {
  test('opening and saving returns the same bytes', () => {
    load(source)
    expect(editor.snapshot().text).toBe(source)
  })

  test.each(positions)(
    'typing at %s gives the bytes of the same text after a blank line',
    (_name, where) => {
      const expected = typed(control.source, where)
      const result = typed(source, where)
      expect(result.refused).toBe(expected.refused)
      expect(result.text).toBe(
        expected.refused ? source : head + expected.text.slice(control.cut),
      )
    },
  )

  test.each(presses.map((press) => [press.name, press] as const))(
    '%s is never refused and undoes exactly',
    (_name, press) => {
      load(source)
      caret(press.at)
      editor.keyDown(press.input, editor.snapshot().generation)
      expect(errors).toEqual([])
      const saved = editor.snapshot().text
      const parse = ctxOf(editor).get(parserCtx)
      expect(semanticSignature(parse(saved))).toBe(
        semanticSignature(view().state.doc),
      )
      expect(saved.startsWith(head)).toBe(true)
      load(saved)
      expect(editor.snapshot().text).toBe(saved)
      if (saved === source) return

      load(source)
      caret(press.at)
      editor.keyDown(press.input, editor.snapshot().generation)
      expect(editor.undo()).toBe(true)
      expect(editor.snapshot().text).toBe(source)
      expect(editor.redo()).toBe(true)
      expect(editor.snapshot().text).toBe(saved)
    },
  )
})

const preserved: [string, string][] = [
  [
    'emphasis across the closing delimiter',
    '+++\ntitle = "x"\n*a\n+++\nb* c\n',
  ],
  [
    'a link across the closing delimiter',
    '+++\ntitle = "x"\n[a\n+++\nb](u) c\n',
  ],
  ['a setext underline', `${front}Text\n---\n`],
  ['a setext underline of equals signs', `${front}Text\n===\n`],
  ['a tab', `${front}\tText\n`],
  ['four spaces', `${front}    code\n`],
  ['an ordered item that cannot interrupt a paragraph', `${front}2. a\n`],
  ['an empty ordered item', `${front}1.\n`],
  ['a reference definition', `${front}[ref]: /url\n`],
]

const tags: [string, string][] = [
  ['a lone opening tag with an attribute', `${front}<a href="u">\ntext\n`],
  ['a lone custom tag', `${front}<custom-tag>\ntext\n`],
  ['a lone closing tag', `${front}</custom>\ntext\n`],
  [
    'a lone tag with several attributes',
    `${front}<x-y a=b c='d' e="f" g>\ntext\n`,
  ],
]

const withCRLF = (table: [string, string][]) =>
  table.flatMap(([name, source]) => [
    [name, source],
    [`${name} and CRLF`, crlf(source)],
  ])

describe.each(withCRLF([...preserved, ...tags]))(
  'text after TOML front matter with %s',
  (_name, source) => {
    test('opens as a preserved block and saves the same bytes', () => {
      load(source)
      expect(view().state.doc.child(1).type.name).toBe('literal_markdown')
      expect(editor.snapshot().text).toBe(source)
    })

    test('typing at the end of its first line keeps every other byte', () => {
      load(source)
      const { pos } = body()
      const header = sourceFrontmatter(source)!.length
      const line = /^[^\r\n]*/.exec(source.slice(header))![0].length
      view().dispatch(view().state.tr.insertText('!', pos + line))
      const at = header + line
      expect(errors).toEqual([])
      expect(editor.snapshot().text).toBe(
        source.slice(0, at) + '!' + source.slice(at),
      )
    })
  },
)

describe.each(withCRLF(preserved))(
  'text after TOML front matter with %s',
  (_name, source) => {
    test.each(
      presses
        .filter((press) => press.input.key === 'Enter')
        .map((press) => [press.name, press] as const),
    )('%s is refused and changes nothing', (_name, press) => {
      load(source)
      caret(press.at)
      expect(() =>
        editor.keyDown(press.input, editor.snapshot().generation),
      ).toThrow(expect.objectContaining({ code: 'preservation' }))
      expect(editor.snapshot().text).toBe(source)
    })
  },
)

describe.each(withCRLF(tags))(
  'text after TOML front matter with %s',
  (_name, source) => {
    test.each(
      presses
        .filter((press) => press.input.key === 'Enter')
        .map((press) => [press.name, press] as const),
    )('%s does what it does after a blank line', (_name, press) => {
      const after = (text: string) => {
        load(text)
        caret(press.at)
        editor.keyDown(press.input, editor.snapshot().generation)
        return editor.snapshot().text
      }
      const head = sourceFrontmatter(source)!
      const blank = head.includes('\r') ? '\r\n' : '\n'
      expect(after(source)).toBe(
        after(head + blank + source.slice(head.length)),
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
  'Delete and Backspace beside front matter and %s keep the closing delimiter on its own line',
  (_name, text) => {
    for (const head of [front, yaml, crlf(front), crlf(yaml)])
      for (const press of presses.filter(
        (entry) => entry.input.key !== 'Enter',
      )) {
        const source = head + (head.includes('\r') ? crlf(text) : text)
        load(source)
        caret(press.at)
        try {
          editor.keyDown(press.input, editor.snapshot().generation)
        } catch {
          // A refusal changes nothing.
        }
        const saved = editor.snapshot().text
        if (errors.length) expect(saved).toBe(source)
        expect(sourceFrontmatter(saved)).toBe(head)
        load(saved)
        expect(editor.snapshot().text).toBe(saved)
      }
  },
)

function pressOnce(source: string, at: 'end' | 'start', key: string) {
  load(source)
  caret(at)
  editor.keyDown({ key }, editor.snapshot().generation)
  return editor.snapshot().text
}

test.each([front, yaml])(
  'Backspace at the start of a heading after %j turns it into a paragraph',
  (head) => {
    expect(pressOnce(`${head}# Head\n`, 'start', 'Backspace')).toBe(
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
  (_name, text, unwrapped) => {
    for (const head of [front, yaml])
      expect(pressOnce(`${head}${text}`, 'end', 'Delete')).toBe(
        `${head}${unwrapped}`,
      )
  },
)
