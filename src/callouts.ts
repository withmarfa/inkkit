import { withoutLeadingBOM } from './bom'
import { gutterAt } from './gutter'
import { $node, $prose, $remark } from '@milkdown/kit/utils'
import { editorLabels } from './labels'
import { singleLine } from './references'
import { parserCtx, remarkCtx } from '@milkdown/kit/core'
import type { Ctx, MilkdownPlugin } from '@milkdown/kit/ctx'
import { blockContainerTypes } from '@milkdown/kit/preset/commonmark'
import {
  DOMSerializer,
  type DOMOutputSpec,
  type Fragment,
  type Node as ProseNode,
  type Schema,
} from '@milkdown/kit/prose/model'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import {
  DecorationSet,
  type EditorView,
  type NodeView,
} from '@milkdown/kit/prose/view'
import type { Nodes, Parent, PhrasingContent, Root, RootContent } from 'mdast'
import type { Processor } from 'unified'
import { defaultHandlers, type Handle } from 'mdast-util-to-markdown'
import { mediaPolicyEvent } from './files'
import { literalCommentSpans } from './comments'
import { sourcePoints, type SourcePoint } from './source-points'
import { editorLinkSchemes, isSafeLinkTarget } from './link-safety'
import { showsWikiTarget } from './linked-syntax'
import { modifierKeys } from './modifier'

interface Callout extends Parent {
  type: 'inkkitCallout'
  kind: string
  marker: string
  fold: string
  title: string
  titleSource: string
  titleMarkup?: boolean
  raw?: string
  children: RootContent[]
}
// First among a callout's children until the literal pass has seen them, so it judges them as it judges a paragraph.
interface CalloutTitle extends Parent {
  type: 'inkkitCalloutTitle'
  children: PhrasingContent[]
}
declare module 'mdast' {
  interface BlockContentMap {
    inkkitCallout: Callout
  }
  interface RootContentMap {
    inkkitCallout: Callout
    inkkitCalloutTitle: CalloutTitle
  }
}

function elementAt(view: EditorView, position: number): HTMLElement | null {
  const { node } = view.domAtPos(position)
  return node instanceof HTMLElement ? node : node.parentElement
}

export function inFoldedCallout(view: EditorView, position: number): boolean {
  return !!elementAt(view, position)?.closest('[data-inkkit-folded="true"]')
}

export function revealCalloutAncestors(
  view: EditorView,
  position: number,
): void {
  let element = elementAt(view, position)
  let opened = false
  while (element && element !== view.dom) {
    if (element.getAttribute('data-inkkit-folded') === 'true') {
      element
        .querySelector<HTMLButtonElement>(
          ':scope > .inkkit-callout-header > [data-inkkit-callout-toggle]',
        )
        ?.click()
      opened = true
    }
    element = element.parentElement
  }
  // WebKit 27 drops text typed at a selection that was set while its text was hidden, and Chromium 160 sets none in a note with no other text, until the selection is set anew.
  if (!opened || !view.editable || !view.hasFocus()) return
  document.getSelection()?.removeAllRanges()
  view.focus()
}

function plainHeader(
  processor: Pick<Processor, 'parse'>,
  source: string,
): string | undefined {
  const node = (processor.parse(source) as Root).children[0]
  return node?.type === 'paragraph' &&
    node.children.length === 1 &&
    node.children[0]?.type === 'text'
    ? node.children[0].value
    : undefined
}

function shownText(node: Nodes): string {
  if ('value' in node && typeof node.value === 'string') return node.value
  return 'children' in node ? node.children.map(shownText).join('') : ''
}

// Anything beyond formatting, a link and a wiki link, such as HTML, a footnote or a reference link, depends on the rest of the document, so the callout stays literal.
const titleTypes = new Set([
  'text',
  'strong',
  'emphasis',
  'delete',
  'highlight',
  'inlineCode',
  'link',
  'inkkitWikiLink',
])

function titleOnly(node: Nodes): boolean {
  return (
    titleTypes.has(node.type) &&
    (!('children' in node) || node.children.every(titleOnly))
  )
}

function misleadingLink(node: Nodes, schemes: ReadonlySet<string>): boolean {
  return (
    (node.type === 'link' && !isSafeLinkTarget(node.url, schemes)) ||
    (node.type === 'inkkitWikiLink' && !showsWikiTarget(node)) ||
    ('children' in node &&
      node.children.some((c) => misleadingLink(c, schemes)))
  )
}

