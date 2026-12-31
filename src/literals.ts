import { withoutLeadingBOM } from './bom'
import { parserCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import { $ctx, $node, $remark } from '@milkdown/kit/utils'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { editorLabels } from './labels'
import { linkedSpans } from './linked-syntax'
import { decodedOffsets } from './decoded-offsets'
import type { Root, RootContent, Literal, Nodes, Paragraph } from 'mdast'
import {
  commentSource,
  literalCommentSpans,
  type CommentSpan,
} from './comments'

interface InkKitLiteral extends Literal {
  type: 'inkkitLiteral'
  comments?: CommentSpan[]
}
declare module 'mdast' {
  interface BlockContentMap {
    inkkitLiteral: InkKitLiteral
  }
  interface RootContentMap {
    inkkitLiteral: InkKitLiteral
  }
}

const unsupported = new Set(['html', 'image', 'imageReference'])

export function sourceFrontmatter(source: string): string | undefined {
  return /^(---|\+\+\+)\r?\n[\s\S]*?\r?\n\1(?:\r?\n|$)/.exec(source)?.[0]
}

export function lineBreakHTML(value: string): boolean {
  return ['<br />', '<br>', '<br >', '<br/>'].includes(value.trim())
}

function restoreInlineBreaks(node: Nodes, inline = false): void {
  // A paragraph holding only a break is a spacer; elsewhere the break is inline, including inside a link or formatting that is its only child.
  const container =
    (node.type === 'paragraph' &&
      (node.children.length > 1 || node.children[0]?.type !== 'html')) ||
    node.type === 'heading' ||
    node.type === 'tableCell'
  const restore = container || inline
  if ('children' in node) {
    node.children = node.children.map((child) =>
      restore && child.type === 'html' && lineBreakHTML(child.value)
        ? {
            type: 'break',
            data: { inkkitHTMLBreak: true },
            position: child.position,
          }
        : child,
    )
    node.children.forEach((child) => restoreInlineBreaks(child, restore))
  }
}
function containsUnsupported(
  node: Nodes,
  images: boolean,
  inline = false,
): boolean {
  // Only a standalone break is a spacer; inline HTML must remain literal.
  if (!inline && node.type === 'html' && lineBreakHTML(node.value)) return false
  if (node.type === 'paragraph' && node.children.length === 1) {
    const child = node.children[0]
    if (child?.type === 'html' && lineBreakHTML(child.value)) return false
  }
  // GFM ignores cells past the header's count.
  if (
    node.type === 'table' &&
    node.children.some(
      (row) => row.children.length > (node.children[0]?.children.length ?? 0),
    )
  )
    return true
  if (inline && node.type === 'html') return false
  return (
    (unsupported.has(node.type) && !(images && node.type === 'image')) ||
    ('children' in node &&
      node.children.some((child) =>
        containsUnsupported(
          child,
          images,
          inline ||
            node.type === 'paragraph' ||
            node.type === 'heading' ||
            node.type === 'tableCell',
        ),
      ))
  )
}

function containsUnresolved(node: Nodes, source: string): boolean {
  // An angle URL may contain square brackets.
  if (node.type === 'link') return false
  if (node.type === 'text') {
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start == null || end == null) return false
    const raw = source.slice(start, end)
    // Other brackets without a definition, such as `[S1]` or `[H][D]`, read as text.
    return /(?<!\\)\[\^[^\]\n]+\]/.test(raw)
  }
  return (
    'children' in node &&
    node.children.some((child) => containsUnresolved(child, source))
  )
}

function containsUnsupportedLinked(node: Nodes, source: string): boolean {
  const start = node.position?.start.offset,
    end = node.position?.end.offset
  if (start == null || end == null || node.type === 'definition') return false
  const supported: { from: number; to: number }[] = []
  // Code and comments are blanked before brackets are found, so a `]]` in them closes nothing.
  const text = source.slice(start, end).split('')
  const visit = (child: Nodes) => {
    if (
      [
        'inkkitWikiLink',
        'image',
        'code',
        'inlineCode',
        'link',
        'inkkitCommentInline',
        'inkkitCommentBlock',
      ].includes(child.type)
    ) {
      const from = child.position?.start.offset,
        to = child.position?.end.offset
      if (from != null && to != null) {
        supported.push({ from, to })
        if (!['inkkitWikiLink', 'image', 'link'].includes(child.type))
          for (let at = Math.max(from, start); at < Math.min(to, end); at++)
            if (text[at - start] !== '\n' && text[at - start] !== '\r')
              text[at - start] = ' '
      }
      return
    }
    if ('children' in child) child.children.forEach(visit)
  }
  visit(node)
  // An unclosed `[[` opens nothing.
  for (const span of linkedSpans(text.join(''))) {
    const from = start + span.from,
      to = start + span.to
    let escapes = 0
    while (from - escapes > 0 && source[from - escapes - 1] === '\\') escapes++
    if (escapes % 2) continue
    if (!supported.some((covered) => covered.from <= from && covered.to >= to))
      return true
    // Saving escapes a `[` before a link, so `\[[` reads as a backslash before a link and touching text cannot be written back exactly.
    if (!span.embed && source[from - 1] === '[') return true
  }
  return false
}

