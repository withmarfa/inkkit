import type { Ctx } from '@milkdown/kit/ctx'
import { parserCtx, serializerCtx } from '@milkdown/kit/core'
import { InputRule, undoInputRule } from '@milkdown/kit/prose/inputrules'
import {
  Fragment,
  type Attrs,
  type Node as ProseNode,
  type NodeType,
  type ResolvedPos,
} from '@milkdown/kit/prose/model'
import {
  TextSelection,
  type Command,
  type Transaction,
} from '@milkdown/kit/prose/state'
import { codeBlockSchema } from '@milkdown/kit/preset/commonmark'
import { $ctx, $inputRule, $shortcut } from '@milkdown/kit/utils'
import { mac } from './modifier'

// ProseMirror changes a block's type by dropping what the new type cannot hold, so a code block holds the Markdown source of the block it came from, and code becomes text line by line.

/** Finds the authored Markdown of the textblocks at `positions`; a block left out uses InkKit's own form. The editor reads the preserved source. */
export type AuthoredSources = (
  doc: ProseNode,
  positions: readonly number[],
) => ReadonlyMap<number, string>

export const authoredSourcesCtx = $ctx<
  AuthoredSources | null,
  'inkkitAuthoredSources'
>(null, 'inkkitAuthoredSources')

const isCode = (type: NodeType) => type.name === 'code_block'
const isText = (type: NodeType) =>
  type.name === 'paragraph' || type.name === 'heading'
const convertible = (type: NodeType) => isCode(type) || isText(type)
const keepsSyntax = (type: NodeType) =>
  type.name === 'comment_block' || type.name === 'literal_markdown'

function writtenInlineSource(ctx: Ctx, node: ProseNode): string {
  if (!node.content.size) return ''
  const { schema } = node.type
  const doc = schema.topNodeType.create(null, [
    schema.nodes.paragraph!.create(null, node.content),
  ])
  return ctx.get(serializerCtx)(doc).replace(/\n$/, '')
}

function isInlineSource(ctx: Ctx, node: ProseNode, text: string): boolean {
  try {
    const doc = ctx.get(parserCtx)(text)
    return (
      doc.childCount === 1 &&
      doc.firstChild!.type.name === 'paragraph' &&
      doc.firstChild!.content.eq(node.content)
    )
  } catch {
    return false
  }
}

function withoutContainers(doc: ProseNode, pos: number, text: string): string {
  const $pos = doc.resolve(pos)
  let prefix = ''
  for (let depth = 1; depth <= $pos.depth; depth++) {
    const name = $pos.node(depth).type.name
    if (name === 'blockquote' || name === 'inkkit_callout')
      prefix += '(?:[ \\t]{0,3}>[ \\t]?)?'
    else if (name === 'list_item' || name === 'footnote_definition')
      prefix += '[ \\t]*'
  }
  if (!prefix) return text
  const marker = new RegExp(`^${prefix}`)
  return text
    .split('\n')
    .map((line, index) => (index ? line.replace(marker, '') : line))
    .join('\n')
}

function inlineSources(
  ctx: Ctx,
  doc: ProseNode,
  positions: readonly number[],
): Map<number, string> {
  const filled = positions.filter((pos) => doc.nodeAt(pos)!.content.size)
  const authored =
    filled.length && ctx.isInjected(authoredSourcesCtx.key)
      ? ctx.get(authoredSourcesCtx.key)?.(doc, filled)
      : undefined
  const sources = new Map<number, string>()
  for (const pos of positions) {
    const node = doc.nodeAt(pos)!
    const found = authored?.get(pos)
    const text =
      found === undefined
        ? undefined
        : withoutContainers(doc, pos, found.replace(/\r\n?/g, '\n'))
    sources.set(
      pos,
      !node.content.size
        ? ''
        : text !== undefined && isInlineSource(ctx, node, text)
          ? text
          : writtenInlineSource(ctx, node),
    )
  }
  return sources
}

function replaceContent(tr: Transaction, pos: number, content: Fragment) {
  const current = tr.doc.nodeAt(pos)!.content
  const start = current.findDiffStart(content)
  if (start == null) return
  let { a, b } = current.findDiffEnd(content)!
  const overlap = start - Math.min(a, b)
  if (overlap > 0) {
    a += overlap
    b += overlap
  }
  tr.replaceWith(pos + 1 + start, pos + 1 + a, content.cut(start, b))
}

