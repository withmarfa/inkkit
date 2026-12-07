import {
  Plugin,
  PluginKey,
  type EditorState,
  type Selection,
} from '@milkdown/kit/prose/state'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import type { EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import { SelectionLayer } from './drawn-selection'

interface Bounds {
  range: Range
  start: Node
  startOffset: number
  end: Node
  endOffset: number
}

const bounds = (range: Range): Bounds => ({
  range,
  start: range.startContainer,
  startOffset: range.startOffset,
  end: range.endContainer,
  endOffset: range.endOffset,
})

/** A DOM range moves to the parent when a decoration or view replaces the nodes under it, so it no longer covers the selected text. */
const unmoved = (painted: Bounds): boolean =>
  painted.range.startContainer === painted.start &&
  painted.range.startOffset === painted.startOffset &&
  painted.range.endContainer === painted.end &&
  painted.range.endOffset === painted.endOffset

const name = 'inkkit-selection'
const activeClass = 'inkkit-selection-active'

interface Span {
  from: number
  to: number
  start: number
  end: number
  index: number
}

function covered(state: EditorState): Span[] {
  const { from, to, empty, visible } = state.selection
  if (empty || !visible) return []
  const text: Span[] = []
  let index = 0
  state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    const start = Math.max(from, pos + 1)
    const end = Math.min(to, pos + node.nodeSize - 1)
    if (end > start)
      text.push({
        from: start,
        to: end,
        start: pos + 1,
        end: pos + node.nodeSize - 1,
        index,
      })
    index++
    return false
  })
  return text
}

// Walking the content containers once avoids ProseMirror's root-to-position scan per paragraph.
function blockContents(view: EditorView): Element[] {
  return Array.from(
    view.dom.querySelectorAll('p,h1,h2,h3,h4,h5,h6,pre,.inkkit-comment-block'),
  )
    .filter((element) => {
      const excluded = element.closest(
        '.ProseMirror-widget,[contenteditable="false"]',
      )
      return !excluded || excluded === view.dom
    })
    .map((element) =>
      element.tagName === 'PRE' &&
      !element.classList.contains('inkkit-literal-markdown')
        ? (element.querySelector(':scope > code') ?? element)
        : element,
    )
}

function matchesBlock(node: ProseNode, content: Element | undefined): boolean {
  if (!content) return false
  switch (node.type.name) {
    case 'paragraph':
      return content.tagName === 'P'
    case 'heading':
      return content.tagName === `H${node.attrs.level}`
    case 'code_block':
      return (
        content.tagName === 'CODE' && content.parentElement?.tagName === 'PRE'
      )
    case 'literal_markdown':
      return content.classList.contains('inkkit-literal-markdown')
    case 'comment_block':
      return content.classList.contains('inkkit-comment-block')
    default:
      return false
  }
}

function blockRange(view: EditorView, span: Span, content: Element): Range {
  const range = view.dom.ownerDocument.createRange()
  range.selectNodeContents(content)
  const children = Array.from(content.childNodes)
  const decoration = (node: Node) =>
    node instanceof Element &&
    (node.classList.contains('ProseMirror-widget') ||
      node.classList.contains('ProseMirror-trailingBreak'))
  const first = children.find((node) => !decoration(node))
  const last = [...children].reverse().find((node) => !decoration(node))
  if (first) range.setStartBefore(first)
  if (last) range.setEndAfter(last)
  if (span.from !== span.start) {
    const start = view.domAtPos(span.from)
    range.setStart(start.node, start.offset)
  }
  if (span.to !== span.end) {
    const end = view.domAtPos(span.to)
    range.setEnd(end.node, end.offset)
  }
  return range
}

// One range for adjacent plain blocks avoids WebKit processing thousands of ranges.
function addBlockRanges(
  highlight: { add(range: Range): unknown },
  view: EditorView,
  spans: Span[],
  contents: Element[],
): void {
  let first: { span: Span; content: Element } | undefined
  let last: { span: Span; content: Element } | undefined
  const flush = () => {
    if (!first || !last) return
    const range = view.dom.ownerDocument.createRange()
    range.setStart(
      first.content.firstChild!,
      first.span.from - first.span.start,
    )
    range.setEnd(last.content.firstChild!, last.span.to - last.span.start)
    highlight.add(range)
    first = last = undefined
  }
  for (const span of spans) {
    const content = contents[span.index]!
    const plain =
      /^(P|H[1-6])$/.test(content.tagName) &&
      content.childNodes.length === 1 &&
      content.firstChild?.nodeType === Node.TEXT_NODE
    if (!plain) {
      flush()
      highlight.add(blockRange(view, span, content))
      continue
    }
    if (last && last.content.nextSibling !== content) flush()
    first ??= { span, content }
    last = { span, content }
  }
  flush()
}

