import {
  Editor,
  defaultValueCtx,
  editorStateOptionsCtx,
  schemaCtx,
  prosePluginsCtx,
  editorViewOptionsCtx,
  remarkStringifyOptionsCtx,
  rootCtx,
  inputRulesCtx,
} from '@milkdown/kit/core'
import type { Ctx, MilkdownPlugin } from '@milkdown/kit/ctx'
import {
  EditorState,
  Plugin,
  PluginKey,
  type Transaction,
} from '@milkdown/kit/prose/state'
import type { InputRule } from '@milkdown/kit/prose/inputrules'
import { AddMarkStep, ReplaceStep } from '@milkdown/kit/prose/transform'
import { formatInput, formatInputCtx, type FormatInput } from './format-input'
import { isComment } from './comments'
import { loadedBreaks } from './loaded-breaks'
import { formatNeutralRules } from './smart-punctuation'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { SearchQuery, setSearchState } from 'prosemirror-search'
import { terminalSelection } from './editor-selection'
import type { EditorView } from '@milkdown/kit/prose/view'
import { $prose, type $UserKeymap } from '@milkdown/kit/utils'
import {
  blockquoteKeymap,
  bulletListKeymap,
  codeBlockKeymap,
  emphasisKeymap,
  headingKeymap,
  inlineCodeKeymap,
  listItemKeymap,
  orderedListKeymap,
  paragraphKeymap,
  strongKeymap,
} from '@milkdown/kit/preset/commonmark'
import { strikethroughKeymap, tableKeymap } from '@milkdown/kit/preset/gfm'
import { history, historyKeymap } from '@milkdown/kit/plugin/history'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import { authoredSourcesCtx, type AuthoredSources } from './block-conversion'
import { smartPunctuationCtx } from './smart-punctuation'
import { pairBracketsCtx, pairEpochCtx, pairing } from './pairing'
import { linkSchemesCtx } from './link-safety'
import { labelsCtx, defaultLabels } from './labels'
import { codeControlCtx, codeControlsPlugin } from './code-controls'
import { codeLineNumbers, setLineNumbers } from './code-line-numbers'
import { frontMatter, setFrontMatterDisplay } from './front-matter'
import { displayCtx, type DisplayState } from './display'
import { headingFold, setHeadingFolding } from './heading-fold'
import { tableControlCtx, tableBlock } from './table-block'
import { createDialect, stringifyOptions } from './dialect'
import { tablePlugins } from './tables'
import { cursor } from './cursor'
import { visibleClipboard } from './clipboard'
import { highlightKeymap } from './inline-highlight'
import { taskListPlugin } from './tasks'
import { codeExit } from './code-exit'
import { literalKeys, literalReread } from './literal-edits'
import { htmlSourceBlocks } from './html-source-blocks'
import { codeCopyPlugin, placeholderPlugin } from './decorations'
import { diagramsAvailable, mermaidPreview, type DiagramStore } from './mermaid'
import { selectionPlugin } from './selection'
import { drawnCaretPlugin, drawsOverlays } from './drawn-caret'
import { gapNavigation } from './gap-navigation'
import { search } from './search'
import { wikiLinkView } from './wiki-view'
import { imageView } from './images'
import {
  undoTypedRule,
  quoteBackspace,
  footnoteJoin,
  tableItemBackspace,
  labelledEnter,
  lazyTagEnter,
  taskItemEnter,
  listItemEnter,
  joinListItems,
  listItemBackspace,
  nestedItemEnter,
  rejoinLists,
  movedListItems,
  textInputPolicy,
} from './editor-input'
import type { EditorOptions } from './editor-host-input'
import type { DocumentContext, PortableImage } from './types'

interface MilkdownRuntime {
  diagrams: DiagramStore
  plugins: {
    indent: Plugin
    paste: MilkdownPlugin
    suggestions: MilkdownPlugin
    keymap: MilkdownPlugin
    change: MilkdownPlugin
    historyInput: MilkdownPlugin
    policy: MilkdownPlugin
  }
  authoredSources: AuthoredSources
  format: FormatInput
  smartPunctuation(): boolean
  pairBrackets(): boolean
  pairEpoch(): number
  continueLists(): boolean
  display(): DisplayState
  linkSchemes: ReadonlySet<string>
  mutate(operation: () => boolean): boolean
  dispatchTransaction(view: EditorView, transaction: Transaction): void
  revealSelection(): void
  visibleRect: Parameters<typeof codeControlsPlugin>[0]
  capture(): { context: DocumentContext; isCurrent(): boolean }
  active(): boolean
  editable(): boolean
  canMutate(): boolean
  report(error: unknown): void
  copy?(text: string): void
  copyImage?(image: PortableImage): void | Promise<void>
  openLink?(href: string): void
}

