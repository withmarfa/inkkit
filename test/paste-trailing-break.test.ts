import { expect, test } from 'vitest'
import { edit, type Session } from './edit-source'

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

const word = 'héllo ✓'
const note = '> [!NOTE]\n> Start'
const table = '| a | b |\n| - | - |\n| c | Start'
// `blank` is what one kept final break saves as; a context with none cannot hold an empty paragraph after the pasted text.
const contexts: [string, string, string, string | null, string][] = [
  ['the last paragraph', 'Start', '\n', '\n\n<br />', 'Start\n'],
  [
    'a paragraph with another after it',
    'Start',
    '\n\nNext\n',
    null,
    'Start\n\nNext\n',
  ],
  ['the last item', '- Start', '\n', '\n\n  <br />', '- Start\n'],
  [
    'an item with another after it',
    '- Start',
    '\n- b\n',
    null,
    '- Start\n- b\n',
  ],
  ['the last block quote', '> Start', '\n', '\n>\n> <br />', '> Start\n'],
  [
    'a block quote with a paragraph after it',
    '> Start',
    '\n\nNext\n',
    null,
    '> Start\n\nNext\n',
  ],
  ['the last callout', note, '\n', '\n>\n> <br />', `${note}\n`],
  [
    'a callout with a paragraph after it',
    note,
    '\n\nNext\n',
    null,
    `${note}\n\nNext\n`,
  ],
  ['the last heading', '# Start', '\n', '\n\n<br />', '# Start\n'],
  [
    'a heading with a paragraph after it',
    '# Start',
    '\n\nNext\n',
    null,
    '# Start\n\nNext\n',
  ],
  ['the last table cell', table, ' |\n', null, `${table} |\n`],
  [
    'a table cell with a paragraph after the table',
    table,
    ' |\n\nNext\n',
    null,
    `${table} |\n\nNext\n`,
  ],
]
const routes = {
  'a formatted text paste': (s: Session, text: string) => s.paste({ text }),
  'a formatted HTML paste': (s: Session, text: string) =>
    s.paste({
      text,
      html: `<p>${text.replace(/\r?\n/g, '<br>')}</p>`,
    }),
  'a plain-text paste': async (s: Session, text: string) =>
    s.editor.pasteAsPlainText(text),
}

for (const [name, route] of Object.entries(routes))
  for (const [where, before, after, blank, source] of contexts)
    test(`${name} ending in line breaks at the end of ${where} keeps them only where the note ends`, async () => {
      for (const [breaks, ending] of [
        [1, '\n'],
        [1, '\r\n'],
        [2, '\n\n'],
      ] as const) {
        expect(
          await edit(source, async (session) => {
            session.caret('Start')
            await route(session, `${word}${ending}`)
          }),
          JSON.stringify(ending),
        ).toBe(`${before}${word}${(blank ?? '').repeat(breaks)}${after}`)
      }
    })