// The host's choice belongs to the view, which outlives loads; a painter is dropped with its last plugin view, which ProseMirror recreates on every state replacement.
const hostActivation = new WeakMap<EditorView, boolean>()

export function setSelectionHostActive(
  view: EditorView,
  active: boolean | null,
): void {
  if (active === null) hostActivation.delete(view)
  else hostActivation.set(view, active)
  Painter.existing(view.dom.ownerDocument)?.sync()
}

function domRange(view: EditorView, span: Span): Range {
  const start = view.domAtPos(span.from)
  const end = view.domAtPos(span.to)
  const range = view.dom.ownerDocument.createRange()
  range.setStart(start.node, start.offset)
  range.setEnd(end.node, end.offset)
  return range
}

function selectionRange(view: EditorView): Range[] {
  const { from, to, empty, visible } = view.state.selection
  if (empty || !visible) return []
  const start = view.domAtPos(from)
  const end = view.domAtPos(to)
  const range = view.dom.ownerDocument.createRange()
  range.setStart(start.node, start.offset)
  range.setEnd(end.node, end.offset)
  return [range]
}

// The engine highlight needs one range for each block.
function blockRanges(view: EditorView): Range[] {
  const spans = covered(view.state)
  if (!spans.length) return []
  const ranges: Range[] = []
  const highlight = { add: (range: Range) => ranges.push(range) }
  const contents = blockContents(view)
  let blocks = 0
  let mapped = true
  view.state.doc.descendants((node) => {
    if (!node.isTextblock) return true
    if (!matchesBlock(node, contents[blocks])) mapped = false
    blocks++
    return false
  })
  if (mapped && contents.length === blocks)
    addBlockRanges(highlight, view, spans, contents)
  else for (const span of spans) highlight.add(domRange(view, span))
  return ranges
}

const rootOf = (view: EditorView) =>
  view.dom.closest<HTMLElement>('.inkkit-root')!

// Keep the `::highlight()` selector check: without the drawn layer, an engine with `Highlight` that cannot style it would hide its own selection and paint none.
const paintable = () =>
  typeof Highlight === 'function' &&
  'highlights' in CSS &&
  CSS.supports(`selector(::highlight(${name}))`)

function focused(view: EditorView): boolean {
  const doc = view.dom.ownerDocument
  const surface = doc.activeElement
  if (
    surface === view.dom ||
    view.dom.contains(surface) ||
    (surface instanceof HTMLTextAreaElement &&
      surface.classList.contains('inkkit-plain') &&
      rootOf(view).contains(surface))
  )
    return true
  const anchor = doc.getSelection()?.anchorNode
  return !view.editable && !!anchor && view.dom.contains(anchor)
}

const sameRange = (a: Range, b: Range) =>
  a.startContainer === b.startContainer &&
  a.startOffset === b.startOffset &&
  a.endContainer === b.endContainer &&
  a.endOffset === b.endOffset

function takesText(element: Element | null): boolean {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement ||
    (element instanceof HTMLElement && element.isContentEditable)
  )
}

/** The editors on one document share one painter and highlight; the owner is the one that last held the selection, painted active only while focused in a focused window. */
class Painter {
  private static readonly all = new WeakMap<Document, Painter>()
  // The root is gone from the page by the time the view is destroyed.
  private readonly views = new Map<EditorView, HTMLElement>()
  private readonly win: Window
  private readonly custom = paintable()
  private owner: EditorView | null = null
  private windowFocused: boolean
  private painted?: {
    owner: EditorView
    doc: ProseNode
    selection: Selection
    ranges: Bounds[]
  }
  private readonly layers = new Map<EditorView, SelectionLayer>()
  private highlighted: Range[] = []

  static existing(doc: Document): Painter | undefined {
    return Painter.all.get(doc)
  }

  static of(doc: Document): Painter {
    let painter = Painter.all.get(doc)
    if (!painter) Painter.all.set(doc, (painter = new Painter(doc)))
    return painter
  }

  private constructor(private readonly doc: Document) {
    this.win = doc.defaultView!
    this.windowFocused = doc.hasFocus()
  }

  add(view: EditorView, drawn: boolean): void {
    if (!this.views.size) this.listen('add')
    this.views.set(view, rootOf(view))
    if (drawn)
      this.layers.set(
        view,
        new SelectionLayer(view, (ranges) => this.repaint(view, ranges)),
      )
    this.sync()
  }

