import { withoutLeadingBOM } from './bom'
import { parserCtx } from '@milkdown/kit/core'
import { remarkCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import type { Root } from 'mdast'
import { serialize } from './dialect'
import { decodedOffsets } from './decoded-offsets'
import { linkForm } from './link-form'
import { type SourceNode } from './preserve-types'
import { lf, form } from './preserve-shape'

/** A test reads it to tell an edit validated where it happened from one that read the whole document. */
export const preservationWork = { characters: 0 }

export function parseDoc(ctx: Ctx, text: string): ProseNode {
  preservationWork.characters += text.length
  return ctx.get(parserCtx)(text)
}

// A line's text leaves out the quote markers and indentation before it, but not a `>` indented too far to mark a quote.
function gutterWidth(raw: string, text: string): number {
  const line = decodedOffsets(raw.split(/[ \t]*[\r\n]/)[0]!)!.decoded
  let width = 0
  while (
    /[ \t>]/.test(line[width] ?? '') &&
    !text.startsWith(line.slice(width))
  )
    width++
  return width
}

// mdast-util-gfm-task-list-item 2.0.1 starts a task's paragraph after its box only when text follows, and starts text on the next line before that line's indent. A hard break straight after the box takes in the space that belongs to the box.
function startAfterBox(item: SourceNode, source: string): void {
  const paragraph = item.children?.find((child) => child.type === 'paragraph')
  const head = paragraph?.children?.[0]
  const start = head?.position?.start.offset
  if (typeof item.checked !== 'boolean' || start == null) return
  const previous = source[start - 1]!
  const gap =
    head!.type === 'text' && /[\r\n]/.test(previous)
      ? gutterWidth(
          source.slice(start, head!.position!.end.offset),
          head!.value!,
        )
      : Number(previous === ']')
  for (const node of [paragraph!, head!])
    node.position = {
      ...node.position!,
      start: { ...head!.position!.start, offset: start + gap },
    }
}

export function parseTree(ctx: Ctx, text: string): Root {
  preservationWork.characters += text.length
  const tree = ctx.get(remarkCtx).parse(text) as Root
  // Positions count from after a byte order mark.
  const body = withoutLeadingBOM(text)
  const visit = (node: SourceNode) => {
    if (node.type === 'link')
      node.data = {
        ...(node.data as object | undefined),
        inkkitLinkForm: linkForm(node, body),
      }
    if (node.type === 'listItem') startAfterBox(node, body)
    node.children?.forEach(visit)
  }
  visit(tree as unknown as SourceNode)
  return tree
}

export function write(ctx: Ctx, doc: ProseNode): string {
  const text = serialize(ctx, doc)
  preservationWork.characters += text.length
  return text
}

export function blockForm(ctx: Ctx, node: ProseNode): string {
  // An empty block inside a document is authored spacing and must remain a real block when read again.
  if (node.type.name === 'paragraph' && node.content.size === 0) return '<br />'
  const text = form(
    write(ctx, node.type.schema.topNodeType.create(null, [node])),
  )
  // A literal block's text is its source, so a line ending at its end is part of what it holds, though the writer drops it.
  let endings = ''
  const literal = (child: ProseNode) => {
    if (child.type.name === 'literal_markdown')
      endings += lf(/(?:\r?\n)*$/.exec(child.textContent)![0])
  }
  literal(node)
  node.descendants((child) => {
    literal(child)
    return !child.isTextblock
  })
  return text + endings
}

/** The test suite enables it, so every test also compares the two paths. */
export const crossCheck = {
  enabled: false,
  compared: 0,
  differences: [] as string[],
}
