import { editorViewCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import type { EditorState, Plugin, Selection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import {
  closeHistory,
  redoDepth,
  undoDepth,
  undo as undoHistory,
  redo as redoHistory,
} from '@milkdown/kit/prose/history'
import { sourceAttribute, type SourceProvenance } from './source'
import { sourceReplacement } from './comments'
import { terminalSelection } from './editor-selection'
import { undoSmartPunctuation } from './smart-punctuation'
import { InkKitError, type DocumentFormat } from './types'

interface HistoryRuntime {
  ctx(): Ctx
  format(): DocumentFormat
  literal(): boolean
  writable(): boolean
  currentText(doc?: ProseNode): string
  parseSource(text: string, provenance: SourceProvenance): ProseNode
  remember(doc: ProseNode, text: string): void
  selection(): { from: number; to: number }
  beforeInput(): { from: number; to: number } | undefined
  showSource(text: string, from: number, to: number): void
  changed(): void
  publish(text: string): void
  loading(operation: () => void): void
}

const sourceGroupDelay = 500
const sourceStepLimit = 100

interface HistoryBranch {
  constructor: { empty: unknown }
}
interface HistoryPluginState {
  done: unknown
  undone: HistoryBranch
}
const isHistoryState = (value: unknown): value is HistoryPluginState =>
  typeof value === 'object' &&
  value !== null &&
  'done' in value &&
  'undone' in value &&
  typeof (value as HistoryPluginState).undone?.constructor?.empty === 'object'

/** Empties the formatted redo stack through the plugin's own transaction meta, since ProseMirror offers no call. It checks `undoDepth` and `redoDepth` first, so a change to ProseMirror's state shape fails in `test/discard-undone.test.ts`. */
export function discardFormattedRedo(view: EditorView): void {
  const { state } = view
  if (redoDepth(state) === 0) return
  const plugin = state.plugins.find(
    (candidate: Plugin) =>
      /^history\$/.test((candidate.spec.key as { key?: string })?.key ?? '') &&
      isHistoryState(candidate.getState(state)),
  )
  const previous = plugin?.getState(state) as HistoryPluginState | undefined
  if (!plugin || !previous)
    throw new InkKitError('internal', 'The undo history could not be found')
  const historyState = Object.assign(
    Object.create(Object.getPrototypeOf(previous) as object) as object,
    previous,
    { undone: previous.undone.constructor.empty },
  )
  const tr = state.tr.setMeta(plugin.spec.key!, { redo: false, historyState })
  const next = state.apply(tr)
  if (redoDepth(next) !== 0 || undoDepth(next) !== undoDepth(state))
    throw new InkKitError('internal', 'The redo steps could not be discarded')
  view.dispatch(tr)
}

interface TypedSource {
  text: string
  from: number
  to: number
  before: { from: number; to: number }
  closed: boolean
}

export class SourceHistory {
  // Pending text is authoritative before the formatted document takes it in.
  private pendingSource?: TypedSource
  private typedSteps: TypedSource[] = []
  private undoneSteps: TypedSource[] = []
  // Formatted undos are replayed before the source steps they preceded.
  private formattedUndone = 0
  // Source edits invalidate the formatted redo tail but keep earlier undos.
  private formattedRedoLimit?: number
  private historyDirection?: 'undo' | 'redo'
  private lastSourceInput = 0
  private syncingSource = false
  // The selections around the formatted steps taken in a row; `at` is the current one.
  private visited: { selections: Selection[]; at: number } = {
    selections: [],
    at: 0,
  }

  constructor(private readonly runtime: HistoryRuntime) {}

  get pendingText(): string | undefined {
    return this.pendingSource?.text
  }

  get syncing(): boolean {
    return this.syncingSource
  }

  reset(): void {
    this.pendingSource = undefined
    this.typedSteps = []
    this.undoneSteps = []
    this.formattedUndone = 0
    this.formattedRedoLimit = undefined
    this.visited = { selections: [], at: 0 }
  }

  modeChanged(): void {
    this.undoneSteps = []
    this.formattedUndone = 0
  }

  discardUndone(): void {
    this.undoneSteps = []
    this.formattedUndone = 0
  }

  canUndo(state: EditorState): boolean {
    return !!this.pendingSource || undoHistory(state)
  }

  canRedo(state: EditorState): boolean {
    return (
      this.undoneSteps.length > 0 ||
      (!this.pendingSource &&
        this.formattedRedoLimit !== 0 &&
        redoHistory(state))
    )
  }

  // A step is never changed after it is made, so the lists are copied and the steps are not.
  capture() {
    return {
      pendingSource: this.pendingSource,
      typedSteps: [...this.typedSteps],
      undoneSteps: [...this.undoneSteps],
      formattedRedoLimit: this.formattedRedoLimit,
      formattedUndone: this.formattedUndone,
    }
  }

  restore(point: ReturnType<SourceHistory['capture']>): void {
    this.pendingSource = point.pendingSource
    this.typedSteps = point.typedSteps
    this.undoneSteps = point.undoneSteps
    this.formattedRedoLimit = point.formattedRedoLimit
    this.formattedUndone = point.formattedUndone
  }

  didApply(previous: EditorState, next: EditorState): void {
    if (this.formattedRedoLimit !== undefined) {
      const depth = redoDepth(next)
      if (depth === 0) this.formattedRedoLimit = undefined
      else if (next !== previous) {
        if (this.historyDirection === 'undo')
          this.formattedRedoLimit = Math.min(depth, this.formattedRedoLimit + 1)
        else if (this.historyDirection === 'redo')
          this.formattedRedoLimit = Math.max(0, this.formattedRedoLimit - 1)
      }
    }
  }

  applySource(
    text: string,
    isolated: boolean,
    from?: number,
    to?: number,
    native = false,
  ): boolean {
    if (!this.runtime.writable())
      throw new InkKitError('read-only', 'The editor is read-only')
    if (this.runtime.literal())
      return this.deferSource(text, from, to, native, isolated)
    return this.commitSource(
      text,
      isolated,
      from,
      to,
      this.runtime.beforeInput(),
    )
  }

  // Parsing and replacing the formatted document cost as much as a load, so they wait for the next thing that needs them.
  private deferSource(
    text: string,
    from: number | undefined,
    to: number | undefined,
    native: boolean,
    closed: boolean,
  ): boolean {
    if (text === this.runtime.currentText()) return false
    const length =
      from === undefined ? text.replace(/\r\n?/g, '\n').length : from
    const now = Date.now()
    const previous = this.pendingSource
    const continuing =
      previous &&
      !previous.closed &&
      !closed &&
      now - this.lastSourceInput <= sourceGroupDelay
    if (previous && !continuing) this.rememberTypedStep(previous)
    this.formattedRedoLimit = 0
    this.lastSourceInput = now
    this.undoneSteps = []
    this.formattedUndone = 0
    const pending: TypedSource = {
      text,
      from: length,
      to: to ?? length,
      before: (continuing ? previous.before : undefined) ??
        this.runtime.beforeInput() ?? {
          from: this.runtime.selection().from,
          to: this.runtime.selection().to,
        },
      closed,
    }
    this.pendingSource = pending
    this.runtime.changed()
    if (!native) this.runtime.showSource(pending.text, pending.from, pending.to)
    this.runtime.publish(text)
    return true
  }

  private rememberTypedStep(step: TypedSource): void {
    this.typedSteps.push(step)
    if (this.typedSteps.length > sourceStepLimit) this.typedSteps.shift()
  }

  private stepTypedSource(direction: 'undo' | 'redo'): boolean {
    const current = this.pendingSource
    let text: string, from: number, to: number
    if (direction === 'undo') {
      if (!current) return false
      this.undoneSteps.push(current)
      this.pendingSource = this.typedSteps.pop()
      text = this.pendingSource?.text ?? this.runtime.currentText()
      ;({ from, to } = current.before)
    } else {
      const next = this.undoneSteps.pop()
      if (!next) return false
      if (current) this.rememberTypedStep(current)
      this.pendingSource = next
      text = next.text
      ;({ from, to } = next)
    }
    this.lastSourceInput = 0
    this.runtime.changed()
    this.runtime.showSource(text, from, to)
    this.runtime.publish(text)
    return true
  }

  settleSource(): void {
    const pending = this.pendingSource
    if (!pending) return
    const steps = this.typedSteps,
      undone = this.undoneSteps
    this.pendingSource = undefined
    this.typedSteps = []
    this.undoneSteps = []
    this.syncingSource = true
    try {
      if (
        this.commitSource(
          pending.text,
          // A step of its own, whatever edit follows within the group delay.
          true,
          pending.from,
          pending.to,
          steps[0]?.before ?? pending.before,
        )
      ) {
        const { doc } = this.runtime.ctx().get(editorViewCtx).state
        const applied = doc.attrs[sourceAttribute] as SourceProvenance | null
        // A plugin that refuses the change must not lose what was typed.
        if (applied?.text !== pending.text)
          throw new InkKitError(
            'preservation',
            'The typed source could not be applied',
          )
        this.runtime.remember(doc, pending.text)
      }
    } catch (error) {
      this.pendingSource = pending
      this.typedSteps = steps
      this.undoneSteps = undone
      throw error
    } finally {
      this.syncingSource = false
    }
  }

  commitSource(
    text: string,
    isolated: boolean,
    from: number | undefined,
    to: number | undefined,
    before: { from: number; to: number } | undefined,
  ): boolean {
    if (text === this.runtime.currentText()) return false
    const view = this.runtime.ctx().get(editorViewCtx)
    const normalizedLength = text.replace(/\r\n?/g, '\n').length
    const provenance: SourceProvenance = Object.freeze({
      text,
      format: this.runtime.format(),
      from: from ?? normalizedLength,
      to: to ?? from ?? normalizedLength,
    })
    const parsed = this.runtime.parseSource(text, provenance)
    if (this.runtime.literal()) {
      const previous: SourceProvenance = Object.freeze({
        text: this.runtime.currentText(),
        format: this.runtime.format(),
        from: before?.from ?? this.runtime.selection().from,
        to: before?.to ?? this.runtime.selection().to,
      })
      this.runtime.loading(() => {
        view.dispatch(
          view.state.tr
            .setDocAttribute(sourceAttribute, previous)
            .setMeta('addToHistory', false),
        )
      })
    }
    let tr = view.state.tr
      .replaceWith(0, view.state.doc.content.size, parsed.content)
      .setDocAttribute(sourceAttribute, provenance)
      .setMeta(sourceReplacement, true)
    tr.setSelection(terminalSelection(tr.doc))
    if (isolated) tr = closeHistory(tr)
    view.dispatch(tr)
    if (isolated)
      view.dispatch(closeHistory(view.state.tr).setMeta('addToHistory', false))
    return true
  }

  private stepFormattedHistory(direction: 'undo' | 'redo'): boolean {
    if (direction === 'redo' && this.formattedRedoLimit === 0) return false
    const view = this.runtime.ctx().get(editorViewCtx)
    const before = view.state
    const previous = this.historyDirection
    this.historyDirection = direction
    const current = this.visited.selections[this.visited.at]
    if (current?.$from.doc !== before.doc || !current.eq(before.selection))
      this.visited = { selections: [before.selection], at: 0 }
    const { selections, at } = this.visited
    const next = direction === 'undo' ? at + 1 : at - 1
    const known = selections[next]
    try {
      const command = direction === 'undo' ? undoHistory : redoHistory
      command(before, (tr) => {
        // After the first step, prosemirror-history 1.5.3 selects the end of the change, which can lie in a block nobody edited and open a folded heading.
        if (known && tr.doc.eq(known.$from.doc))
          tr.setSelection(known.getBookmark().resolve(tr.doc))
        view.dispatch(tr)
      })
      // A history command can return true even if dispatch refused its edit.
      if (view.state === before) return false
      if (next < 0) selections.unshift(view.state.selection)
      else selections[next] = view.state.selection
      this.visited.at = Math.max(next, 0)
      return true
    } finally {
      this.historyDirection = previous
    }
  }

  undo(): boolean {
    if (this.runtime.literal() && this.stepTypedSource('undo')) return true
    const view = this.runtime.ctx().get(editorViewCtx)
    const undone =
      (!this.runtime.literal() &&
        undoSmartPunctuation(view.state, view.dispatch)) ||
      this.stepFormattedHistory('undo')
    if (undone) {
      if (this.runtime.literal() && this.undoneSteps.length)
        this.formattedUndone++
      else this.undoneSteps = []
    }
    return undone
  }

  redo(): boolean {
    const view = this.runtime.ctx().get(editorViewCtx)
    if (this.runtime.literal()) {
      if (this.formattedUndone > 0) {
        if (this.formattedRedoLimit !== 0 && redoHistory(view.state)) {
          const redone = this.stepFormattedHistory('redo')
          if (redone) this.formattedUndone--
          return redone
        }
        this.formattedUndone = 0
      }
      if (this.stepTypedSource('redo')) return true
      // Typing after an undo ended the formatted history's redo steps.
      if (this.pendingSource) return false
    }
    return this.stepFormattedHistory('redo')
  }
}
