import { isPortableImageMIME } from './portable-image'
import { literalTextNodes } from './literal-text'
import type { RichTextBehaviour } from './formats/types'
import { htmlBreakAt } from './hard-break'
import { replacementMarks } from './text-input'
import { editorViewCtx, parserCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import {
  DOMParser as ProseParser,
  DOMSerializer,
  Fragment,
  Slice,
  type Node as ProseNode,
  type ResolvedPos,
  type Schema,
} from '@milkdown/kit/prose/model'
import {
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction,
} from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import { pasteSpreadsheet } from './spreadsheet'
import { clipboardContent } from './clipboard'
import { editorLabels, fillLabel } from './labels'
import { semanticSignature } from './preserve-shape'
import { importableSlice, topLevel } from './html-import'
import { importedLinksMeta } from './link-form'
import {
  blockDropRange,
  caretAfter,
  caretAfterInsertion,
  calloutFolds,
} from './drop-placement'
import { isImage } from './image-blocks'
import { hiddenCommentExit } from './hidden-comments'
import {
  collapseClipboardWhitespace,
  isRewrittenElement,
  displaysNone,
  isRichElement,
  normalizeClipboardHTML,
} from './paste-html'
import {
  avoidReferenceCollisions,
  markdownFromHTML,
} from './reference-clipboard'
import { normaliseLabel } from './references'
import {
  commentProvenance,
  isComment,
  literalCommentSpans,
  replaceMark,
} from './comments'
import { showsWikiTarget } from './linked-syntax'
import { showsFenceInfo } from './code-fences'
import { coded } from './errors'
import { insideText, withFinalBreaks } from './paste-final-break'
import { distinctImages } from './image-identity'
import { omittedFiles, omittedImages } from './omitted-files'
import type { OmittedFiles } from './editor-host-input'
import {
  InkKitError,
  type ClipboardInput,
  type CapturedImage,
  type DocumentContext,
  type ImageAdapter,
} from './types'

/** A paste the controller runs. `plainText` inserts the text literally, as a paste into code or
 *  the source editor does; hosts reach that through `pasteAsPlainText`, not through this field. */
export interface PasteInput extends ClipboardInput {
  plainText?: boolean
}
export const pasteInputKey = new PluginKey<PasteInput>('inkkit-paste-input')
interface PasteControllerOptions {
  restoreCopy?: (input: PasteInput) => PasteInput
  ctx: () => Ctx
  context: () => DocumentContext
  adapter?: ImageAdapter
  hostTakesImageDrops?: boolean
  onError?: (error: unknown) => void
  onOmitted?: (omitted: OmittedFiles[]) => void
  commit?: <T>(apply: () => T) => T
  onPendingChanged?: () => void
  editable?: () => boolean
  literalText?: () => boolean
  plainText?: () => boolean
  pastePlainText?: (text: string) => void
  richText?: () => RichTextBehaviour | undefined
  linkSchemes?: ReadonlySet<string>
}
interface Anchor {
  from: number
  to: number
}
interface ImportOperation extends Anchor {
  controller: AbortController
}
interface MappedAnchor extends Anchor {
  operation: Anchor
}

export class PasteController {
  private active?: ImportOperation
  private readonly key = new PluginKey<MappedAnchor | null>('inkkitPaste')
  private dead = false
  private claimed = false
  private input?: PasteInput
  get pending(): boolean {
    return this.active != null
  }
  readonly plugin
  constructor(private readonly options: PasteControllerOptions) {
    this.plugin = $prose(
      () =>
        new Plugin<MappedAnchor | null>({
          key: this.key,
          state: {
            init: () => null,
            apply: (transaction, previous) => {
              if (!this.active) return null
              const anchor =
                previous?.operation === this.active ? previous : this.active
              return {
                operation: this.active,
                from: transaction.mapping.map(anchor.from, 1),
                to: transaction.mapping.map(
                  anchor.to,
                  anchor.from === anchor.to ? 1 : -1,
                ),
              }
            },
          },
          props: {
            handleDOMEvents: {
              paste: (view, event) => {
                // ProseMirror skips handlePaste while composing, except on Android, so the browser would insert the clipboard unchecked (prosemirror-view 1.42.9).
                if (view.composing && view.editable && !androidKeyboard()) {
                  event.preventDefault()
                  options.onError?.(
                    new InkKitError(
                      'composition',
                      'Finish composing text before pasting.',
                    ),
                  )
                  return true
                }
                // ProseMirror parses the clipboard before asking handlePaste, and this controller then imports it again itself.
                this.claimed = claimsPaste(view, event) !== false
                queueMicrotask(() => {
                  this.claimed = false
                })
                return false
              },
              // A drop of HTML from outside the editor imports as a paste of whole blocks. ProseMirror keeps moves within the editor and drops of plain text.
              drop: (view, event) => {
                const data = event.dataTransfer
                if (
                  !this.options.adapter &&
                  !this.options.hostTakesImageDrops &&
                  !data?.getData('text/html') &&
                  view.editable &&
                  !view.dragging &&
                  imageFiles(data?.files ?? []).length
                ) {
                  event.preventDefault()
                  options.onError?.(imagesRefused())
                  return true
                }
                if (
                  !data?.getData('text/html') ||
                  !view.editable ||
                  view.dragging
                ) {
                  if (data?.files.length && view.editable && !view.dragging) {
                    // Files without HTML are never imported here; ProseMirror inserts any dropped text during this event.
                    const omitted = omittedFiles(
                      data.files,
                      this.options.hostTakesImageDrops
                        ? undefined
                        : 'drop-without-html',
                    )
                    queueMicrotask(() => this.reportOmitted(omitted))
                  }
                  return false
                }
                event.preventDefault()
                const target = blockDropRange(
                  view,
                  event.clientX,
                  event.clientY,
                )
                view.focus()
                const omitted = omittedFiles(data.files)
                void this.run(
                  {
                    text: data.getData('text/plain'),
                    html: data.getData('text/html'),
                    plainText: this.options.literalText?.() ?? false,
                  },
                  imageFiles(data.files),
                  target,
                )
                  .then(() => this.reportOmitted(omitted))
                  .catch((error) => options.onError?.(error))
                return true
              },
            },
            transformPasted: (slice, view, plain) =>
              this.claimed || plain || view.dragging
                ? slice
                : importableSlice(this.options.ctx(), slice),
            handlePaste: (view, event) => {
              this.claimed = false
              const clipboard = event.clipboardData
              if (
                clipboard &&
                view.editable &&
                this.options.plainText?.() &&
                this.options.pastePlainText
              ) {
                const plain = clipboard.getData('text/plain')
                // Without plain text only images are left; HTML and Markdown stay unread.
                const images = plain ? [] : imageFiles(clipboard.files)
                const omitted = omittedFiles(
                  clipboard.files,
                  plain ? 'plain-text-preference' : undefined,
                )
                try {
                  if (plain) {
                    this.options.pastePlainText(plain)
                    this.reportOmitted(omitted)
                  } else if (images.length)
                    void this.run({ text: '' }, images)
                      .then(() => this.reportOmitted(omitted))
                      .catch((error) => options.onError?.(error))
                  else this.reportOmitted(omitted)
                } catch (error) {
                  options.onError?.(error)
                }
                return true
              }
              // RTF imports every paste itself, so nothing it cannot hold arrives unconverted.
              if (
                this.options.richText?.() &&
                event.clipboardData &&
                view.editable
              ) {
                const data = event.clipboardData
                const omitted = omittedFiles(data.files, 'rich-text')
                void this.run({
                  text: data.getData('text/plain'),
                  html: data.getData('text/html') || undefined,
                })
                  .then(() => this.reportOmitted(omitted))
                  .catch((error) => options.onError?.(error))
                return true
              }
              const claim = claimsPaste(view, event)
              if (claim === false) {
                if (view.state.selection.$from.parent.type.spec.code) {
                  const omitted = omittedFiles(
                    clipboard?.files ?? [],
                    'code-block',
                  )
                  // ProseMirror inserts the text during this event.
                  queueMicrotask(() => this.reportOmitted(omitted))
                }
                return false
              }
              const data = event.clipboardData!
              const text = data.getData('text/plain')
              const html = data.getData('text/html')
              if (claim === 'plain') {
                void this.paste({ text, plainText: true }).catch((error) =>
                  options.onError?.(error),
                )
                return true
              }
              const files = imageFiles(data.files)
              const omitted = omittedFiles(data.files)
              void this.run(
                {
                  text,
                  html,
                  plainText: this.options.literalText?.() ?? false,
                },
                files,
              )
                .then(() => this.reportOmitted(omitted))
                .catch((error) => options.onError?.(error))
              return true
            },
          },
        }),
    )
  }
  reportOmitted(omitted: OmittedFiles[]): void {
    if (
      omitted.length &&
      !this.dead &&
      this.options.editable?.() !== false &&
      this.options.ctx().get(editorViewCtx).editable
    )
      this.options.onOmitted?.(omitted)
  }
  async paste(input: PasteInput): Promise<void> {
    const view = this.options.ctx().get(editorViewCtx)
    const reason = this.options.richText?.()
      ? 'rich-text'
      : view.state.selection.$from.parent.type.spec.code
        ? 'code-block'
        : undefined
    await this.run(input)
    this.reportOmitted(omittedImages(input.images, reason))
  }
  private anchor(operation: Anchor): Anchor {
    const mapped = this.key.getState(
      this.options.ctx().get(editorViewCtx).state,
    )
    return mapped?.operation === operation ? mapped : operation
  }
  cancelPending(): void {
    const operation = this.active
    if (!operation) return
    this.active = undefined
    operation.controller.abort()
    this.options.onPendingChanged?.()
  }
  destroy(): void {
    this.dead = true
    this.cancelPending()
  }
  private assertContext(context: DocumentContext, operation: Anchor): void {
    if (this.dead)
      throw new InkKitError('destroyed', 'The editor was destroyed.')
    const current = this.options.context()
    if (
      this.active !== operation ||
      current.documentId !== context.documentId ||
      current.generation !== context.generation
    )
      throw new InkKitError(
        'stale-document',
        'The document changed while images were importing.',
      )
  }
  private async importImage(
    image: CapturedImage,
    context: DocumentContext,
    operation: ImportOperation,
  ): Promise<{ reference: string }> {
    this.assertContext(context, operation)
    const signal = operation.controller.signal
    let abort!: () => void
    const cancelled = new Promise<never>((_, reject) => {
      abort = () =>
        reject(
          new InkKitError(
            this.dead ? 'destroyed' : 'stale-document',
            'The image import was cancelled.',
          ),
        )
      signal.addEventListener('abort', abort, { once: true })
    })
    try {
      return await Promise.race([
        new Promise<{ reference: string }>((resolve) => {
          resolve(
            this.options.adapter!.importImage(image, { ...context, signal }),
          )
        }),
        cancelled,
      ])
    } finally {
      signal.removeEventListener('abort', abort)
      this.assertContext(context, operation)
    }
  }
  private commit<T>(apply: () => T): T {
    return this.options.commit ? this.options.commit(apply) : apply()
  }
  private dispatch(view: EditorView, tr: Transaction): void {
    if (this.input) tr.setMeta(pasteInputKey, this.input)
    this.commit(() => view.dispatch(tr))
  }
  private insertBlocks(
    view: EditorView,
    slice: Slice,
    range: Anchor,
    fromHtml: boolean,
  ): void {
    const blocks = Fragment.fromArray(
      topLevel(view.state.schema, slice.content),
    )
    const tr = view.state.tr.replaceWith(range.from, range.to, blocks)
    const end = tr.mapping.map(range.to)
    this.dispatch(
      view,
      tr
        .setSelection(caretAfter(tr.doc, end, calloutFolds(view, tr)))
        .setMeta(importedLinksMeta, fromHtml)
        .scrollIntoView(),
    )
  }
  private run(
    input: PasteInput,
    files: File[] = [],
    target?: Anchor,
  ): Promise<void> {
    const previous = this.input
    this.input = input
    return this.import(input, files, target).finally(() => {
      if (this.input === input) this.input = previous
    })
  }
  private async import(
    input: PasteInput,
    files: File[],
    target: Anchor | undefined,
  ): Promise<void> {
    if (this.dead)
      throw new InkKitError('destroyed', 'The editor was destroyed.')
    if (this.pending)
      throw new InkKitError(
        'operation-pending',
        'An image paste is still pending.',
      )
    input = this.options.restoreCopy?.(input) ?? input
    const context = { ...this.options.context() }
    const ctx = this.options.ctx()
    const view = ctx.get(editorViewCtx)
    if (!view.editable || this.options.editable?.() === false) return
    if (view.composing)
      throw new InkKitError(
        'composition',
        'Finish composing text before pasting.',
      )
    // Nothing goes inside a hidden comment; it goes after the comment, as a drop would.
    const exit = target ? undefined : hiddenCommentExit(view.state)
    if (
      exit !== undefined &&
      !view.state.doc.resolve(exit).parent.inlineContent
    )
      target = { from: exit, to: exit }
    const operation: ImportOperation = {
      ...(target ?? {
        from: view.state.selection.from,
        to: view.state.selection.to,
      }),
      controller: new AbortController(),
    }
    const rich = this.options.richText?.()
    if (rich) {
      // RTF drops the images of pasted HTML and keeps the rest.
      if (!this.options.adapter && (files.length || input.images?.length))
        throw imagesRefused()
      // Images and files are not part of an RTF document, so nothing is imported or waited for.
      const anchor = operation
      const state = view.state
      const slice = input.plainText
        ? rich.paste(
            { text: input.text },
            state,
            this.options.linkSchemes ?? new Set(),
          )
        : rich.paste(input, state, this.options.linkSchemes ?? new Set())
      const tr = state.tr.replaceRange(anchor.from, anchor.to, slice)
      const end = tr.doc.resolve(tr.mapping.map(anchor.to, 1))
      this.dispatch(
        view,
        tr.setSelection(Selection.near(end, -1)).scrollIntoView(),
      )
      // A paste the document can't hold is refused by its guard; it never fails silently.
      if (slice.size && view.state.doc === state.doc)
        throw new InkKitError(
          'preservation',
          'The paste was not applied because the RTF document cannot hold it there',
        )
      return
    }
    const inCode = () =>
      view.state.doc.resolve(this.anchor(operation).from).parent.type.spec.code
    this.active = operation
    this.options.onPendingChanged?.()
    try {
      // One pasted picture can arrive in several representations, such as PNG and TIFF.
      // Only a file read waits, so a host call without files keeps its timing.
      const fromFiles = files.length
        ? distinctImages(
            await Promise.all(
              files.map(async (file): Promise<CapturedImage> => ({
                bytes: new Uint8Array(await file.arrayBuffer()),
                mimeType: file.type,
                filename: file.name,
              })),
            ),
          )
        : []
      const images = distinctImages([...(input.images ?? []), ...fromFiles])
      this.assertContext(context, operation)
      const schema = view.state.schema
      let slice: Slice
      const placeholders: string[] = []
      const { imageFallbackName } = editorLabels(ctx)
      const placeholder = (name: string): string => {
        const text = fillLabel(editorLabels(ctx).imageUnavailable, {
          alt: name,
        })
        placeholders.push(text)
        return text
      }
      // Markdown parsed into the slice, whose edge spaces the parser drops.
      let source: string | undefined
      let fromHtml = false
      const plainText =
        input.plainText || this.options.literalText?.() || inCode()
      if (
        !plainText &&
        input.markdown == null &&
        this.commit(() =>
          pasteSpreadsheet(
            ctx,
            { ...input, images },
            target && dropRange(view.state.doc, this.anchor(operation)),
            (tr) => tr.setMeta(pasteInputKey, input),
          ),
        )
      )
        return
      const markdown = plainText ? undefined : input.markdown
      if (plainText) {
        if (inCode()) {
          const anchor = this.anchor(operation)
          this.dispatch(
            view,
            caretAfterInsertion(
              view.state.tr.insertText(input.text, anchor.from, anchor.to),
            ).scrollIntoView(),
          )
          return
        }
        const anchor = this.anchor(operation)
        const start = view.state.doc.resolve(anchor.from)
        const marks = replacementMarks(view.state, anchor.from, anchor.to)
        const nodes = literalTextNodes(
          schema,
          input.text,
          marks,
          htmlBreakAt(start),
        )
        slice = new Slice(
          Fragment.from(schema.nodes.paragraph!.create(null, nodes)),
          1,
          1,
        )
      } else if (input.html) {
        const container = visibleContent(ctx, input.html)
        const imported = new Map<string, string>()
        const elements = [...container.querySelectorAll('img')]
        const uniqueSources = new Set(
          elements.map((element) => element.getAttribute('src') ?? ''),
        )
        // A host array associates unnamed bytes by unique preview order; a browser FileList has no such association.
        const positional = (
          fromFiles.length === 0 ||
          (fromFiles.length === 1 && uniqueSources.size === 1)
            ? images
            : (input.images ?? [])
        ).filter((image) => !image.source)
        let index = 0
        for (const element of elements) {
          const source = element.getAttribute('src') ?? ''
          const alt = element.getAttribute('alt') ?? imageFallbackName
          try {
            let reference = imported.get(source)
            if (!reference) {
              const matched = images.find(
                (image) =>
                  (image as CapturedImage & { source?: string }).source ===
                  source,
              )
              const captured =
                matched ?? dataImage(source) ?? positional[index++]
              if (!captured || !this.options.adapter)
                throw new Error('The pasted image is unavailable.')
              reference = (await this.importImage(captured, context, operation))
                .reference
              this.assertContext(context, operation)
              imported.set(source, reference)
            }
            element.setAttribute('src', reference)
            element.removeAttribute('srcset')
          } catch (error) {
            if (
              error instanceof InkKitError &&
              error.code !== 'image-unavailable'
            )
              throw error
            element.replaceWith(document.createTextNode(placeholder(alt)))
            // With no adapter the paste is refused instead, if the image would have shown.
            if (this.options.adapter)
              this.options.onError?.(
                coded(
                  error,
                  'image-unavailable',
                  error instanceof Error
                    ? error.message
                    : 'The pasted image is unavailable.',
                ),
              )
          }
        }
        let imageIndex = 0
        const hydrate = (node: ProseNode): ProseNode => {
          if (isImage(node)) {
            const slot = /^inkkit-clipboard-image:(\d+)$/.exec(
              String(node.attrs.src),
            )
            const position = slot ? Number(slot[1]) : imageIndex++
            const element = elements.some((element) =>
              element.hasAttribute('data-inkkit-image-slot'),
            )
              ? elements.find(
                  (element) =>
                    Number(
                      element.getAttribute('data-inkkit-authored-image-slot') ??
                        element.getAttribute('data-inkkit-image-slot'),
                    ) === position,
                )
              : elements[position]
            if (!element || !container.contains(element)) {
              const text = schema.text(
                placeholder(node.attrs.alt || imageFallbackName),
              )
              return node.isBlock
                ? schema.nodes.paragraph!.create(null, text)
                : text
            }
            return node.type.create(
              { ...node.attrs, src: element.getAttribute('src') },
              null,
              node.marks,
            )
          }
          if (node.isText) return node
          const children: ProseNode[] = []
          node.forEach((child) => children.push(hydrate(child)))
          return node.copy(Fragment.fromArray(children))
        }
        if (markdown != null) {
          slice = joinable(hydrate(ctx.get(parserCtx)(markdown)).content)
          source = markdown
        } else {
          const parsed = ProseParser.fromSchema(schema).parseSlice(container, {
            preserveWhitespace: true,
          })
          // Our own copies carry their Markdown, which keeps reference links, definitions and footnotes.
          const copied = markdownFromHTML(input.html)
          const described =
            copied == null
              ? undefined
              : copiedContent(ctx, hydrate(ctx.get(parserCtx)(copied)), parsed)
          if (described) {
            slice = joinable(described)
            source = copied
          } else {
            slice = importableSlice(ctx, parsed)
            fromHtml = true
            // HTML that shows nothing importable, such as a copied reference definition, pastes the text that came with it.
            if (!slice.content.size && input.text.trim()) {
              slice = plainSlice(schema, input.text)
              fromHtml = false
            } else if (!slice.content.size && /^[\r\n]+$/.test(input.text)) {
              source = input.text
              slice = joinable(ctx.get(parserCtx)(source).content)
              fromHtml = false
            }
          }
        }
      } else if (images.length) {
        if (!this.options.adapter) throw imagesRefused()
        const nodes = []
        if (input.text)
          nodes.push(
            schema.nodes.paragraph!.create(null, schema.text(input.text)),
          )
        for (const image of images) {
          try {
            if (!this.options.adapter)
              throw new InkKitError(
                'image-unavailable',
                'No image adapter is configured.',
              )
            const imported = await this.importImage(image, context, operation)
            this.assertContext(context, operation)
            const imageNode = schema.nodes.image?.create({
              src: imported.reference,
              alt: image.filename ?? imageFallbackName,
            })
            if (!imageNode)
              throw new InkKitError(
                'image-unavailable',
                'Images are disabled for this document.',
              )
            nodes.push(schema.nodes.paragraph!.create(null, imageNode))
          } catch (error) {
            if (
              error instanceof InkKitError &&
              error.code !== 'image-unavailable'
            )
              throw error
            nodes.push(
              schema.nodes.paragraph!.create(
                null,
                schema.text(placeholder(image.filename ?? imageFallbackName)),
              ),
            )
            this.options.onError?.(
              coded(
                error,
                'image-unavailable',
                error instanceof Error
                  ? error.message
                  : 'The pasted image is unavailable.',
              ),
            )
          }
        }
        slice = new Slice(Fragment.fromArray(nodes), 1, 1)
      } else {
        const selection = view.state.selection
        const text = input.text.trim()
        if (
          markdown == null &&
          !selection.empty &&
          /^https?:\/\/\S+$/.test(text) &&
          schema.marks.link
        ) {
          const anchor = this.anchor(operation)
          const mark = schema.marks.link.create({ href: text })
          // The caret goes after the link, so typing never replaces it.
          const tr = replaceMark(view.state.tr, anchor.from, anchor.to, mark)
          this.dispatch(
            view,
            tr
              .setSelection(TextSelection.create(tr.doc, anchor.to))
              .removeStoredMark(mark)
              .scrollIntoView(),
          )
          return
        }
        source = markdown ?? input.text
        slice = joinable(ctx.get(parserCtx)(source).content)
      }
      // A placeholder in the document means an image was pasted where none can be stored; content that merely carries an image, such as a table kept as source, is unaffected.
      if (!this.options.adapter && placeholders.length) {
        const shown = slice.content.textBetween(
          0,
          slice.content.size,
          '\n',
          '\n',
        )
        if (placeholders.some((text) => shown.includes(text)))
          throw imagesRefused()
      }
      this.assertContext(context, operation)
      if (!view.editable || this.options.editable?.() === false) return
      const anchor = this.anchor(operation)
      if (!plainText) {
        const valid = slice.content.firstChild?.isInline
          ? Fragment.from(schema.nodes.paragraph!.create(null, slice.content))
          : slice.content
        const remapped = avoidReferenceCollisions(
          schema.topNodeType.create(null, valid),
          view.state.doc,
        )
        slice = new Slice(
          slice.content.firstChild?.isInline
            ? remapped.firstChild!.content
            : remapped.content,
          slice.openStart,
          slice.openEnd,
        )
      }
      const insertion = view.state.doc.resolve(anchor.from)
      // Joining the first block into an empty paragraph could lose a wrapper whose only content was empty, and an isolated block such as a table cannot fit inside one, so the paragraph is replaced.
      const replacesParagraph =
        !target &&
        anchor.from === anchor.to &&
        insertion.parent.type.name === 'paragraph' &&
        insertion.parent.content.size === 0 &&
        slice.content.firstChild?.isBlock === true &&
        (insertion.depth === 1 ||
          slice.content.firstChild.type.spec.isolating === true)
      const range = target
        ? dropRange(view.state.doc, anchor)
        : replacesParagraph
          ? { from: insertion.before(), to: insertion.after() }
          : anchor
      const $to = view.state.doc.resolve(range.to)
      if (source != null && insideText($to))
        slice = withInnerBreaks(slice, source, schema, markdown == null)
      slice = withFinalBreaks(
        slice,
        $to,
        source != null && !insideText($to)
          ? sourceBreaks(slice, source, markdown == null)
          : 0,
      )
      if (target || (replacesParagraph && insertion.depth === 1))
        this.insertBlocks(view, slice, range, fromHtml)
      else
        this.dispatch(
          view,
          caretAfterInsertion(
            view.state.tr.replaceRange(
              range.from,
              range.to,
              replacesParagraph
                ? new Slice(slice.content, 0, 0)
                : source == null
                  ? slice
                  : withEdgeSpaces(
                      slice,
                      source,
                      view.state.doc.resolve(anchor.from),
                      $to,
                    ),
            ),
            view,
          )
            .setMeta(importedLinksMeta, fromHtml)
            .scrollIntoView(),
        )
    } finally {
      if (this.active === operation) {
        this.active = undefined
        this.options.onPendingChanged?.()
      }
    }
  }
}
/** Refused where the HTML cannot show a comment, label, definition or wiki-link target. */
function copiedContent(
  ctx: Ctx,
  copied: ProseNode,
  visible: Slice,
): Fragment | undefined {
  const schema = copied.type.schema
  const imported = importableSlice(
    ctx,
    new Slice(withShownLinks(copied).content, 0, 0),
  ).content
  if (holdsHidden(imported)) return undefined
  const accepted = withShownDefinitions(imported)
  if (!accepted.childCount) return undefined
  const shown = visibleContent(ctx, clipboardContent(accepted, schema).html)
  // Copied HTML holds images without their sources, in document order.
  const sources: string[] = []
  accepted.descendants((node) => {
    if (isImage(node)) sources.push(String(node.attrs.src))
  })
  for (const [index, image] of shown.querySelectorAll('img').entries())
    image.setAttribute('src', sources[index] ?? '')
  const reread = ProseParser.fromSchema(schema).parseSlice(shown, {
    preserveWhitespace: true,
  })
  return shownAs(schema, reread.content) === shownAs(schema, visible.content)
    ? accepted
    : undefined
}
function withShownLinks(node: ProseNode): ProseNode {
  if (node.type.name === 'inkkit_wiki_link')
    return showsWikiTarget(node.attrs)
      ? node
      : node.type.schema.text(String(node.attrs.label || 'Link'))
  if (isImage(node))
    return node.attrs.inkkitFileRaw == null
      ? node
      : node.type.create(
          {
            ...node.attrs,
            inkkitFileRaw: null,
            inkkitFileTarget: null,
            inkkitFileFragment: null,
            inkkitFileWidth: null,
            inkkitFileInTable: false,
          },
          null,
          node.marks,
        )
  if (node.isText || node.isLeaf) return node
  const children: ProseNode[] = []
  node.forEach((child) => children.push(withShownLinks(child)))
  const content = Fragment.fromArray(children)
  return node.type.name === 'inkkit_callout' && node.attrs.fold === '-'
    ? node.type.create({ ...node.attrs, fold: '+' }, content, node.marks)
    : node.copy(content)
}
function holdsHidden(content: Fragment): boolean {
  let found = false
  const labelled = (label: unknown) =>
    typeof label === 'string' && literalCommentSpans(label).length > 0
  content.descendants((node) => {
    if (
      isComment(node) ||
      (node.type.name === 'code_block' &&
        !showsFenceInfo(node.attrs.authoredFence, node.attrs.language)) ||
      (/^(?:reference|footnote)_/.test(node.type.name) &&
        labelled(node.attrs.label)) ||
      node.marks.some(
        (mark) =>
          mark.type.name === 'link' &&
          (labelled(mark.attrs.label) ||
            commentProvenance(mark.attrs.referenceContent)),
      )
    )
      found = true
    return !found
  })
  return found
}
function withShownDefinitions(content: Fragment): Fragment {
  const shown = new Set<string>()
  const key = (identifier: unknown, url: unknown, title: unknown) =>
    JSON.stringify([
      normaliseLabel(String(identifier)),
      String(url),
      title || null,
    ])
  content.descendants((node) => {
    for (const mark of node.marks)
      if (mark.type.name === 'link' && mark.attrs.identifier)
        shown.add(key(mark.attrs.identifier, mark.attrs.href, mark.attrs.title))
  })
  const kept = new Set<string>()
  const filter = (fragment: Fragment): Fragment => {
    const children: ProseNode[] = []
    fragment.forEach((child) => {
      if (child.type.name === 'reference_definition') {
        const identifier = normaliseLabel(String(child.attrs.identifier))
        if (
          kept.has(identifier) ||
          !shown.has(key(identifier, child.attrs.url, child.attrs.title))
        )
          return
        kept.add(identifier)
        children.push(child)
      } else
        children.push(
          child.isText || child.isLeaf
            ? child
            : child.copy(filter(child.content)),
        )
    })
    return Fragment.fromArray(children)
  }
  return filter(content)
}
function shownAs(schema: Schema, content: Fragment): string {
  return semanticSignature(
    schema.topNodeType.create(null, topLevel(schema, content)),
  )
}
function visibleContent(ctx: Ctx, html: string): DocumentFragment {
  const schema = ctx.get(editorViewCtx).state.schema
  // Template contents remain inert while unsupported source is replaced.
  const template = document.createElement('template')
  template.innerHTML = html
  const container = template.content
  // A page shows none of these, so none may reach the note, even inside literal source.
  for (const hidden of container.querySelectorAll(
    'template,noscript,noembed,[hidden],[style]',
  ))
    if (
      hidden.matches('template,noscript,noembed,[hidden]') ||
      displaysNone(hidden)
    )
      hidden.remove()
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_COMMENT)
  const comments: Node[] = []
  while (walker.nextNode()) comments.push(walker.currentNode)
  for (const comment of comments) comment.parentNode?.removeChild(comment)
  for (const table of [...container.querySelectorAll('table')]) {
    if (table.parentElement?.closest('table')) continue
    // Inside an element that stays literal source, the whole element is kept as written, so its tables are not judged here.
    if (!insideRewrittenContent(table)) continue
    if (schema.nodes.table) {
      // Judged as it will import, so wrappers such as `u` in a cell do not make the table literal.
      const trial = table.cloneNode(true) as HTMLTableElement
      const holder = table.ownerDocument.createDocumentFragment()
      holder.append(trial)
      normalizeClipboardHTML(holder)
      if (
        !table.querySelector('td input,th input') &&
        !unsupportedClipboardTable(trial)
      ) {
        table.replaceWith(trial)
        continue
      }
    }
    const preserved = ctx.get(parserCtx)(table.outerHTML)
    table.replaceWith(
      DOMSerializer.fromSchema(schema).serializeFragment(preserved.content),
    )
  }
  for (const warning of container.querySelectorAll(
    '[data-inkkit-diagram-error]',
  ))
    warning.remove()
  for (const diagram of container.querySelectorAll(
    'figure[data-inkkit-mermaid]',
  )) {
    const source = diagram.getAttribute('data-inkkit-mermaid') ?? ''
    // The source is taken only from a figure holding just the diagram image, marked as InkKit's or showing the source as its text alternative; otherwise the figure imports as what it shows.
    const image = diagram.querySelector(':scope > img')
    if (
      source.length > 30000 ||
      diagram.childElementCount !== 1 ||
      diagram.textContent?.trim() ||
      !(
        image?.hasAttribute('data-inkkit-mermaid-image') ||
        image?.getAttribute('alt') === `Mermaid diagram: ${source}`
      )
    )
      continue
    const pre = document.createElement('pre')
    pre.dataset.language = 'mermaid'
    const fence = diagram.getAttribute('data-inkkit-fence')
    if (fence) pre.setAttribute('data-inkkit-fence', fence)
    const code = document.createElement('code')
    code.className = 'language-mermaid'
    code.textContent = source
    pre.append(code)
    diagram.replaceWith(pre)
  }
  // Reference and footnote metadata needs definitions that HTML does not carry.
  for (const element of container.querySelectorAll(
    '[data-inkkit-reference],[data-inkkit-footnote-reference],[data-inkkit-footnote-definition]',
  )) {
    for (const name of [
      'data-inkkit-reference',
      'data-inkkit-footnote-reference',
      'data-inkkit-footnote-definition',
      'data-inkkit-label',
      'data-inkkit-reference-type',
      'data-inkkit-reference-content',
    ])
      element.removeAttribute(name)
  }
  // Native HTML clipboards add encoding metadata and fragment markers.
  normalizeClipboardHTML(container)
  // Obsidian's reading view also copies its title and collapse controls with document HTML.
  for (const control of container.querySelectorAll(
    'div.mod-header.mod-ui,div.mod-footer.mod-ui',
  )) {
    if (
      control.querySelector(
        '.inline-title[contenteditable],.embedded-backlinks',
      )
    )
      control.remove()
  }
  for (const heading of container.querySelectorAll(
    'h1[data-heading],h2[data-heading],h3[data-heading],h4[data-heading],h5[data-heading],h6[data-heading]',
  )) {
    for (const control of heading.querySelectorAll(
      ':scope > span.heading-collapse-indicator.collapse-indicator.collapse-icon',
    )) {
      if (
        control.querySelector(':scope > svg.svg-icon.right-triangle') &&
        !control.textContent?.trim()
      )
        control.remove()
    }
  }
  for (const control of container.querySelectorAll(
    'pre > button.copy-code-button',
  )) {
    if (control.querySelector('svg.svg-icon')) control.remove()
  }
  for (const element of [...container.querySelectorAll('*')]) {
    if (!container.contains(element) || isRichElement(element)) continue
    const literal = document.createElement('pre')
    literal.className = 'inkkit-literal-markdown'
    literal.textContent = element.outerHTML
    element.replaceWith(literal)
  }
  for (const table of [...container.querySelectorAll('table')]) {
    if (table.parentElement?.closest('table')) continue
    const rows = [...table.querySelectorAll('tr')]
    const unsupported = !schema.nodes.table || unsupportedClipboardTable(table)
    if (!unsupported && !table.querySelector('th')) {
      for (const cell of rows[0]?.querySelectorAll(':scope > td') ?? []) {
        const heading = document.createElement('th')
        for (const attribute of [...cell.attributes])
          heading.setAttribute(attribute.name, attribute.value)
        heading.append(...cell.childNodes)
        cell.replaceWith(heading)
      }
    }
    if (unsupported) {
      const literal = document.createElement('pre')
      literal.className = 'inkkit-literal-markdown'
      literal.textContent = table.outerHTML
      table.replaceWith(literal)
    }
  }
  collapseClipboardWhitespace(container)
  return container
}
function plainSlice(schema: Schema, text: string): Slice {
  const paragraphs = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) =>
      schema.nodes.paragraph!.create(
        null,
        line ? schema.text(line) : undefined,
      ),
    )
  return new Slice(Fragment.fromArray(paragraphs), 1, 1)
}
function joinable(content: Fragment): Slice {
  const open = (node: ProseNode | null) =>
    node?.type.name === 'paragraph' ? 1 : 0
  return new Slice(content, open(content.firstChild), open(content.lastChild))
}
function trailingNewlines(source: string): number {
  const normalized = source.replace(/\r\n?/g, '\n')
  let count = 0
  for (
    let index = normalized.length - 1;
    index >= 0 && normalized[index] === '\n';
    index--
  )
    count++
  return count
}

