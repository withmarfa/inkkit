import type { EditorView } from '@milkdown/kit/prose/view'

/* WebKit paints a selection a full line tall under a loose line height, as it does the caret (see `drawn-caret.ts`), so this layer draws one text-centred bar per visual line, as CodeMirror's drawn selection does. */

const hostClass = 'inkkit-overlay-host'
const layerClass = 'inkkit-selection-layer'

interface Bar {
  left: number
  right: number
  top: number
  bottom: number
}

interface Piece extends Bar {
  block: Element
  textTop: number
  textBottom: number
}

export function* textPieces(range: Range): Generator<Range> {
  const root = range.commonAncestorContainer
  const doc = root.ownerDocument ?? (root as Document)
  if (root.nodeType === Node.TEXT_NODE) {
    yield range
    return
  }
  // A walk from the root would pass every earlier text node for each range, and a selection can split into many ranges.
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const start = range.startContainer
  let node: Text | null
  if (start.nodeType === Node.TEXT_NODE) {
    walker.currentNode = start
    node = start as Text
  } else {
    const next = start.childNodes[range.startOffset]
    if (next) {
      walker.currentNode = next
      node =
        next.nodeType === Node.TEXT_NODE
          ? (next as Text)
          : (walker.nextNode() as Text | null)
    } else {
      let last: Node = start
      while (last.lastChild) last = last.lastChild
      walker.currentNode = last
      node = walker.nextNode() as Text | null
    }
  }
  while (node) {
    if (range.intersectsNode(node)) {
      const piece = doc.createRange()
      piece.setStart(
        node,
        node === range.startContainer ? range.startOffset : 0,
      )
      piece.setEnd(
        node,
        node === range.endContainer ? range.endOffset : node.length,
      )
      if (!piece.collapsed) yield piece
    } else if (
      range.comparePoint(node, 0) > 0 // past the end of the range
    )
      return
    node = walker.nextNode() as Text | null
  }
}

function bars(pieces: Piece[]): Bar[] {
  const lines: {
    block: Element
    top: number
    bottom: number
    textTop: number
    textBottom: number
    pieces: Bar[]
  }[] = []
  for (const piece of pieces) {
    const line = lines.find(
      (candidate) =>
        candidate.block === piece.block &&
        piece.textTop < candidate.textBottom &&
        piece.textBottom > candidate.textTop,
    )
    if (line) {
      line.top = Math.min(line.top, piece.top)
      line.bottom = Math.max(line.bottom, piece.bottom)
      line.textTop = Math.min(line.textTop, piece.textTop)
      line.textBottom = Math.max(line.textBottom, piece.textBottom)
      line.pieces.push(piece)
    } else
      lines.push({
        block: piece.block,
        top: piece.top,
        bottom: piece.bottom,
        textTop: piece.textTop,
        textBottom: piece.textBottom,
        pieces: [piece],
      })
  }
  const out: Bar[] = []
  for (const line of lines) {
    line.pieces.sort((a, b) => a.left - b.left)
    let current: Bar | undefined
    for (const piece of line.pieces) {
      if (current && piece.left <= current.right + 1)
        current.right = Math.max(current.right, piece.right)
      else {
        current = {
          left: piece.left,
          right: piece.right,
          top: line.top,
          bottom: line.bottom,
        }
        out.push(current)
      }
    }
  }
  return out
}

// Top-level blocks stack in document order, so two bisections find the run that reaches [top, bottom]. A block with no box, such as a folded one, does not decide a probe, and the hidden tail after the last block with a box is skipped once, not on every probe.
function blocksReaching(
  root: Element,
  top: number,
  bottom: number,
): { first: number; end: number } {
  const children = root.children
  const boxed = (index: number) => children[index]!.getClientRects().length > 0
  let last = children.length
  while (last > 0 && !boxed(last - 1)) last--
  const rectAt = (index: number, limit: number) => {
    for (let at = index; at < limit; at++)
      if (boxed(at)) return { at, rect: children[at]!.getBoundingClientRect() }
    return undefined
  }
  const bisect = (before: (rect: DOMRect) => boolean): number => {
    let low = 0
    let high = last
    while (low < high) {
      const middle = (low + high) >> 1
      const found = rectAt(middle, high)
      if (!found) high = middle
      else if (before(found.rect)) low = found.at + 1
      else high = middle
    }
    return low
  }
  return {
    first: bisect((rect) => rect.bottom < top),
    end: bisect((rect) => rect.top <= bottom),
  }
}

