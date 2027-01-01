import { withoutLeadingBOM } from './bom'
import { editorLabels } from './labels'
import { editorLinkSchemes, isSafeLinkTarget } from './link-safety'
import { followsText, type LinkForm } from './link-form'
import { literalSource } from './literals'
import { remarkCtx } from '@milkdown/kit/core'
import { $node, $remark, $prose } from '@milkdown/kit/utils'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { AddMarkStep } from '@milkdown/kit/prose/transform'
import { linkSchema } from '@milkdown/kit/preset/commonmark'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import type { Nodes, Root, LinkReference } from 'mdast'
import { normalizeIdentifier } from 'micromark-util-normalize-identifier'
import { gfmFootnote } from 'micromark-extension-gfm-footnote'
import {
  gfmFootnoteFromMarkdown,
  gfmFootnoteToMarkdown,
} from 'mdast-util-gfm-footnote'
import type { Processor } from 'unified'
import { defaultHandlers, type Handle } from 'mdast-util-to-markdown'

export function normaliseLabel(label: string): string {
  return normalizeIdentifier(label).toLowerCase()
}

interface LocatedDefinition {
  node: ProseNode
  pos: number
}

const definitionCache = new WeakMap<
  ProseNode,
  Map<string, Map<string, LocatedDefinition>>
>()

function definitions(doc: ProseNode, type: string) {
  let byType = definitionCache.get(doc)
  if (!byType) definitionCache.set(doc, (byType = new Map()))
  const cached = byType.get(type)
  if (cached) return cached
  const found = new Map<string, LocatedDefinition>()
  doc.descendants((node, pos) => {
    if (node.type.name !== type) return true
    const identifier = normaliseLabel(String(node.attrs.identifier))
    if (!found.has(identifier)) found.set(identifier, { node, pos })
    return false
  })
  byType.set(type, found)
  return found
}

export const referenceDefinitions = (doc: ProseNode) =>
  definitions(doc, 'reference_definition')
export const footnoteDefinitions = (doc: ProseNode) =>
  definitions(doc, 'footnote_definition')

function contentShape(value: unknown): string {
  const clean = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(clean)
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value)
          .filter(
            ([key]) => !['position', 'data', 'marker', 'isMark'].includes(key),
          )
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, value]) => [key, clean(value)]),
      )
    return value
  }
  return JSON.stringify(clean(value))
}

export function singleLine(value: string): string {
  return value.replace(/[ \t]*[\r\n][ \t\r\n]*/g, ' ')
}

function nullableSingleLine(value: string | null): string | null {
  return value == null ? value : singleLine(value)
}

/** A label that did not come from Markdown could close its brackets early or span lines, so line breaks become a space and an unescaped bracket is escaped. */
function writableLabel(label: unknown): string {
  const flat = singleLine(String(label))
  let written = ''
  for (let index = 0; index < flat.length; index++) {
    const character = flat[index]!
    if (character === '\\') {
      written += character
      if (index + 1 < flat.length) written += flat[++index]
      else written += '\\'
    } else if (character === '[' || character === ']')
      written += `\\${character}`
    else written += character
  }
  return written
}

const labelPlaceholder = 'inkkit-authored-label'
const authoredLinkReference: Handle & { peek?: Handle } = (
  untyped,
  parent,
  state,
  info,
) => {
  const node = untyped as LinkReference & { referenceContent?: string }
  const full = defaultHandlers.linkReference(
    {
      ...node,
      label: labelPlaceholder,
      identifier: labelPlaceholder,
      referenceType: 'full',
    },
    parent,
    state,
    info,
  )
  const display = full.slice(1, -labelPlaceholder.length - 3)
  const unchanged =
    node.referenceContent != null &&
    node.referenceContent === contentShape(node.children)
  if (
    node.referenceType !== 'full' &&
    (unchanged || normaliseLabel(display) === normaliseLabel(node.identifier))
  )
    return `[${unchanged ? writableLabel(node.label) : display}]${node.referenceType === 'collapsed' ? '[]' : ''}`
  return (
    full.slice(0, -labelPlaceholder.length - 2) +
    `[${writableLabel(node.label ?? node.identifier)}]`
  )
}
authoredLinkReference.peek = () => '['

