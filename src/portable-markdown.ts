import { remarkCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import type { List, Nodes, Paragraph, Parents, Root } from 'mdast'
import { leadingBOMLength } from './bom'
import { coded } from './errors'
import { markerAt } from './preserve-list'
import { signature } from './preserve-shape'
import type { SourceNode } from './preserve-types'

interface EmptyParagraph {
  node: Paragraph
  ancestors: Parents[]
  line: number
  before: string
}

const blank = /^[\s>]*$/

const isEmpty = (node: Nodes | undefined): node is Paragraph =>
  node?.type === 'paragraph' && node.children.length === 0

const startOf = (node: Nodes) => node.position!.start

function read(ctx: Ctx, text: string): Root {
  const remark = ctx.get(remarkCtx)
  return remark.runSync(remark.parse(text), text) as Root
}

function emptyParagraphs(root: Root, text: string): EmptyParagraph[] {
  const found: EmptyParagraph[] = []
  const lines = text.split(/\r\n|\n|\r/)
  const visit = (node: Nodes, ancestors: Parents[]): void => {
    if (isEmpty(node)) {
      // A task's paragraph starts at its checkbox, and a callout's first one at the callout's header.
      const end = node.position?.end
      const line = end ? lines[end.line - 1]!.slice(0, end.column - 1) : ''
      const before = /^(.*?)<br ?\/?>[ \t]*$/.exec(line)?.[1]
      if (end && before !== undefined)
        found.push({ node, ancestors, line: end.line - 1, before })
    } else if ('children' in node)
      for (const child of node.children) visit(child, [...ancestors, node])
  }
  visit(root, [])
  return found
}

// GFM reads `[ ]` with nothing after it as text, so an emptied task compares equal to its checkbox as text.
function content(root: Root): string {
  const visit = (node: SourceNode): SourceNode => {
    const { spread: _spread, ...rest } = node
    if (!node.children) return rest as SourceNode
    let children = node.children
    let { checked } = node
    const [first] = children
    const box =
      node.type === 'listItem' &&
      checked == null &&
      first?.type === 'paragraph' &&
      first.children?.length === 1 &&
      /^\[([ xX])\]$/.exec(first.children[0]!.value ?? '')
    if (box) {
      checked = box[1] !== ' '
      children = children.slice(1)
    }
    return {
      ...rest,
      ...(node.type === 'listItem' && { checked }),
      type: node.type,
      children: children
        .filter((child) => !isEmpty(child as unknown as Nodes))
        .map(visit),
    }
  }
  return signature(visit(root as unknown as SourceNode))
}

function separatesJoiningLists(
  { node, ancestors }: EmptyParagraph,
  text: string,
): boolean {
  const siblings = ancestors.at(-1)!.children as Nodes[]
  const at = siblings.indexOf(node)
  const next = siblings[at + 1]
  const before = siblings
    .slice(0, at)
    .filter((node) => !isEmpty(node))
    .at(-1)
  if (next?.type !== 'list' || before?.type !== 'list') return false
  const marker = (list: List) => markerAt(text, startOf(list).offset!)?.marker
  return next.ordered === before.ordered && marker(next) === marker(before)
}

function without(text: string, paragraphs: readonly EmptyParagraph[]): string {
  const parts = text.split(/(\r\n|\n|\r)/)
  const lines = parts.filter((_part, index) => index % 2 === 0)
  const endings = parts.filter((_part, index) => index % 2 === 1)
  const original = [...lines]
  const removed = new Set<Nodes>(paragraphs.map(({ node }) => node))
  const dropped = new Set<number>()
  const opened: number[] = []
  for (const { node, ancestors, line: at, before } of paragraphs) {
    const parent = ancestors.at(-1)!
    const kept = before.trimEnd()
    const siblings = parent.children as Nodes[]
    const alone = siblings.every((sibling) => removed.has(sibling))
    if (blank.test(before)) {
      if (siblings[0] === node ? !alone : blank.test(original[at - 1]!))
        dropped.add(at)
      else lines[at] = kept
      continue
    }
    if (parent.type === 'listItem' && typeof parent.checked === 'boolean') {
      lines[at] = `${kept} `
      continue
    }
    lines[at] = kept
    if (parent.type !== 'listItem') continue
    if (!alone) {
      opened.push(at)
      continue
    }
    // CommonMark: an item with nothing on its line cannot interrupt a paragraph, and `-` there underlines a setext heading.
    const list = ancestors.at(-2)!
    const around = ancestors.at(-3)!.children as Nodes[]
    const above = around[around.indexOf(list) - 1]
    if (
      list.children[0] === parent &&
      above?.type === 'paragraph' &&
      above.position!.end.line === at
    )
      lines[at] =
        before.slice(0, startOf(list).column - 1).trimEnd() +
        endings[at - 1] +
        kept
  }
  // CommonMark: an item that begins with a blank line ends at a second one.
  for (const line of opened)
    for (
      let at = line + 1;
      at < lines.length && (dropped.has(at) || blank.test(lines[at]!));
      at++
    )
      dropped.add(at)
  return lines
    .map((line, at) => (dropped.has(at) ? '' : line + (endings[at] ?? '')))
    .join('')
}

function emptied(ctx: Ctx, text: string): string {
  const root = read(ctx, text)
  const expected = content(root)
  let removed: EmptyParagraph[] = []
  let result = text
  const remove = (group: EmptyParagraph[]): void => {
    if (!group.length) return
    const candidate = without(text, [...removed, ...group])
    if (content(read(ctx, candidate)) === expected) {
      removed = [...removed, ...group]
      result = candidate
    } else if (group.length > 1) {
      const middle = group.length >> 1
      remove(group.slice(0, middle))
      remove(group.slice(middle))
    }
  }
  remove(
    emptyParagraphs(root, text).filter(
      (paragraph) => !separatesJoiningLists(paragraph, text),
    ),
  )
  return result
}

// Text at the start of a line after a blank one joins nothing before it, so each part can be tried without reading the whole document again.
function parts(root: Root, text: string): string[] {
  const first = root.children.findIndex((node) => !isEmpty(node))
  const starts = root.children
    .slice(first + 1)
    .filter(
      (node) =>
        node.type === 'paragraph' &&
        !isEmpty(node) &&
        startOf(node).column === 1,
    )
    .map((node) => startOf(node).offset!)
  return [0, ...starts].map((start, index) => text.slice(start, starts[index]))
}

export function portableMarkdown(ctx: Ctx, source: string): string {
  const mark = source.slice(0, leadingBOMLength(source))
  const text = source.slice(mark.length)
  try {
    const root = read(ctx, text)
    if (!emptyParagraphs(root, text).length) return source
    const result = parts(root, text)
      .map((part) => (/<br/.test(part) ? emptied(ctx, part) : part))
      .join('')
    // A part does not see the definitions elsewhere in the document.
    return (
      mark +
      (content(read(ctx, result)) === content(root)
        ? result
        : emptied(ctx, text))
    )
  } catch (error) {
    throw coded(error, 'preservation')
  }
}