function clipTo(
  range: Range,
  root: Element,
  { first, end }: { first: number; end: number },
): Range | undefined {
  if (first >= end) return undefined
  const clipped = range.cloneRange()
  if (range.comparePoint(root, first) > 0) return undefined
  if (range.comparePoint(root, end) < 0) return undefined
  if (range.comparePoint(root, first) === 0) clipped.setStart(root, first)
  if (range.comparePoint(root, end) === 0) clipped.setEnd(root, end)
  return clipped
}

interface Coverage {
  doc: EditorView['state']['doc']
  first: number
  end: number
  from: number
  to: number
}

function visibleBand(
  view: EditorView,
): { top: number; bottom: number } | undefined {
  const win = view.dom.ownerDocument.defaultView
  if (!win) return undefined
  const margin = win.innerHeight
  return { top: -margin, bottom: win.innerHeight + margin }
}

function windowEdges(
  view: EditorView,
  first: number,
  end: number,
): { from: number; to: number } | undefined {
  const children = view.dom.children
  const start = children[first]
  if (!start || first >= end) return undefined
  try {
    const from = view.posAtDOM(start, 0)
    const to =
      end < children.length
        ? view.posAtDOM(children[end]!, 0)
        : view.state.doc.content.size
    return to < from ? undefined : { from, to }
  } catch {
    return undefined
  }
}

export class SelectionLayer {
  private readonly layer: HTMLElement
  private ranges: Range[] = []
  private frame = 0
  private readonly resize: ResizeObserver | undefined
  private readonly doc: Document
  private coverage: Coverage | undefined
  private edges:
    | {
        doc: Coverage['doc']
        first: number
        end: number
        from: number
        to: number
      }
    | undefined

  constructor(
    private readonly view: EditorView,
    private readonly fallback: (ranges: Range[]) => void,
  ) {
    this.doc = view.dom.ownerDocument
    this.layer = this.doc.createElement('div')
    this.layer.className = layerClass
    this.layer.setAttribute('aria-hidden', 'true')
    const host = view.dom.parentElement
    host?.classList.add(hostClass)
    host?.insertBefore(this.layer, host.firstChild)
    const win = this.doc.defaultView
    this.resize = win?.ResizeObserver
      ? new win.ResizeObserver(() => this.schedule())
      : undefined
    this.resize?.observe(view.dom)
    this.doc.addEventListener('scroll', this.schedule, true)
  }

  private readonly schedule = (): void => {
    if (this.frame || !this.ranges.length) return
    const win = this.doc.defaultView
    if (!win) return
    this.frame = win.requestAnimationFrame(() => {
      this.frame = 0
      const ranges = this.render()
      if (this.ranges.length) this.fallback(ranges)
    })
  }

  /** Text inside an element with an opaque background would hide a bar behind it, so those pieces are returned for the caller to paint another way. */
  draw(ranges: Range[]): Range[] {
    this.ranges = ranges
    return this.render()
  }

  clear(): void {
    this.ranges = []
    this.coverage = undefined
    this.edges = undefined
    this.layer.replaceChildren()
  }

  // The bars stay when the selection still covers the same visible blocks.
  reuse(view: EditorView): boolean {
    const saved = this.coverage
    if (!saved || saved.doc !== view.state.doc) return false
    const band = visibleBand(view)
    if (!band) return false
    const reached = blocksReaching(view.dom, band.top, band.bottom)
    if (
      reached.first !== saved.first ||
      reached.end !== saved.end ||
      reached.first >= reached.end
    )
      return false
    if (
      this.edges?.doc !== view.state.doc ||
      this.edges.first !== reached.first ||
      this.edges.end !== reached.end
    ) {
      const edges = windowEdges(view, reached.first, reached.end)
      if (!edges) return false
      this.edges = {
        doc: view.state.doc,
        first: reached.first,
        end: reached.end,
        ...edges,
      }
    }
    const { from, to, empty } = view.state.selection
    if (
      empty ||
      saved.from > this.edges.from ||
      saved.to < this.edges.to ||
      from > this.edges.from ||
      to < this.edges.to
    )
      return false
    this.coverage = { ...saved, from, to }
    return true
  }