// Copied Markdown ends with the paragraph's own newline, which is not an extra break.
function sourceBreaks(slice: Slice, source: string, plain: boolean): number {
  const last = slice.content.lastChild
  if (last && last.type.name !== 'paragraph') return 0
  const count = trailingNewlines(source)
  return !plain && count > 0 ? count - 1 : count
}

// A trailing newline is not a block, so the parser drops it. One newline inside a paragraph is a soft break. A further newline, or a newline at the end of the paragraph, closes the paragraph so the saved text can reopen.
function withInnerBreaks(
  slice: Slice,
  source: string,
  schema: Schema,
  plain: boolean,
): Slice {
  const count = sourceBreaks(slice, source, plain)
  if (!count) return slice
  const last = slice.content.lastChild
  if (last && count === 1) {
    const br = schema.nodes.hardbreak!.create({ isInline: true })
    return new Slice(
      slice.content.replaceChild(
        slice.content.childCount - 1,
        last.copy(last.content.append(Fragment.from(br))),
      ),
      slice.openStart,
      slice.openEnd,
    )
  }
  const extras = Array.from({ length: Math.max(0, count - 2) }, () =>
    schema.nodes.paragraph!.create(),
  )
  const content = last
    ? slice.content.append(Fragment.fromArray(extras))
    : Fragment.fromArray(
        extras.length ? extras : [schema.nodes.paragraph!.create()],
      )
  return new Slice(content, last ? slice.openStart : 1, 0)
}

