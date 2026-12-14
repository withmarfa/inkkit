import { editorViewCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import { TextSelection } from '@milkdown/kit/prose/state'
import { imagesRefused } from './paste'
import { modeSelectionMap } from './mode-selection'
import type { EditingMode, OmittedFiles } from './editor-host-input'
import { omittedFiles } from './omitted-files'
import type { ClipboardInput } from './types'
import {
  changedSource,
  editedPlainSource,
  rawOffset,
  normalizedOffset,
  type SourceProvenance,
} from './source'
import { ListItemIndex } from './source-items'
import { leadingBOMLength } from './bom'
import {
  closerOf,
  continueListEdit,
  indentEdit,
  outdentEdit,
  pairEdit,
  type IndentStyle,
  type ItemsReader,
  type SourceChange,
  type SourceEdit,
} from './source-typing'

function hasImageFile(files: FileList): boolean {
  return [...files].some((file) => file.type.startsWith('image/'))
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

const modifierKeys: ReadonlySet<string> = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
])

export interface SourceTyping {
  pairBrackets: boolean
  continueLists: boolean
  indent: IndentStyle
  tabIndents: boolean
  markdown: boolean
}

interface SourceRuntime {
  ready(): boolean
  literal(): boolean
  writable(): boolean
  typing(): SourceTyping
  parseMarkdown(text: string): unknown
  currentText(): string
  applySource(
    text: string,
    isolated: boolean,
    from?: number,
    to?: number,
    native?: boolean,
  ): boolean
  keyDown(event: KeyboardEvent): boolean
  publish(): void
  paste(input: ClipboardInput): Promise<void>
  refusesImages(drop: boolean): boolean
  omittedLater(): (omitted: OmittedFiles[]) => void
  hostTakesImageDrops(): boolean
  report(error: unknown): void
  reveal(): void
}

interface ModeTransition {
  ctx: Ctx
  wasSource: boolean
  container: HTMLElement
  settle(): void
  text(): string
  changed(): void
  update(): void
  reveal(): void
}

const compositionInputs: ReadonlySet<string> = new Set([
  'insertCompositionText',
  'deleteCompositionText',
  'insertFromComposition',
])

const ownDeletions: ReadonlySet<string> = new Set([
  'deleteContent',
  'deleteContentBackward',
  'deleteContentForward',
  'deleteWordBackward',
  'deleteWordForward',
  'deleteSoftLineBackward',
  'deleteSoftLineForward',
  'deleteHardLineBackward',
  'deleteHardLineForward',
  'deleteEntireSoftLine',
  'deleteEntireHardLine',
])

export class SourceSurface {
  readonly element: HTMLTextAreaElement
  private composingValue = false
  private beforeSelection?: { from: number; to: number }
  /** The text last shown and the bracket pairs inserted into it; any edit other than typing inside a pair drops it. */
  private known = ''
  private pairs: Array<{ open: number; close: number }> = []
  private typed?: SourceChange[]
  private composition?: { from: number; to: number }
  private pending?: {
    type: string
    data: string
    from: number
    to: number
  }
  private readonly items = new ListItemIndex((text) =>
    this.runtime.parseMarkdown(text),
  )
  private tabEscaped = false

  reconcileFormattedChange(
    markdown: string,
    anchor: SourceProvenance | null,
  ): void {
    const from = anchor?.from ?? this.element.selectionStart
    const to = anchor?.to ?? this.element.selectionEnd
    if (!this.composing) this.setSourceValue(markdown)
    if (!this.composing) {
      this.element.setSelectionRange(
        Math.min(from, this.element.value.length),
        Math.min(to, this.element.value.length),
      )
      this.runtime.reveal()
    }
  }