const authoredDefinition: Handle = (node, parent, state, info) =>
  defaultHandlers
    .definition(
      { ...node, label: labelPlaceholder, identifier: labelPlaceholder },
      parent,
      state,
      info,
    )
    .replace(
      `[${labelPlaceholder}]:`,
      `[${writableLabel(node.label ?? node.identifier)}]:`,
    )

const footnoteHandlers = gfmFootnoteToMarkdown().handlers!
const authoredFootnoteReference: Handle & { peek?: Handle } = (node) =>
  `[^${writableLabel(node.label ?? node.identifier)}]`
authoredFootnoteReference.peek = () => '['
const authoredFootnoteDefinition: Handle = (node, parent, state, info) =>
  footnoteHandlers.footnoteDefinition!(
    { ...node, label: labelPlaceholder, identifier: labelPlaceholder },
    parent,
    state,
    info,
  ).replace(
    `[^${labelPlaceholder}]:`,
    `[^${writableLabel(node.label ?? node.identifier)}]:`,
  )

function remarkReferences(this: Processor) {
  const data = this.data() as Record<string, unknown[] | undefined>
  ;(data.micromarkExtensions ??= []).push(gfmFootnote())
  ;(data.fromMarkdownExtensions ??= []).push(gfmFootnoteFromMarkdown())
  ;(data.toMarkdownExtensions ??= []).push(gfmFootnoteToMarkdown())
  ;(data.toMarkdownExtensions ??= []).push({
    handlers: {
      linkReference: authoredLinkReference,
      definition: authoredDefinition,
      footnoteReference: authoredFootnoteReference,
      footnoteDefinition: authoredFootnoteDefinition,
    },
  })
  return (tree: Root, file: { value: unknown }) => {
    const source = withoutLeadingBOM(String(file.value))
    const targets = new Map<string, { url: string; title?: string | null }>()
    const walk = (node: Nodes, visit: (node: Nodes) => void) => {
      visit(node)
      if ('children' in node)
        node.children.forEach((child) => walk(child, visit))
    }
    walk(tree, (node) => {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start != null && end != null) {
        const raw = source.slice(start, end)
        if (node.type === 'definition' || node.type === 'footnoteDefinition') {
          const label = /^\[((?:\\[\s\S]|[^\\[\]])*)\]:/.exec(raw)?.[1]
          if (label != null)
            node.label =
              node.type === 'footnoteDefinition' ? label.slice(1) : label
        } else if (node.type === 'footnoteReference')
          node.label = raw.slice(2, -1)
        else if (node.type === 'linkReference') {
          const label =
            node.referenceType === 'full'
              ? /\[((?:\\[\s\S]|[^\\[\]])*)\]$/.exec(raw)?.[1]
              : raw.slice(1, node.referenceType === 'collapsed' ? -3 : -1)
          if (label != null) node.label = label
          Object.assign(node, { referenceContent: contentShape(node.children) })
        }
      }
      if (node.type === 'definition' && !targets.has(node.identifier))
        targets.set(node.identifier, { url: node.url, title: node.title })
    })
    walk(tree, (node) => {
      if (node.type !== 'linkReference') return
      const target = targets.get(node.identifier)
      if (target) Object.assign(node, target)
    })
  }
}

export const remarkReferencesPlugin = $remark(
  'inkkitReferences',
  () => remarkReferences,
)

function pastedForm(element: HTMLElement, href: string): LinkForm {
  const form = element.getAttribute('data-inkkit-link-form')
  if (form === 'literal' || form === 'angle') return form
  if (form) return null
  const text = element.textContent ?? ''
  return followsText(text, href) && /^(https?:\/\/|www\.)|@/i.test(text)
    ? 'literal'
    : null
}

