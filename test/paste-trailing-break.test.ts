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
