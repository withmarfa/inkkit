import { expect, test } from 'vitest'
import { Selection } from '@milkdown/kit/prose/state'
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

const atEnd = (session: Session) =>
  session.view.dispatch(
    session.view.state.tr.setSelection(Selection.atEnd(session.view.state.doc)),
  )
const inMiddle = (session: Session) =>
  session.view.dispatch(
    session.view.state.tr.setSelection(
      Selection.near(session.view.state.doc.resolve(7)),
    ),
  )
// A caret in an empty paragraph, which a paste replaces.
const empties: [string, string, (s: Session) => void, string, string][] = [
  ['a blank note', '', atEnd, '', '\n'],
  ['the empty last paragraph', 'Start\n\n<br />\n', atEnd, 'Start\n\n', '\n'],
  [
    'an empty paragraph with another after it',
    'Start\n\n<br />\n\nNext\n',
    inMiddle,
    'Start\n\n',
    '\n\nNext\n',
  ],
]
for (const [name, route] of Object.entries(routes))
  for (const [where, source, place, before, after] of empties)
    test(`${name} ending in line breaks into ${where} keeps them only where the note ends`, async () => {
      const keeps = !after.includes('Next')
      for (const [breaks, ending] of [
        [1, '\n'],
        [1, '\r\n'],
        [2, '\n\n'],
      ] as const) {
        expect(
          await edit(source, async (session) => {
            place(session)
            await route(session, `${word}${ending}`)
          }),
          JSON.stringify(ending),
        ).toBe(
          `${before}${word}${keeps ? '\n\n<br />'.repeat(breaks) : ''}${after}`,
        )
      }
    })

test('a paste with a hard break closing a list item keeps one empty paragraph only where the note ends', async () => {
  const html = `<ul><li>${word}<br></li></ul>`
  expect(
    await edit('- Start\n', async (session) => {
      session.caret('Start')
      await session.paste({ text: `${word}\n`, html })
    }),
  ).toBe(`- Start${word}\n\n  <br />\n`)
  expect(
    await edit('- Start\n\nNext\n', async (session) => {
      session.caret('Start')
      await session.paste({ text: `${word}\n`, html })
    }),
  ).toBe(`- Start${word}\n\nNext\n`)
})

test('a paste of only a line break at the end of the note is the same on the text and HTML routes', async () => {
  for (const input of [{ text: '\n' }, { text: '\n', html: '<p><br></p>' }])
    expect(
      await edit('Start\n', async (session) => {
        session.caret('Start')
        await session.paste(input)
      }),
    ).toBe('Start\n\n<br />\n')
})

for (const [where, source, blank, saved] of [
  ['the last paragraph', 'Start', '\n\n<br />', 'Start'],
  ['the last item', '- Start', '\n\n<br />', '- Start'],
  ['the last table cell', `${table} |`, '\n\n<br />', `${table} |`],
  ['a paragraph with another after it', 'Start\n\nNext', '', 'Start'],
] as const)
  test(`a drop of HTML ending in a hard break onto ${where} keeps it only where the note ends`, async () => {
    const tail = source.endsWith('Next') ? '\n\nNext\n' : '\n'
    for (const [breaks, html] of [
      [1, `<p>${word}<br></p>`],
      [2, `<p>${word}<br><br></p>`],
    ] as const)
      expect(
        await edit(`${source}\n`, async (session) => {
          session.caret('Start')
          await session.drop(html)
        }),
        html,
      ).toBe(`${saved}\n\n${word}${blank.repeat(breaks)}${tail}`)
  })