const referenceLinks = linkSchema.extendSchema((base) => (ctx) => {
  const schema = base(ctx)
  return {
    ...schema,
    // `replacementMarks` in text-input.ts keeps text that replaces a link's text in the link.
    inclusive: false,
    priority: 40,
    attrs: {
      ...schema.attrs,
      label: { default: null },
      identifier: { default: null },
      referenceType: { default: null },
      referenceContent: { default: null },
      form: { default: null },
    },
    parseDOM: [
      {
        tag: 'a[href]',
        getAttrs(dom) {
          const element = dom as HTMLElement
          const href = element.getAttribute('href') ?? ''
          // Imported HTML keeps the text of a link it cannot trust; Markdown source does not pass through here.
          if (!isSafeLinkTarget(href)) return false
          return {
            href,
            form: pastedForm(element, href),
            title: element.getAttribute('title'),
            label: element.getAttribute('data-inkkit-label'),
            identifier: element.getAttribute('data-inkkit-reference'),
            referenceType: element.getAttribute('data-inkkit-reference-type'),
            referenceContent: element.getAttribute(
              'data-inkkit-reference-content',
            ),
          }
        },
      },
    ],
    toDOM(mark) {
      const dom = schema.toDOM!(mark, false) as [
        string,
        Record<string, unknown>,
      ]
      const attrs = { ...dom[1] }
      // Milkdown's own list omits host-added schemes and allows `ftp:`; the address follows link-safety.ts and `linkSchemes` instead, so Mod-click opens nothing else.
      const href = String(mark.attrs.href ?? '')
      if (!isSafeLinkTarget(href, editorLinkSchemes(ctx))) attrs.href = ''
      else if (!attrs.href) attrs.href = href.trim()
      delete attrs.label
      delete attrs.identifier
      delete attrs.referenceType
      delete attrs.referenceContent
      delete attrs.form
      attrs['data-inkkit-link-form'] = mark.attrs.form ?? 'written'
      if (mark.attrs.identifier != null) {
        attrs['data-inkkit-reference'] = mark.attrs.identifier
        attrs['data-inkkit-label'] = mark.attrs.label
        attrs['data-inkkit-reference-type'] = mark.attrs.referenceType
        attrs['data-inkkit-reference-content'] = mark.attrs.referenceContent
      }
      return ['a', attrs] as [string, Record<string, unknown>]
    },
    parseMarkdown: {
      match: (node) => node.type === 'link' || node.type === 'linkReference',
      runner(state, node, type) {
        if (node.type === 'link') {
          state.openMark(type, {
            href: node.url,
            title: node.title ?? null,
            form:
              (node.data as { inkkitLinkForm?: unknown } | undefined)
                ?.inkkitLinkForm ?? null,
          })
          state.next(node.children)
          state.closeMark(type)
          return
        }
        state.openMark(type, {
          href: String(node.url ?? ''),
          title: node.title ?? null,
          label: String(node.label ?? node.identifier),
          identifier: String(node.identifier),
          referenceType: String(node.referenceType),
          referenceContent: node.referenceContent ?? null,
        })
        state.next(node.children)
        state.closeMark(type)
      },
    },
    toMarkdown: {
      ...schema.toMarkdown,
      runner(state, mark, node) {
        if (mark.attrs.identifier == null) {
          state.withMark(mark, 'link', undefined, {
            title: mark.attrs.title,
            url: mark.attrs.href,
            data: { inkkitLinkForm: mark.attrs.form },
          })
          return
        }
        state.withMark(mark, 'linkReference', undefined, {
          identifier: mark.attrs.identifier,
          label: mark.attrs.label,
          referenceType: mark.attrs.referenceType,
          referenceContent: mark.attrs.referenceContent,
        })
      },
    },
  }
})

const associationAttrs = {
  label: { default: '' },
  identifier: { default: '' },
}