function convert(
  tr: Transaction,
  pos: number,
  type: NodeType,
  attrs: Attrs | null,
  source: string | undefined,
) {
  const node = tr.doc.nodeAt(pos)!
  const { schema } = type
  if (isCode(type) && !isCode(node.type)) {
    const text = source ?? ''
    replaceContent(
      tr,
      pos,
      text ? Fragment.from(schema.text(text)) : Fragment.empty,
    )
    tr.setNodeMarkup(pos, type, attrs)
  } else if (isCode(node.type) && !isCode(type)) {
    tr.setNodeMarkup(pos, type, attrs)
    const breaks: Array<[number, number]> = []
    node.forEach((child, offset) => {
      for (const line of child.text?.matchAll(/\r\n?|\n/g) ?? [])
        breaks.push([pos + 1 + offset + line.index, line[0].length])
    })
    for (const [at, length] of breaks.reverse())
      tr.replaceWith(
        at,
        at + length,
        schema.nodes.hardbreak!.create({ isInline: true }),
      )
  } else {
    tr.setBlockType(pos + 1, pos + 1, type, attrs)
  }
}

function changeable(doc: ProseNode, pos: number, type: NodeType): boolean {
  const node = doc.nodeAt(pos)!
  if (!convertible(node.type) || !convertible(type)) return false
  const $pos = doc.resolve(pos)
  const index = $pos.index()
  return $pos.parent.canReplaceWith(index, index + 1, type)
}

export function convertTextblocks(
  ctx: Ctx,
  tr: Transaction,
  from: number,
  to: number,
  type: NodeType,
  attrs: Attrs | null = null,
): boolean {
  const targets: number[] = []
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true
    if (
      !node.hasMarkup(type, attrs ?? undefined) &&
      changeable(tr.doc, pos, type)
    )
      targets.push(pos)
    return false
  })
  const sources = isCode(type)
    ? inlineSources(
        ctx,
        tr.doc,
        targets.filter((pos) => !isCode(tr.doc.nodeAt(pos)!.type)),
      )
    : undefined
  const start = tr.steps.length
  for (const pos of targets)
    convert(
      tr,
      tr.mapping.slice(start).map(pos, 1),
      type,
      attrs,
      sources?.get(pos),
    )
  return targets.length > 0
}

// In prosemirror-model 1.25.12, returning false from nodesBetween skips descendants but still visits siblings.
const childEnds = new WeakMap<ProseNode, number[]>()

function endsOf(node: ProseNode): readonly number[] {
  const cached = childEnds.get(node)
  if (cached) return cached
  const ends: number[] = []
  let pos = 0
  for (let index = 0; index < node.childCount; index++) {
    pos += node.child(index).nodeSize
    ends.push(pos)
  }
  childEnds.set(node, ends)
  return ends
}

export function childEndOffsets(node: ProseNode): readonly number[] {
  return endsOf(node)
}

export function topChildEnds(doc: ProseNode): readonly number[] {
  return endsOf(doc)
}

export function childOverlapping(ends: readonly number[], pos: number): number {
  let low = 0
  let high = ends.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (ends[middle]! <= pos) low = middle + 1
    else high = middle
  }
  return low
}

function textblockAt(
  node: ProseNode,
  start: number,
  pos: number,
  knownSize?: number,
): { from: number; to: number } | undefined {
  const size = knownSize ?? node.nodeSize
  if (node.isTextblock) {
    const end = start + size
    return start < pos && end >= pos ? { from: start, to: end } : undefined
  }
  if (node.isLeaf || !node.childCount) return
  const ends = endsOf(node)
  const content = start + 1
  // The exclusive end still belongs to the child that stops there, so search one position earlier.
  const index = childOverlapping(ends, pos - content - 1)
  if (index >= ends.length) return
  const previous = index === 0 ? 0 : ends[index - 1]!
  const childStart = content + previous
  return textblockAt(
    node.child(index),
    childStart,
    pos,
    ends[index]! - previous,
  )
}

