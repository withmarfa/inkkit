import { ctxOf } from './editor-access'
import { beforeAll, expect, test } from 'vitest'
import { editorViewCtx, parserCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import type { EditorView } from '@milkdown/kit/prose/view'
import { InkKitEditor, type EditorOptions, type KeyInput } from '../src/index'
import { loadPropertyReader } from '../src/front-matter'
import { semanticSignature } from '../src/preserve'

beforeAll(async () => {
  await loadPropertyReader()
})

const keys: KeyInput[] = [
  { key: 'Enter' },
  { key: 'Backspace' },
  { key: 'Delete' },
  { key: 'Tab' },
  { key: 'Tab', shiftKey: true },
  { key: 'ArrowDown' },
]

interface Shape {
  name: string
  markdown: string
  // Refusals that a filed bug tracks: every press the sweep refuses must match, and at least one must.
  known?: { issue: number; refused: RegExp }
  options?: EditorOptions
}

const crlf = (text: string) => text.replaceAll('\n', '\r\n')

const tomlRefused = /^at \d+: (Enter|Delete|Backspace): /

const alone: Shape[] = [
  {
    name: 'front matter properties above a heading',
    markdown: '---\ntitle: Café 日本\ntags:\n  - a\n---\n\n# Head\n\nText\n',
    options: { display: { frontMatter: 'properties' } },
  },
  {
    name: 'front matter as source',
    markdown: '---\ntitle: x\n---\nText\n',
  },
  {
    name: 'TOML front matter above a blank line',
    markdown: '+++\ntitle = "x"\n+++\n\nText\n',
  },
  {
    name: 'TOML front matter with text on the next line',
    markdown: '+++\ntitle = "x"\n+++\nText\n',
    known: { issue: 646, refused: tomlRefused },
  },
  {
    name: 'TOML front matter after a byte order mark with text on the next line',
    markdown: '\uFEFF+++\ntitle = "x"\n+++\nText\n',
    known: { issue: 646, refused: tomlRefused },
  },
  {
    name: 'footnote definitions as list items',
    markdown: '- [^1]: one\n- [^2]: two\n',
  },
  {
    name: 'a table in an item followed by an item, with a blank line',
    markdown: '- A\n\n  | A | B |\n  | - | - |\n  | 1 | 2 |\n- B\n',
  },
  {
    name: 'a footnote definition under an item after a loose item',
    markdown: '- prev\n\n- hello\n\n  [^1]: note\n',
  },
  {
    name: 'a two-paragraph footnote definition in an item',
    markdown: '- prev\n- [^1]: one\n\n      two\n',
  },
  {
    name: 'callout with two paragraphs and a list',
    markdown:
      '> [!NOTE] Titlé\n> Body\n>\n> Second\n>\n> - a\n> - b\n\nAfter\n',
  },
  {
    name: 'block quote with several kinds of block',
    markdown:
      '> One\n>\n> ## Head\n>\n> - a\n> - b\n>\n> ```\n> code\n> ```\n>\n> Last\n',
  },
  {
    name: 'code block between paragraphs and one that ends the note',
    markdown: 'Before\n\n```ts\nlet a = 1\n```\n\nMid\n\n```\nend\n```\n',
  },
  {
    name: 'tables mid-note and at the end',
    markdown:
      '| A | B |\n| - | - |\n| 1 | 2 |\n\nAfter\n\n| C |\n| - |\n| é |\n',
  },
  {
    name: 'footnote definitions with a second paragraph',
    markdown:
      'Text[^1] more[^2]\n\n[^1]: First note\n\n    second\n\n[^2]: Two\n',
  },
  {
    name: 'headings in lists',
    markdown: '- # H\n  text\n- ## I\n\n  more\n- B\n',
    known: { issue: 641, refused: /^at \d+: Enter: / },
  },
  {
    name: 'preserved Markdown blocks',
    markdown:
      '<div>raw</div>\n\nAfter\n\n<!-- c -->\n\n<details>\n<summary>S</summary>\n\nx\n\n</details>\n',
  },
]

const kinds: Record<string, string> = {
  callout: '> [!TIP]\n> Body\n>\n> Next\n',
  quote: '> One\n>\n> Two\n',
  code: '```\ncode\n```\n',
  table: '| A | B |\n| - | - |\n| 1 | 2 |\n',
  heading: '## Head\n\nText\n',
  literal: '<div>raw</div>\n',
  footnotes: 'One[^1] two[^2]\n\n[^1]: one\n\n[^2]: two\n',
}

const indent = (text: string, by: string) =>
  text
    .split('\n')
    .map((line) => (line === '' ? line : by + line))
    .join('\n')

const prefix = (text: string, by: string) =>
  text
    .split('\n')
    .map((line, i, all) =>
      i === all.length - 1 && line === '' ? line : by + line,
    )
    .join('\n')

const hosts: Record<string, (inner: string) => string> = {
  'tight list': (inner) => `- A\n${indent(inner, '  ')}- B\n`,
  'loose list': (inner) => `- A\n\n${indent(inner, '  ')}\n- B\n\n  second\n`,
  quote: (inner) => `> Q\n>\n${prefix(inner, '> ')}`,
  callout: (inner) => `> [!NOTE]\n> C\n>\n${prefix(inner, '> ')}`,
}

const nestedIn = (host: string, names: string[]): Shape => ({
  name: `${names.join(' and ')} in a ${host}`,
  markdown: hosts[host]!(names.map((n) => kinds[n]!).join('\n')),
  ...(host === 'tight list' &&
    names.includes('heading') && {
      known: { issue: 641, refused: /^at \d+: Enter: / },
    }),
})

const nested: Shape[] = Object.keys(hosts).flatMap((host) => [
  nestedIn(host, ['callout', 'quote', 'code']),
  ...['table', 'heading', 'literal', 'footnotes'].map((kind) =>
    nestedIn(host, [kind]),
  ),
])

const unicode = (text: string) =>
  text.replace(/\b(Body|Text|One|Two|raw|Next|code)\b/g, '$1 é日本😀')

const variants = (shapes: Shape[]): Shape[] =>
  shapes.flatMap((shape) => [
    shape,
    {
      ...shape,
      name: `${shape.name}, CRLF`,
      markdown: crlf(unicode(shape.markdown)),
    },
  ])

function edges(view: EditorView): number[] {
  const found: number[] = []
  view.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return
    found.push(pos + 1, pos + 1 + node.content.size)
  })
  return [...new Set(found)]
}

