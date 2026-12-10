import { expect, test } from 'vitest'
import { edit } from './edit-source'

test('a formatted paste keeps a trailing line break in the middle of a paragraph', async () => {
  expect(
    await edit('StartEnd\n', async (session) => {
      session.caret('Start')
      await session.paste({ text: 'abc\n' })
    }),
  ).toBe('Startabc\nEnd\n')
})

test('a formatted paste keeps a blank line from two trailing breaks', async () => {
  expect(
    await edit('StartEnd\n', async (session) => {
      session.caret('Start')
      await session.paste({ text: 'abc\n\n' })
    }),
  ).toBe('Startabc\n\nEnd\n')
})

test('a formatted paste at the end of the document keeps its final line break', async () => {
  expect(
    await edit('Start\n', async (session) => {
      session.caret('Start')
      await session.paste({ text: 'abc\n' })
    }),
  ).toBe('Startabc\n\n<br />\n')
})

test('a plain-text paste at the end of the document keeps its final line break', async () => {
  expect(
    await edit('StartEnd\n', async (session) => {
      session.caret('StartEnd')
      session.editor.pasteAsPlainText('abc\n')
    }),
  ).toBe('StartEndabc\n\n<br />\n')
})

for (const [pasted, saved] of [
  ['abc\n', 'Startabc\\\nEnd\n'],
  ['abc\n\n\n', 'Startabc\\\n\\\n\\\nEnd\n'],
] as const)
  test(`a plain-text paste of ${JSON.stringify(pasted)} in the middle of a document keeps one hard break per line break`, async () => {
    expect(
      await edit('StartEnd\n', async (session) => {
        session.caret('Start')
        session.editor.pasteAsPlainText(pasted)
      }),
    ).toBe(saved)
  })

for (const [source, caret, saved] of [
  ['- a\n- item\n', 'item', '- a\n- itemabc\n\n  <br />\n'],
  ['> quote\n', 'quote', '> quoteabc\n>\n> <br />\n'],
  ['- item\n- b\n', 'item', '- itemabc\n- b\n'],
] as const)
  test(`a plain-text paste ending in a line break inside ${JSON.stringify(source)}`, async () => {
    expect(
      await edit(source, async (session) => {
        session.caret(caret)
        session.editor.pasteAsPlainText('abc\n')
      }),
    ).toBe(saved)
  })
