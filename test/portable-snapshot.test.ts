import { remarkCtx } from '@milkdown/kit/core'
import { expect, test, vi } from 'vitest'
import { InkKitEditor } from '../src/core'
import { ctxOf, facadeFixture } from './editor-access'

const editor = facadeFixture('')
let generation = 1

function load(text: string, format: 'md' | 'txt' = 'md'): InkKitEditor {
  editor().loadDocument({
    documentId: 'export',
    generation: ++generation,
    format,
    text,
  })
  return editor()
}

const portable = (text: string) => load(text).portableSnapshot().markdown

test.each([
  ['one', 'First\n\n<br />\n\nSecond\n', 'First\n\n\nSecond\n'],
  ['two', 'A\n\n<br />\n\n<br />\n\nB\n', 'A\n\n\n\nB\n'],
  ['CRLF', 'A\r\n\r\n<br />\r\n\r\nB\r\n', 'A\r\n\r\n\r\nB\r\n'],
  ['first, after a BOM', '\uFEFF<br />\n\nA\n', '\uFEFF\nA\n'],
  ['last', 'A\n\n<br />\n', 'A\n\n'],
  ['last, with no line ending', 'A\n\n<br />', 'A\n\n'],
  ['tight after a heading', '# A\n<br />\n\nB\n', '# A\n\n\nB\n'],
  ['before `===`', 'A\n\n<br />\n\n===\n', 'A\n\n\n===\n'],
  ['in a quote', '> A\n>\n> <br />\n>\n> B\n', '> A\n>\n>\n> B\n'],
  ['alone in a quote', '> <br />\n\nA\n', '>\n\nA\n'],
  ['in a callout', '> [!NOTE] A\n> <br />\n>\n> B\n', '> [!NOTE] A\n>\n> B\n'],
  ['in a list item', '+ A\n\n  <br />\n\n  B\n', '+ A\n\n\n  B\n'],
  ['as a list item', '1) A\n2) <br />\n3) B\n', '1) A\n2)\n3) B\n'],
  ['as a task', '- [ ] <br />\n- [x] A\n', '- [ ] \n- [x] A\n'],
  ['opening an item with more in it', '> * <br />\n>\n>   A\n', '> *\n>   A\n'],
])(
  'an empty paragraph becomes an empty line: %s',
  (_name, source, expected) => {
    expect(portable(source)).toBe(expected)
    expect(editor().snapshot()).toMatchObject({ text: source, dirty: false })
  },
)

test('an empty item under text gets a line of its own, so it is not read as a heading', () => {
  expect(portable('> - A\n>   - <br />\n>   - B\n')).toBe(
    '> - A\n>\n>   -\n>   - B\n',
  )
})

test.each([
  [
    'a table cell, a heading and a line',
    '# A<br />\n\n| B |\n| - |\n| <br /> |\n\nC<br />D\n',
  ],
  ['code', '```\n<br />\n```\n\n    <br />\n\n`<br />`\n'],
  ['two lists', '- A\n\n<br />\n\n- B\n'],
  ['a list and indented code', '- A\n\n<br />\n\n    B\n'],
  ['two indented code blocks', '    A\n\n<br />\n\n    B\n'],
  ['a task whose checkbox names a link', '- [x] <br />\n\n[x]: /a\n'],
])('a break that is not an empty line stays: %s', (_name, source) => {
  expect(portable(source)).toBe(source)
})

test('only the paragraph that keeps two lists apart stays', () => {
  expect(
    portable(
      'A\n\n<br />\n\n- B\n\n<br />\n\n<br />\n\n- C\n\n<br />\n\n* D\n',
    ),
  ).toBe('A\n\n\n- B\n\n\n<br />\n\n- C\n\n\n* D\n')
})

test('it carries the document version and refuses a stale generation', () => {
  load('A\n\n<br />\n')
  expect(editor().portableSnapshot(generation)).toEqual({
    documentId: 'export',
    generation,
    revision: 0,
    markdown: 'A\n\n',
    text: 'A\n',
  })
  expect(() => editor().portableSnapshot(generation - 1)).toThrow(
    expect.objectContaining({ code: 'stale-document' }),
  )
})

test('text that cannot be read back is refused, not returned', () => {
  load('A\n\n<br />\n')
  const reading = vi
    .spyOn(ctxOf(editor()).get(remarkCtx), 'runSync')
    .mockImplementation(() => {
      throw new RangeError('Maximum call stack size exceeded')
    })
  try {
    expect(() => editor().portableSnapshot()).toThrow(
      expect.objectContaining({ name: 'InkKitError', code: 'preservation' }),
    )
  } finally {
    reading.mockRestore()
  }
})

test('a TXT document is returned as it is', () => {
  const source = 'A\r\n\r\n<br />\r\n'
  expect(load(source, 'txt').portableSnapshot()).toMatchObject({
    markdown: source,
    text: source,
  })
})

test.each([
  ['headings and marks', '# A\n\nB **c** `d` ==e== [f](https://g.h)\\\ni\n'],
  ['empty paragraphs', 'A\r\n\r\n<br />\r\n\r\nB\r\n'],
  ['lists', '- A\n  1. B\n- [x] C\n- [ ] <br />\n'],
  ['a table', '| A | B |\n| :- | -: |\n| c\\|d |   |\n'],
  ['quotes and callouts', '> A\n\n> [!TIP] B\n> C\n'],
  [
    'code and a diagram',
    '```js\na\n```\n\n```mermaid\nflowchart LR\nA-->B\n```\n',
  ],
  ['footnotes', 'A[^1]\n\n[^1]: B\n'],
  ['a comment', 'A <!--private--> %%private%% B\n\n<!--private-->\n'],
  ['front matter and HTML', '---\na: b\n---\n\n<div>C</div>\n'],
  ['nothing', ''],
])('the text is what an ordinary copy gives: %s', async (_name, source) => {
  const { text } = load(source).portableSnapshot()
  expect(text).toBe(
    (await editor().clipboardSnapshot('document', generation)).text,
  )
  expect(text).not.toContain('private')
})

test.each([
  ['one', 'A\n\n<br />\n\nB\n', 'A\n\n\nB'],
  ['two', 'A\n\n<br />\n\n<br />\n\nB\n', 'A\n\n\n\nB'],
  ['at the end', 'A\n\n<br />\n', 'A\n'],
  ['beside a list', '- A\n\n<br />\n\n- B\n', '- A\n\n\n- B'],
  ['in a list item', '- A\n\n  <br />\n\n  B\n', '- A\n  \n\n  B'],
  ['beside a divider', 'A\n\n---\n\nB\n', 'A\n\n\n\nB'],
])(
  'an empty paragraph is one empty line of text: %s',
  (_name, source, text) => {
    expect(load(source).portableSnapshot().text).toBe(text)
  },
)

test('the text names an image as the document does, and asks for no bytes', async () => {
  const exportImage = vi.fn()
  const root = document.body.appendChild(document.createElement('div'))
  const withImages = await InkKitEditor.mount(
    root,
    { changed() {} },
    {
      images: {
        presentation: () => undefined,
        importImage: async () => ({ reference: 'a.png' }),
        exportImage,
      },
    },
  )
  try {
    withImages.loadDocument({
      documentId: 'images',
      generation: 1,
      format: 'md',
      text: 'A ![Photo|300](a.png) B\n\n![](b.png)\n',
    })
    expect(withImages.portableSnapshot().text).toBe('A Photo B\n\nImage')
    expect(exportImage).not.toHaveBeenCalled()
  } finally {
    await withImages.destroy()
    root.remove()
  }
})
