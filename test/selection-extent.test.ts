import { ctxOf, withFacade } from './editor-access'
import { expect, test } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { SelectionRange, TextSelection } from '@milkdown/kit/prose/state'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { setTextblockType } from '../src/block-conversion'
import { caretState } from '../src/editor-selection'

const blocks = 200
const text = Array.from({ length: blocks }, (_, index) =>
  index === 0
    ? 'Start *with emphasis* here.'
    : index === blocks - 1
      ? 'End with **bold** here.'
      : `Paragraph ${index} of the note.`,
).join('\n\n')

function watch(doc: ProseNode): { visits: () => number; reset: () => void } {
  let visited = 0
  const nodesBetween = doc.nodesBetween.bind(doc)
  doc.nodesBetween = (from, to, callback, start) =>
    nodesBetween(
      from,
      to,
      (node, pos, parent, index) => {
        visited += 1
        return callback(node, pos, parent, index)
      },
      start,
    )
  const descendants = doc.descendants.bind(doc)
  doc.descendants = (callback) =>
    descendants((node, pos, parent, index) => {
      visited += 1
      return callback(node, pos, parent, index)
    })
  return {
    visits: () => visited,
    reset: () => {
      visited = 0
    },
  }
}

test('a one-character selection change does not read the whole note', () =>
  withFacade(text, (editor) => {
    const view = ctxOf(editor).get(editorViewCtx)
    const doc = view.state.doc
    const end = doc.content.size
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(doc, 1, end - 2)),
    )
    const wide = editor.commandState()
    expect(wide.caret.marks).toContain('italic')
    expect(wide.caret.marks).toContain('bold')
    const prototype = Object.getPrototypeOf(doc) as ProseNode
    const size = Object.getOwnPropertyDescriptor(prototype, 'nodeSize')
    let paragraphs = 0
    Object.defineProperty(prototype, 'nodeSize', {
      configurable: true,
      get(this: ProseNode) {
        if (this.isTextblock && this.type.name === 'paragraph') paragraphs += 1
        return size!.get!.call(this)
      },
    })
    try {
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(doc, 1, end - 1)),
      )
      paragraphs = 0
      editor.commandState()
      expect(paragraphs).toBeLessThan(10)
    } finally {
      Object.defineProperty(prototype, 'nodeSize', size!)
    }
    const seen = watch(doc)
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(doc, 1, end - 2)),
    )
    seen.reset()
    const shrunk = editor.commandState()
    expect(shrunk.caret.marks).toEqual(wide.caret.marks)
    expect(seen.visits()).toBeLessThan(80)
    const first = TextSelection.create(doc, 1, doc.child(0).nodeSize - 1)
    view.dispatch(view.state.tr.setSelection(first))
    const opening = editor.commandState()
    expect(opening.caret.marks).toContain('italic')
    expect(opening.caret.marks).not.toContain('bold')
  }))

test('shrinking past the first link keeps the next link address', () =>
  withFacade(
    [
      'See [one](https://example.com/one) now.',
      'Then [two](https://example.com/two) next.',
      'And [three](https://example.com/three) last.',
    ].join('\n\n'),
    (editor) => {
      const view = ctxOf(editor).get(editorViewCtx)
      const doc = view.state.doc
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(doc, 1, doc.content.size - 1),
        ),
      )
      expect(editor.commandState().caret.href).toBe('https://example.com/one')
      const second = doc.child(1)
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(
            doc,
            doc.child(0).nodeSize + 1,
            doc.content.size - 1,
          ),
        ),
      )
      expect(editor.commandState().caret.href).toBe('https://example.com/two')
      expect(second.type.name).toBe('paragraph')
    },
  ))

test('moving past the end of a link drops its address', () =>
  withFacade(
    'See [one](https://example.com/one) and [two](https://example.com/two).',
    (editor) => {
      const view = ctxOf(editor).get(editorViewCtx)
      const doc = view.state.doc
      const linkEnds: number[] = []
      doc.descendants((node, pos) => {
        if (node.isText && node.marks.some((mark) => mark.type.name === 'link'))
          linkEnds.push(pos + node.nodeSize)
      })
      expect(linkEnds).toHaveLength(2)
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(doc, linkEnds[0]! - 1, doc.content.size - 1),
        ),
      )
      expect(editor.commandState().caret.href).toBe('https://example.com/one')
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(doc, linkEnds[0]!, doc.content.size - 1),
        ),
      )
      expect(editor.commandState().caret.href).toBe('https://example.com/two')
    },
  ))

