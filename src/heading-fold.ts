import {
  DOMSerializer,
  type Node as ProseNode,
} from '@milkdown/kit/prose/model'
import {
  AllSelection,
  NodeSelection,
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Selection,
  type Transaction,
} from '@milkdown/kit/prose/state'
import {
  Decoration,
  DecorationSet,
  type EditorView,
  type NodeView,
  type ViewMutationRecord,
} from '@milkdown/kit/prose/view'
import {
  AddMarkStep,
  AddNodeMarkStep,
  AttrStep,
  RemoveMarkStep,
  RemoveNodeMarkStep,
  type Step,
  type StepMap,
} from '@milkdown/kit/prose/transform'
import { $prose } from '@milkdown/kit/utils'
import { commentsVisible, isComment } from './comments'
import { displayCtx } from './display'
import { editorLabels } from './labels'
import type { EditorLabels } from './types'

/** Fold state is plugin state and decorations, so the document never changes. A selection reaching into a section's hidden range without covering the whole section, heading included, opens it in the same update. */
interface Section {
  pos: number
  from: number
  end: number
}

interface Unseen extends Section {
  stamp: number
}

interface Folds {
  enabled: boolean
  sections: readonly Section[]
  /** Sections that opened and have not been painted: no edit may change their text until a paint has passed. */
  unseen: readonly Unseen[]
  epoch: number
  /** While above zero, a selection does not open sections. Shared by every state. */
  hold: { depth: number }
  decorations: DecorationSet
}

interface FoldMeta {
  enabled?: boolean
  toggle?: number
  unfold?: readonly number[]
  clear?: boolean
  shown?: number
  settle?: boolean
}

const foldKey = new PluginKey<Folds>('inkkitHeadingFold')

function sectionEnds(doc: ProseNode): Map<number, number> {
  const ends = new Map<number, number>()
  const open: { pos: number; level: number }[] = []
  doc.forEach((child, offset) => {
    if (child.type.name !== 'heading') return
    const level = Number(child.attrs.level)
    while (open.length && open[open.length - 1]!.level >= level)
      ends.set(open.pop()!.pos, offset)
    open.push({ pos: offset, level })
  })
  for (const { pos } of open) ends.set(pos, doc.content.size)
  return ends
}

function headingAt(doc: ProseNode, pos: number): ProseNode | undefined {
  if (pos < 0 || pos > doc.content.size) return undefined
  const $pos = doc.resolve(pos)
  return $pos.depth === 0 && $pos.nodeAfter?.type.name === 'heading'
    ? $pos.nodeAfter
    : undefined
}

function sectionAt(
  doc: ProseNode,
  pos: number,
  ends: Map<number, number>,
): Section | undefined {
  const heading = headingAt(doc, pos)
  return heading
    ? { pos, from: pos + heading.nodeSize, end: ends.get(pos)! }
    : undefined
}

function opens(selection: Selection, { pos, from, end }: Section): boolean {
  if (selection instanceof AllSelection) return false
  if (selection instanceof NodeSelection)
    return selection.from < end && selection.to > from
  if (selection.empty)
    return selection.anchor >= from && selection.anchor <= end
  if (selection.from <= pos && selection.to >= end) return false
  return selection.from <= end && selection.to >= from
}

function mapFolded(
  sections: readonly Section[],
  tr: Transaction,
  before: ProseNode,
): number[] {
  // A block move, and its undo and redo, put the same node in another place.
  let top: Map<ProseNode, number> | undefined
  const kept = new Set<number>()
  for (const { pos } of sections) {
    const heading = headingAt(before, pos)!
    const result = tr.mapping.mapResult(pos, 1)
    const node = headingAt(tr.doc, result.pos)
    if (node !== heading) {
      if (!top) {
        top = new Map()
        tr.doc.forEach((child, offset) => top!.set(child, offset))
      }
      const moved = top.get(heading)
      if (moved != null) {
        kept.add(moved)
        continue
      }
    }
    if (!node) continue
    if (result.deleted && !node.content.eq(heading.content)) continue
    kept.add(result.pos)
  }
  return [...kept].sort((a, b) => a - b)
}

function keepsSections(tr: Transaction): boolean {
  for (let index = 0; index < tr.steps.length; index++) {
    const before = tr.docs[index]!
    const after = tr.docs[index + 1] ?? tr.doc
    if (before.childCount !== after.childCount) return false
    let inside = true
    tr.mapping.maps[index]!.forEach((start, end) => {
      if (!inside) return
      const $start = before.resolve(start)
      if ($start.depth === 0) {
        inside = false
        return
      }
      const block = $start.before(1)
      const old = before.nodeAt(block)!
      const now = after.nodeAt(block)
      inside =
        start > block &&
        end < $start.after(1) &&
        now != null &&
        now.type === old.type &&
        now.sameMarkup(old)
    })
    if (!inside) return false
  }
  return true
}

