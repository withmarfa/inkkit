import { expect, test } from 'vitest'
import { closeHistory } from '@milkdown/kit/prose/history'
import { Selection } from '@milkdown/kit/prose/state'
import { edit, type Session } from './edit-source'

test('a formatted paste keeps a trailing line break in the middle of a paragraph', async () => {
  expect(
    await edit('StartEnd\n', async (session) => {
      session.caret('Start')
      await session.paste({ text: 'abc\n\n' })
    }),
  ).toBe('Startabc\nEnd\n')
})

test('a formatted paste keeps a blank line from two trailing breaks', async () => {
  expect(
    await edit('StartEnd\n', async (session) => {
      session.caret('Start')
      await session.paste({ text: 'abc\n\n\n' })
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

// Types a character after the paste, then undoes it: the pending break must come back unsaved, and typing must continue on the next line.
async function pending(
  session: Session,
  expected: { saved: string; typed: string },
) {
  expect(session.text()).toBe(expected.saved)
  session.view.dispatch(closeHistory(session.view.state.tr))
  session.editor.insertText('z', 1)
  expect(session.text()).toBe(expected.typed)
  session.editor.undo(1)
  expect(session.text()).toBe(expected.saved)
}

// `end` keeps an empty paragraph per break, `pending` leaves hard breaks that save as nothing, and `html` is a heading or table cell, which saves them as `<br />`. `lead` starts each continued line.
type Kind = 'end' | 'pending' | 'html'
const contexts: [string, string, string, Kind, string, string, string][] = [
  ['the last paragraph', 'Start', '\n', 'end', '\n\n<br />', 'Start\n', ''],
  [
    'a paragraph with another after it',
    'Start',
    '\n\nNext\n',
    'pending',
    '',
    'Start\n\nNext\n',
    '',
  ],
  ['the last item', '- Start', '\n', 'end', '\n\n  <br />', '- Start\n', ''],
  [
    'an item with another after it',
    '- Start',
    '\n- b\n',
    'pending',
    '',
    '- Start\n- b\n',
    '  ',
  ],
  [
    'the last block quote',
    '> Start',
    '\n',
    'end',
    '\n>\n> <br />',
    '> Start\n',
    '',
  ],
  [
    'a block quote with a paragraph after it',
    '> Start',
    '\n\nNext\n',
    'pending',
    '',
    '> Start\n\nNext\n',
    '> ',
  ],
  ['the last callout', note, '\n', 'end', '\n>\n> <br />', `${note}\n`, ''],
  [
    'a callout with a paragraph after it',
    note,
    '\n\nNext\n',
    'pending',
    '',
    `${note}\n\nNext\n`,
    '> ',
  ],
  ['the last heading', '# Start', '\n', 'html', '<br />', '# Start\n', ''],
  [
    'a heading with a paragraph after it',
    '# Start',
    '\n\nNext\n',
    'html',
    '<br />',
    '# Start\n\nNext\n',
    '',
  ],
  ['the last table cell', table, ' |\n', 'html', '<br />', `${table} |\n`, ''],
  [
    'a table cell with a paragraph after the table',
    table,
    ' |\n\nNext\n',
    'html',
    '<br />',
    `${table} |\n\nNext\n`,
    '',
  ],
]
// `terminator` is the line ending that text read as Markdown spends closing its last line, which is not a pasted break.
const routes = {
  'a formatted text paste': {
    terminator: 1,
    paste: (s: Session, text: string) => s.paste({ text }),
  },
  'a formatted HTML paste': {
    terminator: 0,
    paste: (s: Session, text: string) =>
      s.paste({
        text,
        html: `<p>${text.replace(/\r?\n/g, '<br>')}</p>`,
      }),
  },
  'a plain-text paste': {
    terminator: 0,
    paste: async (s: Session, text: string) => s.editor.pasteAsPlainText(text),
  },
}

const endings = [
  [1, '\n'],
  [1, '\r\n'],
  [2, '\n\n'],
] as const

for (const [name, { terminator, paste: route }] of Object.entries(routes))
  for (const [where, before, after, kind, blank, source, lead] of contexts)
    test(`${name} ending in line breaks at the end of ${where} is settled by what follows`, async () => {
      for (const [all, ending] of endings) {
        const breaks = all - terminator
        const text = `${word}${ending}`
        const label = JSON.stringify(ending)
        if (kind === 'end')
          expect(
            await edit(source, async (session) => {
              session.caret('Start')
              await route(session, text)
            }),
            label,
          ).toBe(`${before}${word}${blank.repeat(breaks)}${after}`)
        else
          expect(
            await edit(source, async (session) => {
              session.caret('Start')
              await route(session, text)
              if (kind === 'html')
                await pending(session, {
                  saved: `${before}${word}${blank.repeat(breaks)}${after}`,
                  typed: `${before}${word}${blank.repeat(breaks)}z${after}`,
                })
              else
                await pending(session, {
                  saved: `${before}${word}${after}`,
                  typed: `${before}${word}${`\\\n${lead}`.repeat(breaks)}z${after}`,
                })
            }),
            label,
          ).toBe(
            kind === 'html'
              ? `${before}${word}${blank.repeat(breaks)}${after}`
              : `${before}${word}${after}`,
          )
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
for (const [name, { terminator, paste: route }] of Object.entries(routes))
  for (const [where, source, place, before, after] of empties)
    test(`${name} ending in line breaks into ${where} is settled by what follows`, async () => {
      const keeps = !after.includes('Next')
      for (const [all, ending] of endings) {
        const breaks = all - terminator
        expect(
          await edit(source, async (session) => {
            place(session)
            await route(session, `${word}${ending}`)
            if (!keeps)
              await pending(session, {
                saved: `${before}${word}${after}`,
                typed: `${before}${word}${'\\\n'.repeat(breaks)}z${after}`,
              })
          }),
          JSON.stringify(ending),
        ).toBe(
          `${before}${word}${keeps ? '\n\n<br />'.repeat(breaks) : ''}${after}`,
        )
      }
    })

test('a paste with a hard break closing a list item keeps one empty paragraph at the end of the note and a pending break before another block', async () => {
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
      await pending(session, {
        saved: `- Start${word}\n\nNext\n`,
        typed: `- Start${word}\\\n  z\n\nNext\n`,
      })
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

test('a paste of only a line break before another block is a pending break on the text and HTML routes', async () => {
  for (const input of [{ text: '\n' }, { text: '\n', html: '<p><br></p>' }])
    expect(
      await edit('Start\n\nNext\n', async (session) => {
        session.caret('Start')
        await session.paste(input)
        await pending(session, {
          saved: 'Start\n\nNext\n',
          typed: 'Start\\\nz\n\nNext\n',
        })
      }),
    ).toBe('Start\n\nNext\n')
})

for (const [where, source, blank, saved, kind] of [
  ['the last paragraph', 'Start', '\n\n<br />', 'Start', 'end'],
  ['the last item', '- Start', '\n\n<br />', '- Start', 'end'],
  ['the last table cell', `${table} |`, '\n\n<br />', `${table} |`, 'end'],
  [
    'a paragraph with another after it',
    'Start\n\nNext',
    '',
    'Start',
    'pending',
  ],
] as const)
  test(`a drop of HTML ending in a hard break onto ${where} is settled by what follows`, async () => {
    const tail = source.endsWith('Next') ? '\n\nNext\n' : '\n'
    for (const [breaks, html] of [
      [1, `<p>${word}<br></p>`],
      [2, `<p>${word}<br><br></p>`],
    ] as const) {
      const saved_ = `${saved}\n\n${word}${blank.repeat(breaks)}${tail}`
      expect(
        await edit(`${source}\n`, async (session) => {
          session.caret('Start')
          await session.drop(html)
          if (kind === 'pending')
            await pending(session, {
              saved: saved_,
              typed: `${saved}\n\n${word}${'\\\n'.repeat(breaks)}z${tail}`,
            })
        }),
        html,
      ).toBe(saved_)
    }
  })

test('text read as Markdown spends its final line ending as the terminator, as the explicit Markdown route does', async () => {
  const text = 'def f():\r\n\treturn "雪"\r\n'
  for (const [source, tail] of [
    ['', '\n'],
    ['Start\n', '\n'],
    ['Start\n\nNext\n', '\n\nNext\n'],
  ] as const)
    for (const input of [{ text }, { text, markdown: text }])
      expect(
        await edit(source, async (session) => {
          if (source) session.caret('Start')
          await session.paste(input)
        }),
        JSON.stringify([source, input]),
      ).toBe(
        source
          ? `Startdef f():\nreturn "雪"${tail}`
          : `def f():\nreturn "雪"${tail}`,
      )
})