  remove(view: EditorView): void {
    this.views.get(view)?.classList.remove(activeClass)
    this.views.delete(view)
    this.layers.get(view)?.destroy()
    this.layers.delete(view)
    if (this.owner === view) this.owner = null
    this.sync()
    if (!this.views.size) {
      this.listen('remove')
      Painter.all.delete(this.doc)
    }
  }

  take(view: EditorView): void {
    if (
      !this.owner ||
      this.owner === view ||
      focused(view) ||
      !focused(this.owner)
    )
      this.owner = view
    this.sync()
  }

  changed(view: EditorView): void {
    if (this.owner === view) this.sync()
  }

  private readonly onFocusIn = () => {
    for (const view of this.views.keys()) if (focused(view)) this.owner = view
    this.sync()
  }

  private readonly onFocusOut = () => this.sync()

  private readonly onWindow = (event: Event) => {
    this.windowFocused = event.type === 'focus'
    this.sync()
  }

  // The owner keeps its highlight while focus is in another field or the host blurs it; a selection made elsewhere replaces it.
  private readonly onSelectionChange = () => {
    const owner = this.owner
    if (!owner || focused(owner)) return
    const selection = this.doc.getSelection()
    if (!selection?.rangeCount || owner.dom.contains(selection.anchorNode))
      return
    if (selection.isCollapsed && takesText(this.doc.activeElement)) return
    this.owner = null
    this.sync()
  }

  private listen(action: 'add' | 'remove'): void {
    const method = `${action}EventListener` as const
    this.doc[method]('focusin', this.onFocusIn)
    this.doc[method]('focusout', this.onFocusOut)
    this.doc[method]('selectionchange', this.onSelectionChange)
    this.win[method]('focus', this.onWindow)
    this.win[method]('blur', this.onWindow)
  }

  // Each render of a drawn selection returns the text behind opaque backgrounds near the screen, so the highlight holds those and no others.
  private highlight(ranges: Range[]): void {
    this.highlighted = ranges
    if (!this.custom) return
    if (ranges.length) {
      const highlight = new Highlight()
      for (const range of ranges) highlight.add(range)
      CSS.highlights.set(name, highlight)
    } else CSS.highlights.delete(name)
  }

  private repaint(view: EditorView, ranges: Range[]): void {
    const held = this.highlighted
    if (
      this.owner !== view ||
      (ranges.length === held.length &&
        ranges.every((range, index) => sameRange(range, held[index]!)))
    )
      return
    this.highlight(ranges)
  }

  sync(): void {
    for (const [view, root] of this.views)
      root.classList.toggle(
        activeClass,
        (hostActivation.get(view) ?? this.windowFocused) && focused(view),
      )
    if (!this.custom && !this.layers.size) return
    const { owner } = this
    if (
      owner &&
      this.painted?.owner === owner &&
      this.painted.doc === owner.state.doc &&
      this.painted.selection.eq(owner.state.selection) &&
      this.painted.ranges.every(unmoved)
    )
      return
    for (const [view, layer] of this.layers) if (view !== owner) layer.clear()
    const layer = owner && this.layers.get(owner)
    if (owner && layer?.reuse(owner)) {
      const ranges = selectionRange(owner)
      layer.hold(ranges)
      this.painted = {
        owner,
        doc: owner.state.doc,
        selection: owner.state.selection,
        ranges: ranges.map(bounds),
      }
      return
    }
    const ranges = owner
      ? layer
        ? selectionRange(owner)
        : blockRanges(owner)
      : []
    if (!owner || !ranges.length) {
      this.highlight([])
      if (owner) this.layers.get(owner)?.clear()
      this.painted = undefined
      return
    }
    this.highlight(layer ? layer.draw(ranges) : ranges)
    this.painted = {
      owner,
      doc: owner.state.doc,
      selection: owner.state.selection,
      ranges: ranges.map(bounds),
    }
  }
}

export const selectionPlugin = (drawn: boolean) =>
  $prose(() => {
    const key = new PluginKey<number>('selection')
    return new Plugin<number>({
      key,
      state: {
        init: () => 0,
        apply: (tr, count) => (tr.selectionSet ? count + 1 : count),
      },
      props:
        drawn || paintable()
          ? { attributes: { class: 'inkkit-painted-selection' } }
          : {},
      view(view) {
        const painter = Painter.of(view.dom.ownerDocument)
        painter.add(view, drawn)
        return {
          update(view, previous) {
            if (key.getState(view.state) !== key.getState(previous))
              painter.take(view)
            else painter.changed(view)
          },
          destroy: () => painter.remove(view),
        }
      },
    })
  })