/** Plugins are listed in their input and transaction precedence order. */
export async function createMilkdownEditor(
  root: HTMLElement,
  options: EditorOptions,
  runtime: MilkdownRuntime,
): Promise<Editor> {
  const drawn =
    options.rendering?.drawnSelection !== false &&
    drawsOverlays(root.ownerDocument.defaultView)
  return Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root)
      ctx.set(authoredSourcesCtx.key, (doc, positions) =>
        runtime.authoredSources(doc, positions),
      )
      ctx.set(smartPunctuationCtx.key, () => runtime.smartPunctuation())
      ctx.set(pairBracketsCtx.key, () => runtime.pairBrackets())
      ctx.set(pairEpochCtx.key, () => runtime.pairEpoch())
      ctx.set(displayCtx.key, () => runtime.display())
      ctx.set(formatInputCtx.key, runtime.format)
      ctx.set(linkSchemesCtx.key, runtime.linkSchemes)
      ctx.update(labelsCtx.key, () => ({
        ...defaultLabels,
        ...options.labels,
      }))
      ctx.set(codeControlCtx.key, (operation) => runtime.mutate(operation))
      ctx.set(tableControlCtx.key, (operation) => runtime.mutate(operation))
      ctx.set(defaultValueCtx, '')
      ctx.set(remarkStringifyOptionsCtx, stringifyOptions)
      ctx.update(editorStateOptionsCtx, (override) => (options) => {
        const next = override(options)
        return {
          ...next,
          plugins: [...(next.plugins ?? []), runtime.plugins.indent],
        }
      })
      // The preset's list indentation keys are bound by the keymap's `indent` and `outdent` instead.
      ctx.update(listItemKeymap.key, (keys) => ({
        ...keys,
        SinkListItem: { shortcuts: [] },
        LiftListItem: { shortcuts: [] },
        // Delete at an item's start would otherwise join it backward.
        LiftFirstListItem: { shortcuts: 'Backspace' },
      }))
      const unbind = <K extends string>(
        keymap: $UserKeymap<string, K>,
        keep: K[] = [],
      ) =>
        ctx.update(keymap.key, (keys) => {
          const cleared = { ...keys }
          for (const name of Object.keys(cleared) as K[]) {
            if (!keep.includes(name)) cleared[name] = { shortcuts: [] }
          }
          return cleared
        })
      unbind(tableKeymap, ['NextCell', 'PrevCell'])
      unbind(historyKeymap)
      unbind(strongKeymap)
      unbind(emphasisKeymap)
      unbind(inlineCodeKeymap)
      unbind(strikethroughKeymap)
      unbind(highlightKeymap)
      unbind(headingKeymap, ['DowngradeHeading'])
      unbind(paragraphKeymap)
      unbind(blockquoteKeymap)
      unbind(codeBlockKeymap)
      unbind(bulletListKeymap)
      unbind(orderedListKeymap)
      ctx.update(editorViewOptionsCtx, (options) => ({
        ...options,
        dispatchTransaction: function (this: EditorView, tr) {
          runtime.dispatchTransaction(this, tr)
        },
        handleScrollToSelection: () => {
          runtime.revealSelection()
          return true
        },
      }))
    })
    .use(labelsCtx)
    .use(displayCtx)
    .use(linkSchemesCtx)
    .use(formatInputCtx)
    .use(richTextGuard)
    .use(pairing)
    .use(runtime.plugins.paste)
    .use(visibleClipboard)
    .use(runtime.plugins.suggestions)
    .use(runtime.plugins.keymap)
    .use(gapNavigation)
    .use(undoTypedRule)
    .use(
      createDialect(
        Boolean(options.images || options.files),
        Boolean(options.wikiLinks),
        Boolean(options.files),
      ),
    )
    .use(codeControlCtx)
    .use(codeControlsPlugin(() => runtime.visibleRect()))
    .use(tablePlugins)
    .use(tableBlock)
    .use(loadedBreaks)
    .use(runtime.plugins.change)
    .use(runtime.plugins.historyInput)
    .use(history)
    .use(clipboard)
    .use(cursor)
    .use(taskListPlugin((operation) => runtime.mutate(operation)))
    .use(quoteBackspace)
    .use(footnoteJoin)
    .use(tableItemBackspace)
    .use(lazyTagEnter)
    .use(labelledEnter)
    .use(literalKeys)
    .use(codeExit)
    .use(htmlSourceBlocks)
    .use(literalReread)
    .use(listItemEnter(() => runtime.continueLists()))
    .use(taskItemEnter)
    .use(joinListItems)
    .use(listItemBackspace)
    .use(nestedItemEnter)
    .use(rejoinLists)
    .use(movedListItems)
    .use(textInputPolicy)
    .use(runtime.copy ? codeCopyPlugin((text) => runtime.copy?.(text)) : [])
    .use(placeholderPlugin)
    .use(headingFold)
    .use(codeLineNumbers)
    .use(
      frontMatter({
        openLink: runtime.openLink,
        wikiLinks: options.wikiLinks,
        capture: () => runtime.capture(),
        active: () => runtime.active(),
        report: (error) => runtime.report(error),
      }),
    )
    .use(
      options.rendering?.codeHighlighting === false
        ? []
        : (await import('./highlight.js')).highlightPlugin,
    )
    .use(
      options.rendering?.diagramPreview === false || !diagramsAvailable()
        ? []
        : mermaidPreview(runtime.diagrams, (error) => runtime.report(error), {
            initial: options.rendering?.diagramDisplay ?? 'both',
            menu: options.rendering?.diagramMenu !== false,
            root,
            visibleRect: runtime.visibleRect,
            copyText: runtime.copy,
            copyImage: runtime.copyImage,
          }),
    )
    .use(selectionPlugin(drawn))
    .use(drawn ? drawnCaretPlugin : [])
    .use($prose(() => search()))
    .use(runtime.plugins.policy)
    .use(
      options.wikiLinks
        ? wikiLinkView(options.wikiLinks, {
            capture: () => runtime.capture(),
            active: () => runtime.active(),
            editable: () => runtime.editable(),
            labels: { ...defaultLabels, ...options.labels },
            error: (error) => runtime.report(error),
          })
        : [],
    )
    .use(
      options.images || options.files
        ? imageView(
            options.images,
            {
              capture: () => runtime.capture(),
              active: () => runtime.active(),
              labels: { ...defaultLabels, ...options.labels },
              error: (error) => runtime.report(error),
            },
            options.files,
            runtime.canMutate,
          )
        : [],
    )
    .create()
    .then((editor) => {
      markdownInputRules(editor.ctx)
      return editor
    })
}