  constructor(
    root: HTMLElement,
    private readonly runtime: SourceRuntime,
  ) {
    this.element = document.createElement('textarea')
    this.element.className = 'inkkit-plain'
    this.element.setAttribute('aria-label', 'Plain text editor')
    this.element.hidden = true
    root.append(this.element)
    this.element.addEventListener('beforeinput', (event) => {
      if (!this.runtime.writable()) {
        event.preventDefault()
        return
      }
      if (
        event instanceof InputEvent &&
        event.inputType === 'deleteContentBackward' &&
        this.runtime.ready() &&
        this.runtime.literal() &&
        !event.isComposing &&
        !this.composing &&
        this.removePair()
      ) {
        event.preventDefault()
        return
      }
      if (
        this.runtime.ready() &&
        this.runtime.literal() &&
        event instanceof InputEvent &&
        event.inputType === 'insertText' &&
        event.data &&
        !event.isComposing &&
        !this.composing &&
        this.pairTyped(event.data)
      ) {
        event.preventDefault()
        return
      }
      if (this.runtime.ready() && this.runtime.literal()) {
        this.beforeSelection = {
          from: this.element.selectionStart,
          to: this.element.selectionEnd,
        }
        this.pending = {
          type: event instanceof InputEvent ? event.inputType : '',
          data: event instanceof InputEvent ? (event.data ?? '') : '',
          ...this.beforeSelection,
        }
      }
    })
    this.element.addEventListener('input', (event) => {
      if (!this.runtime.ready() || !this.runtime.literal()) return
      if (!this.runtime.writable()) {
        this.setSourceValue(this.runtime.currentText())
        return
      }
      // Only the person's own typing, deletion, Return and composition keep pairs; a paste, drop, cut, replacement, browser undo or unannounced input does not.
      const announced = this.pending
      this.pending = undefined
      const changes = this.ownChanges(announced, event as InputEvent)
      if (changes) this.follow(changes, this.element.value)
      else this.forgetPairs(this.element.value)
      try {
        this.runtime.applySource(
          editedPlainSource(this.runtime.currentText(), this.element.value),
          false,
          this.element.selectionStart,
          this.element.selectionEnd,
          true,
        )
      } catch (error) {
        this.runtime.report(error)
      } finally {
        this.beforeSelection = undefined
      }
    })
    this.element.addEventListener('keydown', (event) => {
      if (this.composing) return
      if (this.runtime.keyDown(event) || this.browserKey(event))
        event.preventDefault()
    })
    this.element.addEventListener('blur', () => (this.tabEscaped = false))
    for (const event of ['select', 'keyup', 'click'])
      this.element.addEventListener(event, () => this.runtime.publish())
    this.element.addEventListener('paste', (event) => {
      if (!this.runtime.writable()) {
        event.preventDefault()
        return
      }
      if (!event.clipboardData) return
      event.preventDefault()
      if (
        !(
          event.clipboardData.getData('text/markdown') ||
          event.clipboardData.getData('text/plain')
        ) &&
        hasImageFile(event.clipboardData.files) &&
        this.runtime.refusesImages(false)
      ) {
        this.runtime.report(imagesRefused())
        return
      }
      const omitted = omittedFiles(event.clipboardData.files, 'source-mode')
      const report = this.runtime.omittedLater()
      void this.runtime
        .paste({
          text: event.clipboardData.getData('text/plain'),
          html: event.clipboardData.getData('text/html'),
          markdown: event.clipboardData.getData('text/markdown') || undefined,
        })
        .then(() => report(omitted))
        .catch((error) => this.runtime.report(error))
    })
    this.element.addEventListener('drop', (event) => {
      const data = event.dataTransfer
      if (!data) return
      if (
        !data.getData('text/plain') &&
        hasImageFile(data.files) &&
        this.runtime.refusesImages(true)
      ) {
        event.preventDefault()
        if (this.runtime.writable()) this.runtime.report(imagesRefused())
        return
      }
      if (data.files.length && this.runtime.writable()) {
        const omitted = omittedFiles(
          data.files,
          this.runtime.hostTakesImageDrops() ? undefined : 'source-mode',
        )
        const report = this.runtime.omittedLater()
        // The browser inserts the dropped text after this handler returns.
        setTimeout(() => {
          if (this.runtime.writable()) report(omitted)
        })
      }
    })
    this.element.addEventListener('compositionstart', () => {
      this.composingValue = true
      this.composition = {
        from: this.element.selectionStart,
        to: this.element.selectionEnd,
      }
      this.runtime.publish()
    })
    this.element.addEventListener('compositionend', () => {
      this.composingValue = false
      this.runtime.publish()
    })
  }

  get composing(): boolean {
    return this.composingValue
  }

  get beforeInput(): { from: number; to: number } | undefined {
    return this.beforeSelection
  }

  reset(): void {
    this.composingValue = false
    this.beforeSelection = undefined
    this.pending = undefined
    this.composition = undefined
    this.items.reset()
  }

  destroy(): void {
    this.items.reset()
    this.element.remove()
  }