/** With `schemes`, the source is untrusted: a refused address or a wiki link hiding its target makes it undefined. */
function inlineTitle(
  processor: Pick<Processor, 'parse' | 'runSync'>,
  source: string,
  schemes?: ReadonlySet<string>,
): string | undefined {
  const tree = processor.runSync(processor.parse(source), source) as Root
  const paragraph = tree.children[0]
  return tree.children.length === 1 &&
    paragraph?.type === 'paragraph' &&
    paragraph.children.every(titleOnly) &&
    !(schemes && misleadingLink(paragraph, schemes))
    ? shownText(paragraph)
    : undefined
}

/** `prefix` is the marker, fold and spaces opening the first text node. Undefined when the line cannot be told apart exactly. */
function splitFormattedHeader(
  paragraph: Parent,
  source: string,
  start: number,
  prefix: string,
  pointAt: (offset: number) => SourcePoint,
):
  | {
      nodes: PhrasingContent[]
      shown: string
      rest: Parent['children']
      bodyStart?: number
    }
  | undefined {
  let lineEnd = source.indexOf('\n', start)
  if (lineEnd < 0) lineEnd = source.length
  if (source[lineEnd - 1] === '\r') lineEnd--
  let shown = ''
  const nodes: PhrasingContent[] = []
  const rest: Parent['children'] = []
  let bodyStart: number | undefined
  let opening = true
  for (const original of paragraph.children) {
    let child = original
    const from = child.position?.start.offset
    const to = child.position?.end.offset
    if (from == null || to == null) return undefined
    let titleFrom = from
    if (opening) {
      opening = false
      if (
        child.type !== 'text' ||
        !child.value.startsWith(prefix) ||
        source.slice(from, from + prefix.length) !== prefix
      )
        return undefined
      titleFrom = from + prefix.length
      child = {
        ...child,
        value: child.value.slice(prefix.length),
        position: {
          start: pointAt(titleFrom),
          end: child.position!.end,
        },
      }
    }
    // Text that starts at the line ending, after a code span, holds the ending.
    if (
      from > lineEnd ||
      (from === lineEnd &&
        (child.type !== 'text' || bodyStart != null || rest.length))
    ) {
      rest.push(child)
      continue
    }
    const text = shownText(child as Nodes)
    if (to <= lineEnd) {
      if (!titleOnly(child as Nodes) || /[\r\n]/.test(text)) return undefined
      shown += text
      if (text || child.type !== 'text') nodes.push(child as PhrasingContent)
      continue
    }
    // The node that holds the line ending is text, written as it reads up to the ending.
    if (child.type !== 'text') return undefined
    const ending = /\r?\n/.exec(child.value)
    if (
      !ending ||
      source.slice(titleFrom, lineEnd) !== child.value.slice(0, ending.index)
    )
      return undefined
    const written = child.value.slice(0, ending.index)
    shown += written
    if (written)
      nodes.push({
        ...child,
        value: written,
        position: {
          start: pointAt(titleFrom),
          end: pointAt(lineEnd),
        },
      })
    const remaining = child.value.slice(ending.index + ending[0].length)
    const boundary = /\r?\n[ \t]*>[ \t]?/.exec(source.slice(from, to))
    bodyStart = boundary
      ? from + boundary.index + boundary[0].length
      : undefined
    if (remaining)
      rest.push({
        ...child,
        value: remaining,
        position:
          bodyStart == null
            ? undefined
            : {
                start: pointAt(bodyStart),
                end: child.position!.end,
              },
      })
  }
  return nodes.length ? { nodes, shown, rest, bodyStart } : undefined
}

function kindName(kind: string): string {
  return kind.toLowerCase().replace(/^./, (letter) => letter.toUpperCase())
}

function titleContent(ctx: Ctx, source: string): Fragment | undefined {
  try {
    const doc = ctx.get(parserCtx)(source)
    const paragraph = doc.firstChild
    if (doc.childCount !== 1 || paragraph?.type.name !== 'paragraph')
      return undefined
    let drawable = true
    paragraph.descendants((node) => {
      if (!node.isText && node.type.name !== 'inkkit_wiki_link')
        drawable = false
    })
    return drawable ? paragraph.content : undefined
  } catch {
    return undefined
  }
}

