import { afterEach, expect, test } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { Node as ProseNode } from '@milkdown/kit/prose/model'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { InkKitEditor, type KeyInput } from '../src/index'
import { ctxOf } from './editor-access'

const mounted: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const close of mounted.splice(0)) await close()
})

async function open(text: string) {
  const root = document.createElement('div')
  document.body.append(root)
  const editor = await InkKitEditor.mount(
    root,
    {
      changed() {},
      copy: copied.push.bind(copied),
    },
    {
      files: {
        resolve: async (reference) => ({
          kind: 'file',
          label: reference.target,
        }),
        contextMenu() {},
      },
      wikiLinks: { open() {}, resolve: () => undefined },
    },
  )
  mounted.push(async () => {
    await editor.destroy()
    root.remove()
  })
  editor.loadDocument({
    documentId: 'walks',
    generation: 1,
    format: 'md',
    text,
  })
  const view = ctxOf(editor).get(editorViewCtx)
  return { editor, view, root }
}

const copied: string[] = []
const generation = (editor: InkKitEditor) => editor.snapshot().generation
const key = (editor: InkKitEditor, input: KeyInput) =>
  editor.keyDown(input, generation(editor))
const saved = (editor: InkKitEditor) => editor.snapshot().text

function find(view: EditorView, text: string, offset = 0) {
  let found = -1
  view.state.doc.descendants((node, pos) => {
    if (found >= 0 || !node.isTextblock) return found < 0
    const at = node.textContent.indexOf(text)
    if (at >= 0) found = pos + 1 + at + offset
    return false
  })
  expect(found, `"${text}" in the document`).toBeGreaterThanOrEqual(0)
  return found
}

const caret = (view: EditorView, at: number) =>
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, at)),
  )
const place = (view: EditorView, text: string, offset = 0) =>
  caret(view, find(view, text, offset))

function press(editor: InkKitEditor, view: EditorView, input: KeyInput) {
  key(editor, input)
  settle(view)
}

// The preset skips numbering for a transaction that carries meta, as an editing key's does, and repairs it at the next plain one.
const settle = (view: EditorView) => caret(view, view.state.selection.from)

function labels(view: EditorView) {
  const found: string[] = []
  view.state.doc.descendants((node) => {
    if (node.type.name === 'list_item') found.push(String(node.attrs.label))
  })
  return found
}

// Counts walks that start at the document node and cover all of it, through `descendants`, `nodesBetween` or `textBetween`. `forEach` is not counted: it visits only the top-level blocks, and ProseMirror's own decoration update calls it.
function countWalks() {
  const proto = ProseNode.prototype
  const state = { walks: 0 }
  const original = {
    descendants: proto.descendants,
    nodesBetween: proto.nodesBetween,
    textBetween: proto.textBetween,
  }
  const hook = (
    name: keyof typeof original,
    covers: (node: ProseNode, args: number[]) => boolean,
  ) => {
    const real = original[name] as (...args: unknown[]) => unknown
    ;(proto as unknown as Record<string, unknown>)[name] = function (
      this: ProseNode,
      ...args: unknown[]
    ) {
      if (this.type.name === 'doc' && covers(this, args as number[]))
        state.walks++
      return real.apply(this, args)
    }
  }
  hook('descendants', () => true)
  hook(
    'nodesBetween',
    (node, [from = 0, to = 0]) => from === 0 && to >= node.content.size,
  )
  hook(
    'textBetween',
    (node, [from = 0, to = 0]) => from === 0 && to >= node.content.size,
  )
  return {
    state,
    restore() {
      Object.assign(proto, original)
    },
  }
}

const everything = [
  '---\ntitle: Note\n---',
  '> [!note] Callout\n> inside',
  'Link [[Other]], file ![[a.png]], note[^1] and %%hidden%%.\n\n[^1]: The footnote.',
  '# Title',
  '1. one\n2. two\n   1. inner\n   2. deeper',
  '```js\nconst x = 1\n```',
  '```mermaid\ngraph TD; A-->B\n```',
  '> quoted\n>\n> ```\n> code\n> ```',
  '- bullet\n- list',
  '| a | b |\n| - | - |\n| 1 | 2 |',
  'para',
].join('\n\n')