  capture() {
    const { value, selectionStart, selectionEnd, selectionDirection } =
      this.element
    return {
      value,
      selectionStart,
      selectionEnd,
      selectionDirection,
      known: this.known,
      pairs: [...this.pairs],
    }
  }

  restore(point: ReturnType<SourceSurface['capture']>, shown: boolean): void {
    const plain = this.element
    if (shown) {
      if (plain.value !== point.value) this.setSourceValue(point.value)
      if (
        plain.selectionStart !== point.selectionStart ||
        plain.selectionEnd !== point.selectionEnd
      )
        plain.setSelectionRange(
          point.selectionStart,
          point.selectionEnd,
          point.selectionDirection ?? undefined,
        )
    }
    this.known = point.known
    this.pairs = point.pairs
  }

  showTypedSource(text: string, from: number, to: number): void {
    this.setSourceValue(text)
    this.element.setSelectionRange(
      Math.min(from, this.element.value.length),
      Math.min(to, this.element.value.length),
    )
    this.runtime.reveal()
  }

  // WebKit lays out a large textarea incrementally only when its initial value was assigned off-tree; an attached replacement loses that after undo or paste.
  setSourceValue(text: string): void {
    const plain = this.element
    const shown = text.replace(/\r\n?/g, '\n')
    if (shown !== this.known) {
      if (this.typed) this.follow(this.typed, shown)
      else this.forgetPairs(shown)
    }
    if (text.length < 65_536 || !plain.isConnected || this.composing) {
      plain.value = text
      return
    }
    const focused = plain.ownerDocument.activeElement === plain
    const {
      selectionStart,
      selectionEnd,
      selectionDirection,
      scrollTop,
      scrollLeft,
    } = plain
    const marker = plain.ownerDocument.createComment('source')
    plain.replaceWith(marker)
    plain.value = text
    marker.replaceWith(plain)
    plain.setSelectionRange(selectionStart, selectionEnd, selectionDirection)
    if (focused) plain.focus({ preventScroll: true })
    plain.scrollTop = scrollTop
    plain.scrollLeft = scrollLeft
  }

  replaceLiteralSelection(
    text: string,
    isolated = true,
    retainEndings = false,
  ): void {
    const value = this.element.value
    const start = this.element.selectionStart,
      end = this.element.selectionEnd
    const next =
      value.slice(0, start) + text.replace(/\r\n?/g, '\n') + value.slice(end)
    const caret = start + text.replace(/\r\n?/g, '\n').length
    const previous = this.runtime.currentText()
    const source = retainEndings
      ? previous.slice(0, rawOffset(previous, start)) +
        text +
        previous.slice(rawOffset(previous, end))
      : editedPlainSource(previous, next)
    this.runtime.applySource(source, isolated, caret, caret)
  }

  typeText(text: string): void {
    const { selectionStart: start, selectionEnd: end } = this.element
    const character = Array.from(text).length === 1 && !/[\r\n]/.test(text)
    if (character && this.pairTyped(text)) return
    this.asTyping(
      character ? [{ from: start, to: end, text }] : undefined,
      () => this.replaceLiteralSelection(text, false),
    )
  }

  private asTyping(
    changes: SourceChange[] | undefined,
    operation: () => boolean | void,
  ): void {
    const before = this.typed
    this.typed = changes
    try {
      operation()
    } finally {
      this.typed = before
    }
  }

  private ownChanges(
    announced: SourceSurface['pending'],
    event: InputEvent,
  ): SourceChange[] | undefined {
    const next = this.element.value
    const type = event.inputType
    const delta = next.length - this.known.length
    let from: number
    let to: number
    if (
      compositionInputs.has(type) ||
      event.isComposing ||
      this.composingValue
    ) {
      const composition = this.composition
      if (!composition) return undefined
      ;({ from, to } = composition)
    } else {
      this.composition = undefined
      if (!announced || announced.type !== type) return undefined
      ;({ from, to } = announced)
      if (type === 'insertText') {
        if (Array.from(announced.data).length !== 1) return undefined
      } else if (type === 'insertLineBreak' || type === 'insertParagraph') {
        // Return
      } else if (ownDeletions.has(type)) {
        if (from === to) {
          if (delta >= 0 || /^deleteEntire|^deleteContent$/.test(type))
            return undefined
          if (type.endsWith('Forward')) to = from - delta
          else from = from + delta
        }
      } else return undefined
    }
    const length = delta + to - from
    if (
      from < 0 ||
      to > this.known.length ||
      length < 0 ||
      next.slice(0, from) !== this.known.slice(0, from) ||
      next.slice(from + length) !== this.known.slice(to)
    )
      return undefined
    if (this.composition) this.composition.to = from + length
    return [{ from, to, text: next.slice(from, from + length) }]
  }