export function textblockBounds(
  doc: ProseNode,
  pos: number,
): { from: number; to: number } | undefined {
  if (pos <= 0) return
  const ends = endsOf(doc)
  const index = childOverlapping(ends, pos - 1)
  if (index >= ends.length) return
  const from = index === 0 ? 0 : ends[index - 1]!
  return textblockAt(doc.child(index), from, pos)
}

export function findTextblock(
  doc: ProseNode,
  from: number,
  to: number,
  test: (node: ProseNode, pos: number) => boolean,
): number | undefined {
  const scan = (node: ProseNode, contentStart: number): number | undefined => {
    const ends = endsOf(node)
    for (let index = 0; index < ends.length; index++) {
      const pos = contentStart + (index === 0 ? 0 : ends[index - 1]!)
      const end = contentStart + ends[index]!
      if (pos >= to) return
      if (end <= from) continue
      const child = node.child(index)
      if (child.isTextblock) {
        if (test(child, pos)) return pos
      } else if (child.content.size) {
        const nested = scan(child, pos + 1)
        if (nested != null) return nested
      }
      if (end >= to) return
    }
  }
  const ends = topChildEnds(doc)
  for (let index = childOverlapping(ends, from); index < ends.length; index++) {
    const pos = index === 0 ? 0 : ends[index - 1]!
    const end = ends[index]!
    if (pos >= to) return undefined
    if (end <= from) continue
    const child = doc.child(index)
    if (child.isTextblock) {
      if (test(child, pos)) return pos
    } else if (child.content.size) {
      const nested = scan(child, pos + 1)
      if (nested != null) return nested
    }
    if (end >= to) return undefined
  }
  return undefined
}

interface BlockAnswer {
  key: string
  from: number
  to: number
  answer: boolean
  witness: number | null
}

const blockAnswers = new WeakMap<ProseNode, BlockAnswer[]>()

function textblocksCanChange(
  doc: ProseNode,
  from: number,
  to: number,
  type: NodeType,
  attrs: Attrs | null,
): boolean {
  const key = `${type.name}:${attrs ? JSON.stringify(attrs) : ''}`
  const stored = blockAnswers.get(doc) ?? []
  const previous = stored.find((item) => item.key === key)
  const test = (node: ProseNode, pos: number) =>
    !node.hasMarkup(type, attrs ?? undefined) && changeable(doc, pos, type)
  const save = (answer: boolean, at: number | null): boolean => {
    const witness =
      at == null || to <= from ? null : Math.min(Math.max(at, from), to - 1)
    const next = { key, from, to, answer, witness }
    const rest = stored.filter((item) => item.key !== key)
    blockAnswers.set(doc, [...rest, next])
    return answer
  }
  if (previous && previous.from === from && previous.to === to)
    return previous.answer
  const oneEnd =
    previous &&
    ((previous.from === from && previous.to !== to) ||
      (previous.to === to && previous.from !== from))
  if (previous && oneEnd) {
    if (
      previous.answer &&
      previous.witness != null &&
      previous.witness >= from &&
      previous.witness < to
    )
      return save(true, previous.witness)
    if (!previous.answer && from >= previous.from && to <= previous.to)
      return save(false, null)
    if (!previous.answer) {
      const sliceFrom = previous.from === from ? previous.to : from
      const sliceTo = previous.from === from ? to : previous.from
      const held = textblockBounds(doc, Math.min(previous.from, previous.to))
      const other = textblockBounds(doc, Math.max(previous.from, previous.to))
      const moved = previous.from === from ? to : from
      const block = previous.from === from ? other : held
      if (block && moved > block.from && moved <= block.to)
        return save(false, null)
      const witness = findTextblock(
        doc,
        Math.min(sliceFrom, sliceTo),
        Math.max(sliceFrom, sliceTo),
        test,
      )
      return save(witness != null, witness ?? null)
    }
  }
  const witness = findTextblock(doc, from, to, test)
  return save(witness != null, witness ?? null)
}