function buildDecorations(
  doc: ProseNode,
  sections: readonly Section[],
): DecorationSet {
  const folded = new Set(sections.map((section) => section.pos))
  const hidden: [number, number][] = []
  for (const { from, end } of sections) {
    if (end <= from) continue
    const last = hidden[hidden.length - 1]
    if (last && from <= last[1]) last[1] = Math.max(last[1], end)
    else hidden.push([from, end])
  }
  const found: Decoration[] = []
  let index = 0
  doc.forEach((node, offset) => {
    if (node.type.name === 'heading')
      found.push(
        Decoration.node(offset, offset + node.nodeSize, {
          'data-inkkit-heading-fold': folded.has(offset) ? 'folded' : 'open',
        }),
      )
    while (index < hidden.length && hidden[index]![1] <= offset) index++
    const range = hidden[index]
    if (range && offset >= range[0])
      found.push(
        Decoration.node(offset, offset + node.nodeSize, {
          class: 'inkkit-folded-content',
        }),
      )
  })
  return DecorationSet.create(doc, found)
}

function isFolded(state: EditorState, pos: number): boolean {
  const sections = foldKey.getState(state)?.sections ?? []
  let low = 0
  let high = sections.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    const at = sections[middle]!.pos
    if (at === pos) return true
    if (at < pos) low = middle + 1
    else high = middle - 1
  }
  return false
}

export function shownEnd(state: EditorState): number {
  const { size } = state.doc.content
  const last = foldKey.getState(state)?.sections.find(({ end }) => end === size)
  return last?.from ?? size
}

type Labels = () => Readonly<EditorLabels>

function visibleText(node: ProseNode, comments: boolean): string {
  let text = ''
  node.descendants((child) => {
    if (isComment(child)) {
      if (comments) text += child.textContent
      return false
    }
    if (child.isText) text += child.text
    else if (child.isLeaf) text += ' '
    return true
  })
  return text.replace(/\s+/g, ' ').trim()
}

class HeadingView implements NodeView {
  readonly dom: HTMLElement
  readonly contentDOM: HTMLElement
  private readonly wrapped: boolean
  private readonly button?: HTMLButtonElement
  private readonly control?: HTMLElement

  constructor(
    private node: ProseNode,
    private readonly view: EditorView,
    private readonly getPos: () => number | undefined,
    private readonly labels: Labels,
    private readonly live: Set<HeadingView>,
  ) {
    const rendered = DOMSerializer.renderSpec(
      document,
      node.type.spec.toDOM!(node),
    )
    this.contentDOM = rendered.contentDOM as HTMLElement
    this.wrapped = this.fits()
    if (!this.wrapped) {
      this.dom = rendered.dom as HTMLElement
      return
    }
    this.dom = document.createElement('div')
    this.dom.className = 'inkkit-heading-block'
    this.dom.setAttribute('data-inkkit-heading-level', String(node.attrs.level))
    this.control = document.createElement('span')
    this.control.className = 'inkkit-heading-fold'
    this.control.setAttribute('contenteditable', 'false')
    this.button = document.createElement('button')
    this.button.type = 'button'
    this.button.tabIndex = 0
    this.button.setAttribute('data-inkkit-heading-toggle', '')
    // The pointer must not move the caret out of the text it is in.
    this.button.addEventListener('mousedown', (event) => event.preventDefault())
    this.button.addEventListener('click', () => {
      const at = this.getPos()
      if (at != null) toggleHeadingFold(this.view, at)
    })
    this.control.append(this.button)
    this.dom.append(this.control, rendered.dom)
    this.live.add(this)
    this.sync()
  }

  private fits(): boolean {
    const at = this.getPos()
    return (
      (foldKey.getState(this.view.state)?.enabled ?? false) &&
      at != null &&
      headingAt(this.view.state.doc, at) != null
    )
  }

  update(node: ProseNode): boolean {
    if (
      node.type !== this.node.type ||
      !node.sameMarkup(this.node) ||
      this.fits() !== this.wrapped
    )
      return false
    this.node = node
    this.sync()
    return true
  }

