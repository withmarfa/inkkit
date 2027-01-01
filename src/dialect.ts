import {
  SerializerReady,
  editorViewCtx,
  schemaCtx,
  serializerCtx,
} from '@milkdown/kit/core'
import type { Ctx, MilkdownPlugin } from '@milkdown/kit/ctx'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import {
  bulletListSchema,
  codeLineEndPlugin,
  commonmark,
  docSchema,
  hardbreakClearMarkPlugin,
  hardbreakSchema,
  hardbreakKeymap,
  headingBreakPlugin,
  headingSchema,
  htmlSchema,
  imageSchema,
  orderedListSchema,
  paragraphSchema,
  remarkInlineLinkPlugin,
  remarkLineBreak,
  remarkMarker,
  syncHeadingIdPlugin,
  syncListOrderPlugin,
  createCodeBlockInputRule,
  textSchema,
} from '@milkdown/kit/preset/commonmark'
import {
  extendListItemSchemaForTask,
  strikethroughAttr,
  strikethroughInputRule,
  strikethroughKeymap,
  strikethroughSchema,
  toggleStrikethroughCommand,
  wrapInTaskListInputRule,
  tableSchema,
  tableHeaderRowSchema,
  tableHeaderSchema,
  tableRowSchema,
  tableCellSchema,
  tableEditingPlugin,
  tableKeymap,
  goToNextTableCellCommand,
  goToPrevTableCellCommand,
  insertTableCommand,
  addRowBeforeCommand,
  addRowAfterCommand,
  addColBeforeCommand,
  addColAfterCommand,
  selectRowCommand,
  selectColCommand,
  deleteSelectedCellsCommand,
  setAlignCommand,
  exitTable,
} from '@milkdown/kit/preset/gfm'
import { Plugin, PluginKey, TextSelection } from '@milkdown/kit/prose/state'
import { closeHistory, isHistoryTransaction } from '@milkdown/kit/prose/history'
import { $node, $prose, $remark } from '@milkdown/kit/utils'
import { keymap } from '@milkdown/kit/prose/keymap'
import { autolinkLiterals } from './autolink'
import { storedInlineCode } from './inline-code'
import { followsText, remarkLinkForms, type LinkForm } from './link-form'
import { isScriptAddress } from './link-safety'
import { sourceAttribute } from './source'
import { htmlBreakAt } from './hard-break'
import { ownStarts, taskItemsFromMarkdown } from './source-tree'
import {
  linkedSyntax,
  wikiLinkComposition,
  referenceTableContext,
  wikiLinkInputRule,
  wikiLinkSchema,
  namedFileMarkdown,
  fileFields,
  authoredFileSource,
  remarkFileSources,
  setImageWriter,
} from './linked-syntax'
import {
  normalizeTableAlignment,
  normalizeTableColumnAlignment,
} from './table-alignment'
import {
  preservingCodeBlocks,
  remarkCodeFences,
  fencedCodeHandler,
} from './code-fences'
import {
  literalBlock,
  createLiteralPreservation,
  readsImagesCtx,
} from './literals'
import { checkedParser } from './parser'
import {
  imageAttrs,
  imageBlockName,
  imageBlocks,
  markdownImageAttrs,
  readParagraph,
} from './image-blocks'
import { references, remarkReferencesPlugin } from './references'
import { plainBrackets, writingTree } from './plain-brackets'
import { callouts, remarkCalloutsPlugin } from './callouts'
import { inlineHighlight } from './inline-highlight'
import {
  closesInMark,
  endsInDelimitedPair,
  htmlMarks,
  htmlMarkTypes,
  tagsInsideDelimiters,
} from './inline-html-marks'
import { smartPunctuation } from './smart-punctuation'
import { nestedMarks } from './mark-nesting'
import { comments, remarkCommentsPlugin } from './comments'
import { hiddenCommentEditing } from './hidden-comments'
import {
  codeBlockInputRule,
  authoredSourcesCtx,
  joinKeepingSourceKeymap,
} from './block-conversion'
import { listOrder } from './list-order'
import { gfmTableFromMarkdown, gfmTableToMarkdown } from 'mdast-util-gfm-table'
import { gfmTable } from 'micromark-extension-gfm-table'
import { htmlTextComments } from './html-text-comments'
import type { Link, Nodes, Parents, PhrasingContent } from 'mdast'
import {
  defaultHandlers,
  type Options as StringifyOptions,
} from 'mdast-util-to-markdown'
import {
  gfmAutolinkLiteralFromMarkdown,
  gfmAutolinkLiteralToMarkdown,
} from 'mdast-util-gfm-autolink-literal'
import {
  gfmStrikethroughFromMarkdown,
  gfmStrikethroughToMarkdown,
} from 'mdast-util-gfm-strikethrough'
import { gfmTaskListItemToMarkdown } from 'mdast-util-gfm-task-list-item'
import { gfmAutolinkLiteral } from 'micromark-extension-gfm-autolink-literal'
import { gfmStrikethrough } from 'micromark-extension-gfm-strikethrough'
import { gfmTaskListItem } from 'micromark-extension-gfm-task-list-item'
import type { Processor } from 'unified'

