import { expect, test } from 'vitest'
import { edit } from './edit-source'

for (const [name, source, words] of [
  ['last in a nested list', '- a\n  - b\n  -\n', ['a', 'b']],
  ['between nested items', '+ a\n  + b\n  +\n  + c\n', ['a', 'b', 'c']],
  ['in a nested numbered list', '1. a\n   1) b\n   2)\n', ['a', 'b']],
  ['followed by a space', '* a\n  * b\n  * \n', ['a', 'b']],
  ['in a loose nested list', '- a\n\n  - b\n\n  -\n', ['a', 'b']],
  ['first in a quoted list', '> -\n> - b\n', ['b']],
  ['in a quoted list', '> a\n>\n> - b\n> -\n', ['a', 'b']],
  ['in a callout', '> [!note] T\n> - b\n> -\n', ['b']],
  ['in a CRLF document', '- a\r\n  - b\r\n  -\r\n', ['a', 'b']],
] as const)
  test(`typing beside an empty item ${name} keeps its bare marker`, async () => {
    for (const word of words)
      expect(
        await edit(source, (session) => {
          session.caret(word)
          session.type('é')
        }),
      ).toBe(source.replace(word, `${word}é`))
  })

for (const [name, source, body, saved] of [
  [
    'Enter writes the new empty item as a break',
    '- a\n  - b\n  -\n  - c\n',
    (session) => {
      session.caret('c')
      session.key('Enter')
    },
    '- a\n  - b\n  -\n  - c\n  - <br />\n',
  ],
  [
    'an empty item is renumbered when a sibling moves above it',
    '1. a\n   1. b\n   2.\n   3. c\n',
    (session) => {
      session.caret('c')
      session.editor.moveBlock('up')
    },
    '1. a\n   1. b\n   2. c\n   3.\n',
  ],
  [
    'a bare marker that would underline the text before it is written out',
    '- a\n  - b\n  -\n',
    (session) => {
      session.caret('a')
      session.key('Delete')
    },
    '- ab\n  - <br />\n',
  ],
] satisfies [string, string, Parameters<typeof edit>[1], string][])
  test(name, async () => {
    expect(await edit(source, body)).toBe(saved)
  })