function copiedTitle(ctx: Ctx, node: ProseNode): string {
  const source = node.attrs.titleSource
  if (source == null) return String(node.attrs.title)
  if (
    node.attrs.titleMarkup &&
    inlineTitle(ctx.get(remarkCtx), source, editorLinkSchemes(ctx)) == null
  )
    return String(node.attrs.title)
  return String(source)
}

function titleElement(
  ctx: Ctx,
  node: ProseNode,
  serializer: DOMSerializer,
): HTMLElement | undefined {
  if (!node.attrs.titleMarkup || !node.attrs.titleSource) return undefined
  const content = titleContent(ctx, String(node.attrs.titleSource))
  if (!content) return undefined
  const strong = document.createElement('strong')
  strong.className = 'inkkit-callout-title'
  strong.appendChild(serializer.serializeFragment(content))
  return strong
}

/** Copy and print draw the title with `serializer`, giving the same elements as a paragraph. */
function calloutDOM(
  ctx: Ctx,
  node: ProseNode,
  serializer: DOMSerializer,
): DOMOutputSpec {
  return [
    'blockquote',
    {
      class: 'inkkit-callout',
      'data-inkkit-callout': node.attrs.kind,
      'data-inkkit-marker': node.attrs.marker,
      'data-inkkit-fold': node.attrs.fold,
      'data-inkkit-title': copiedTitle(ctx, node),
    },
    titleElement(ctx, node, serializer) ?? [
      'strong',
      { class: 'inkkit-callout-title' },
      node.attrs.title || kindName(String(node.attrs.kind)),
    ],
    ['div', { class: 'inkkit-callout-body' }, 0],
  ]
}

/** Title wiki links use the editor's own view so they resolve through the host's adapter; the views are returned to be destroyed on redraw. */
function liveTitle(
  ctx: Ctx,
  node: ProseNode,
  view: EditorView,
): { dom: globalThis.Node; views: NodeView[] } | undefined {
  if (!node.attrs.titleMarkup || !node.attrs.titleSource) return undefined
  const content = titleContent(ctx, String(node.attrs.titleSource))
  if (!content) return undefined
  const schema: Schema = node.type.schema
  const views: NodeView[] = []
  const nodes = DOMSerializer.nodesFromSchema(schema)
  const wiki = view.someProp('nodeViews', (all) => all.inkkit_wiki_link)
  if (wiki)
    nodes.inkkit_wiki_link = (link) => {
      const made = wiki(link, view, () => undefined, [], DecorationSet.empty)
      views.push(made)
      return made.dom as HTMLElement
    }
  const serializer = new DOMSerializer(
    nodes,
    DOMSerializer.marksFromSchema(schema),
  )
  return { dom: serializer.serializeFragment(content), views }
}

const calloutHandler: Handle = (untyped, parent, state, info) => {
  const node = untyped as Callout
  const body = defaultHandlers.blockquote(
    { type: 'blockquote', children: node.children as never },
    parent,
    state,
    info,
  )
  const title = node.titleSource ?? node.title
  return `> ${node.marker}${node.fold}${title ? ` ${title}` : ''}\n${body}`
}