type RuleHandler = Exclude<ConstructorParameters<typeof InputRule>[1], string>

function markdownInputRules(ctx: Ctx): void {
  for (const rule of ctx.get(inputRulesCtx)) {
    if (formatNeutralRules.has(rule)) continue
    const held = rule as InputRule & { handler: RuleHandler }
    const handler = held.handler
    held.handler = (state, match, start, end, text) => {
      if (!formatInput(ctx).markdownInput()) return null
      const tr = handler(state, match, start, end, text)
      // Around nothing but comments and spaces, or backticks around no text, delimiters would go and format nothing.
      return tr && match[0].includes('\ufffc') && !formatsContent(tr, end)
        ? null
        : tr
    }
  }
}

// A mark rule deletes the opening delimiter last, so what it formats runs from there to where the caret was.
function formatsContent(tr: Transaction, caret: number): boolean {
  const opening = tr.steps.filter((step) => step instanceof ReplaceStep).at(-1)!
  const code = tr.steps.some(
    (step) => step instanceof AddMarkStep && step.mark.type.spec.code,
  )
  return tr.doc
    .slice(opening.from, tr.mapping.map(caret))
    .content.content.some((node) =>
      node.isText ? /\S/.test(node.text!) : !code && !isComment(node),
    )
}

const richTextGuard = $prose(
  (ctx) =>
    new Plugin({
      key: new PluginKey('inkkitRichTextGuard'),
      filterTransaction(tr, state) {
        const rich = formatInput(ctx).richText()
        return !rich || rich.allows(tr, state)
      },
      appendTransaction(transactions, oldState, newState) {
        const rich = formatInput(ctx).richText()
        if (!rich || !transactions.some((tr) => tr.docChanged)) return null
        const start = oldState.doc.content.findDiffStart(newState.doc.content)
        if (start == null) return null
        const end = oldState.doc.content.findDiffEnd(newState.doc.content)!.b
        const ranges = rich.linkedUnderlines(
          newState.doc,
          start,
          Math.max(start, end),
        )
        if (!ranges.length) return null
        const tr = newState.tr
        for (const { from, to } of ranges)
          tr.removeMark(from, to, newState.schema.marks.underline!)
        if (newState.storedMarks) tr.setStoredMarks(newState.storedMarks)
        return tr
      },
    }),
)

export function createDocumentState(ctx: Ctx, doc: ProseNode): EditorState {
  return EditorState.create(
    ctx.get(editorStateOptionsCtx)({
      schema: ctx.get(schemaCtx),
      doc,
      plugins: ctx.get(prosePluginsCtx),
    }),
  )
}

export function initialDocumentSelection(state: EditorState): Transaction {
  const end = terminalSelection(state.doc)
  return setSearchState(
    state.tr.setSelection(end),
    new SearchQuery({ search: '' }),
  )
}

export function applyDisplay(view: EditorView, display: DisplayState): void {
  const tr = view.state.tr.setMeta('addToHistory', false)
  setHeadingFolding(tr, display.foldHeadings)
  setLineNumbers(tr, display.codeLineNumbers)
  setFrontMatterDisplay(tr, display.frontMatter)
  view.dispatch(tr)
}