// ArrowDown at the end of a note that ends in a code block adds an empty paragraph to type in; it is not saved.
function withoutTrailingGap(doc: ProseNode, input: KeyInput): ProseNode {
  const last = doc.lastChild
  if (
    input.key !== 'ArrowDown' ||
    doc.childCount < 2 ||
    last?.type.name !== 'paragraph' ||
    last.content.size
  )
    return doc
  return doc.copy(doc.content.cut(0, doc.content.size - last.nodeSize))
}

async function sweep(shape: Shape): Promise<string[]> {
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
    shape.options,
  )
  const refused: string[] = []
  try {
    const ctx = ctxOf(editor)
    const view = ctx.get(editorViewCtx)
    let generation = 0
    const reload = () => {
      errors.length = 0
      editor.loadDocument({
        documentId: 'sweep',
        generation: ++generation,
        format: 'md',
        text: shape.markdown,
      })
    }
    reload()
    for (const at of edges(view))
      for (const input of keys) {
        reload()
        view.dispatch(
          view.state.tr.setSelection(TextSelection.create(view.state.doc, at)),
        )
        const label = `at ${at}: ${input.shiftKey ? 'Shift-' : ''}${input.key}`
        try {
          editor.keyDown(input, editor.snapshot().generation)
          expect(errors).toEqual([])
          expect(
            semanticSignature(ctx.get(parserCtx)(editor.snapshot().text)),
          ).toBe(semanticSignature(withoutTrailingGap(view.state.doc, input)))
        } catch (error) {
          refused.push(`${label}: ${(error as Error).message.slice(0, 200)}`)
        }
      }
  } finally {
    await editor.destroy()
    root.remove()
  }
  return refused
}

async function check(shape: Shape) {
  const refused = await sweep(shape)
  if (!shape.known) return expect(refused).toEqual([])
  expect(refused).not.toEqual([])
  expect(refused.filter((line) => !shape.known!.refused.test(line))).toEqual([])
}

test.each(variants(alone))(
  'no editing key at the edge of a block is refused in $name',
  check,
)

test.each(variants(nested))(
  'no editing key at the edge of a block is refused in $name',
  check,
)

async function pressAt(
  markdown: string,
  find: (view: EditorView) => number,
  input: KeyInput,
) {
  const root = document.createElement('div')
  document.body.append(root)
  const editor = await InkKitEditor.mount(root, {
    changed() {},
    copy() {},
    openLink() {},
  })
  try {
    editor.loadDocument({
      documentId: 'press',
      generation: 1,
      format: 'md',
      text: markdown,
    })
    const view = ctxOf(editor).get(editorViewCtx)
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, find(view)),
      ),
    )
    const handled = editor.keyDown(input, 1)
    return { handled, text: editor.snapshot().text }
  } finally {
    await editor.destroy()
    root.remove()
  }
}