function remarkCallouts(this: Processor) {
  const processor = this
  const data = this.data() as Record<string, unknown[] | undefined>
  ;(data.toMarkdownExtensions ??= []).push({
    handlers: { inkkitCallout: calloutHandler },
  })
  return (tree: Root, file: { value: unknown }) => {
    const source = withoutLeadingBOM(String(file.value))
    const pointAt = sourcePoints(source)
    const visit = (node: Nodes): Nodes => {
      if (node.type === 'blockquote') {
        const start = node.position?.start.offset,
          end = node.position?.end.offset
        // The lines after the first repeat the gutter the writer adds again.
        const gutter = start == null ? '' : gutterAt(source, start)
        const raw =
          start == null || end == null
            ? ''
            : source
                .slice(start, end)
                .replace(
                  /(\r?\n)([^\r\n]*)/g,
                  (line, eol: string, text: string) =>
                    gutter && text.startsWith(gutter)
                      ? eol + text.slice(gutter.length)
                      : line,
                )
        const header = /^>[ \t]*([\s\S]*?)(?:\r?\n|$)/.exec(raw)?.[1] ?? ''
        if (header.startsWith('[!')) {
          const match =
            /^(\[!([A-Za-z][\w-]*)\])([+-]?)(?:[ \t]+([^\r\n]*))?$/.exec(header)
          const first = node.children[0]
          const decodedHeader = plainHeader(processor, header)
          const titleSource = match?.[4]?.trimEnd() ?? ''
          const formatted =
            match &&
            decodedHeader == null &&
            start != null &&
            first?.type === 'paragraph' &&
            first.children[0]?.type === 'text' &&
            !/^[+-](?:[ \t]|[+-])/.test(match[4] ?? '')
              ? splitFormattedHeader(
                  first,
                  source,
                  start,
                  header.slice(0, header.length - (match[4]?.length ?? 0)),
                  pointAt,
                )
              : undefined
          // Drawn again from its text, so read alone it must show the same text.
          if (
            formatted &&
            match &&
            inlineTitle(processor, titleSource)?.trim() ===
              formatted.shown.trim()
          ) {
            const children = [...node.children]
            if (formatted.rest.length)
              children[0] = {
                ...first!,
                children: formatted.rest,
              } as never
            else children.shift()
            if (!children.length)
              children.push({ type: 'paragraph', children: [] })
            const nodes = formatted.nodes
            return {
              type: 'inkkitCallout',
              kind: match[2]!.toUpperCase(),
              marker: match[1]!,
              fold: match[3]!,
              title: formatted.shown.trim(),
              titleSource,
              titleMarkup: true,
              raw,
              children: [
                {
                  type: 'inkkitCalloutTitle',
                  children: nodes,
                  position: {
                    start: nodes[0]!.position!.start,
                    end: nodes.at(-1)!.position!.end,
                  },
                },
                ...children.map((child) => visit(child)),
              ] as RootContent[],
              position: node.position,
            }
          }
          // A bounded header occupies one unformatted line; other variants stay source.
          if (
            !match ||
            decodedHeader == null ||
            /^[+-](?:[ \t]|[+-])/.test(match[4] ?? '') ||
            first?.type !== 'paragraph' ||
            first.children[0]?.type !== 'text'
          )
            return {
              type: 'inkkitLiteral',
              value: raw,
              position: node.position,
            }
          const text = first.children[0]
          // Entities can decode to newlines without ending the authored header line.
          const ending = /^\r?\n/.exec(text.value.slice(decodedHeader.length))
          const lineEnd = ending ? decodedHeader.length : -1
          if (lineEnd < 0 && first.children.length > 1)
            return {
              type: 'inkkitLiteral',
              value: raw,
              position: node.position,
            }
          const children = [...node.children]
          if (lineEnd >= 0) {
            const remaining = text.value.slice(lineEnd + ending![0].length)
            const firstStart = text.position?.start.offset
            const token =
              firstStart == null
                ? ''
                : source.slice(firstStart, text.position?.end.offset)
            const boundary = /\r?\n[ \t]*>[ \t]?/.exec(token)
            const bodyStart =
              firstStart == null || !boundary
                ? undefined
                : firstStart + boundary.index + boundary[0].length
            const point = bodyStart == null ? undefined : pointAt(bodyStart)
            children[0] = {
              ...first,
              children: [
                ...(remaining
                  ? [
                      {
                        ...text,
                        value: remaining,
                        position:
                          point && text.position
                            ? { start: point, end: text.position.end }
                            : undefined,
                      },
                    ]
                  : []),
                ...first.children.slice(1),
              ],
            }
          } else children.shift()
          if (!children.length)
            children.push({ type: 'paragraph', children: [] })
          return {
            type: 'inkkitCallout',
            kind: match[2]!.toUpperCase(),
            marker: match[1]!,
            fold: match[3]!,
            title: decodedHeader
              .slice(header.length - (match[4]?.length ?? 0))
              .trimEnd(),
            titleSource: match[4]?.trimEnd() ?? '',
            children: children.map((child) => visit(child)) as RootContent[],
            position: node.position,
          }
        }
      }
      if ('children' in node)
        node.children = node.children.map((child) => visit(child)) as never
      return node
    }
    tree.children = tree.children.map((node) => visit(node)) as RootContent[]
  }
}