  sync(): void {
    const { button } = this
    if (!button) return
    const at = this.getPos()
    const folded = at != null && isFolded(this.view.state, at)
    const text = visibleText(this.node, commentsVisible(this.view.state))
    const name = folded
      ? this.labels().unfoldHeading
      : this.labels().foldHeading
    const label = `${name} ${text}`.trim()
    if (button.getAttribute('aria-label') !== label)
      button.setAttribute('aria-label', label)
    const expanded = String(!folded)
    if (button.getAttribute('aria-expanded') !== expanded)
      button.setAttribute('aria-expanded', expanded)
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    return (
      this.wrapped &&
      mutation.type !== 'selection' &&
      !this.contentDOM.contains(mutation.target)
    )
  }

  stopEvent(event: Event): boolean {
    return this.control?.contains(event.target as Node | null) ?? false
  }

  destroy(): void {
    this.live.delete(this)
  }
}

export function toggleHeadingFold(view: EditorView, pos: number): void {
  const state = foldKey.getState(view.state)
  const heading = headingAt(view.state.doc, pos)
  if (!state?.enabled || !heading) return
  const tr = view.state.tr
    .setMeta(foldKey, { toggle: pos } satisfies FoldMeta)
    .setMeta('addToHistory', false)
  if (!isFolded(view.state, pos)) {
    const section = sectionAt(view.state.doc, pos, sectionEnds(view.state.doc))!
    if (opens(view.state.selection, section))
      tr.setSelection(TextSelection.create(tr.doc, section.from - 1))
  }
  view.dispatch(tr)
}

export function setHeadingFolding(tr: Transaction, enabled: boolean): void {
  tr.setMeta(foldKey, { enabled } satisfies FoldMeta)
}

export function clearHeadingFolds(view: EditorView): void {
  if (!foldKey.getState(view.state)?.sections.length) return
  view.dispatch(
    view.state.tr
      .setMeta(foldKey, { clear: true } satisfies FoldMeta)
      .setMeta('addToHistory', false),
  )
}

export interface FoldRefusal {
  open?: Transaction
  sections: readonly number[]
}

/** What a step changes, as ranges before it. A mark or attribute step has an empty step map, so its own positions say what it reaches. */
function stepRanges(
  step: Step,
  before: ProseNode,
  map: StepMap,
): [number, number, boolean][] {
  if (step instanceof AddMarkStep || step instanceof RemoveMarkStep)
    return [[step.from, step.to, true]]
  if (
    step instanceof AddNodeMarkStep ||
    step instanceof RemoveNodeMarkStep ||
    step instanceof AttrStep
  ) {
    const node = before.nodeAt(step.pos)
    return [[step.pos, step.pos + (node?.nodeSize ?? 1), true]]
  }
  const ranges: [number, number, boolean][] = []
  map.forEach((start, end) => ranges.push([start, end, false]))
  return ranges
}

function reachedSections(
  sections: readonly Section[],
  tr: Transaction,
  coverIsReach: boolean,
): number[] {
  const reached: number[] = []
  const ranges = tr.steps.map((step, index) =>
    stepRanges(step, tr.docs[index]!, tr.mapping.maps[index]!),
  )
  for (const section of sections) {
    if (section.end <= section.from) continue
    let { pos: head, from, end: to } = section
    // Later steps are read against the document the earlier ones made.
    for (let index = 0; index < tr.steps.length; index++) {
      const map = tr.mapping.maps[index]!
      let touches = false
      let covers = false
      for (const [start, end, formatting] of ranges[index]!) {
        if (start >= to || end <= from) continue
        // A deletion that covers a folded section is on purpose; formatting hidden text never is.
        if (!formatting && start <= head && end >= to && !coverIsReach)
          covers = true
        else touches = true
      }
      if (touches) {
        reached.push(section.pos)
        break
      }
      if (covers) break
      head = map.map(head, 1)
      from = map.map(from, 1)
      to = map.map(to, -1)
      if (to <= from) break
    }
  }
  return reached
}

/** Refuses an edit that would change text not yet shown: text a fold hides, or a section opened but not painted (a double click then Backspace in one task). A folded section the edit's own steps cover passes; formatting never does. Undefined when the edit may apply. */
export function refuseFoldedEdit(
  state: EditorState,
  tr: Transaction,
): FoldRefusal | undefined {
  const folds = foldKey.getState(state)
  if (
    !folds ||
    !tr.docChanged ||
    (!folds.sections.length && !folds.unseen.length)
  )
    return undefined
  const folded = reachedSections(folds.sections, tr, false)
  const unseen = reachedSections(folds.unseen, tr, true)
  if (!folded.length && !unseen.length) return undefined
  return {
    sections: [...new Set([...folded, ...unseen])],
    ...(folded.length
      ? {
          open: state.tr
            .setMeta(foldKey, { unfold: folded } satisfies FoldMeta)
            .setMeta('addToHistory', false),
        }
      : {}),
  }
}

