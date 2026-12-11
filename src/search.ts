import { literalTextNodes } from './literal-text'
import { htmlBreakAt } from './hard-break'
import { replacementMarks } from './text-input'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { Fragment, Slice } from '@milkdown/kit/prose/model'
import { closeHistory } from '@milkdown/kit/prose/history'
import {
  Selection,
  TextSelection,
  Plugin,
  type EditorState,
  type Transaction,
} from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import {
  SearchQuery,
  setSearchState,
  getSearchState,
  search as baseSearch,
} from 'prosemirror-search'
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view'
import { InkKitError } from './types'
import { coded } from './errors'

interface TextMatch {
  from: number
  to: number
}
interface LiteralReplacement extends TextMatch {
  text: string
  count: number
}

export const matchLimit = 10_000

interface HighlightState {
  query: SearchQuery
  range: TextMatch | null
  deco: DecorationSet
  capped: boolean
}

export const searchWork = { blocks: 0 }

const matchClass = (active: boolean) => ({
  class: active
    ? 'ProseMirror-active-search-match'
    : 'ProseMirror-search-match',
})

export function search(): Plugin {
  const original = baseSearch()
  return new Plugin<HighlightState>({
    ...original.spec,
    state: {
      init: (_config, state) =>
        highlights(state, new SearchQuery({ search: '' })),
      apply(tr, current, oldState, state) {
        const set = tr.getMeta(original) as { query: SearchQuery } | undefined
        if (set) return highlights(state, set.query)
        if (!current.query.valid || (!tr.docChanged && !tr.selectionSet))
          return current
        let deco = tr.docChanged
          ? current.deco.map(tr.mapping, tr.doc)
          : current.deco
        let { capped } = current
        let from = tr.doc.content.size,
          to = 0
        if (tr.docChanged) {
          tr.mapping.maps.forEach((map, index) =>
            map.forEach((_a, _b, start, end) => {
              const rest = tr.mapping.slice(index + 1)
              from = Math.min(from, rest.map(start, -1))
              to = Math.max(to, rest.map(end, 1))
            }),
          )
          if (from <= to) {
            const left = tr.doc.resolve(Math.max(0, from - 1))
            const right = tr.doc.resolve(Math.min(tr.doc.content.size, to + 1))
            from = left.depth ? left.before(1) : left.pos
            to = right.depth ? right.after(1) : right.pos
            deco = deco.remove(deco.find(from, to))
            const added: Decoration[] = []
            for (const match of formattedMatches(
              state.doc,
              current.query.search,
              from,
              to,
            )) {
              added.push(
                Decoration.inline(match.from, match.to, matchClass(false)),
              )
              if (added.length > matchLimit) break
            }
            ;({ deco, capped } = firstMatches(
              state.doc,
              deco.add(state.doc, added),
              current.query.search,
              current.capped,
            ))
          }
        }
        const previous = {
          from: tr.mapping.map(oldState.selection.from),
          to: tr.mapping.map(oldState.selection.to),
        }
        for (const [selection, active] of [
          [previous, false],
          [state.selection, true],
        ] as const) {
          const matches = deco
            .find(selection.from, selection.to)
            .filter(
              (item) =>
                item.from === selection.from && item.to === selection.to,
            )
          const replacements = matches.map((item) =>
            Decoration.inline(item.from, item.to, matchClass(active)),
          )
          deco = deco.remove(matches).add(state.doc, replacements)
        }
        return { ...current, deco, capped }
      },
    },
  })
}

function highlights(state: EditorState, query: SearchQuery): HighlightState {
  const deco: Decoration[] = []
  let capped = false
  if (query.valid) {
    const { from, to } = state.selection
    for (const match of formattedMatches(state.doc, query.search)) {
      if (deco.length === matchLimit) {
        capped = true
        break
      }
      deco.push(
        Decoration.inline(
          match.from,
          match.to,
          matchClass(match.from === from && match.to === to),
        ),
      )
    }
  }
  return {
    query,
    range: null,
    deco: DecorationSet.create(state.doc, deco),
    capped,
  }
}

// Keeps the highlights the first `matchLimit` matches, as the session counts them. The set is counted again because mapping drops a decoration whose text was deleted.
function firstMatches(
  doc: ProseNode,
  deco: DecorationSet,
  pattern: string,
  capped: boolean,
): { deco: DecorationSet; capped: boolean } {
  const items = deco.find()
  if (items.length > matchLimit) {
    items.sort((left, right) => left.from - right.from)
    return { deco: deco.remove(items.slice(matchLimit)), capped: true }
  }
  if (!capped) return { deco, capped }
  const end = items.reduce((last, item) => Math.max(last, item.to), 0)
  const added: Decoration[] = []
  for (const match of formattedMatches(doc, pattern, end)) {
    if (items.length + added.length === matchLimit)
      return { deco: deco.add(doc, added), capped: true }
    added.push(Decoration.inline(match.from, match.to, matchClass(false)))
  }
  return { deco: deco.add(doc, added), capped: false }
}