export const remarkCalloutsPlugin = $remark(
  'inkkitCallouts',
  () => remarkCallouts,
)

// Runs after the literal pass; a title changed by the passes between, such as one finding a comment, is no longer drawable, so its callout is literal.
function remarkCalloutTitles() {
  return (tree: Root) => {
    const finish = (parent: Parent) => {
      parent.children = parent.children.map((child): RootContent => {
        if ('children' in child) finish(child)
        if (child.type !== 'inkkitCallout') return child
        const { raw, ...callout } = child
        const [title, ...children] = callout.children
        if (title?.type !== 'inkkitCalloutTitle') return child
        if (!title.children.every(titleOnly) || raw == null)
          return {
            type: 'inkkitLiteral',
            value: raw ?? '',
            comments: literalCommentSpans(raw ?? ''),
            position: child.position,
          }
        return { ...callout, children }
      })
    }
    finish(tree)
  }
}

const remarkCalloutTitlesPlugin = $remark(
  'inkkitCalloutTitles',
  () => remarkCalloutTitles,
)

const calloutSchema = $node('inkkit_callout', (ctx) => ({
  group: 'block',
  content: 'block+',
  defining: true,
  // A folded body has no visible text caret, including at the document end.
  createGapCursor: true,
  attrs: {
    kind: { default: 'NOTE' },
    marker: { default: '[!NOTE]' },
    fold: { default: '' },
    title: { default: '' },
    titleSource: { default: null },
    titleMarkup: { default: false },
  },
  parseDOM: [
    {
      tag: 'blockquote[data-inkkit-callout]',
      priority: 100,
      contentElement: '.inkkit-callout-body',
      getAttrs: (dom) => {
        const kind = (
          dom.getAttribute('data-inkkit-callout') ?? ''
        ).toUpperCase()
        const marker = dom.getAttribute('data-inkkit-marker') ?? `[!${kind}]`
        const authoredFold = dom.getAttribute('data-inkkit-fold') ?? ''
        // Inserted content starts expanded, so a folded body is not hidden.
        const fold = authoredFold === '-' ? '+' : authoredFold
        const visibleTitle = singleLine(
          dom.querySelector('.inkkit-callout-title')?.textContent ?? '',
        ).trim()
        const authoredTitle = dom.getAttribute('data-inkkit-title')
        const processor = ctx.get(remarkCtx)
        // Pasted HTML is untrusted: a refused address or a wiki link hiding its target leaves the title as its text.
        const readTitle = (source: string) => {
          const plain = plainHeader(processor, `${marker} ${source}`)
          if (plain != null)
            return { shown: plain.slice(marker.length + 1).trimEnd() }
          const shown = inlineTitle(processor, source, editorLinkSchemes(ctx))
          return shown == null
            ? undefined
            : { shown: shown.trim(), markup: true }
        }
        const shownTitle = (source: string) => {
          const read = readTitle(source)
          return read == null
            ? undefined
            : singleLine(read.shown).trim() || kindName(kind)
        }
        // A title read from the visible text is written with its punctuation escaped, so it reads back as the same plain text. The authored title is kept only when it shows as that text.
        const titleSource =
          authoredTitle != null &&
          !/[\r\n]/.test(authoredTitle) &&
          shownTitle(authoredTitle) === visibleTitle
            ? authoredTitle
            : visibleTitle.replace(/[!-/:-@[-`{-~]/g, '\\$&')
        const title = readTitle(titleSource)
        if (
          !/^\[![A-Za-z][\w-]*\]$/.test(marker) ||
          marker.slice(2, -1).toUpperCase() !== kind ||
          !['', '+', '-'].includes(fold) ||
          /[\r\n]/.test(titleSource) ||
          title == null
        )
          return false
        return {
          kind,
          marker,
          fold,
          title: title.shown,
          titleSource,
          titleMarkup: title.markup === true,
        }
      },
    },
  ],
  toDOM: (node) =>
    calloutDOM(ctx, node, DOMSerializer.fromSchema(node.type.schema)),
  serializeWith: (node: ProseNode, serializer: DOMSerializer) =>
    calloutDOM(ctx, node, serializer),
  parseMarkdown: {
    match: (node) => node.type === 'inkkitCallout',
    runner(state, node, type) {
      state.openNode(type, {
        kind: node.kind,
        marker: node.marker,
        fold: node.fold,
        title: node.title,
        titleSource: node.titleSource,
        titleMarkup: Boolean(node.titleMarkup),
      })
      state.next(node.children)
      state.closeNode()
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'inkkit_callout',
    runner(state, node) {
      state.openNode('inkkitCallout', undefined, { ...node.attrs })
      state.next(node.content)
      state.closeNode()
    },
  },
}))

const calloutView = $prose(
  (ctx) =>
    new Plugin({
      key: new PluginKey('inkkitCalloutView'),
      props: {
        handleDOMEvents: {
          keydown(view, event) {
            const { head } = view.state.selection
            if (
              view.editable &&
              !view.composing &&
              !modifierKeys.has(event.key) &&
              inFoldedCallout(view, head)
            )
              revealCalloutAncestors(view, head)
            return false
          },
        },
        nodeViews: {
          inkkit_callout(node, view) {
            const dom = document.createElement('blockquote')
            dom.className = 'inkkit-callout'
            dom.setAttribute('data-inkkit-callout', String(node.attrs.kind))
            const header = document.createElement('div')
            header.className = 'inkkit-callout-header'
            header.contentEditable = 'false'
            const title = document.createElement('strong')
            title.className = 'inkkit-callout-title'
            const contentDOM = document.createElement('div')
            contentDOM.className = 'inkkit-callout-body'
            let folded = node.attrs.fold === '-'
            let drawn: string | undefined
            let titleViews: NodeView[] = []
            const drawTitle = () => {
              const markup = node.attrs.titleMarkup
                ? String(node.attrs.titleSource ?? '')
                : ''
              if (markup && markup === drawn) return
              drawn = markup
              for (const made of titleViews) made.destroy?.()
              titleViews = []
              const live = markup ? liveTitle(ctx, node, view) : undefined
              if (live) {
                titleViews = live.views
                title.replaceChildren(live.dom)
              } else {
                drawn = ''
                title.textContent =
                  node.attrs.title ||
                  String(node.attrs.kind)
                    .toLowerCase()
                    .replace(/^./, (letter) => letter.toUpperCase())
              }
            }
            const button = document.createElement('button')
            button.type = 'button'
            button.setAttribute('data-inkkit-callout-toggle', '')
            const render = () => {
              drawTitle()
              dom.setAttribute('data-inkkit-folded', String(folded))
              view.dom.dispatchEvent(new Event(mediaPolicyEvent))
              button.hidden = !node.attrs.fold
              button.setAttribute('aria-expanded', String(!folded))
              button.setAttribute(
                'aria-label',
                `${folded ? editorLabels(ctx).expandCallout : editorLabels(ctx).collapseCallout} ${title.textContent}`,
              )
              button.textContent = folded
                ? editorLabels(ctx).expandCallout
                : editorLabels(ctx).collapseCallout
            }
            const toggle = () => {
              folded = !folded
              render()
            }
            button.addEventListener('click', toggle)
            button.addEventListener('keydown', (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                event.stopPropagation()
                toggle()
              }
            })
            header.append(title, button)
            dom.append(header, contentDOM)
            render()
            return {
              dom,
              contentDOM,
              update(next) {
                if (next.type !== node.type) return false
                if (next.attrs.fold !== node.attrs.fold)
                  folded = next.attrs.fold === '-'
                node = next
                render()
                return true
              },
              destroy() {
                for (const made of titleViews) made.destroy?.()
                titleViews = []
              },
              stopEvent: (event) =>
                header.contains(event.target as globalThis.Node),
              ignoreMutation: (mutation) =>
                mutation.type !== 'selection' &&
                !contentDOM.contains(mutation.target),
            }
          },
        },
      },
    }),
)

// The preset reads a standalone `<br />` as an empty paragraph only in containers it knows; a callout is a quote to Markdown.
const calloutContainer: MilkdownPlugin = (ctx) => () => {
  ctx.update(blockContainerTypes.key, (types) => [...types, 'inkkitCallout'])
}

export const callouts = [
  calloutContainer,
  remarkCalloutTitlesPlugin,
  calloutSchema,
  calloutView,
].flat()