/** Markdown drops edge spaces of a paragraph; keep those beside the caret, drop those beside a line break or on an empty line. */
function withEdgeSpaces(
  slice: Slice,
  source: string,
  $from: ResolvedPos,
  $to: ResolvedPos,
): Slice {
  const beside = (node: ProseNode | null | undefined) =>
    node != null && node.type.name !== 'hardbreak'
  const lead =
    slice.openStart && $from.parent.isTextblock && beside($from.nodeBefore)
      ? (/^[ \t]+(?=\S)/.exec(source)?.[0] ?? '')
      : ''
  const trail =
    slice.openEnd && $to.parent.isTextblock && beside($to.nodeAfter)
      ? (/(?<=\S)[ \t]+$/.exec(source.slice(lead.length))?.[0] ?? '')
      : ''
  if (!lead && !trail) return slice
  const schema = $from.doc.type.schema
  let content = slice.content
  if (lead) {
    const first = content.firstChild!
    content = content.replaceChild(
      0,
      first.copy(Fragment.from(schema.text(lead)).append(first.content)),
    )
  }
  if (trail) {
    const last = content.lastChild!
    content = content.replaceChild(
      content.childCount - 1,
      last.copy(last.content.append(Fragment.from(schema.text(trail)))),
    )
  }
  return new Slice(content, slice.openStart, slice.openEnd)
}
function dropRange(doc: ProseNode, range: Anchor): Anchor {
  const node = doc.nodeAt(range.from)
  return range.from < range.to &&
    node?.type.name === 'paragraph' &&
    node.content.size === 0 &&
    range.from + node.nodeSize === range.to
    ? range
    : { from: range.to, to: range.to }
}
function imageFiles(files: Iterable<File>): File[] {
  return [...files].filter((file) => file.type.startsWith('image/'))
}
export function imagesRefused(): InkKitError {
  return new InkKitError(
    'image-unsupported',
    'The images were not inserted because no image adapter is configured.',
  )
}
const androidKeyboard = () => /Android \d/.test(navigator.userAgent)