  forgetPairs(shown = this.known): void {
    this.pairs = []
    this.known = shown
  }

  private applyEdit(edit: SourceEdit, isolated: boolean): boolean {
    return this.runtime.applySource(
      changedSource(this.runtime.currentText(), edit.changes),
      isolated,
      edit.selection.from,
      edit.selection.to,
    )
  }

  private follow(changes: SourceChange[], next: string): void {
    const delta = changes.reduce(
      (sum, { from, to, text }) => sum + text.length - (to - from),
      0,
    )
    const matches = next.length === this.known.length + delta
    this.known = next
    this.pairs = matches
      ? this.pairs.flatMap(({ open, close }) =>
          changes.every(({ from, to }) => from >= open + 1 && to <= close)
            ? [{ open, close: close + delta }]
            : [],
        )
      : []
  }

  private pairAt(close: number): { open: number; close: number } | undefined {
    const value = this.element.value
    return this.pairs.find(
      (pair) =>
        pair.close === close &&
        closerOf(value[pair.open] ?? '') === value[pair.close],
    )
  }

  private pairTyped(text: string): boolean {
    if (
      !this.runtime.typing().pairBrackets ||
      !this.runtime.writable() ||
      this.composing
    )
      return false
    const { value, selectionStart: start, selectionEnd: end } = this.element
    if (start === end && value[start] === text && this.pairAt(start)) {
      this.pairs = this.pairs.filter((pair) => pair.close !== start)
      this.element.setSelectionRange(start + 1, start + 1)
      this.runtime.publish()
      return true
    }
    const edit = pairEdit(value, start, end, text)
    if (!edit) return false
    this.asTyping(edit.changes, () => {
      if (
        this.applyEdit(edit, false) &&
        start === end &&
        this.element.value !== value
      )
        this.pairs.push({ open: start, close: start + 1 })
    })
    return true
  }

  private removePair(): boolean {
    const { selectionStart: start, selectionEnd: end } = this.element
    if (
      !this.runtime.typing().pairBrackets ||
      !this.runtime.writable() ||
      start !== end ||
      !this.pairAt(start) ||
      this.pairAt(start)!.open !== start - 1
    )
      return false
    const edit: SourceEdit = {
      changes: [{ from: start - 1, to: start + 1, text: '' }],
      selection: { from: start - 1, to: start - 1 },
    }
    this.asTyping(edit.changes, () => this.applyEdit(edit, false))
    return true
  }

  private continueList(): boolean {
    const typing = this.runtime.typing()
    if (!typing.markdown || !typing.continueLists) return false
    const value = this.element.value
    const edit = continueListEdit(
      value,
      this.element.selectionStart,
      this.element.selectionEnd,
      this.itemsOf(value, this.element.selectionStart),
    )
    if (!edit) return false
    this.asTyping(edit.changes, () => this.applyEdit(edit, false))
    return true
  }

  private itemsOf(value: string, offset: number): ItemsReader | undefined {
    if (!this.runtime.typing().markdown) return undefined
    const next = value.indexOf('\n', offset)
    const lineEnd = next < 0 ? value.length : next
    return () => this.items.through(value, lineEnd, leadingBOMLength(value))
  }

  private indent(outdent: boolean): void {
    const typing = this.runtime.typing()
    const { value, selectionStart: start, selectionEnd: end } = this.element
    const edit = outdent
      ? outdentEdit(value, start, end, typing.indent, typing.markdown)
      : indentEdit(value, start, end, typing.indent, this.itemsOf(value, start))
    if (edit) this.applyEdit(edit, true)
  }

