import { exitParagraphs } from './code-exit'
import { closesInMark } from './inline-html-marks'
import { matchingTextEdges } from './text-edges'
import { Fragment, type Node as ProseNode } from '@milkdown/kit/prose/model'
import { literalCommentSpans } from './comments'
import type { DocumentFormat } from './types'
import type { SourceChange } from './source-typing'

export const sourceAttribute = 'inkkitSource'
export interface SourceProvenance {
  readonly text: string
  readonly format: DocumentFormat
  readonly from: number
  readonly to: number
}

const lineBlock = (node: ProseNode) =>
  node.type.name === 'paragraph' ||
  (node.type.name === 'heading' && node.attrs.form === 'setext')

const cutAtLineEnd = (child: ProseNode) =>
  child.type.name === 'hardbreak' &&
  !child.attrs.isInline &&
  !child.attrs.isHTML &&
  !closesInMark(child)

function pushEndBreaks(node: ProseNode, pos: number, positions: number[]) {
  let at = pos + node.nodeSize - 1
  for (let index = node.childCount - 1; index >= 0; index--) {
    const child = node.child(index)
    if (!cutAtLineEnd(child)) break
    at -= child.nodeSize
    positions.push(at)
  }
}

export function lineEndBreaks(doc: ProseNode): number[] {
  const positions: number[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    if (lineBlock(node)) pushEndBreaks(node, pos, positions)
    return false
  })
  return positions
}

export function loadedLineEndBreaks(
  doc: ProseNode,
  loaded: ProseNode,
  from: number,
  to: number,
): number[] {
  const positions: number[] = []
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true
    if (
      lineBlock(node) &&
      node.lastChild &&
      cutAtLineEnd(node.lastChild) &&
      holds(loadedOf(loaded).broken, node)
    )
      pushEndBreaks(node, pos, positions)
    return false
  })
  return positions
}

interface KeptBreaks {
  readonly breaks: Set<ProseNode>
  // Every node holding a kept break, which the caches keyed by node cannot answer for.
  readonly holders: Set<ProseNode>
}

function keptBreaks(
  doc: ProseNode,
  positions: readonly number[],
): KeptBreaks | undefined {
  let kept: KeptBreaks | undefined
  for (const pos of positions) {
    const node = pos < doc.content.size ? doc.nodeAt(pos) : null
    if (!node || !cutAtLineEnd(node)) continue
    kept ??= { breaks: new Set(), holders: new Set() }
    kept.breaks.add(node)
    const $pos = doc.resolve(pos)
    for (let depth = 0; depth <= $pos.depth; depth++)
      kept.holders.add($pos.node(depth))
  }
  return kept
}

interface Loaded {
  readonly spaced: Map<string, ProseNode[]>
  readonly broken: Map<string, ProseNode[]>
  readonly completed: WeakMap<ProseNode, ProseNode>
  readonly results: WeakMap<ProseNode, ProseNode>
}
const loadedLines = new WeakMap<ProseNode, Loaded>()
const endKey = (node: ProseNode) => `${node.type.name}\0${node.textContent}`
const holds = (lines: Map<string, ProseNode[]>, node: ProseNode) =>
  lines.get(endKey(node))?.some((loaded) => loaded.eq(node)) ?? false

function loadedOf(baseline: ProseNode): Loaded {
  let loaded = loadedLines.get(baseline)
  if (loaded) return loaded
  const spaced = new Map<string, ProseNode[]>()
  const broken = new Map<string, ProseNode[]>()
  const add = (lines: Map<string, ProseNode[]>, node: ProseNode) => {
    const key = endKey(node)
    lines.set(key, [...(lines.get(key) ?? []), node])
  }
  baseline.descendants((node) => {
    if (!node.isTextblock) return true
    if (withoutEndBlanks(node) !== node) add(spaced, node)
    if (lineBlock(node) && node.lastChild && cutAtLineEnd(node.lastChild))
      add(broken, node)
    return false
  })
  loaded = {
    spaced,
    broken,
    completed: new WeakMap(),
    results: new WeakMap(),
  }
  loadedLines.set(baseline, loaded)
  return loaded
}

interface Saving {
  readonly loaded: Loaded
  readonly kept?: KeptBreaks
}

// Transient trailing breaks stay in the editing document and history, but preservation is not asked to save a boundary CommonMark cannot reopen.
const completedLines = new WeakMap<ProseNode, ProseNode>()
function completedSource(node: ProseNode, saving?: Saving): ProseNode {
  const holder = saving?.kept?.holders.has(node) ?? false
  const cache = saving?.loaded.completed ?? completedLines
  const cached = holder ? undefined : cache.get(node)
  if (cached) return cached
  let result = node
  if (lineBlock(node)) {
    const last = node.lastChild
    if (
      last &&
      cutAtLineEnd(last) &&
      !(saving && holds(saving.loaded.broken, node))
    ) {
      let end = node.content.size
      for (let index = node.childCount - 1; index >= 0; index--) {
        const child = node.child(index)
        if (!cutAtLineEnd(child) || saving?.kept?.breaks.has(child)) break
        end -= child.nodeSize
      }
      if (end !== node.content.size)
        result = node.copy(node.content.cut(0, end))
    }
  } else if (!node.isLeaf && !node.isTextblock) {
    const children: ProseNode[] = []
    node.forEach((child) => children.push(completedSource(child, saving)))
    if (
      saving &&
      node.type === node.type.schema.topNodeType &&
      node.lastChild &&
      exitParagraphs.has(node.lastChild)
    )
      children.pop()
    if (
      children.length !== node.childCount ||
      children.some((child, index) => child !== node.child(index))
    )
      result = node.copy(Fragment.fromArray(children))
  }
  if (holder) saving!.kept!.holders.add(result)
  else cache.set(node, result)
  return result
}