test('a selection-only transaction walks no whole document, and an edit does', async () => {
  const { view } = await open(everything)
  const targets = [
    find(view, 'para', 1),
    find(view, 'quoted', 2),
    find(view, 'bullet', 3),
  ]
  const counter = countWalks()
  try {
    caret(view, targets[0]!)
    counter.state.walks = 0
    for (const at of targets) caret(view, at)
    view.dispatch(view.state.tr.scrollIntoView())
    view.dispatch(view.state.tr.setMeta('inkkit-test', true))
    view.updateState(view.state)
    expect(counter.state.walks).toBe(0)
    view.dispatch(view.state.tr.insertText('!', view.state.selection.from))
    expect(counter.state.walks).toBeGreaterThan(0)
  } finally {
    counter.restore()
  }
})

test('numbers are repaired by the first plain transaction after an edit that carried meta, and by no later one', async () => {
  const { editor, view } = await open(numbered(['a', 'b']))
  place(view, 'a', 1)
  key(editor, { key: 'Enter' })
  expect(labels(view)).toEqual(['1.', '1.', '2.'])
  const counter = countWalks()
  try {
    settle(view)
    const repair = counter.state.walks
    expect(repair).toBeGreaterThan(0)
    settle(view)
    settle(view)
    expect(counter.state.walks).toBe(repair)
  } finally {
    counter.restore()
  }
  expect(labels(view)).toEqual(['1.', '2.', '3.'])
})

test('a previewed edit on a state that is never shown does not cancel a pending repair', async () => {
  const { editor, view } = await open(numbered(['a', 'b', 'c']))
  place(view, 'a', 1)
  key(editor, { key: 'Enter' })
  expect(labels(view)).toEqual(['1.', '1.', '2.', '3.'])
  view.state.apply(view.state.tr.insertText('q', 1, 1))
  settle(view)
  settle(view)
  expect(labels(view)).toEqual(['1.', '2.', '3.', '4.'])
})

const numbered = (items: string[]) =>
  items.map((text, index) => `${index + 1}. ${text}`).join('\n') + '\n'

test('numbers follow an inserted item', async () => {
  const { editor, view } = await open(numbered(['a', 'b', 'c']))
  place(view, 'a', 1)
  press(editor, view, { key: 'Enter' })
  expect(labels(view)).toEqual(['1.', '2.', '3.', '4.'])
})

test('numbers close up after a deleted item', async () => {
  const { editor, view } = await open(numbered(['a', 'b', 'c']))
  view.dispatch(view.state.tr.delete(...itemRange(view, 1)))
  expect(labels(view)).toEqual(['1.', '2.'])
})

function itemRange(view: EditorView, index: number): [number, number] {
  const items: Array<[number, number]> = []
  view.state.doc.descendants((node, pos) => {
    if (node.type.name === 'list_item') items.push([pos, pos + node.nodeSize])
    return node.type.name !== 'list_item'
  })
  return items[index]!
}

test('numbers follow items joined and split', async () => {
  const { editor, view } = await open(numbered(['a', 'b', 'c']))
  place(view, 'b', 0)
  press(editor, view, { key: 'Backspace' })
  expect(labels(view)).toEqual(['1.', '2.'])
  place(view, 'a', 1)
  press(editor, view, { key: 'Enter' })
  expect(labels(view)).toEqual(['1.', '2.', '3.'])
})

test('a nested ordered list numbers on its own', async () => {
  const { editor, view } = await open('1. a\n2. b\n   1. x\n   2. y\n3. c\n')
  place(view, 'x', 1)
  press(editor, view, { key: 'Enter' })
  expect(labels(view)).toEqual(['1.', '2.', '1.', '2.', '3.', '3.'])
  place(view, 'b', 1)
  press(editor, view, { key: 'Enter' })
  expect(labels(view).filter((label) => label === '4.')).toHaveLength(1)
})