export function showsText(dom: HTMLElement, text: string): boolean {
  const shown = (value: string) => value.replace(/\s+/g, ' ').trim()
  return shown(dom.textContent ?? '') === shown(text)
}

export function definitionText(
  label: unknown,
  url: unknown,
  title: unknown,
): string {
  return `[${String(label)}]: ${String(url)}${title ? ` "${String(title)}"` : ''}`
}

const referenceDefinition = $node('reference_definition', () => ({
  group: 'block',
  atom: true,
  defining: true,
  attrs: {
    ...associationAttrs,
    url: { default: '' },
    title: { default: null },
  },
  parseDOM: [
    {
      tag: '[data-inkkit-reference-definition]',
      getAttrs(dom) {
        const url = dom.getAttribute('data-inkkit-url') ?? ''
        const label = dom.getAttribute('data-inkkit-label') ?? ''
        const title = dom.getAttribute('data-inkkit-title')
        if (
          !isSafeLinkTarget(url) ||
          !showsText(dom, definitionText(label, url, title))
        )
          return false
        return {
          label,
          identifier:
            dom.getAttribute('data-inkkit-reference-definition') ?? '',
          url,
          title: nullableSingleLine(title),
        }
      },
    },
  ],
  toDOM: (node) => [
    'div',
    {
      class: 'inkkit-reference-definition',
      'data-inkkit-reference-definition': node.attrs.identifier,
      'data-inkkit-label': node.attrs.label,
      'data-inkkit-url': node.attrs.url,
      'data-inkkit-title': node.attrs.title,
    },
    definitionText(node.attrs.label, node.attrs.url, node.attrs.title),
  ],
  parseMarkdown: {
    match: (node) => node.type === 'definition',
    runner(state, node, type) {
      state.addNode(type, {
        label: String(node.label ?? node.identifier),
        identifier: String(node.identifier),
        url: String(node.url),
        title: node.title ?? null,
      })
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'reference_definition',
    runner: (state, node) => {
      // A blank line would end a definition, so a title's line break is written as it is.
      const title = node.attrs.title
      state.addNode('definition', undefined, undefined, {
        ...node.attrs,
        title: typeof title === 'string' ? singleLine(title) : title,
      })
    },
  },
}))

const footnoteReference = $node('footnote_reference', (ctx) => ({
  inline: true,
  group: 'inline',
  atom: true,
  selectable: true,
  attrs: associationAttrs,
  parseDOM: [
    {
      tag: 'sup[data-inkkit-footnote-reference]',
      getAttrs: (dom) => {
        const label = dom.getAttribute('data-inkkit-label') ?? ''
        return showsText(dom, label)
          ? {
              label,
              identifier:
                dom.getAttribute('data-inkkit-footnote-reference') ?? '',
            }
          : false
      },
    },
  ],
  toDOM: (node) => [
    'sup',
    {
      class: 'inkkit-footnote-reference',
      tabindex: '0',
      role: 'button',
      'aria-label': `${editorLabels(ctx).footnote} ${node.attrs.label}`,
      'data-inkkit-footnote-reference': node.attrs.identifier,
      'data-inkkit-label': node.attrs.label,
    },
    String(node.attrs.label),
  ],
  parseMarkdown: {
    match: (node) => node.type === 'footnoteReference',
    runner(state, node, type) {
      state.addNode(type, {
        label: String(node.label ?? node.identifier),
        identifier: String(node.identifier),
      })
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'footnote_reference',
    runner: (state, node) => {
      state.addNode('footnoteReference', undefined, undefined, {
        ...node.attrs,
      })
    },
  },
}))

export const footnoteDefinition = $node('footnote_definition', (ctx) => ({
  group: 'block',
  content: 'block+',
  defining: true,
  attrs: associationAttrs,
  parseDOM: [
    {
      tag: '[data-inkkit-footnote-definition]',
      // A definition keeps its label only when it starts by showing it, as InkKit's clipboard HTML writes it.
      getAttrs: (dom) => {
        const label = dom.getAttribute('data-inkkit-label') ?? ''
        const first = dom.firstChild
        return first?.nodeName === 'SPAN' && first.textContent === `[${label}] `
          ? {
              label,
              identifier:
                dom.getAttribute('data-inkkit-footnote-definition') ?? '',
            }
          : false
      },
      contentElement: (dom) => {
        const content = dom.cloneNode(true) as HTMLElement
        content.firstChild!.remove()
        return content
      },
    },
  ],
  toDOM: (node) => [
    'div',
    {
      class: 'inkkit-footnote-definition',
      role: 'note',
      'aria-label': `${editorLabels(ctx).footnote} ${node.attrs.label}`,
      'data-inkkit-footnote-definition': node.attrs.identifier,
      'data-inkkit-label': node.attrs.label,
    },
    0,
  ],
  parseMarkdown: {
    match: (node) => node.type === 'footnoteDefinition',
    runner(state, node, type) {
      state.openNode(type, {
        label: String(node.label ?? node.identifier),
        identifier: String(node.identifier),
      })
      state.next(node.children)
      state.closeNode()
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'footnote_definition',
    runner(state, node) {
      state.openNode('footnoteDefinition', undefined, { ...node.attrs })
      state.next(node.content)
      state.closeNode()
    },
  },
}))

interface Target {
  url: string
  title: string | null
}

// A literal block holds its source as text, so a definition inside it still resolves the links that name it.
function resolvedTargets(
  doc: ProseNode,
  parse: (text: string) => Root,
  literalTargets: WeakMap<ProseNode, [string, Target][]>,
): Map<string, Target> {
  const found = new Map<string, Target>()
  doc.descendants((node) => {
    if (node.type.name === 'reference_definition') {
      const identifier = normaliseLabel(String(node.attrs.identifier))
      if (!found.has(identifier))
        found.set(identifier, {
          url: String(node.attrs.url ?? ''),
          title: node.attrs.title ?? null,
        })
      return false
    }
    if (node.type.name !== 'literal_markdown') return true
    let defined = literalTargets.get(node)
    if (!defined) {
      defined = []
      const source = literalSource(node)
      if (source.includes(']:'))
        parse(source).children.forEach(function collect(child): void {
          if (child.type === 'definition')
            defined!.push([
              normaliseLabel(child.identifier),
              { url: child.url, title: child.title ?? null },
            ])
          else if ('children' in child) child.children.forEach(collect)
        })
      literalTargets.set(node, defined)
    }
    for (const [identifier, target] of defined)
      if (!found.has(identifier)) found.set(identifier, target)
    return false
  })
  return found
}

const resolvedReferenceTargets = $prose((ctx) => {
  const literalTargets = new WeakMap<ProseNode, [string, Target][]>()
  return new Plugin({
    key: new PluginKey('inkkitReferenceTargets'),
    appendTransaction(transactions, _before, state) {
      if (!transactions.some((transaction) => transaction.docChanged))
        return null
      const targets = resolvedTargets(
        state.doc,
        (text) => ctx.get(remarkCtx).parse(text) as Root,
        literalTargets,
      )
      const tr = state.tr
      state.doc.descendants((node, pos) => {
        for (const mark of node.marks) {
          if (mark.type.name !== 'link' || mark.attrs.identifier == null)
            continue
          const target = targets.get(
            normaliseLabel(String(mark.attrs.identifier)),
          )
          const href = target?.url ?? ''
          const title = target?.title ?? null
          if (mark.attrs.href === href && mark.attrs.title === title) continue
          // `addMark` would leave out a comment in the link.
          tr.step(
            new AddMarkStep(
              pos,
              pos + node.nodeSize,
              mark.type.create({ ...mark.attrs, href, title }),
            ),
          )
        }
      })
      return tr.docChanged ? tr.setMeta('addToHistory', false) : null
    },
  })
})

export const references = [
  referenceLinks,
  referenceDefinition,
  footnoteReference,
  footnoteDefinition,
  resolvedReferenceTargets,
].flat()