// Markdown trims trailing spaces and tabs, so saving them takes `&#x20;`, which other apps show as text. A block of only spaces keeps them, and so do spaces after a soft break, or the block would end in a line ending Markdown drops.
function withoutEndBlanks(node: ProseNode, kept?: KeptBreaks): ProseNode {
  if (node.type.name !== 'paragraph' && node.type.name !== 'heading')
    return node
  let end = node.content.size,
    blanks = false
  for (let index = node.childCount - 1; index >= 0; index--) {
    const child = node.child(index)
    if (child.type.name === 'hardbreak' && !child.attrs.isHTML) {
      if (
        child.attrs.isInline ||
        closesInMark(child) ||
        kept?.breaks.has(child)
      )
        return node
      end -= child.nodeSize
      continue
    }
    if (child.isText && !child.marks.some((mark) => mark.type.spec.code)) {
      const length = child.text!.replace(/[ \t]+$/, '').length
      blanks ||= length < child.nodeSize
      end -= child.nodeSize - length
      if (!length) continue
    }
    return blanks ? node.copy(node.content.cut(0, end)) : node
  }
  return node
}

/** Typed text usually ends in a space: iOS predictive text adds one after each word. A block that reads as one of `baseline`'s keeps its own, so an unedited document saves its bytes. */
export function withoutTypedEndBlanks(
  doc: ProseNode,
  baseline: ProseNode,
  kept?: KeptBreaks,
): ProseNode {
  const { spaced, results } = loadedOf(baseline)
  const visit = (node: ProseNode): ProseNode => {
    const holder = kept?.holders.has(node) ?? false
    const cached = holder ? undefined : results.get(node)
    if (cached) return cached
    let result = node
    if (node.isTextblock) {
      const trimmed = withoutEndBlanks(node, kept)
      if (trimmed !== node && !holds(spaced, node)) result = trimmed
    } else if (!node.isLeaf) {
      const children: ProseNode[] = []
      node.forEach((child) => children.push(visit(child)))
      if (children.some((child, index) => child !== node.child(index)))
        result = node.copy(Fragment.fromArray(children))
    }
    if (!holder) results.set(node, result)
    return result
  }
  return visit(doc)
}

// A loaded break is followed by its position through edits, and by its whole line through an undo that restores it once deleted.
export function savedSource(
  doc: ProseNode,
  baseline: ProseNode,
  loadedBreaks: readonly number[],
): ProseNode {
  const kept = keptBreaks(doc, loadedBreaks)
  const completed = withoutSource(
    completedSource(doc, { loaded: loadedOf(baseline), kept }),
  )
  kept?.holders.add(completed)
  return withoutTypedEndBlanks(completed, baseline, kept)
}

const withoutSource = (doc: ProseNode) =>
  doc.attrs[sourceAttribute] == null
    ? doc
    : doc.type.create({ ...doc.attrs, [sourceAttribute]: null }, doc.content)

export function cleanSourceDoc(doc: ProseNode): ProseNode {
  return withoutSource(completedSource(doc))
}

export function rawOffset(source: string, normalized: number): number {
  let position = 0,
    count = 0
  while (position < source.length && count < normalized) {
    if (source[position] === '\r' && source[position + 1] === '\n') position++
    position++
    count++
  }
  return position
}

export function normalizedOffset(source: string, raw: number): number {
  return source.slice(0, raw).replace(/\r\n?/g, '\n').length
}

export function editedPlainSource(previous: string, value: string): string {
  const normalized = previous.replace(/\r\n?/g, '\n')
  if (normalized === value) return previous
  const { prefix, suffix } = matchingTextEdges(normalized, value)
  const ending = /\r\n|\r|\n/.exec(previous)?.[0] ?? '\n'
  return (
    previous.slice(0, rawOffset(previous, prefix)) +
    value
      .slice(prefix, value.length - suffix)
      .replace(/\r\n?/g, '\n')
      .replaceAll('\n', ending) +
    previous.slice(rawOffset(previous, normalized.length - suffix))
  )
}

/** Offsets are of the `\n` form the surface shows; each change lands where it falls, so untouched line endings, including mixed ones, stay. New endings take the document's first. */
export function changedSource(
  previous: string,
  changes: readonly SourceChange[],
): string {
  if (!changes.length) return previous
  const ending = /\r\n|\r|\n/.exec(previous)?.[0] ?? '\n'
  let result = ''
  let cursor = 0
  let raw = 0
  let count = 0
  const rawAt = (normalized: number) => {
    while (raw < previous.length && count < normalized) {
      if (previous[raw] === '\r' && previous[raw + 1] === '\n') raw++
      raw++
      count++
    }
    return raw
  }
  for (const { from, to, text } of changes) {
    const start = rawAt(from)
    const stop = rawAt(to)
    result +=
      previous.slice(cursor, start) +
      text.replace(/\r\n?/g, '\n').replaceAll('\n', ending)
    cursor = stop
  }
  return result + previous.slice(cursor)
}

export function sourceSelection(
  source: string,
  start: number,
  end: number,
): { markdown: string; shareable: string } {
  const from = rawOffset(source, start),
    to = rawOffset(source, end)
  let shareable = '',
    cursor = from
  for (const span of literalCommentSpans(source)) {
    if (span.end <= from || span.start >= to) continue
    if (span.start > cursor)
      shareable += source.slice(cursor, Math.min(span.start, to))
    cursor = Math.max(cursor, Math.min(span.end, to))
  }
  shareable += source.slice(cursor, to)
  return { markdown: source.slice(from, to), shareable }
}