  private render(): Range[] {
    const host = this.layer.parentElement
    const win = this.doc.defaultView
    if (!host || !win || this.view.isDestroyed) return []
    const origin = host.getBoundingClientRect()
    const margin = win.innerHeight
    const visibleTop = -margin
    const visibleBottom = win.innerHeight + margin
    const styles = new Map<Element, CSSStyleDeclaration>()
    const style = (element: Element) => {
      let found = styles.get(element)
      if (!found) styles.set(element, (found = win.getComputedStyle(element)))
      return found
    }
    const opaque = new Map<Element, boolean>()
    const behindOpaque = (element: Element): boolean => {
      const known = opaque.get(element)
      if (known !== undefined) return known
      let result = false
      if (element !== this.view.dom && element.parentElement) {
        const alpha = backgroundAlpha(style(element).backgroundColor)
        result = alpha >= 0.99 || behindOpaque(element.parentElement)
      }
      opaque.set(element, result)
      return result
    }
    const blockRects = new Map<Element, DOMRect>()
    const pieces: Piece[] = []
    const fallback: Range[] = []
    const reached = blocksReaching(this.view.dom, visibleTop, visibleBottom)
    this.coverage = {
      doc: this.view.state.doc,
      first: reached.first,
      end: reached.end,
      from: this.view.state.selection.from,
      to: this.view.state.selection.to,
    }
    for (const selected of this.ranges) {
      const range = clipTo(selected, this.view.dom, reached)
      if (!range) continue
      for (const piece of textPieces(range)) {
        const parent = piece.startContainer.parentElement
        if (!parent) continue
        // A node view can nest editable content inside an uneditable wrapper, so the nearest setting decides.
        if (parent.closest('.ProseMirror-widget')) continue
        if (
          parent
            .closest('[contenteditable]')
            ?.getAttribute('contenteditable') === 'false'
        )
          continue
        const block =
          parent.closest('p,h1,h2,h3,h4,h5,h6,pre,li,td,th') ?? this.view.dom
        let blockRect = blockRects.get(block)
        if (!blockRect)
          blockRects.set(block, (blockRect = block.getBoundingClientRect()))
        if (blockRect.bottom < visibleTop || blockRect.top > visibleBottom)
          continue
        if (behindOpaque(parent)) {
          fallback.push(piece)
          continue
        }
        const lineHeight = Number.parseFloat(style(parent).lineHeight)
        for (const rect of piece.getClientRects()) {
          if (!rect.width) continue
          const spare =
            Number.isFinite(lineHeight) && lineHeight > rect.height
              ? (lineHeight - rect.height) / 2
              : 0
          pieces.push({
            block,
            left: rect.left,
            right: rect.right,
            top: rect.top - spare,
            bottom: rect.bottom + spare,
            textTop: rect.top,
            textBottom: rect.bottom,
          })
        }
      }
    }
    const drawn = bars(pieces)
    const children = this.layer.children
    for (let i = 0; i < drawn.length; i++) {
      const bar = drawn[i]!
      let element = children[i] as HTMLElement | undefined
      if (!element) {
        element = this.doc.createElement('div')
        this.layer.append(element)
      }
      element.style.left = `${bar.left - origin.left}px`
      element.style.top = `${bar.top - origin.top}px`
      element.style.width = `${bar.right - bar.left}px`
      element.style.height = `${bar.bottom - bar.top}px`
    }
    while (children.length > drawn.length)
      children[children.length - 1]!.remove()
    return fallback
  }

  destroy(): void {
    if (this.frame) this.doc.defaultView?.cancelAnimationFrame(this.frame)
    this.resize?.disconnect()
    this.doc.removeEventListener('scroll', this.schedule, true)
    this.layer.remove()
  }
}

function backgroundAlpha(color: string): number {
  if (!color || color === 'transparent') return 0
  const match = /rgba?\(([^)]+)\)/.exec(color)
  if (!match) return 1
  const parts = match[1]!.split(/[\s,/]+/).filter(Boolean)
  if (parts.length < 4) return 1
  const alpha = parts[3]!
  return alpha.endsWith('%') ? Number.parseFloat(alpha) / 100 : Number(alpha)
}