export function setTextblockType(
  ctx: Ctx,
  type: NodeType,
  attrs: Attrs | null = null,
): Command {
  return (state, dispatch) => {
    const tr = state.tr
    let applicable = false
    for (const { $from, $to } of state.selection.ranges) {
      if (!dispatch) {
        if (applicable) break
        applicable = textblocksCanChange(
          state.doc,
          $from.pos,
          $to.pos,
          type,
          attrs,
        )
      } else if (
        convertTextblocks(
          ctx,
          tr,
          tr.mapping.map($from.pos, 1),
          tr.mapping.map($to.pos, -1),
          type,
          attrs,
        )
      )
        applicable = true
    }
    if (applicable && dispatch) dispatch(tr.scrollIntoView())
    return applicable
  }
}

export const codeBlockInputRule = $inputRule(
  (ctx) =>
    new InputRule(
      /^```(?<language>[a-z]*)?[\s\n]$/,
      (state, match, start, end) => {
        const type = codeBlockSchema.type(ctx)
        const $start = state.doc.resolve(start)
        if (
          !$start
            .node(-1)
            .canReplaceWith($start.index(-1), $start.indexAfter(-1), type)
        )
          return null
        const tr = state.tr.delete(start, end)
        convertTextblocks(ctx, tr, start, start, type, {
          language: match.groups?.language ?? '',
        })
        return tr
      },
    ),
)

function caretAtEdge(
  selection: TextSelection | undefined,
  dir: -1 | 1,
): ResolvedPos | undefined {
  const $cursor = selection?.$cursor
  if (!$cursor?.parent.isTextblock) return undefined
  const offset = dir < 0 ? 0 : $cursor.parent.content.size
  return $cursor.parentOffset === offset ? $cursor : undefined
}

/** Backspace and Delete join blocks by dropping what the first cannot hold: at a code and paragraph boundary the second is first converted to the first's type. */
function joinKeepingSource(ctx: Ctx, dir: -1 | 1): Command {
  return (state, dispatch) => {
    const selection =
      state.selection instanceof TextSelection ? state.selection : undefined
    const $edge = caretAtEdge(selection, dir)
    if (!$edge || $edge.depth < 1) return false
    const index = $edge.index($edge.depth - 1) + (dir < 0 ? -1 : 1)
    const parent = $edge.node($edge.depth - 1)
    if (index < 0 || index >= parent.childCount) return false
    const neighbour = parent.child(index)
    const pair = [neighbour.type, $edge.parent.type]
    if (
      !neighbour.isTextblock ||
      // An empty block is deleted rather than joined; Backspace first takes back a just-typed fence.
      !neighbour.content.size ||
      !$edge.parent.content.size ||
      (dir < 0 && undoInputRule(state)) ||
      // Backspace at the start of a heading first lowers it, as elsewhere.
      (dir < 0 && $edge.parent.type.name === 'heading')
    )
      return false
    // A comment or literal block keeps its syntax: joining would move text across its delimiters.
    if (neighbour.type !== $edge.parent.type && pair.some(keepsSyntax))
      return true
    if (!pair.some(isCode) || !pair.some(isText)) return false
    const before = dir < 0 ? neighbour : $edge.parent
    const cut = dir < 0 ? $edge.before() : $edge.after()
    if (!dispatch) return true
    const tr = state.tr
    convertTextblocks(ctx, tr, cut + 1, cut + 1, before.type, before.attrs)
    tr.join(cut)
    tr.setSelection(TextSelection.create(tr.doc, cut - 1))
    dispatch(tr.scrollIntoView())
    return true
  }
}

export const joinKeepingSourceKeymap = $shortcut((ctx) => {
  const keys = (names: string[], dir: -1 | 1) =>
    Object.fromEntries(
      names.map((key) => [
        key,
        { key, onRun: () => joinKeepingSource(ctx, dir), priority: 60 },
      ]),
    )
  return {
    ...keys(
      [
        'Backspace',
        'Mod-Backspace',
        'Shift-Backspace',
        ...(mac ? ['Ctrl-h', 'Alt-Backspace'] : []),
      ],
      -1,
    ),
    ...keys(
      [
        'Delete',
        'Mod-Delete',
        ...(mac ? ['Ctrl-d', 'Ctrl-Alt-Backspace', 'Alt-Delete', 'Alt-d'] : []),
      ],
      1,
    ),
  }
})