export function highlighted(
  state: EditorState,
  search: string,
): { current: number; total: number; capped: boolean } | undefined {
  const highlight = getSearchState(state) as HighlightState | undefined
  if (
    !search ||
    !highlight?.query.valid ||
    highlight.query.search !== escapedPattern(search)
  )
    return undefined
  const { from, to } = state.selection
  const items = highlight.deco.find()
  let before = 0,
    selected = false
  for (const item of items) {
    if (item.from < from) before++
    else if (item.from === from && item.to === to) selected = true
  }
  return {
    current: selected ? before + 1 : 0,
    total: items.length,
    capped: highlight.capped,
  }
}

export function escapedPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
export function* eachLiteralMatch(
  text: string,
  search: string,
): Generator<TextMatch> {
  if (!search) return
  const pattern = new RegExp(escapedPattern(search), 'giu')
  for (const match of text.matchAll(pattern))
    yield { from: match.index, to: match.index + match[0].length }
}
export function literalMatches(text: string, search: string): TextMatch[] {
  return [...eachLiteralMatch(text, search)]
}
export function findLiteral(
  text: string,
  search: string,
  from = 0,
): TextMatch | undefined {
  const matches = literalMatches(text, search)
  return matches.find((match) => match.from >= from) ?? matches[0]
}
export function replaceLiteral(
  text: string,
  search: string,
  replacement: string,
  selection: TextMatch,
  all = false,
): LiteralReplacement {
  const matches = literalMatches(text, search)
  const selected =
    matches.find(
      (match) => match.from === selection.from && match.to === selection.to,
    ) ??
    matches.find((match) => match.from >= selection.to) ??
    matches[0]
  const changed = (all ? matches : selected ? [selected] : []).filter(
    (match) => text.slice(match.from, match.to) !== replacement,
  )
  if (!changed.length) return { ...selection, text, count: 0 }
  let output = text
  for (const match of [...changed].reverse())
    output = output.slice(0, match.from) + replacement + output.slice(match.to)
  if (!all)
    return {
      text: output,
      count: 1,
      from: changed[0]!.from,
      to: changed[0]!.from + replacement.length,
    }
  const map = (position: number) => {
    let difference = 0
    for (const match of changed) {
      if (position < match.from) break
      if (position <= match.to)
        return (
          match.from +
          difference +
          (position === match.from ? 0 : replacement.length)
        )
      difference += replacement.length - (match.to - match.from)
    }
    return position + difference
  }
  return {
    text: output,
    count: changed.length,
    from: map(selection.from),
    to: map(selection.to),
  }
}

function formattedQuery(text: string): SearchQuery {
  // Unicode regexp matching retains offsets when lowercasing would expand a character.
  return new SearchQuery({
    search: escapedPattern(text),
    regexp: true,
    literal: true,
    filter: (state, match) => accepted(state.doc, match.from, match.to),
  })
}

// Positions are relative to the content of `node`, so a caller holding the textblock resolves it without walking the document.
function accepted(node: ProseNode, from: number, to: number): boolean {
  const start = node.resolve(from)
  const end = node.resolve(to)
  if (start.parent !== end.parent || !start.parent.inlineContent) return false
  if (
    ['comment_inline', 'comment_block', 'reference_definition'].includes(
      start.parent.type.name,
    )
  )
    return false
  let textOnly = true
  node.slice(from, to).content.forEach((child) => {
    if (!child.isText) textOnly = false
  })
  return textOnly
}

const blockTexts = new WeakMap<ProseNode, string>()
// The text prosemirror-search 1.1.1 matches against, so positions agree with its `findNext`.
function blockText(node: ProseNode): string {
  let text = blockTexts.get(node)
  if (text !== undefined) return text
  text = ''
  for (let index = 0; index < node.childCount; index++) {
    const child = node.child(index)
    if (child.isText) text += child.text
    else if (child.isLeaf) text += '\ufffc'
    else text += ` ${blockText(child)} `
  }
  blockTexts.set(node, text)
  return text
}

function* textblocks(
  node: ProseNode,
  start: number,
  from: number,
  to: number,
): Generator<[ProseNode, number]> {
  for (
    let index = 0, position = start;
    index < node.childCount && position < to;
    index++
  ) {
    const child = node.child(index)
    const end = position + child.nodeSize
    if (end > from) {
      if (child.inlineContent) yield [child, position + 1]
      else if (!child.isLeaf) yield* textblocks(child, position + 1, from, to)
    }
    position = end
  }
}