  private browserKey(event: KeyboardEvent): boolean {
    const { key, metaKey, ctrlKey, altKey, shiftKey } = event
    if (key === 'Escape' && !(metaKey || ctrlKey || altKey || shiftKey)) {
      this.tabEscaped = true
      return false
    }
    if (key === 'Tab' && this.tabEscaped) {
      this.tabEscaped = false
      return false
    }
    if (!modifierKeys.has(key)) this.tabEscaped = false
    if (
      metaKey ||
      ctrlKey ||
      altKey ||
      !this.runtime.ready() ||
      !this.runtime.literal() ||
      !this.runtime.writable()
    )
      return false
    if (key === 'Enter') return this.continueList()
    if (key === 'Backspace') return this.removePair()
    if (key === 'Tab' && this.runtime.typing().tabIndents) {
      this.indent(shiftKey)
      return true
    }
    return false
  }

  keyDown({ key, metaKey, ctrlKey, altKey, shiftKey }: KeyboardEvent): boolean {
    if (metaKey || ctrlKey || altKey) return false
    if (key === 'Enter') {
      if (!this.continueList()) this.typedReplacement('\n')
      return true
    }
    if (key === 'Tab') {
      this.indent(shiftKey)
      return true
    }
    if (key === 'Backspace' && this.removePair()) return true
    if (key === 'Backspace' || key === 'Delete') {
      const start = this.element.selectionStart,
        end = this.element.selectionEnd
      if (start === end) {
        // An interior caret and regional-indicator pairing both need context beyond the direction of deletion.
        const segment = graphemes
          .segment(this.element.value)
          .containing(key === 'Backspace' ? start - 1 : start)
        if (!segment) return false
        this.element.setSelectionRange(
          segment.index,
          segment.index + segment.segment.length,
        )
      }
      this.typedReplacement('')
      return true
    }
    return false
  }

  private typedReplacement(text: string): void {
    const { selectionStart: from, selectionEnd: to } = this.element
    this.asTyping([{ from, to, text }], () =>
      this.replaceLiteralSelection(text, false),
    )
  }

  setMode(mode: EditingMode, transition: ModeTransition): boolean {
    const wasSource = transition.wasSource
    const view = transition.ctx.get(editorViewCtx)
    const focused = wasSource
      ? this.element.ownerDocument.activeElement === this.element
      : view.hasFocus()
    const container = transition.container
    const previousSurface = wasSource ? this.element : container
    const fraction =
      previousSurface.scrollTop /
      Math.max(1, previousSurface.scrollHeight - previousSurface.clientHeight)
    const left = previousSurface.scrollLeft
    const sourceSelection = wasSource
      ? {
          anchor:
            this.element.selectionDirection === 'backward'
              ? this.element.selectionEnd
              : this.element.selectionStart,
          head:
            this.element.selectionDirection === 'backward'
              ? this.element.selectionStart
              : this.element.selectionEnd,
        }
      : undefined
    transition.settle()
    const text = transition.text()
    const mapping = modeSelectionMap(transition.ctx, text, view.state.doc)
    const anchor = sourceSelection
      ? mapping.formatted(rawOffset(text, sourceSelection.anchor))
      : normalizedOffset(
          text,
          mapping.source(
            view.state.selection.anchor,
            view.state.selection.anchor < view.state.selection.head ? 1 : -1,
          ),
        )
    const head = sourceSelection
      ? mapping.formatted(rawOffset(text, sourceSelection.head))
      : normalizedOffset(
          text,
          mapping.source(
            view.state.selection.head,
            view.state.selection.head < view.state.selection.anchor ? 1 : -1,
          ),
        )
    transition.changed()
    if (mode === 'source') {
      this.setSourceValue(text)
      this.element.setSelectionRange(
        Math.min(anchor, head),
        Math.max(anchor, head),
        anchor > head ? 'backward' : 'forward',
      )
    } else {
      view.dispatch(
        view.state.tr
          .setSelection(
            TextSelection.between(
              view.state.doc.resolve(
                Math.min(anchor, view.state.doc.content.size),
              ),
              view.state.doc.resolve(
                Math.min(head, view.state.doc.content.size),
              ),
            ),
          )
          .setMeta('addToHistory', false),
      )
    }
    transition.update()
    const surface = this.runtime.literal() ? this.element : container
    surface.scrollTop =
      fraction * Math.max(0, surface.scrollHeight - surface.clientHeight)
    surface.scrollLeft = left
    if (focused) {
      if (this.runtime.literal()) this.element.focus({ preventScroll: true })
      else view.dom.focus({ preventScroll: true })
      transition.reveal()
    }
    this.runtime.publish()
    return true
  }
}