const endsInPunctuation = /[.,;:!?*_~]$/
// micromark-extension-gfm-autolink-literal 2.1.0 starts `www.` only after whitespace or `( * _ [ ] ~`, but the pass after parsing in mdast-util-gfm-autolink-literal 2.0.1 links any address after whitespace, punctuation or a symbol. That pass reads one UTF-16 unit, so `www.` never follows a character outside the Basic Multilingual Plane, and an email address takes in a `+`, `-`, `.` or `_` before it.
// Alternation, not a class: Node 26's V8 misses such a character in a class before `$`.
const beforeURL = /(?:^|\s|\p{P}|\p{S})$/u
const trailing = /^["'.,;:!?)\]]*$/

function addressFollows(text: string, address: string, url: string): boolean {
  if (!beforeURL.test(text) || text.endsWith('/')) return false
  if (url.startsWith('mailto:')) return !/[-+._]$/.test(text)
  return !/^www\./i.test(address) || !/[\uDC00-\uDFFF]$/.test(text)
}

function balanced(url: string): boolean {
  let open = 0
  for (const character of url) {
    if (character === '(') open += 1
    else if (character === ')') open -= 1
    if (open < 0) return false
  }
  return open === 0
}

// An address ends before `*`, `_`, `~` and the `<` of a tag, so these can wrap a bare address.
const wrappers = new Set([
  'emphasis',
  'strong',
  'delete',
  'highlight',
  ...htmlMarkTypes,
])
const transparent = new Set(['emphasis', 'strong', 'delete'])
const blocks = new Set(['paragraph', 'heading', 'tableCell'])

// Mirrors the autolink test in mdast-util-to-markdown 2.2.2. False for any link `keepFormattingClosed` could still move to brackets.
function writesAngle(node: Link, inTable: boolean): boolean {
  const [child, ...rest] = node.children
  return (
    formOf(node) !== null &&
    !(inTable && node.url.includes('|')) &&
    !node.title &&
    rest.length === 0 &&
    child?.type === 'text' &&
    (child.value === node.url || `mailto:${child.value}` === node.url) &&
    /^[a-z][+\-.a-z]+:/i.test(node.url) &&
    !/[\0- <>\u007F]/.test(node.url)
  )
}

function writesBare(node: Link, index: number, ancestors: Parents[]): boolean {
  const [child, ...rest] = node.children
  if (
    node.title ||
    rest.length > 0 ||
    child?.type !== 'text' ||
    !followsText(child.value, node.url) ||
    /[\s<>]/.test(child.value) ||
    endsInPunctuation.test(child.value) ||
    !balanced(child.value)
  )
    return false
  const edge = (parent: Parents, text: PhrasingContent, at: 0 | -1) =>
    blocks.has(parent.type) &&
    text.type === 'text' &&
    /^[ \t]+$/.test(text.value) &&
    parent.children.at(at) === text
  const follows = (parent: Parents, text: PhrasingContent): boolean => {
    if (text.type !== 'text') return false
    // A soft line break is a text node of its own.
    const siblings = parent.children as PhrasingContent[]
    let value = '',
      at = siblings.indexOf(text)
    for (let sibling = siblings[at]; sibling?.type === 'text';) {
      value += sibling.value
      sibling = siblings[++at]
    }
    const last = blocks.has(parent.type) && at === siblings.length
    const run = /^\S*/.exec(value)![0]
    const rest = value.slice(run.length)
    // Edge spaces become character references, which a bare web address would absorb; an email address stops at the reference.
    if (
      !node.url.startsWith('mailto:') &&
      ((last && /^[ \t]+$/.test(rest)) || /^[ \t][\r\n]/.test(rest))
    )
      return false
    return trailing.test(run) && (rest !== '' || last)
  }
  const side = (step: -1 | 1): boolean => {
    let current: Parents | Link = node
    for (let level = ancestors.length - 1; level >= 0; level--) {
      const parent = ancestors[level]!
      const children = parent.children as PhrasingContent[]
      const at =
        current === node ? index : children.indexOf(current as PhrasingContent)
      const sibling = children[at + step]
      if (step > 0 && current === node && sibling?.type === 'link')
        return writesAngle(
          sibling,
          ancestors.some((parent) => parent.type === 'tableCell'),
        )
      if (sibling)
        return (
          sibling.type === 'text' &&
          !edge(parent, sibling, step < 0 ? 0 : -1) &&
          (step < 0
            ? addressFollows(sibling.value, child.value, node.url)
            : follows(parent, sibling))
        )
      if (blocks.has(parent.type) || htmlMarkTypes.has(parent.type)) return true
      if (!wrappers.has(parent.type)) return false
      if (step < 0 || !transparent.has(parent.type)) return step < 0
      current = parent
    }
    return false
  }
  return side(-1) && side(1)
}

let bareLinks = new WeakSet<Link>()

type Wrapper = PhrasingContent & { children: PhrasingContent[] }

const outsideLiteral: ReadonlySet<string> = new Set([
  'emphasis',
  'strong',
  'delete',
  ...htmlMarkTypes,
])

function linkFormatting(node: PhrasingContent): Wrapper[] {
  const chain: Wrapper[] = []
  if (
    node.type !== 'link' &&
    !(node.type === 'linkReference' && node.referenceType === 'full')
  )
    return chain
  let current = node as Wrapper
  while (current.children.length === 1) {
    const inner = current.children[0]!
    if (
      !wrappers.has(inner.type) ||
      (node.type === 'link' &&
        formOf(node) === 'literal' &&
        !outsideLiteral.has(inner.type))
    )
      break
    chain.push(inner as Wrapper)
    current = inner as Wrapper
  }
  return chain
}

function sameFormatting(left: PhrasingContent, right: PhrasingContent) {
  const { children: _left, position: _a, ...leftRest } = left as Wrapper
  const { children: _right, position: _b, ...rightRest } = right as Wrapper
  return JSON.stringify(leftRest) === JSON.stringify(rightRest)
}

// The writer opens a link outside its formatting, so shared formatting is written once around both: `**[a](u)b**`, not `[**a**](u)**b**`.
function shareFormatting(children: PhrasingContent[]): void {
  for (let index = 0; index < children.length; index++) {
    const child = children[index]!
    const previous = children[index - 1]
    const next = children[index + 1]
    // Booleans, not `undefined`: the replaced-node count below would be NaN and write the content twice.
    let before = false
    let after = false
    const shared = linkFormatting(child).find((formatting) => {
      before = Boolean(previous && sameFormatting(previous, formatting))
      after = Boolean(next && sameFormatting(next, formatting))
      return before || after
    })
    if (!shared) continue
    const without = (node: Wrapper): PhrasingContent[] =>
      node.children[0] === shared
        ? shared.children
        : [
            {
              ...node.children[0]!,
              children: without(node.children[0] as Wrapper),
            } as PhrasingContent,
          ]
    const link = {
      ...child,
      children: without(child as Wrapper),
    } as PhrasingContent
    const merged = {
      ...shared,
      children: [
        ...(before ? (previous as Wrapper).children : []),
        link,
        ...(after ? (next as Wrapper).children : []),
      ],
    } as PhrasingContent
    const from = before ? index - 1 : index
    children.splice(from, 1 + Number(before) + Number(after), merged)
    // The merged formatting can meet another link that shares it.
    index = from - 1
  }
}

// Milkdown moves edge spaces out of formatting early; `edgeSpacesKept` holds them until `shareFormatting` has run, so this moves them out afterwards.
function settleFormatting(current: Parents): void {
  for (const child of current.children)
    if ('children' in child) settleFormatting(child)
  const children = current.children as PhrasingContent[]
  shareFormatting(children)
  current.children = children.flatMap((child) => {
    if (!(child as { isMark?: boolean }).isMark || !('children' in child))
      return [child]
    const inner = child.children as PhrasingContent[]
    // Empty text keeps Milkdown from moving the spaces beside it.
    const edge = (at: number, step: 1 | -1) => {
      let found = inner[at]
      while (found?.type === 'text' && found.value === '')
        found = inner[(at += step)]
      return found
    }
    let before = ''
    let after = ''
    const last = edge(inner.length - 1, -1)
    if (last?.type === 'text' && last.value.endsWith(' ')) {
      const trimmed = last.value.trimEnd()
      after = last.value.slice(trimmed.length)
      last.value = trimmed
    }
    const first = edge(0, 1)
    if (first?.type === 'text' && first.value.startsWith(' ')) {
      const trimmed = first.value.trimStart()
      before = first.value.slice(0, first.value.length - trimmed.length)
      first.value = trimmed
    }
    return [
      ...(before ? [{ type: 'text', value: before } as PhrasingContent] : []),
      child,
      ...(after ? [{ type: 'text', value: after } as PhrasingContent] : []),
    ]
  }) as typeof current.children
}

const root: (typeof defaultHandlers)['root'] = (node, parent, state, info) => {
  bareLinks = new WeakSet()
  settleFormatting(node)
  // Moving spaces out can leave empty text and empty formatting, written as bare delimiters that join their neighbours.
  const empty = (child: PhrasingContent): boolean =>
    (child.type === 'text' && child.value === '') ||
    (wrappers.has(child.type) &&
      'children' in child &&
      child.children.every(empty))
  const visit = (current: Parents, ancestors: Parents[]) => {
    if (current.children.some((child) => empty(child as PhrasingContent)))
      current.children = current.children.filter(
        (child) => !empty(child as PhrasingContent),
      ) as typeof current.children
    const children = current.children as PhrasingContent[]
    shareFormatting(children)
    children.forEach((child, index) => {
      if (child.type === 'link' && formOf(child)) {
        const outside = formattedOutside(child)
        if (outside) child = children[index] = outside
      }
      if (
        child.type === 'link' &&
        formOf(child) === 'literal' &&
        writesBare(child, index, [...ancestors, current])
      )
        bareLinks.add(child)
      if ('children' in child) visit(child, [...ancestors, current])
    })
  }
  visit(node, [])
  bracketLinks = new WeakSet()
  keepFormattingClosed(node, true)
  return writingTree(node, () =>
    defaultHandlers.root(node, parent, state, info),
  )
}

let bracketLinks = new WeakSet<Link>()

const spaceOrPunctuation = /^[\s\p{P}\p{S}]$/u

// Markdown allows formatting beside `<` or `>` only next to a space or punctuation, so a letter there forces a bracketed link.
function keepFormattingClosed(current: Parents, block: boolean): void {
  const children = current.children as PhrasingContent[]
  children.forEach((child, index) => {
    const chain: Array<PhrasingContent & { children: PhrasingContent[] }> = []
    let inner: PhrasingContent = child
    while (
      wrappers.has(inner.type) &&
      'children' in inner &&
      inner.children.length === 1
    ) {
      chain.push(inner as PhrasingContent & { children: PhrasingContent[] })
      inner = inner.children[0]!
    }
    if (chain.length && inner.type === 'link' && formOf(inner)) {
      const link = inner
      if (!bareLinks.has(link)) {
        // Beyond the block is a line end; other nodes end in punctuation.
        const outside = block ? ' ' : '.'
        const previous = children[index - 1]
        const next = children[index + 1]
        const before = !previous
          ? outside
          : previous.type === 'text'
            ? (previous.value.at(-1) ?? outside)
            : '.'
        const after = !next
          ? outside
          : next.type === 'text'
            ? (next.value[0] ?? outside)
            : '.'
        if (
          !spaceOrPunctuation.test(before) ||
          !spaceOrPunctuation.test(after)
        ) {
          let content: PhrasingContent[] = link.children
          for (const wrapper of [...chain].reverse())
            content = [{ ...wrapper, children: content } as PhrasingContent]
          const written: Link = {
            ...link,
            children: content as Link['children'],
          }
          bracketLinks.add(written)
          children[index] = written
          return
        }
      }
    }
    if ('children' in child) keepFormattingClosed(child, blocks.has(child.type))
  })
}

const formOf = (node: Link): LinkForm =>
  (node.data as { inkkitLinkForm?: LinkForm } | undefined)?.inkkitLinkForm ??
  null

// A bare address would run into delimiters such as `==`, so formatting goes outside it.
function formattedOutside(node: Link): PhrasingContent | undefined {
  const literal = formOf(node) === 'literal'
  const wrappers: Array<PhrasingContent & { children: PhrasingContent[] }> = []
  let inner: PhrasingContent | undefined = node.children[0]
  while (
    node.children.length === 1 &&
    inner &&
    'children' in inner &&
    inner.type !== 'link' &&
    inner.children.length === 1 &&
    (!literal || outsideLiteral.has(inner.type))
  ) {
    wrappers.push(inner as PhrasingContent & { children: PhrasingContent[] })
    inner = inner.children[0]
  }
  if (!wrappers.length || inner?.type !== 'text') return undefined
  let result: PhrasingContent = { ...node, children: [inner] }
  for (const wrapper of wrappers.reverse())
    result = { ...wrapper, children: [result] } as PhrasingContent
  return result
}

type Written = 'bare' | 'angle' | 'brackets'

function written(node: Link, inTable = false): Written {
  // A table pipe must be escaped; bare and angle addresses read the escape as part of the URL.
  if (inTable && node.url.includes('|')) return 'brackets'
  if (bracketLinks.has(node)) return 'brackets'
  const form = formOf(node)
  if (form === 'literal' && bareLinks.has(node)) return 'bare'
  return form ? 'angle' : 'brackets'
}

// mdast-util-to-markdown writes a link whose label is its address in angle brackets unless `resourceLink` is set.
function withResourceLink<T>(
  state: { options: { resourceLink?: boolean | null } },
  resourceLink: boolean,
  write: () => T,
): T {
  const previous = state.options.resourceLink
  state.options.resourceLink = resourceLink
  try {
    return write()
  } finally {
    state.options.resourceLink = previous
  }
}

const link: (typeof defaultHandlers)['link'] = (node, parent, state, info) => {
  const form = written(node, state.stack.includes('tableCell'))
  if (form === 'bare') return (node.children[0] as { value: string }).value
  return withResourceLink(state, form === 'brackets', () =>
    defaultHandlers.link(node, parent, state, info),
  )
}
link.peek = (node, parent, state) => {
  const form = written(node, state.stack.includes('tableCell'))
  if (form === 'bare') return (node.children[0] as { value: string }).value[0]!
  return withResourceLink(state, form === 'brackets', () =>
    defaultHandlers.link.peek!(node, parent, state),
  )
}

function remarkDialect(this: Processor) {
  const data = this.data() as Record<string, unknown[] | undefined>
  const add = (key: string, value: unknown) => {
    const list = (data[key] ??= [])
    list.push(value)
  }
  add('micromarkExtensions', htmlTextComments)
  add('micromarkExtensions', gfmStrikethrough())
  add('micromarkExtensions', gfmTaskListItem())
  add('micromarkExtensions', gfmAutolinkLiteral())
  add('micromarkExtensions', gfmTable())
  add('fromMarkdownExtensions', gfmStrikethroughFromMarkdown())
  add('fromMarkdownExtensions', taskItemsFromMarkdown())
  add('fromMarkdownExtensions', gfmAutolinkLiteralFromMarkdown())
  add('fromMarkdownExtensions', gfmTableFromMarkdown())
  add('fromMarkdownExtensions', { transforms: [ownStarts] })
  add('toMarkdownExtensions', gfmStrikethroughToMarkdown())
  add('toMarkdownExtensions', gfmTaskListItemToMarkdown())
  add('toMarkdownExtensions', gfmAutolinkLiteralToMarkdown())
  add('toMarkdownExtensions', gfmTableToMarkdown())
  add('toMarkdownExtensions', {
    // A bare destination starting with `<` reads back as bracketed.
    unsafe: [{ character: '<', inConstruct: 'destinationRaw' }],
    // mdast-util-to-markdown 2.2.2 keeps a dash rule a blank line from the text before it, but a rule inside a block is written with underscores, which cannot read as a setext underline.
    join: [
      (_left, right, parent) =>
        right.type === 'thematicBreak' &&
        parent.type === 'listItem' &&
        !parent.spread
          ? 0
          : undefined,
    ],
    handlers: {
      break(node, parent, state, info) {
        const next = parent?.children[parent.children.indexOf(node) + 1]
        // A newline would promote the following inline HTML comment to a block.
        return next?.type === 'inkkitCommentInline' && next.syntax === 'html'
          ? '<br />'
          : defaultHandlers.break(node, parent, state, info)
      },
      text(node, parent, state, info) {
        const value = plainBrackets(
          defaultHandlers.text(node, parent, state, info),
          node.value,
          info,
          state.stack,
        )
        // GFM trims cell-edge spaces and tabs on reopening, so only the cell's first and last nodes need encoding.
        if (
          !state.stack.includes('tableCell') ||
          (parent?.type !== 'paragraph' && parent?.type !== 'tableCell')
        )
          return value
        const siblings = parent.children
        const encode = (spaces: string) =>
          spaces.replaceAll(' ', '&#x20;').replaceAll('\t', '&#x9;')
        return value
          .replace(/^[ \t]+/, (spaces) =>
            siblings[0] === node ? encode(spaces) : spaces,
          )
          .replace(/[ \t]+$/, (spaces) =>
            siblings.at(-1) === node ? encode(spaces) : spaces,
          )
      },
      thematicBreak(node, parent, state) {
        const value = defaultHandlers.thematicBreak(node, parent, state)
        // A bullet must differ from its rule; dashes can also act as a setext underline.
        if (parent && parent.type !== 'root') return value.replaceAll('-', '_')
        // A leading `---` reads back as front matter when another follows.
        return parent?.type === 'root' &&
          parent.children.length > 1 &&
          parent.children[0] === node
          ? value.replaceAll('-', '*')
          : value
      },
    },
  } satisfies StringifyOptions)
  add('toMarkdownExtensions', {
    handlers: { link, root, code: fencedCodeHandler },
  })
  return padShortRows
}

// GFM reads a short row as ending in empty cells; holding them now stops table editing adding them after the first edit and every Undo.
function padShortRows(node: Nodes): void {
  if (node.type === 'table') {
    const width = node.children[0]?.children.length ?? 0
    for (const row of node.children)
      while (row.children.length < width)
        row.children.push({ type: 'tableCell', children: [] })
  }
  if ('children' in node) node.children.forEach(padShortRows)
}

const remarkDialectPlugin = $remark('remarkDialect', () => remarkDialect)

// Split only line endings: the preset must not trim spaces or tabs beside decoded character references.
const preservingSoftBreaks = $remark(
  'preservingSoftBreaks',
  () => () => (tree) => {
    const walk = (parent: Parents) => {
      parent.children = parent.children.flatMap((child) => {
        if ('children' in child) walk(child)
        if (child.type !== 'text' || !/[\r\n]/.test(child.value)) return [child]
        return child.value.split(/(\r?\n|\r)/).flatMap((value) =>
          !value
            ? []
            : /^(?:\r?\n|\r)$/.test(value)
              ? [
                  {
                    type: 'break',
                    data: { isInline: true },
                  } as PhrasingContent,
                ]
              : [{ type: 'text', value } as PhrasingContent],
        )
      }) as typeof parent.children
    }
    walk(tree as Parents)
  },
)

// Dropped from the preset: inline links (references keep their authored form), HTML, the break plugins replaced below, InkKit's own code-block rule for typed fences, the list order plugin (replaced by `listOrder`), the marker plugin, whose writers replace the canonical spelling of a new or moved block (replaced by `markMarkers`), and the plugins that answer an edit with a second transaction of their own, which would count as two revisions: heading IDs, heading breaks and code line ends (preset-commonmark 7.28.1).
const commonmarkWithLiteralReferences = commonmark.filter(
  (plugin) =>
    !remarkInlineLinkPlugin.includes(plugin) &&
    !(htmlSchema as readonly MilkdownPlugin[]).includes(plugin) &&
    !remarkLineBreak.includes(plugin) &&
    !remarkMarker.includes(plugin) &&
    plugin !== hardbreakClearMarkPlugin &&
    !hardbreakKeymap.some((part) => part === plugin) &&
    plugin !== syncHeadingIdPlugin &&
    plugin !== headingBreakPlugin &&
    plugin !== codeLineEndPlugin &&
    plugin !== syncListOrderPlugin &&
    plugin !== createCodeBlockInputRule,
)

// Adjacent marks of one kind stay apart when their markers differ, as in `__a__**b**`.
const markMarkers = $remark('inkkitMarkMarkers', () => () => (tree, file) => {
  const source = String(file)
  const walk = (node: Nodes) => {
    if (node.type === 'strong' || node.type === 'emphasis')
      Object.assign(node, {
        marker: source.charAt(node.position!.start.offset!),
      })
    if ('children' in node) node.children.forEach(walk)
  }
  walk(tree as Nodes)
})

// The preset stores a list's marker or delimiter, which only `remarkMarker` reads back, so a pasted one would make the import flatten the list (preset-commonmark 7.28.1).
const listsWithoutMarkers = [
  bulletListSchema.extendSchema((base) => (ctx) => {
    const schema = base(ctx)
    const { marker, ...attrs } = schema.attrs!
    return { ...schema, attrs }
  }),
  orderedListSchema.extendSchema((base) => (ctx) => {
    const schema = base(ctx)
    const { delimiter, ...attrs } = schema.attrs!
    return { ...schema, attrs }
  }),
].flat()

const inlineSource = htmlSchema.extendSchema((previous) => (ctx) => {
  const schema = previous(ctx)
  return {
    ...schema,
    leafText: (node) => String(node.attrs.value),
    toDOM: (node) => [
      'span',
      {
        class: 'inkkit-inline-source',
        'data-type': 'html',
        'data-value': String(node.attrs.value),
      },
      String(node.attrs.value),
    ],
  }
})

// The preset's plugin clears every mark from a hard break, which splits the formatting around it; here only code comes off (preset-commonmark 7.28.1).
const breaksWithoutMarks = $prose(
  (ctx) =>
    new Plugin({
      key: new PluginKey('inkkitBreaksWithoutMarks'),
      appendTransaction(transactions, oldState, newState) {
        // Undo and Redo restore an accepted document, and a change added to one shifts the steps left to undo.
        if (
          transactions.some(isHistoryTransaction) ||
          !transactions.some((tr) => tr.docChanged)
        )
          return null
        const start = oldState.doc.content.findDiffStart(newState.doc.content)
        if (start == null) return null
        const end = oldState.doc.content.findDiffEnd(newState.doc.content)!.b
        const type = hardbreakSchema.type(ctx)
        const tr = newState.tr
        const isBreak = (node: ProseNode | null | undefined) =>
          node?.type === type
        const soft = (node: ProseNode | null | undefined) =>
          isBreak(node) && node!.attrs.isInline && !node!.attrs.isHTML
        const endsLine = (node: ProseNode | null | undefined) =>
          isBreak(node) && !node!.attrs.isHTML
        const origin = (at: number) => {
          for (let index = transactions.length - 1; index >= 0; index--)
            at = transactions[index]!.mapping.invert().map(at, 1)
          return at
        }
        const oldNode = (at: number) =>
          at >= 0 && at < oldState.doc.content.size
            ? oldState.doc.nodeAt(at)
            : undefined
        // A line ending exposed by deleting its line's text goes with that text. No line ending can start a paragraph, a soft one cannot end it, and two read differently unless both are backslashes.
        newState.doc.nodesBetween(start, Math.max(start, end), (node, pos) => {
          if (!node.isTextblock || !node.firstChild) return
          const removed: [number, number][] = []
          let leading = 0
          let scanned = 0
          let first = 0
          for (let index = 0; index < node.childCount; index++) {
            const child = node.child(index)
            if (!isBreak(child)) break
            const previous = origin(pos + 1 + scanned)
            if (
              !isBreak(oldNode(previous)) ||
              oldState.doc.resolve(previous).parentOffset === 0
            )
              break
            scanned += child.nodeSize
            if (endsLine(child)) {
              leading = scanned
              first = index + 1
            }
          }
          if (leading) removed.push([pos + 1, pos + 1 + leading])
          let offset = node.content.size
          let open = true
          for (let index = node.childCount - 1; index >= first; index--) {
            const child = node.child(index)
            offset -= child.nodeSize
            if (!soft(child)) {
              open = false
              continue
            }
            const previous = origin(pos + 1 + offset)
            const before = oldNode(previous)
            const next = soft(before)
              ? oldState.doc.resolve(previous + before!.nodeSize).nodeAfter
              : null
            if (open && soft(before) && next && !soft(next))
              removed.push([
                pos + 1 + offset,
                pos + 1 + offset + child.nodeSize,
              ])
            else open = true
          }
          let at = 0
          for (let index = 0; index < node.childCount; index++) {
            const child = node.child(index)
            const previous = index > first ? node.child(index - 1) : null
            if (
              endsLine(previous) &&
              endsLine(child) &&
              !(soft(previous) && soft(child)) &&
              !removed.some(([from]) => from === pos + 1 + at)
            ) {
              const was = origin(pos + 1 + at - previous!.nodeSize)
              const before = oldNode(was)
              const next = isBreak(before)
                ? oldState.doc.resolve(was + before!.nodeSize).nodeAfter
                : null
              if (next && !isBreak(next))
                removed.push([pos + 1 + at, pos + 1 + at + child.nodeSize])
            }
            at += child.nodeSize
          }
          for (const [from, to] of removed)
            tr.delete(tr.mapping.map(from), tr.mapping.map(to))
          return false
        })
        newState.doc.nodesBetween(start, Math.max(start, end), (node, pos) => {
          if (node.type !== type) return
          for (const mark of node.marks)
            if (mark.type.spec.code)
              tr.removeMark(
                tr.mapping.map(pos),
                tr.mapping.map(pos + 1),
                mark.type,
              )
        })
        return tr.steps.length ? tr : null
      },
    }),
)

const remarkLinkFormsPlugin = $remark('inkkitLinkForms', () => remarkLinkForms)

const remarkFileSourcesPlugin = $remark(
  'inkkitFileSources',
  () => remarkFileSources,
)

const imageWriter: MilkdownPlugin = (ctx) => async () => {
  await ctx.wait(SerializerReady)
  const schema = ctx.get(schemaCtx)
  setImageWriter(schema, (node) => {
    // Reference raw is the image token; enclosing marks belong to the document.
    node = node.mark([])
    const block = node.isBlock
      ? node
      : schema.nodes.paragraph!.create(null, node)
    return ctx
      .get(serializerCtx)(schema.topNodeType.create(null, block))
      .replace(/\n+$/, '')
  })
}

// preset-commonmark 7.28.1 drops a paragraph's final breaks and the spaces after them; this writer keeps them.
const preserveSpacerParagraphs = paragraphSchema.extendSchema(
  (base) => (ctx) => {
    const schema = base(ctx)
    return {
      ...schema,
      attrs: { ...schema.attrs, align: { default: null } },
      // The preset's rule reads no attributes, so pasted alignment never reaches Markdown (preset-commonmark 7.28.1).
      parseDOM: [{ tag: 'p' }],
      toDOM: (node) => {
        const [tag, attrs, hole] = schema.toDOM!(node) as [
          string,
          Record<string, string>,
          0,
        ]
        return node.attrs.align
          ? [
              tag,
              {
                ...attrs,
                style: `text-align: ${String(node.attrs.align)}`,
              },
              hole,
            ]
          : [tag, attrs, hole]
      },
      parseMarkdown: {
        ...schema.parseMarkdown,
        runner(state, node, type) {
          readParagraph(state, node, type)
        },
      },
      toMarkdown: {
        ...schema.toMarkdown,
        runner(state, node) {
          const last = node.lastChild
          // A final break inside an HTML mark pair is followed by the closing tag, so the paragraph keeps it.
          const beforeTag = last && closesInMark(last)
          if (!beforeTag && last && endsInDelimitedPair(last)) {
            state.openNode('paragraph')
            state.next(node.content)
            state.closeNode()
            tagsInsideDelimiters(state.top()!.children!.at(-1)!)
            return
          }
          if (!beforeTag && last?.type.name === 'hardbreak') {
            state.openNode('paragraph')
            state.next(node.content.cut(0, node.content.size - last.nodeSize))
            state.addNode('html', undefined, '<br />')
            state.closeNode()
            return
          }
          if (last) {
            state.openNode('paragraph')
            state.next(node.content)
            state.closeNode()
            return
          }
          return schema.toMarkdown.runner(state, node)
        },
      },
    }
  },
)

// The preset drops a terminal heading break, including an HTML one that can reopen.
const headingsWithBreaks = headingSchema.extendSchema((base) => (ctx) => {
  const schema = base(ctx)
  return {
    ...schema,
    attrs: { ...schema.attrs, form: { default: 'atx' } },
    parseMarkdown: {
      ...schema.parseMarkdown,
      runner(state, node, type) {
        // ATX headings occupy one source line; setext headings include an underline.
        const position = node.position
        state.openNode(type, {
          level: node.depth,
          form:
            position && position.end.line > position.start.line
              ? 'setext'
              : 'atx',
        })
        state.next(node.children)
        state.closeNode()
      },
    },
    toMarkdown: {
      ...schema.toMarkdown,
      runner(state, node) {
        state.openNode('heading', undefined, {
          depth: node.attrs.level,
        })
        state.next(node.content)
        state.closeNode()
        if (node.lastChild && endsInDelimitedPair(node.lastChild))
          tagsInsideDelimiters(state.top()!.children!.at(-1)!)
      },
    },
  }
})

// Milkdown moves spaces out of formatting only from text at its edge.
const edgeSpacesKept = $node('text', () => ({
  ...textSchema.schema,
  toMarkdown: {
    match: (node) => node.type.name === 'text',
    runner(state, node) {
      const text = node.text ?? ''
      const kept = node.marks.length > 0
      const empty = () =>
        state.addNode('text', undefined, undefined, { value: '' })
      if (kept && text.startsWith(' ')) empty()
      state.addNode('text', undefined, text)
      if (kept && text.endsWith(' ')) empty()
    },
  },
}))

// Display the line boundary, not a space, so changing mode never joins lines.
const visibleSoftbreaks = hardbreakSchema.extendSchema((base) => (ctx) => {
  const schema = base(ctx)
  return {
    ...schema,
    // The preset lets ProseMirror turn newlines in pasted HTML into breaks, which InkKit's import reads itself (preset-commonmark 7.28.1).
    linebreakReplacement: false,
    attrs: { ...schema.attrs, isHTML: { default: false } },
    parseDOM: [
      {
        tag: 'br[data-type="softbreak"]',
        getAttrs: () => ({ isInline: true }),
      },
      {
        tag: 'br[data-type="hardbreak"]',
        getAttrs: () => ({ isInline: false }),
      },
      { tag: 'br', getAttrs: () => ({ isInline: false, isHTML: true }) },
    ],
    parseMarkdown: {
      ...schema.parseMarkdown,
      runner(state, node, type) {
        if (
          (node.data as { inkkitHTMLBreak?: boolean } | undefined)
            ?.inkkitHTMLBreak
        )
          state.addNode(type, { isInline: false, isHTML: true })
        else schema.parseMarkdown.runner(state, node, type)
      },
    },
    toMarkdown: {
      ...schema.toMarkdown,
      runner(state, node) {
        if (node.attrs.isHTML) state.addNode('html', undefined, '<br />')
        else schema.toMarkdown.runner(state, node)
      },
    },
    toDOM: (node) =>
      node.attrs.isInline
        ? ['br', { 'data-type': 'softbreak' }]
        : [
            'br',
            { 'data-type': node.attrs.isHTML ? 'htmlbreak' : 'hardbreak' },
          ],
  }
})

const normalizedImages = imageSchema.extendSchema((base) => (ctx) => {
  const schema = base(ctx)
  return {
    ...schema,
    attrs: imageAttrs,
    parseDOM: [
      {
        tag: 'img[src]',
        getAttrs(dom) {
          const src = dom.getAttribute('src') ?? ''
          if (isScriptAddress(src)) return false
          return {
            src,
            alt: dom.getAttribute('alt') ?? '',
            title: dom.getAttribute('title') ?? '',
          }
        },
      },
    ],
    parseMarkdown: {
      ...schema.parseMarkdown,
      runner(state, node, type) {
        state.addNode(type, markdownImageAttrs(node))
      },
    },
    toMarkdown: {
      ...schema.toMarkdown,
      runner(state, node) {
        const raw = namedFileMarkdown(
          node,
          Boolean(node.attrs.inkkitFileInTable),
        )
        if (raw == null) {
          state.addNode('image', undefined, undefined, {
            url: node.attrs.src,
            alt: node.attrs.alt,
            title: node.attrs.title || null,
            inkkitFileSource: authoredFileSource(node),
            inkkitFileInTable: node.attrs.inkkitFileInTable,
          })
          return
        }
        state.addNode('image', undefined, undefined, {
          url: node.attrs.src,
          alt: node.attrs.alt,
          title: node.attrs.title || null,
          inkkitFileRaw: raw,
          inkkitFileTarget: node.attrs.inkkitFileTarget,
          inkkitFileFragment: node.attrs.inkkitFileFragment,
          inkkitFileWidth: fileFields(node).width ?? null,
          inkkitFileInTable: node.attrs.inkkitFileInTable,
        })
      },
    },
  }
})

type CellToMarkdown = ReturnType<
  ReturnType<Parameters<typeof tableCellSchema.extendSchema>[0]>
>['toMarkdown']

// preset-gfm 7.28.1 drops the final breaks of a cell holding one paragraph.
function cellToMarkdown(base: CellToMarkdown): CellToMarkdown {
  return {
    ...base,
    runner(state, node) {
      if (node.childCount === 1 && node.firstChild!.type.name === 'paragraph')
        state.openNode('tableCell').next(node.firstChild!.content).closeNode()
      else base.runner(state, node)
    },
  }
}

// Each break is its own undo step; the preset replaces an earlier break with a paragraph on the second press.
const breakKeymap = $prose(() =>
  keymap({
    'Shift-Enter': (state, dispatch, view) => {
      const { $from } = state.selection
      if (
        !(state.selection instanceof TextSelection) ||
        $from.parent.type.spec.code
      )
        return false
      const isHTML = htmlBreakAt($from)
      if (dispatch) {
        dispatch(
          closeHistory(state.tr)
            .replaceSelectionWith(
              state.schema.nodes.hardbreak!.create({ isHTML }),
              false,
            )
            .scrollIntoView(),
        )
        if (view)
          dispatch(closeHistory(view.state.tr).setMeta('addToHistory', false))
      }
      return true
    },
  }),
)

const emptyParagraph = (node: ProseNode) =>
  node.type.name === 'paragraph' && node.content.size === 0

function needsBlankLines(item: ProseNode): boolean {
  for (let at = 1; at < item.childCount; at++)
    if (
      emptyParagraph(item.child(at)) &&
      (item.maybeChild(at + 1) || item.child(at - 1).type.name !== 'hr')
    )
      return true
  return false
}

// Written out, the empty first paragraph a block-first item requires would be a spacer `<br />` line.
const listItems = extendListItemSchemaForTask.extendSchema(
  (previous) => (ctx) => {
    const schema = previous(ctx)
    return {
      ...schema,
      toMarkdown: {
        ...schema.toMarkdown,
        runner(state, node) {
          const [first, second] = [node.firstChild, node.maybeChild(1)]
          if (
            // A task item's checkbox is written on its first line.
            node.attrs.checked == null &&
            first?.type.name === 'paragraph' &&
            first.content.size === 0 &&
            second &&
            second.type.name !== 'paragraph' &&
            // An image block reads back as a paragraph in that position.
            second.type.name !== imageBlockName
          )
            node = node.copy(node.content.cut(first.nodeSize))
          // A `<br />` line is an HTML block that runs to the next blank line: it joins a paragraph before it and absorbs any block after it, a list included once something precedes it, unless blank lines separate them. A first empty paragraph, and a last one after a divider, stay tight spacers.
          if (!node.attrs.spread && needsBlankLines(node))
            node = node.type.create(
              { ...node.attrs, spread: true },
              node.content,
            )
          schema.toMarkdown.runner(state, node)
        },
      },
    }
  },
)

// Replaces the preset's table schema so a table node view keys on this node.
export const tableNode = tableSchema.extendSchema((previous) => (ctx) => ({
  ...previous(ctx),
  content: 'table_header_row table_row*',
}))

export const tables: MilkdownPlugin[] = [
  tableNode,
  tableHeaderRowSchema,
  tableHeaderSchema.extendSchema((previous) => (ctx) => {
    const schema = previous(ctx)
    return {
      ...schema,
      attrs: { ...schema.attrs, alignment: { default: null } },
      toMarkdown: cellToMarkdown(schema.toMarkdown),
      parseDOM: schema.parseDOM?.map((rule) =>
        'tag' in rule
          ? {
              ...rule,
              getAttrs(dom) {
                const attrs = rule.getAttrs?.(dom)
                if (attrs === false) return false
                return {
                  ...attrs,
                  alignment: normalizeTableAlignment(dom),
                }
              },
            }
          : rule,
      ),
    }
  }),
  tableRowSchema,
  tableCellSchema.extendSchema((previous) => (ctx) => {
    const schema = previous(ctx)
    return {
      ...schema,
      attrs: { ...schema.attrs, alignment: { default: null } },
      toMarkdown: cellToMarkdown(schema.toMarkdown),
      parseDOM: schema.parseDOM?.map((rule) =>
        'tag' in rule
          ? {
              ...rule,
              getAttrs(dom) {
                const attrs = rule.getAttrs?.(dom)
                if (attrs === false) return false
                return {
                  ...attrs,
                  alignment: normalizeTableColumnAlignment(dom),
                }
              },
            }
          : rule,
      ),
    }
  }),
  tableEditingPlugin,
  tableKeymap,
  goToNextTableCellCommand,
  goToPrevTableCellCommand,
  insertTableCommand,
  addRowBeforeCommand,
  addRowAfterCommand,
  addColBeforeCommand,
  addColAfterCommand,
  selectRowCommand,
  selectColCommand,
  deleteSelectedCellsCommand,
  setAlignCommand,
  exitTable,
].flat()

const documentWithSource = docSchema.extendSchema((base) => (ctx) => {
  const schema = base(ctx)
  return {
    ...schema,
    attrs: { ...schema.attrs, [sourceAttribute]: { default: null } },
  }
})

export function createDialect(
  images: boolean,
  wikiLinks = false,
  files = false,
): MilkdownPlugin[] {
  return [
    breakKeymap,
    remarkCodeFences,
    remarkReferencesPlugin,
    remarkLinkFormsPlugin,
    remarkFileSourcesPlugin,
    remarkCalloutsPlugin,
    remarkCommentsPlugin,
    wikiLinks || files ? linkedSyntax(wikiLinks, files) : [],
    readsImagesCtx,
    // Protect unsupported inline HTML before the empty-line plugin consumes break nodes.
    createLiteralPreservation(images || files),
    commonmarkWithLiteralReferences,
    listOrder,
    listsWithoutMarkers,
    inlineSource,
    preservingSoftBreaks,
    markMarkers,
    documentWithSource,
    references,
    wikiLinks ? [wikiLinkSchema, wikiLinkComposition, wikiLinkInputRule] : [],
    wikiLinks || files ? referenceTableContext : [],
    callouts,
    comments,
    hiddenCommentEditing,
    inlineHighlight,
    htmlMarks,
    preservingCodeBlocks,
    authoredSourcesCtx,
    codeBlockInputRule,
    joinKeepingSourceKeymap,
    preserveSpacerParagraphs,
    edgeSpacesKept,
    visibleSoftbreaks,
    headingsWithBreaks,
    normalizedImages,
    imageBlocks,
    autolinkLiterals,
    storedInlineCode,
    breaksWithoutMarks,
    listItems,
    strikethroughAttr,
    strikethroughSchema,
    strikethroughInputRule,
    strikethroughKeymap,
    toggleStrikethroughCommand,
    wrapInTaskListInputRule,
    smartPunctuation,
    remarkDialectPlugin,
    tables,
    literalBlock,
    checkedParser,
    nestedMarks,
    imageWriter,
  ].flat()
}

export const dialect = createDialect(false)

export const stringifyOptions: StringifyOptions = {
  bullet: '-',
  emphasis: '*',
  strong: '*',
  fences: true,
  listItemIndent: 'one',
  rule: '-',
}

export function serialize(
  ctx: Ctx,
  doc: ProseNode = ctx.get(editorViewCtx).state.doc,
): string {
  if (
    doc.childCount === 1 &&
    doc.firstChild?.type.name === 'paragraph' &&
    doc.firstChild.content.size === 0
  )
    return ''
  return ctx.get(serializerCtx)(doc)
}