test('a list that starts at another number keeps counting from it', async () => {
  const { editor, view } = await open('3. a\n4. b\n5. c\n')
  expect(labels(view)).toEqual(['3.', '4.', '5.'])
  place(view, 'a', 1)
  press(editor, view, { key: 'Enter' })
  expect(labels(view)).toEqual(['3.', '4.', '5.', '6.'])
})

test('a list written with parentheses numbers like any other', async () => {
  const { editor, view } = await open('1) a\n2) b\n')
  place(view, 'a', 1)
  press(editor, view, { key: 'Enter' })
  expect(labels(view)).toEqual(['1.', '2.', '3.'])
})

test('an unedited document saves the bytes it loaded', async () => {
  const text = '1. a\n1. b\n1. c\n\n7) x\n9) y\n\n- p\n- q\n'
  const { editor, view } = await open(text)
  place(view, 'b', 0)
  place(view, 'x', 1)
  expect(saved(editor)).toBe(text)
})

test('numbers are repaired after undo and redo', async () => {
  const { editor, view } = await open(numbered(['a', 'b', 'c']))
  place(view, 'a', 1)
  press(editor, view, { key: 'Enter' })
  editor.undo(generation(editor))
  settle(view)
  expect(labels(view)).toEqual(['1.', '2.', '3.'])
  editor.redo(generation(editor))
  settle(view)
  expect(labels(view)).toEqual(['1.', '2.', '3.', '4.'])
})

test('a bullet list whose first item is ordered becomes an ordered list', async () => {
  const { view } = await open('- a\n- b\n')
  const items: number[] = []
  view.state.doc.descendants((node, pos) => {
    if (node.type.name === 'list_item') items.push(pos)
  })
  view.dispatch(
    view.state.tr.setNodeMarkup(items[0]!, undefined, {
      ...view.state.doc.nodeAt(items[0]!)!.attrs,
      listType: 'ordered',
    }),
  )
  const list = view.state.doc.firstChild!
  expect(list.type.name).toBe('ordered_list')
  expect(labels(view)).toEqual(['1.', '2.'])
})

const copyButtons = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLButtonElement>('button.inkkit-copy'),
]

test('code blocks show a copy button after load, add, delete, undo and redo', async () => {
  const { editor, view, root } = await open('para\n\n```\nfirst\n```\n')
  expect(copyButtons(root)).toHaveLength(1)
  place(view, 'para', 4)
  editor.insertText('\n', generation(editor))
  const before = view.state.doc.childCount
  view.dispatch(
    view.state.tr.insert(
      view.state.doc.content.size,
      view.state.schema.nodes.code_block!.create(
        null,
        view.state.schema.text('second'),
      ),
    ),
  )
  expect(view.state.doc.childCount).toBeGreaterThan(before)
  expect(copyButtons(root)).toHaveLength(2)
  editor.undo(generation(editor))
  expect(copyButtons(root)).toHaveLength(1)
  editor.redo(generation(editor))
  expect(copyButtons(root)).toHaveLength(2)
  let first = -1
  view.state.doc.descendants((node, pos) => {
    if (first < 0 && node.type.name === 'code_block') first = pos
    return first < 0
  })
  view.dispatch(
    view.state.tr.delete(first, first + view.state.doc.nodeAt(first)!.nodeSize),
  )
  expect(copyButtons(root)).toHaveLength(1)
})

test('a copy button copies the text as it is now, in a quote and a list too', async () => {
  const { view, root } = await open(
    '```\none\n```\n\n> ```\n> two\n> ```\n\n- ```\n  three\n  ```\n',
  )
  const buttons = copyButtons(root)
  expect(buttons).toHaveLength(3)
  place(view, 'two', 3)
  view.dispatch(view.state.tr.insertText(' edited'))
  place(view, 'three', 5)
  view.dispatch(view.state.tr.insertText(' edited'))
  place(view, 'one', 3)
  view.dispatch(view.state.tr.insertText(' edited'))
  copied.length = 0
  for (const button of copyButtons(root)) button.click()
  expect(copied).toEqual(['one edited', 'two edited', 'three edited'])
})