test('a one-character change inside a long quote does not read every paragraph', () =>
  withFacade(
    Array.from({ length: 199 }, (_, index) => `> Paragraph ${index}.`).join(
      '\n>\n',
    ) + '\n>\n> Paragraph 199. **xy**',
    (editor) => {
      const view = ctxOf(editor).get(editorViewCtx)
      const doc = view.state.doc
      let start = 0
      let plainEnd = 0
      let boldEnd = 0
      doc.descendants((node, pos) => {
        if (node.type.name === 'paragraph' && !start) start = pos + 1
        if (!node.isText) return
        if (node.marks.some((mark) => mark.type.name === 'strong'))
          boldEnd = pos + node.nodeSize
        else if (node.text?.includes('Paragraph 199'))
          plainEnd = pos + node.nodeSize
      })
      expect(boldEnd).toBeGreaterThan(plainEnd)
      expect(plainEnd).toBeGreaterThan(start)
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(doc, start, plainEnd)),
      )
      expect(editor.commandState().caret.marks).not.toContain('bold')
      const quote = doc.firstChild!
      expect(quote.type.name).toBe('blockquote')
      const prototype = Object.getPrototypeOf(doc) as ProseNode
      const size = Object.getOwnPropertyDescriptor(prototype, 'nodeSize')
      const readChild = quote.child.bind(quote)
      let paragraphs = 0
      let quoteChildren = 0
      Object.defineProperty(prototype, 'nodeSize', {
        configurable: true,
        get(this: ProseNode) {
          if (this.isTextblock && this.type.name === 'paragraph')
            paragraphs += 1
          return size!.get!.call(this)
        },
      })
      quote.child = (index: number) => {
        quoteChildren += 1
        return readChild(index)
      }
      try {
        view.dispatch(
          view.state.tr.setSelection(TextSelection.create(doc, start, boldEnd)),
        )
        paragraphs = 0
        quoteChildren = 0
        const reported = caretState(view.state)
        expect(reported.marks).toContain('bold')
        expect(paragraphs).toBeLessThan(10)
        expect(quoteChildren).toBeLessThan(10)
        view.dispatch(
          view.state.tr.setSelection(
            TextSelection.create(doc, start, boldEnd - 1),
          ),
        )
        quoteChildren = 0
        const shrunk = caretState(view.state)
        expect(shrunk.marks).toContain('bold')
        expect(quoteChildren).toBe(0)
      } finally {
        Object.defineProperty(prototype, 'nodeSize', size!)
        quote.child = readChild
      }
    },
  ))

test('a code block command maps later ranges after a link expands', () =>
  withFacade(
    'See [one](https://example.com/one).\n\nMiddle.\n\nLast.\n',
    (editor) => {
      const view = ctxOf(editor).get(editorViewCtx)
      const doc = view.state.doc
      const paragraphs: number[] = []
      doc.forEach((node, offset) => {
        if (node.type.name === 'paragraph') paragraphs.push(offset)
      })
      expect(paragraphs).toHaveLength(3)
      const span = (pos: number) => {
        const node = doc.nodeAt(pos)!
        return new SelectionRange(
          doc.resolve(pos + 1),
          doc.resolve(pos + node.nodeSize - 1),
        )
      }
      const selection = TextSelection.create(
        doc,
        paragraphs[0]! + 1,
        paragraphs[0]! + 2,
      )
      ;(selection as unknown as { ranges: SelectionRange[] }).ranges = [
        span(paragraphs[0]!),
        span(paragraphs[2]!),
      ]
      view.dispatch(view.state.tr.setSelection(selection))
      const command = setTextblockType(
        ctxOf(editor),
        view.state.schema.nodes.code_block!,
      )
      expect(
        command(view.state, (transaction) => view.dispatch(transaction)),
      ).toBe(true)
      const types: string[] = []
      view.state.doc.forEach((node) => types.push(node.type.name))
      expect(types).toEqual(['code_block', 'paragraph', 'code_block'])
    },
  ))

test('setting a text block applies to every selected range', () =>
  withFacade('# One\n\n# Two\n\n# Three\n', (editor) => {
    const view = ctxOf(editor).get(editorViewCtx)
    const doc = view.state.doc
    const headings: number[] = []
    doc.descendants((node, pos) => {
      if (node.type.name === 'heading') headings.push(pos)
    })
    expect(headings).toHaveLength(3)
    const span = (pos: number) => {
      const node = doc.nodeAt(pos)!
      return new SelectionRange(
        doc.resolve(pos + 1),
        doc.resolve(pos + node.nodeSize - 1),
      )
    }
    const selection = TextSelection.create(
      doc,
      headings[0]! + 1,
      headings[0]! + doc.nodeAt(headings[0]!)!.nodeSize - 1,
    )
    ;(selection as unknown as { ranges: SelectionRange[] }).ranges = [
      span(headings[0]!),
      span(headings[2]!),
    ]
    view.dispatch(view.state.tr.setSelection(selection))
    const command = setTextblockType(
      ctxOf(editor),
      view.state.schema.nodes.paragraph!,
    )
    expect(
      command(view.state, (transaction) => view.dispatch(transaction)),
    ).toBe(true)
    const types: string[] = []
    view.state.doc.forEach((node) => {
      if (node.type.name === 'heading' || node.type.name === 'paragraph')
        types.push(node.type.name)
    })
    expect(types).toEqual(['paragraph', 'heading', 'paragraph'])
  }))