export function openHeadingFolds(
  view: EditorView,
  positions: readonly number[],
): void {
  const folds = foldKey.getState(view.state)
  if (!folds?.sections.some((section) => positions.includes(section.pos)))
    return
  view.dispatch(
    view.state.tr
      .setMeta(foldKey, { unfold: positions } satisfies FoldMeta)
      .setMeta('addToHistory', false),
  )
}

/** Runs a facade call that moves the selection through places on its way; only its final selection opens a fold. */
export function holdFoldOpening<T>(view: EditorView, run: () => T): T {
  const folds = foldKey.getState(view.state)
  if (!folds?.enabled) return run()
  const { hold } = folds
  hold.depth++
  try {
    return run()
  } finally {
    hold.depth--
    if (!hold.depth && !view.isDestroyed) {
      const now = foldKey.getState(view.state)
      if (now?.sections.some((section) => opens(view.state.selection, section)))
        view.dispatch(
          view.state.tr
            .setMeta(foldKey, { settle: true } satisfies FoldMeta)
            .setMeta('addToHistory', false),
        )
    }
  }
}

export function foldedHeadings(state: EditorState): readonly number[] {
  return (foldKey.getState(state)?.sections ?? []).map(({ pos }) => pos)
}

export const headingFold = $prose((ctx) => {
  const labels: Labels = () => editorLabels(ctx)
  const live = new Set<HeadingView>()
  return new Plugin<Folds>({
    key: foldKey,
    state: {
      init: (_, state) => {
        const enabled = ctx.get(displayCtx.key)().foldHeadings
        return {
          enabled,
          sections: [],
          unseen: [],
          epoch: 0,
          hold: { depth: 0 },
          decorations: enabled
            ? buildDecorations(state.doc, [])
            : DecorationSet.empty,
        }
      },
      apply(tr, previous, oldState, state) {
        const meta = tr.getMeta(foldKey) as FoldMeta | undefined
        const enabled = meta?.enabled ?? previous.enabled
        if (!enabled)
          return enabled === previous.enabled &&
            !previous.sections.length &&
            !previous.unseen.length
            ? previous
            : {
                ...previous,
                enabled,
                sections: [],
                unseen: [],
                decorations: DecorationSet.empty,
              }
        let sections = previous.sections
        let unseen = previous.unseen
        let epoch = previous.epoch
        let rebuild = enabled !== previous.enabled
        if (meta?.clear && sections.length) {
          sections = []
          rebuild = true
        }
        // A display update that leaves folding as it is keeps what a paint has yet to show.
        if (
          meta?.clear ||
          (meta?.enabled != null && enabled !== previous.enabled)
        )
          unseen = []
        const mapped = tr.docChanged && keepsSections(tr)
        let ends: Map<number, number> | undefined
        if (tr.docChanged && sections.length) {
          if (mapped)
            sections = sections.map((section) => ({
              pos: tr.mapping.map(section.pos, 1),
              from: tr.mapping.map(section.from, 1),
              end: tr.mapping.map(section.end, -1),
            }))
          else {
            ends = sectionEnds(tr.doc)
            sections = mapFolded(sections, tr, oldState.doc).map((pos) =>
              sectionAt(tr.doc, pos, ends!)!,
            )
          }
        }
        // The unseen text is a document range, so it outlives a change to the heading that opened it.
        if (tr.docChanged && unseen.length)
          unseen = unseen.flatMap((section) => {
            const from = tr.mapping.map(section.from, 1)
            const end = tr.mapping.map(section.end, -1)
            return end > from
              ? [
                  {
                    ...section,
                    pos: tr.mapping.map(section.pos, 1),
                    from,
                    end,
                  },
                ]
              : []
          })
        if (tr.docChanged && !mapped) rebuild = true
        const opened: Section[] = []
        if (meta?.unfold) {
          const kept = sections.filter(
            (section) => !meta.unfold!.includes(section.pos),
          )
          if (kept.length !== sections.length) {
            rebuild = true
            opened.push(
              ...sections.filter((section) =>
                meta.unfold!.includes(section.pos),
              ),
            )
          }
          sections = kept
        }
        if (meta?.toggle != null && headingAt(tr.doc, meta.toggle)) {
          rebuild = true
          const open = sections.find((section) => section.pos === meta.toggle)
          if (open) {
            opened.push(open)
            sections = sections.filter((section) => section.pos !== meta.toggle)
          } else
            sections = [
              ...sections,
              sectionAt(tr.doc, meta.toggle, (ends ??= sectionEnds(tr.doc)))!,
            ].sort((a, b) => a.pos - b.pos)
        }
        // A facade call still moving the selection waits.
        if (sections.length && (!previous.hold.depth || meta?.settle)) {
          const kept = sections.filter(
            (section) => !opens(state.selection, section),
          )
          if (kept.length !== sections.length) {
            rebuild = true
            opened.push(
              ...sections.filter((section) => !kept.includes(section)),
            )
            sections = kept
          }
        }
        if (opened.length) {
          epoch++
          unseen = [
            ...unseen.filter(
              (section) => !opened.some(({ pos }) => pos === section.pos),
            ),
            ...opened.map((section) => ({ ...section, stamp: epoch })),
          ]
        }
        if (meta?.shown != null && unseen.length)
          unseen = unseen.filter((section) => section.stamp > meta.shown!)
        if (
          !rebuild &&
          !tr.docChanged &&
          sections === previous.sections &&
          unseen === previous.unseen
        )
          return previous
        return {
          ...previous,
          enabled,
          sections,
          unseen,
          epoch,
          decorations: rebuild
            ? buildDecorations(tr.doc, sections)
            : tr.docChanged
              ? previous.decorations.map(tr.mapping, tr.doc)
              : previous.decorations,
        }
      },
    },
    props: {
      decorations: (state) => foldKey.getState(state)?.decorations,
      attributes: (state) =>
        foldKey.getState(state)?.enabled
          ? { 'data-inkkit-fold-headings': 'true' }
          : ({} as Record<string, string>),
      handleKeyDown(view, event) {
        const state = foldKey.getState(view.state)
        if (!state?.sections.length) return false
        const { selection } = view.state
        if (
          !selection.empty ||
          (event.key !== 'Backspace' && event.key !== 'Delete') ||
          event.shiftKey ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        )
          return false
        // Backspace also reaches the block that ends the section, which it turns into a paragraph the section would then hide.
        const backward = event.key === 'Backspace'
        const edge = backward ? selection.$from : selection.$to
        if (
          edge.depth !== 1 ||
          (backward
            ? edge.parentOffset !== 0
            : edge.parentOffset !== edge.parent.content.size)
        )
          return false
        const at = backward ? edge.before() : edge.after()
        const hit = state.sections.find((section) =>
          backward ? at === section.end : at === section.from,
        )
        if (!hit) return false
        view.dispatch(
          view.state.tr
            .setMeta(foldKey, { unfold: [hit.pos] } satisfies FoldMeta)
            .setMeta('addToHistory', false),
        )
        return true
      },
      nodeViews: {
        heading: (node: ProseNode, view: EditorView, getPos) =>
          new HeadingView(node, view, getPos, labels, live),
      },
    },
    view(view) {
      let cancel: (() => void) | undefined
      // A frame callback runs before its own paint, so it only starts the wait: a task queued from it runs after that paint. A hidden page paints nothing, so the text stays protected and the wait restarts when shown.
      const visible = () =>
        document.visibilityState !== 'hidden' &&
        view.dom.isConnected &&
        (typeof view.dom.checkVisibility !== 'function' ||
          view.dom.checkVisibility())
      const schedule = () => {
        if (cancel) return
        const stamp = foldKey.getState(view.state)!.epoch
        let frame = 0
        let timer = 0
        const stop = () => {
          if (frame) cancelAnimationFrame(frame)
          clearTimeout(timer)
          frame = timer = 0
        }
        const start = () => {
          stop()
          if (!visible()) {
            if (document.visibilityState !== 'hidden')
              timer = window.setTimeout(start, 250)
            return
          }
          const afterPaint = () => {
            timer = window.setTimeout(() => {
              timer = 0
              if (visible()) shown()
              else start()
            }, 0)
          }
          if (typeof requestAnimationFrame === 'function')
            frame = requestAnimationFrame(() => {
              frame = 0
              afterPaint()
            })
          else timer = window.setTimeout(afterPaint, 16)
        }
        const shown = () => {
          cancel!()
          if (view.isDestroyed) return
          view.dispatch(
            view.state.tr
              .setMeta(foldKey, { shown: stamp } satisfies FoldMeta)
              .setMeta('addToHistory', false),
          )
        }
        document.addEventListener('visibilitychange', start)
        cancel = () => {
          stop()
          document.removeEventListener('visibilitychange', start)
          cancel = undefined
        }
        start()
      }
      return {
        update(updated, previous) {
          if (commentsVisible(updated.state) !== commentsVisible(previous))
            for (const heading of live) heading.sync()
          if (foldKey.getState(updated.state)?.unseen.length) schedule()
        },
        destroy() {
          cancel?.()
        },
      }
    },
  })
})