function claimsPaste(
  view: EditorView,
  event: ClipboardEvent,
): false | 'plain' | 'import' {
  const data = event.clipboardData
  if (!data || !view.editable) return false
  if (hiddenCommentExit(view.state) !== undefined) return 'import'
  if (view.state.selection.$from.parent.type.spec.code) return false
  const metadata = data.getData('vscode-editor-data')
  if (!metadata) return 'import'
  try {
    const value: unknown = JSON.parse(metadata)
    return value &&
      typeof value === 'object' &&
      'mode' in value &&
      typeof value.mode === 'string'
      ? false
      : 'plain'
  } catch {
    return 'plain'
  }
}
function insideRewrittenContent(element: Element): boolean {
  for (
    let parent = element.parentElement;
    parent;
    parent = parent.parentElement
  )
    if (!isRewrittenElement(parent)) return false
  return true
}
function unsupportedClipboardTable(table: HTMLTableElement): boolean {
  const rows = [...table.querySelectorAll('tr')]
  const widths = rows.map(
    (row) => row.querySelectorAll(':scope > th,:scope > td').length,
  )
  const supported = new Set([
    'THEAD',
    'TBODY',
    'TFOOT',
    'TR',
    'TH',
    'TD',
    'P',
    'STRONG',
    'B',
    'EM',
    'I',
    'S',
    'DEL',
    'STRIKE',
    'CODE',
    'A',
    'MARK',
    'SPAN',
    'FONT',
    'IMG',
  ])
  return (
    widths.length === 0 ||
    widths.some((width) => !width || width !== widths[0]) ||
    !!document.createTreeWalker(table, NodeFilter.SHOW_COMMENT).nextNode() ||
    [...table.querySelectorAll('*')].some(
      (element) => !supported.has(element.tagName),
    ) ||
    [...table.querySelectorAll('p')].some((paragraph) => {
      const cell = paragraph.parentElement
      return (
        !cell ||
        !['TH', 'TD'].includes(cell.tagName) ||
        cell.children.length !== 1 ||
        [...cell.childNodes].some(
          (node) => node !== paragraph && !!node.textContent?.trim(),
        )
      )
    }) ||
    !!table.querySelector(
      '[rowspan]:not([rowspan="1"]),[colspan]:not([colspan="1"])',
    )
  )
}
function dataImage(source: string): CapturedImage | undefined {
  const match = /^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(source)
  if (!match || !isPortableImageMIME(match[1]!)) return undefined
  const binary = atob(match[2]!)
  return {
    mimeType: match[1]!,
    bytes: Uint8Array.from(binary, (character) => character.charCodeAt(0)),
  }
}