const startOf = (text: string) => (view: EditorView) => {
  let at = 0
  view.state.doc.descendants((node, pos) => {
    if (node.isTextblock && node.textContent.startsWith(text)) at = pos + 1
  })
  return at
}

const endOf = (text: string) => (view: EditorView) => {
  const start = startOf(text)(view)
  return start + view.state.doc.resolve(start).parent.content.size
}

test('Enter at the start of a preserved block adds an empty paragraph before it', async () => {
  expect(
    await pressAt('Hi\n\n<div>raw</div>\n', startOf('<div>'), { key: 'Enter' }),
  ).toEqual({ handled: true, text: 'Hi\n\n<br />\n\n<div>raw</div>\n' })
})

test.each([
  ['YAML', '---\ntitle: x\n---\nText\n', '---'],
  ['TOML', '+++\ntitle = "x"\n+++\n\nText\n', '+++'],
])(
  'Enter at the start of %s front matter changes nothing',
  async (_name, markdown, fence) => {
    expect(await pressAt(markdown, startOf(fence), { key: 'Enter' })).toEqual({
      handled: true,
      text: markdown,
    })
  },
)

test.each([
  [
    'Backspace at the start of a footnote definition',
    startOf('Two'),
    'Backspace',
  ],
  ['Delete at the end of a footnote definition', endOf('First'), 'Delete'],
])('%s leaves the next definition as it is', async (_name, find, key) => {
  const markdown = 'A[^1] B[^2]\n\n[^1]: First\n\n[^2]: Two\n'
  expect(await pressAt(markdown, find, { key })).toEqual({
    handled: true,
    text: markdown,
  })
})

// Each key here saves on main, so the guards for footnotes and tables must leave it alone.
test.each([
  [
    'Backspace at the start of an item after an item with a table and a blank line',
    '- A\n\n  | A | B |\n  | - | - |\n  | 1 | 2 |\n- B\n',
    startOf('B'),
    { key: 'Backspace' },
    '- A\n\n  | A | B |\n  | - | - |\n  | 1 | 2 |\n\n  B\n',
  ],
  [
    'Backspace at the start of an item in a loose list after a table',
    '- A\n\n  | A | B |\n  | - | - |\n  | 1 | 2 |\n\n- B\n',
    startOf('B'),
    { key: 'Backspace' },
    '- A\n\n  | A | B |\n  | - | - |\n  | 1 | 2 |\n\n  B\n',
  ],
  [
    'Backspace at the start of an item that holds a footnote definition',
    '- prev\n\n- hello\n\n  [^1]: note\n',
    startOf('hello'),
    { key: 'Backspace' },
    '- prevhello\n  [^1]: note\n',
  ],
  [
    'Delete at the end of the item before one that holds a footnote definition',
    '- prev\n\n- hello\n\n  [^1]: note\n',
    endOf('prev'),
    { key: 'Delete' },
    '- prevhello\n  [^1]: note\n',
  ],
  [
    'Backspace at the start of a two-paragraph definition in an item',
    '- prev\n- [^1]: one\n\n      two\n',
    startOf('one'),
    { key: 'Backspace' },
    '- prev\n- one\n\n  [^1]: two\n',
  ],
])(
  '%s saves as it does without the guards',
  async (_n, md, find, input, text) => {
    expect(await pressAt(md, find, input)).toEqual({ handled: true, text })
  },
)

// Each of these would take a footnote's label with it, or text into a table cell, so the key does nothing.
test.each([
  [
    'Backspace at the start of an only-paragraph definition',
    'Before\n\n[^1]: only\n',
    startOf('only'),
    'Backspace',
  ],
  [
    'Delete at the end of the paragraph before an only-paragraph definition',
    'Before[^1]\n\n[^1]: only\n',
    endOf('Before'),
    'Delete',
  ],
  [
    'Backspace at the start of the item after an item that ends in a table',
    '- A\n  | A | B |\n  | - | - |\n  | 1 | 2 |\n- B\n',
    startOf('B'),
    'Backspace',
  ],
])('%s changes nothing', async (_n, md, find, key) => {
  expect(await pressAt(md, find, { key })).toEqual({ handled: true, text: md })
})
