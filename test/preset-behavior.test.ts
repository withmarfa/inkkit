import { expect, test } from 'vitest'
import { TextSelection } from '@milkdown/kit/prose/state'
import { edit } from './edit-source'

test('a break typed at the end of a table cell is saved', async () => {
  const saved = await edit(
    '| a | b |\n| - | - |\n| c | d |\n',
    ({ caret, key }) => {
      caret('c')
      key('Enter', { shiftKey: true })
    },
  )
  expect(saved).toBe('| a | b |\n| - | - |\n| c<br /> | d |\n')
})

test('Enter in an empty paragraph inside a callout adds a paragraph and keeps the callout whole', async () => {
  const source = '> [!NOTE]\n> Body\n>\n> <br />\n>\n> More\n'
  const saved = await edit(source, ({ view, key }) => {
    let at = -1
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' && node.content.size === 0)
        at = pos + 1
      return at < 0
    })
    expect(at).toBeGreaterThan(0)
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, at)),
    )
    key('Enter')
  })
  expect(saved).toBe('> [!NOTE]\n> Body\n>\n> <br />\n>\n> <br />\n>\n> More\n')
})

for (const [name, body] of [
  ['before its last paragraph', 'one\n\n    two\n'],
  ['before its list', 'one\n\n    - two\n    - three\n'],
  ['between its paragraphs', 'zero\n\n    one\n\n    two\n'],
] as const)
  for (const newline of ['\n', '\r\n'])
    test(`Enter in a footnote's empty paragraph ${name} keeps the footnote whole (${JSON.stringify(newline)})`, async () => {
      const source = `a[^1]\n\n[^1]: ${body}\nafter\n`
      const saved = await edit(
        source.replaceAll('\n', newline),
        ({ caret, key, type }) => {
          caret('one')
          key('Enter')
          key('Enter')
          type('new')
        },
      )
      expect(saved).toBe(
        source
          .replace('one\n', 'one\n\n    <br />\n\n    new\n')
          .replaceAll('\n', newline),
      )
    })

test('Enter in an empty last paragraph of a footnote leaves the footnote', async () => {
  const source = 'a[^1]\n\n[^1]: one\n\n    two\n\nafter\n'
  expect(
    await edit(source, ({ caret, key, type }) => {
      caret('two')
      key('Enter')
      key('Enter')
      type('new')
    }),
  ).toBe(source.replace('two\n', 'two\n\nnew\n'))
})

for (const [source, typed, expected] of [
  ['word\n', '~~abc~~', 'word\\~\\~abc\\~\\~\n'],
  ['word\r\n', '~abc~d', 'word\\~abc\\~d\r\n'],
  ['é\n', '~~abc~~', 'é~~abc~~\n'],
  ['from\n', ' ~5 to ~6, ~/x', 'from ~5 to ~6, ~/x\n'],
] as const)
  test(`tildes typed as ${JSON.stringify(typed)} after ${JSON.stringify(source)} read back as shown`, async () => {
    expect(
      await edit(source, ({ caret, type }) => {
        caret(source.trim())
        type(typed)
      }),
    ).toBe(expected)
  })
