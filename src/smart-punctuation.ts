import { InputRule, undoInputRule } from '@milkdown/kit/prose/inputrules'
import {
  EditorState,
  Plugin,
  PluginKey,
  type Command,
  type Transaction,
} from '@milkdown/kit/prose/state'
import { ReplaceStep } from '@milkdown/kit/prose/transform'
import { $ctx, $inputRule, $prose } from '@milkdown/kit/utils'

/** Only a hyphen that text input has just inserted counts as the first of `--`, so an existing hyphen, or one typed before the caret moved, stays. */
export const smartPunctuationCtx = $ctx<
  () => boolean,
  'inkkitSmartPunctuation'
>(() => false, 'inkkitSmartPunctuation')

const smartRule = 'inkkitSmartPunctuation'

const enDash = '\u2013'
const emDash = '\u2014'

const opensAfter = /[\s([{<\u2013\u2014\u2018\u201C]/u

/** Smart punctuation leaves a line alone while Markdown is being typed (code span, link destination, web address, wiki link, footnote label, HTML, definition): a curly character would change its meaning. */
const typingSyntax = [
  (before: string) => (before.match(/`+/g)?.length ?? 0) % 2 === 1,
  (before: string) => /\]\([^)]*$/.test(before),
  (before: string) => /\[\[[^\]]*$/.test(before),
  (before: string) => /\[\^[^\]]*$/.test(before),
  (before: string) =>
    /(?:^|[^\w])(?:[a-z][a-z0-9+.-]*:\/\/|www\.|mailto:)\S*$/i.test(before),
  (before: string) => /(?:^|[^\w])<[A-Za-z!/?][^>]*$/.test(before),
  (before: string) => /^\s*\[[^\]]+\]:/.test(before),
]

export function textBefore(state: EditorState, pos: number): string {
  const $pos = state.doc.resolve(pos)
  let text = ''
  $pos.parent.forEach((child, offset) => {
    if (offset >= $pos.parentOffset) return
    text +=
      child.isText && !child.marks.some((mark) => mark.type.spec.code)
        ? child.text!.slice(0, $pos.parentOffset - offset)
        : '\ufffc'
  })
  return text
}

/** Any transaction other than the one input makes clears it. */
interface Input {
  pending: number | null
  hyphen: number | null
  composition: { pos: number; size: number } | null
  composedQuote: number | null
}

const input = new PluginKey<Input>('inkkitSmartPunctuationInput')

export function insertedAt(tr: Transaction, at: number): string | undefined {
  const [step] = tr.steps
  if (tr.steps.length !== 1 || !(step instanceof ReplaceStep)) return undefined
  if (step.from !== at || step.slice.openStart || step.slice.openEnd)
    return undefined
  return step.slice.content.textBetween(0, step.slice.content.size)
}

const inputTracking = $prose(
  () =>
    new Plugin<Input>({
      key: input,
      state: {
        init: () => ({
          pending: null,
          hyphen: null,
          composition: null,
          composedQuote: null,
        }),
        apply(tr, value) {
          const { pending, composition } = value
          value.pending = value.hyphen = value.composedQuote = null
          if (tr.getMeta(hyphenReceived)) value.hyphen = tr.selection.from
          if (!tr.docChanged) return value
          if (pending !== null && insertedAt(tr, pending) === '-')
            value.hyphen = pending + 1
          if (composition) {
            value.composition = null
            const text = insertedAt(tr, composition.pos)
            if (
              tr.getMeta('composition') !== undefined &&
              (text === '"' || text === "'") &&
              tr.doc.content.size === composition.size + 1
            )
              value.composedQuote = composition.pos + 1
          }
          return value
        },
      },
      props: {
        handleTextInput(view, from, _to, text) {
          input.getState(view.state)!.pending = text === '-' ? from : null
          return false
        },
        handleDOMEvents: {
          compositionstart(view) {
            const { from, empty } = view.state.selection
            const tracked = input.getState(view.state)!
            tracked.composedQuote = null
            tracked.composition = empty
              ? { pos: from, size: view.state.doc.content.size }
              : null
            return false
          },
        },
      },
    }),
)

const hyphenReceived = 'inkkitHyphenReceived'

export function insertedHyphen(tr: Transaction): Transaction {
  return tr.setMeta(hyphenReceived, true)
}

export function chunkState(
  state: EditorState,
  config: Parameters<typeof EditorState.create>[0],
  rest: string,
): EditorState {
  const tracker = input.get(state)
  const prepared = EditorState.create({
    ...config,
    plugins: tracker ? [tracker] : [],
  })
  return tracker && rest.endsWith('-')
    ? prepared.apply(insertedHyphen(prepared.tr))
    : prepared
}

/** The input rules plugin also runs every rule when a composition ends, over text already in the document; that is not typing. */
function applies(
  on: () => boolean,
  state: EditorState,
  match: RegExpMatchArray,
  pos: number,
): boolean {
  if (!on()) return false
  const typed = pos + match[0].length - 1 === state.selection.from
  // A composition that committed a lone quote is in the document by the time its rule runs.
  const composed =
    !typed &&
    match[0].length === 1 &&
    input.getState(state)?.composedQuote === state.selection.from &&
    pos === state.selection.from - 1
  if (!typed && !composed) return false
  return ordinaryText(state, pos)
}

function ordinaryText(state: EditorState, pos: number): boolean {
  const $pos = state.doc.resolve(pos)
  if ($pos.parent.type.spec.code || !$pos.parent.inlineContent) return false
  const marks = state.storedMarks ?? $pos.marks()
  if (marks.some((mark) => mark.type.spec.code)) return false
  const before = textBefore(state, pos)
  return !typingSyntax.some((open) => open(before))
}

function opensHere(state: EditorState, pos: number): boolean {
  const node = state.doc.resolve(pos).nodeBefore
  if (!node) return true
  if (node.isText) {
    const text = node.text ?? ''
    return opensAfter.test(
      String.fromCodePoint(text.codePointAt(text.length - 1)!),
    )
  }
  return node.type.name === 'hardbreak'
}

function lastRule(
  state: EditorState,
): { transform: Transaction; from: number } | undefined {
  for (const plugin of state.plugins)
    if ((plugin.spec as { isInputRules?: boolean }).isInputRules) {
      const stored = plugin.getState(state) as
        { transform: Transaction; from: number } | null | undefined
      if (stored) return stored
    }
  return undefined
}

const quotes: Record<string, [opening: string, closing: string]> = {
  '"': ['\u201C', '\u201D'],
  "'": ['\u2018', '\u2019'],
}

export function smartQuotePair(
  on: () => boolean,
  state: EditorState,
  from: number,
  quote: string,
): [opening: string, closing: string] | undefined {
  const pair = quotes[quote]
  return pair && on() && ordinaryText(state, from) ? pair : undefined
}

export function curlyCloser(opening: string): string | undefined {
  return Object.values(quotes).find(([open]) => open === opening)?.[1]
}

export function curlyCloses(typed: string, closing: string): boolean {
  return quotes[typed]?.[1] === closing
}

export const formatNeutralRules = new WeakSet<InputRule>()

function formatNeutral(rule: InputRule): InputRule {
  formatNeutralRules.add(rule)
  return rule
}

export const smartPunctuation = [
  smartPunctuationCtx,
  inputTracking,
  $inputRule((ctx) =>
    formatNeutral(
      new InputRule(
        /["']$/,
        (state, match, start, end) => {
          if (!applies(ctx.get(smartPunctuationCtx.key), state, match, start))
            return null
          const [opening, closing] = quotes[match[0]!]!
          return state.tr
            .insertText(opensHere(state, start) ? opening : closing, start, end)
            .setMeta(smartRule, 'quote')
        },
        { inCodeMark: false },
      ),
    ),
  ),
  $inputRule((ctx) =>
    formatNeutral(
      new InputRule(
        /--$/,
        (state, match, start, end) => {
          if (!applies(ctx.get(smartPunctuationCtx.key), state, match, start))
            return null
          if (input.getState(state)?.hyphen !== state.selection.from)
            return null
          const before = textBefore(state, start)
          // At the start of a block `--` may become the divider `---`.
          if (!before.trim() || before.endsWith('-') || /^\s*\|/.test(before))
            return null
          return state.tr
            .insertText(enDash, start, end)
            .setMeta(smartRule, 'en')
        },
        { inCodeMark: false },
      ),
    ),
  ),
  $inputRule((ctx) =>
    formatNeutral(
      new InputRule(
        /\u2013-$/,
        (state, match, start, end) => {
          if (!applies(ctx.get(smartPunctuationCtx.key), state, match, start))
            return null
          if (lastRule(state)?.transform.getMeta(smartRule) !== 'en')
            return null
          return state.tr
            .insertText(emDash, start, end)
            .setMeta(smartRule, 'em')
        },
        { inCodeMark: false },
      ),
    ),
  ),
].flat()

/** The replacement joins the typing's history step, so the next Undo removes the typing, not the curly character. */
export const undoSmartPunctuation: Command = (state, dispatch) => {
  const rule = lastRule(state)
  if (!rule?.transform.getMeta(smartRule)) return false
  return undoInputRule(
    state,
    dispatch &&
      ((tr) => dispatch(tr.setMeta('appendedTransaction', rule.transform))),
  )
}
