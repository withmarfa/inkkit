import { expect, test } from 'vitest'
import { TextSelection } from '@milkdown/kit/prose/state'
import { edit } from './edit-source'

test('a trailing spacer paragraph is written and read back unchanged', async () => {
  for (const source of ['a\n\n<br />\n', 'a\n\n<br />\n\n<br />\n']) {
    expect(await edit(source, () => {})).toBe(source)
  }
})

test('Enter at the end of the last paragraph saves a spacer line that reloads as one paragraph', async () => {
  const saved = await edit('a\n', ({ caret, key }) => {
    caret('a')
    key('Enter')
  })
  expect(saved).toBe('a\n\n<br />\n')
})

test('a table cell keeps its final break', async () => {
  const source = '| a<br /> | b |\n| - | - |\n| c | d |\n'
  expect(await edit(source, () => {})).toBe(source)
})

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