// A line that opens a block only after a blank line, or that indents, so after the front matter it is not an ordinary paragraph.
const opensBlockAfterBlank =
  /^(?: {0,3}\t| {4}| {0,3}(?:[*+-]|\d{1,9}[.)])[ \t]*(?:\r?\n|$)| {0,3}(?!0*1[.)])\d{1,9}[.)](?:[ \t]|$)| {0,3}\[[^\]\r\n]*\]:)/

// CommonMark's type 7 HTML block: a line holding only a complete tag, other than script, style, pre or textarea.
const loneTag =
  /^ {0,3}<(?:\/(?!(?:script|style|pre|textarea)[ \t>])[A-Za-z][A-Za-z0-9-]*[ \t]*|(?!(?:script|style|pre|textarea)[ \t/>])[A-Za-z][A-Za-z0-9-]*(?:[ \t]+[A-Za-z_:][A-Za-z0-9_.:-]*(?:[ \t]*=[ \t]*(?:[^ \t"'=<>`\r\n]+|'[^'\r\n]*'|"[^"\r\n]*"))?)*[ \t]*\/?)>[ \t]*(?:\r\n?|\n|$)/i

// The part of a paragraph from the line at `at`, with the source positions of the paragraph it is cut from, or undefined when it cannot be cut exactly.
export function paragraphAfter(
  node: Paragraph,
  source: string,
  at: number,
): Paragraph | undefined {
  const text = source.slice(at, node.position?.end.offset)
  if (opensBlockAfterBlank.test(text) || loneTag.test(text)) return undefined
  const begin = at + /^[ \t]*/.exec(text)![0].length
  const index = node.children.findIndex(
    (child) => (child.position?.end.offset ?? 0) > begin,
  )
  const split = node.children[index]
  const from = split?.position?.start.offset
  if (!split || from == null || from > begin) return undefined
  let first = split
  if (from < begin) {
    if (split.type !== 'text') return undefined
    const raw = source.slice(begin, split.position!.end.offset)
    const read = decodedOffsets(raw, true)
    if (!read) return undefined
    // mdast-util-from-markdown 2.1 keeps a line ending's own bytes in a text value, where decodedOffsets reads LF.
    let value = ''
    for (let unit = 0; unit < read.decoded.length; unit++)
      value +=
        /^[ \t]*(\r\n?|\n)/.exec(
          raw.slice(read.offsets[unit], read.offsets[unit + 1]),
        )?.[1] ?? read.decoded[unit]
    const cut = split.value.length - value.length
    if (
      !split.value.endsWith(value) ||
      !/[\r\n]/.test(split.value[cut - 1] ?? '')
    )
      return undefined
    first = {
      ...split,
      value,
      position: { ...split.position!, start: point(source, begin) },
    }
  }
  return {
    ...node,
    children: [first, ...node.children.slice(index + 1)],
    position: { ...node.position!, start: point(source, begin) },
  }
}

function point(source: string, offset: number) {
  const before = source.slice(0, offset)
  const lineStart =
    Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r')) + 1
  return {
    line: (before.match(/\r\n|\n|\r/g)?.length ?? 0) + 1,
    column: offset - lineStart + 1,
    offset,
  }
}

export const readsImagesCtx = $ctx<boolean, 'inkkitReadsImages'>(
  false,
  'inkkitReadsImages',
)

/** Reads images as images in an editor without adapters, whose own document keeps them as source. */
export function parseWithImages(ctx: Ctx, text: string): ProseNode {
  ctx.set(readsImagesCtx.key, true)
  try {
    return ctx.get(parserCtx)(text)
  } finally {
    ctx.set(readsImagesCtx.key, false)
  }
}

export function createLiteralPreservation(adapters: boolean) {
  return $remark(
    'preserveLiterals',
    (ctx) => () => (tree: Root, file: { value: unknown }) => {
      const images = adapters || ctx.get(readsImagesCtx.key)
      restoreInlineBreaks(tree)
      // Micromark's positions exclude an initial byte-order mark.
      const source = withoutLeadingBOM(String(file.value))
      const frontmatter = sourceFrontmatter(source)
      const frontmatterEnd = frontmatter?.length ?? 0
      const preserveBlock = <T extends RootContent>(
        node: T,
        depth = 0,
      ): T | InkKitLiteral => {
        if (node.type === 'footnoteDefinition') {
          node.children = node.children.map((child) =>
            preserveBlock(child, depth + 1),
          )
          return node
        }
        const start = node.position?.start.offset
        const end = node.position?.end.offset
        if (
          start == null ||
          end == null ||
          (!containsUnsupported(node, images) &&
            !containsUnresolved(node, source) &&
            !containsUnsupportedLinked(node, source))
        )
          return node
        let raw = source.slice(start, end)
        for (let index = 0; index < depth; index++)
          raw = raw.replace(/\r?\n(?: {4}|\t)/g, '\n')
        return {
          type: 'inkkitLiteral',
          value: raw,
          comments: literalCommentSpans(raw),
          position: node.position,
        }
      }
      const blocks: RootContent[] = []
      if (frontmatter)
        blocks.push({
          type: 'inkkitLiteral',
          value: frontmatter.trimEnd(),
          position: {
            start: { line: 1, column: 1, offset: 0 },
            end: {
              line: 1,
              column: 1,
              offset: frontmatter.trimEnd().length,
            },
          },
        })
      for (const node of tree.children) {
        const start = node.position?.start.offset
        const end = node.position?.end.offset
        if (start == null || end == null) {
          blocks.push(node)
          continue
        }
        if (start < frontmatterEnd) {
          // TOML delimiters are paragraph text to CommonMark, so a paragraph may also hold body text right after the header.
          if (end > frontmatterEnd) {
            const body =
              node.type === 'paragraph'
                ? paragraphAfter(node, source, frontmatterEnd)
                : undefined
            blocks.push(
              body
                ? preserveBlock(body)
                : {
                    type: 'inkkitLiteral',
                    value: source.slice(frontmatterEnd, end),
                    position: {
                      start: { line: 1, column: 1, offset: frontmatterEnd },
                      end: node.position!.end,
                    },
                  },
            )
          }
          continue
        }
        if (node.type === 'inkkitLiteral')
          node.comments = literalCommentSpans(node.value)
        blocks.push(preserveBlock(node))
      }
      tree.children = blocks
    },
  )
}

export function literalSource(
  node: ProseNode,
  end = node.content.size,
): string {
  let source = ''
  node.forEach((child, offset) => {
    if (offset < end)
      source += child.isText
        ? child.text!.slice(0, end - offset)
        : commentSource(child)
  })
  return source
}

export const literalBlock = $node('literal_markdown', (ctx) => ({
  group: 'block',
  content: '(text | comment_inline)*',
  marks: '',
  code: true,
  defining: true,
  parseDOM: [
    {
      tag: 'pre.inkkit-literal-markdown',
      preserveWhitespace: 'full',
      priority: 100,
    },
  ],
  toDOM: () => [
    'pre',
    {
      class: 'inkkit-literal-markdown',
      role: 'group',
      'aria-label': editorLabels(ctx).preservedMarkdown,
    },
    0,
  ],
  parseMarkdown: {
    match: (node) => node.type === 'inkkitLiteral',
    runner: (state, node, type) => {
      state.openNode(type)
      const value = String(node.value ?? '')
      let cursor = 0
      for (const span of (node.comments as CommentSpan[] | undefined) ?? []) {
        if (span.start > cursor) state.addText(value.slice(cursor, span.start))
        state.openNode(state.schema.nodes.comment_inline!, {
          syntax: span.syntax,
          block: Boolean(span.block),
        })
        if (span.value) state.addText(span.value)
        state.closeNode()
        cursor = span.end
      }
      if (cursor < value.length) state.addText(value.slice(cursor))
      state.closeNode()
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'literal_markdown',
    runner: (state, node) => {
      state.addNode('html', undefined, literalSource(node))
    },
  },
}))