// One pass over the document: `SearchQuery.findNext` in prosemirror-search 1.1.1 scans from the first block on every call.
export function* formattedMatches(
  doc: ProseNode,
  pattern: string,
  from = 0,
  to = doc.content.size,
): Generator<TextMatch> {
  if (!pattern) return
  const expression = new RegExp(pattern, 'giu')
  for (const [block, start] of textblocks(doc, 0, from, to)) {
    searchWork.blocks++
    const text = blockText(block).slice(
      0,
      Math.min(block.content.size, to - start),
    )
    expression.lastIndex = Math.max(0, from - start)
    for (;;) {
      const match = expression.exec(text)
      if (!match) break
      const end = match.index + match[0].length
      if (accepted(block, match.index, end))
        yield { from: start + match.index, to: start + end }
      else expression.lastIndex = match.index + 1
    }
  }
}

export function findFormatted(view: EditorView, text: string): boolean {
  const query = formattedQuery(text)
  const previous = getSearchState(view.state)?.query.search
  let tr = setSearchState(view.state.tr, query)
  let found = false
  if (text) {
    const start =
      previous === query.search
        ? view.state.selection.to
        : view.state.selection.from
    const match =
      query.findNext(view.state, start) ?? query.findNext(view.state, 0)
    if (match) {
      found = true
      tr = tr
        .setSelection(TextSelection.create(tr.doc, match.from, match.to))
        .scrollIntoView()
    } else tr = tr.setSelection(Selection.near(view.state.selection.$to))
  } else if (previous)
    tr = tr.setSelection(Selection.near(view.state.selection.$to))
  view.dispatch(tr)
  return found
}

function replacementSlice(
  state: EditorState,
  from: number,
  to: number,
  value: string,
): Slice {
  const start = state.doc.resolve(from)
  const marks = replacementMarks(state, from, to)
  const nodes: ProseNode[] = []
  if (start.parent.type.spec.code) {
    if (value) nodes.push(state.schema.text(value, marks))
  } else {
    nodes.push(
      ...literalTextNodes(state.schema, value, marks, htmlBreakAt(start)),
    )
  }
  return new Slice(Fragment.fromArray(nodes), 0, 0)
}

export function replaceFormatted(
  view: EditorView,
  search: string,
  replacement: string,
  preflight: (tr: Transaction) => void,
  all = false,
): number {
  if (!search) return 0
  const state = view.state
  const query = formattedQuery(search)
  if (!query.valid) return 0
  const matches: TextMatch[] = []
  if (all) matches.push(...formattedMatches(state.doc, query.search))
  else {
    const selection = state.selection
    const current = query.findNext(state, selection.from, selection.to)
    const match =
      (current?.from === selection.from && current.to === selection.to
        ? current
        : undefined) ??
      query.findNext(state, selection.to) ??
      query.findNext(state, 0)
    if (match) matches.push(match)
  }
  const value = replacement.replace(/\r\n?/g, '\n')
  const changed = matches.filter(
    (match) => state.doc.textBetween(match.from, match.to) !== value,
  )
  if (!changed.length) return 0
  let tr = setSearchState(state.tr, query)
  for (const match of [...changed].reverse()) {
    tr.replace(
      match.from,
      match.to,
      replacementSlice(state, match.from, match.to, value),
    )
  }
  if (!all) {
    const match = changed[0]!
    tr = tr.setSelection(
      TextSelection.create(tr.doc, match.from, tr.mapping.map(match.to, 1)),
    )
  }
  try {
    preflight(tr)
  } catch (error) {
    throw coded(error, 'preservation')
  }
  view.dispatch(closeHistory(tr).scrollIntoView())
  view.dispatch(closeHistory(view.state.tr).setMeta('addToHistory', false))
  return changed.length
}

export function replaceFormattedRange(
  view: EditorView,
  from: number,
  to: number,
  replacement: string,
  preflight: (tr: Transaction) => void,
): boolean {
  const start = view.state.doc.resolve(from)
  const end = view.state.doc.resolve(to)
  let textOnly = start.parent === end.parent && start.parent.inlineContent
  // Visit only the block's own content: walking the document would reach the enclosing list, quote or table and refuse the range.
  if (textOnly)
    start.parent.nodesBetween(start.parentOffset, end.parentOffset, (node) => {
      if (!node.isText) textOnly = false
    })
  if (!textOnly)
    throw new InkKitError(
      'invalid-range',
      'Replacement requires literal text within one block',
    )
  const value = replacement.replace(/\r\n?/g, '\n')
  if (view.state.doc.textBetween(from, to) === value) return false
  const tr = closeHistory(
    view.state.tr.replace(
      from,
      to,
      replacementSlice(view.state, from, to, value),
    ),
  )
  tr.setSelection(TextSelection.create(tr.doc, from, tr.mapping.map(to, 1)))
  try {
    preflight(tr)
  } catch (error) {
    throw coded(error, 'preservation')
  }
  view.dispatch(tr)
  view.dispatch(closeHistory(view.state.tr).setMeta('addToHistory', false))
  return true
}
