import { withInputTimers } from './timing'
import { expect, test } from 'vitest'
import { edit, type Session } from './edit-source'

type Case = [
  name: string,
  source: string,
  body: Parameters<typeof edit>[1],
  saved: string,
]

const enter = (session: Session) => session.key('Enter')

for (const [name, list] of [
  ['bulleted', 'text\n\n    - one\n    - two\n    - three'],
  ['numbered', 'text\n\n    1. one\n    2. two\n    3. three'],
  ['bracketed', 'text\n\n\t1) one\n\t2) two\n\t3) three'],
  ['task', 'text\n\n    - [ ] one\n    - [x] two\n    - [ ] three'],
  ['loose', 'text\n\n    * one\n\n    * two\n\n    * three'],
  ['nested', 'text\n\n    + one\n      + two\n      + four\n    + three'],
  ['partly empty', 'text\n\n    - one\n    - two\n    -\n    - three'],
  ['label-line', '- one\n    - two\n    - three'],
  ['next-line', '\n    - one\n    - two\n    - three'],
  ['quote-ended', 'text\n\n    *  one\n\n       two\n    > three'],
  [
    'code-holding',
    'text\n\n    - one\n\n      ```\n      two\n\n      code\n      ```\n    - three',
  ],
] as const)
  for (const [ending, newline] of [
    ['LF', '\n'],
    ['CRLF', '\r\n'],
  ] as const)
    test(`typing in a footnote with a ${name} list changes only that text (${ending})`, async () => {
      const source = `a[^1]\n\n[^1]: ${list}\n\nend\n`.replaceAll('\n', newline)
      for (const word of ['text', 'one', 'two', 'three'])
        if (source.includes(word))
          expect(
            await edit(source, (session) => {
              session.caret(word)
              session.type('é')
            }),
          ).toBe(source.replace(word, `${word}é`))
    })

const tight = 'a[^1]\n\n[^1]: text\n\n    * one\n    * two\n    * three\n'
const spread = 'a[^1]\n\n[^1]: text\n\n    - one\n\n    - two\n\n    - three\n'

for (const [name, source, body, saved] of [
  [
    'bold on a word',
    tight,
    (session) => {
      session.caret('two')
      session.editor.find('two', 1)
      session.editor.format('bold')
    },
    tight.replace('two', '**two**'),
  ],
  [
    'Enter in a tight list',
    tight,
    (session) => {
      session.caret('one')
      enter(session)
      session.type('new')
    },
    tight.replace('one\n', 'one\n    * new\n'),
  ],
  [
    'Enter in a loose list',
    spread,
    (session) => {
      session.caret('one')
      enter(session)
      session.type('new')
    },
    spread.replace('one\n', 'one\n\n    - new\n'),
  ],
  [
    'moving an item',
    tight,
    (session) => {
      session.caret('three')
      session.editor.moveBlock('up')
    },
    tight.replace('two\n    * three', 'three\n    * two'),
  ],
  [
    'Backspace at a list on the label line',
    '[^1]: - one\n      - two\n\n    > three\n',
    (session) => {
      session.caret('one', 'before')
      session.key('Backspace')
    },
    '[^1]: one\n\n    - two\n\n    > three\n',
  ],
] satisfies Case[])
  test(`${name} in a footnote keeps the rest of its list`, async () => {
    expect(await edit(source, body)).toBe(saved)
  })

// The writer changes a list's marker after another list, which only the whole document shows; `cross-check.ts` compares the two.
test('quoting a list in a footnote after another list saves what the whole document saves', async () => {
  const source = 'a[^1]\n\n- one\n\n[^1]: - two\n    - three\n\nend\n'
  expect(
    await edit(source, (session) => {
      session.caret('two')
      session.editor.format('quote')
    }),
  ).toBe('a[^1]\n\n- one\n\n[^1]: > * two\n    > * three\n\nend\n')
})

test('text composed in a list in a footnote changes only that text', async () => {
  expect(
    await edit(tight, async (session) => {
      const { view } = session
      session.caret('two')
      await withInputTimers(() => {
        view.dom.dispatchEvent(
          new CompositionEvent('compositionstart', { bubbles: true }),
        )
        view.dispatch(
          view.state.tr.insertText('寿司').setMeta('composition', 1),
        )
        view.dom.dispatchEvent(
          new CompositionEvent('compositionend', { bubbles: true }),
        )
      })
    }),
  ).toBe(tight.replace('two', 'two寿司'))
})
