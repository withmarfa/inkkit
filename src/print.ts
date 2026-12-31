import { bytesToDataURL, isPortableImageMIME } from './portable-image'
import { withoutLeadingBOM } from './bom'
import type { Fragment, Node, Schema } from '@milkdown/kit/prose/model'
import { clipboardContent } from './clipboard'
import { shareableFragment } from './comments'
import { isSafeLinkTarget } from './link-safety'
import { splitAlt } from './images'
import { fileReference } from './linked-syntax'
import { sourceFrontmatter } from './literals'
import { diagramImage, renderDiagram, type DiagramStore } from './mermaid'
import { captureDiagramTheme } from './diagram-theme'
import { defaultLabels, fillLabel, type ResolvedLabels } from './labels'
import { portableFile, portableFileImage } from './portable-files'
import { withFileSignal } from './files'
import {
  InkKitError,
  type DocumentContext,
  type ImageAdapter,
  type FileAdapter,
  type PortableImage,
  type PrintableDocument,
  type PrintableOptions,
  type PrintableWarning,
} from './types'

type PrintableContent = Pick<
  PrintableDocument,
  'html' | 'styles' | 'assets' | 'warnings'
>

// Without the 2px at the sides in print, WebKit's page cuts the right border off a table or a code block.
const styles = `
:root { color-scheme: light; font: 11pt/1.5 -apple-system, BlinkMacSystemFont, system-ui, Arial, sans-serif; }
html, body { margin: 0; padding: 0; height: auto; overflow: visible; background: white; color: #222; }
.inkkit-print-document { padding: 1rem; overflow-wrap: anywhere; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; break-after: avoid; }
p, ul, ol, blockquote, pre, table, figure { margin-block: 0 1em; }
li > p { margin-bottom: .35em; }
li > ul, li > ol { margin-bottom: .35em; }
a { color: inherit; text-decoration: underline; }
mark { color: inherit; background: #fff0a8; print-color-adjust: exact; }
code, pre { font-family: ui-monospace, Menlo, monospace; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; overflow: visible; padding: .65em; border: 1px solid #ddd; font-size: .9em; }
.inkkit-print-literal { padding: 0; border: 0; font-size: 1em; tab-size: 4; }
blockquote { margin-inline: 0; padding-inline-start: 1em; border-inline-start: 3px solid #aaa; }
.inkkit-callout { padding: .65em 1em; border-inline-start: 3px solid #777; }
.inkkit-callout-title { display: block; margin-bottom: .4em; }
.inkkit-callout-body { display: block; }
.inkkit-print-footnote { border-inline-start: 2px solid #aaa; padding-inline-start: 1em; margin-bottom: 1em; }
sup, sub { font-size: .75em; }
.inkkit-print-task { list-style: none; }
.inkkit-print-task-marker { display: inline-block; position: relative; box-sizing: border-box; width: .75rem; height: .75rem; margin-inline: -1.25rem .5rem; border: 1px solid #555; border-radius: 2px; line-height: .7rem; white-space: nowrap; color: transparent; }
.inkkit-print-task-done::after { content: ''; position: absolute; left: .22rem; top: .03rem; width: .18rem; height: .43rem; border: solid #222; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); }
table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: .95em; }
th, td { border: 1px solid #aaa; padding: .4em .6em; vertical-align: top; overflow-wrap: anywhere; }
th { font-weight: bold; }
th p, td p { margin: 0; }
thead { display: table-header-group; }
tfoot { display: table-footer-group; }
tr { break-inside: avoid; }
img { max-width: 100%; height: auto; }
figure { margin-inline: 0; }
.inkkit-print-diagram img { display: block; }
figure, img { break-inside: avoid; }
.inkkit-print-missing-image { padding-inline: .35em; border: 1px solid #aaa; border-radius: 2px; font-style: italic; -webkit-box-decoration-break: clone; box-decoration-break: clone; }
hr { border: 0; border-top: 1px solid #aaa; }
@page { margin: 18mm; }
@media print {
  .inkkit-print-document { padding: 0 2px; }
  img { max-height: 90vh; object-fit: contain; }
}
`.trim()

function documentOutput(
  content: HTMLElement,
  assets: PortableImage[] = [],
  warnings: PrintableWarning[] = [],
): PrintableContent {
  const page = document.implementation.createHTMLDocument('')
  page.head.textContent = ''
  const charset = page.createElement('meta')
  charset.setAttribute('charset', 'utf-8')
  const style = page.createElement('style')
  style.textContent = styles
  page.head.append(charset, style)
  const main = page.createElement('main')
  main.className = 'inkkit-print-document'
  while (content.firstChild) main.appendChild(content.firstChild)
  page.body.append(main)
  return {
    html: '<!DOCTYPE html>\n' + page.documentElement.outerHTML,
    styles,
    assets,
    warnings,
  }
}

export function printableText(text: string): PrintableContent {
  const container = document.createElement('div')
  const pre = document.createElement('pre')
  pre.className = 'inkkit-print-literal'
  pre.textContent = text
  container.append(pre)
  return documentOutput(container)
}

export function literalImageDescriptions(
  content: Fragment,
  parse: (source: string) => unknown,
): string[] {
  const found: string[] = []
  const collect = (value: unknown): void => {
    if (!value || typeof value !== 'object') return
    const node = value as { type?: unknown; alt?: unknown; children?: unknown }
    if (node.type === 'image') found.push(splitAlt(String(node.alt ?? '')).alt)
    else if (
      !['html', 'code', 'inlineCode', 'imageReference'].includes(
        String(node.type),
      ) &&
      Array.isArray(node.children)
    )
      node.children.forEach(collect)
  }
  shareableFragment(content).descendants((node) => {
    if (node.type.name !== 'literal_markdown') return true
    const source = withoutLeadingBOM(node.textContent)
    const body = source.slice(sourceFrontmatter(source)?.length ?? 0)
    if (body) collect(parse(body))
    return false
  })
  return found
}

function matchesSignature(bytes: Uint8Array, mimeType: string): boolean {
  const ascii = (start: number, end: number) =>
    String.fromCharCode(...bytes.subarray(start, end))
  switch (mimeType) {
    case 'image/png':
      return (
        bytes.length >= 24 &&
        [137, 80, 78, 71, 13, 10, 26, 10].every(
          (byte, index) => bytes[index] === byte,
        ) &&
        ascii(12, 16) === 'IHDR'
      )
    case 'image/jpeg':
      return (
        bytes.length >= 4 &&
        bytes[0] === 255 &&
        bytes[1] === 216 &&
        bytes[2] === 255
      )
    case 'image/gif':
      return bytes.length >= 10 && /^(GIF87a|GIF89a)$/.test(ascii(0, 6))
    case 'image/webp':
      return (
        bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP'
      )
    case 'image/avif':
      return (
        bytes.length >= 16 &&
        ascii(4, 8) === 'ftyp' &&
        /avif|avis/.test(ascii(8, 32))
      )
    case 'image/bmp':
      return bytes.length >= 26 && ascii(0, 2) === 'BM'
    case 'image/tiff':
      return (
        bytes.length >= 8 &&
        (ascii(0, 4) === 'II*\0' || ascii(0, 4) === 'MM\0*')
      )
    default:
      return false
  }
}

async function validatedImage(
  input: PortableImage,
  signal: AbortSignal,
): Promise<PortableImage> {
  signal.throwIfAborted()
  const image = {
    bytes: new Uint8Array(input.bytes),
    mimeType: input.mimeType.toLowerCase(),
  }
  if (!matchesSignature(image.bytes, image.mimeType))
    throw new Error(
      'The portable image bytes do not match a supported image format.',
    )
  const url = URL.createObjectURL(
    new Blob([image.bytes], { type: image.mimeType }),
  )
  try {
    await new Promise<void>((resolve, reject) => {
      const decoder = new Image()
      const timeout = setTimeout(() => {
        decoder.src = ''
        finish(new Error('The portable image could not be decoded.'))
      }, 10000)
      const finish = (error?: Error) => {
        clearTimeout(timeout)
        decoder.onload = decoder.onerror = null
        signal.removeEventListener('abort', cancelled)
        if (error) reject(error)
        else resolve()
      }
      const cancelled = () => {
        decoder.src = ''
        finish(new DOMException('Image export cancelled', 'AbortError'))
      }
      signal.addEventListener('abort', cancelled, { once: true })
      decoder.onload = () =>
        finish(
          decoder.naturalWidth > 0 && decoder.naturalHeight > 0
            ? undefined
            : new Error('The portable image has no usable dimensions.'),
        )
      decoder.onerror = () =>
        finish(new Error('The portable image could not be decoded.'))
      decoder.src = url
    })
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}

const semanticTags = new Set([
  'DIV',
  'P',
  'SPAN',
  'STRONG',
  'EM',
  'DEL',
  'S',
  'MARK',
  'U',
  'A',
  'SUP',
  'SUB',
  'PRE',
  'CODE',
  'BLOCKQUOTE',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'UL',
  'OL',
  'LI',
  'TABLE',
  'THEAD',
  'TBODY',
  'TFOOT',
  'TR',
  'TH',
  'TD',
  'HR',
  'BR',
  'IMG',
  'FIGURE',
  'FIGCAPTION',
])
const printClasses = new Set([
  'inkkit-callout',
  'inkkit-callout-title',
  'inkkit-callout-body',
  'inkkit-print-footnote',
  'inkkit-print-task',
  'inkkit-print-task-marker',
  'inkkit-print-task-done',
  'inkkit-print-diagram',
  'inkkit-print-missing-image',
])

function safeLink(value: string): string | undefined {
  if (value.includes('\\') || !isSafeLinkTarget(value)) return undefined
  const href = value.trim()
  if (!href) return undefined
  return href.replaceAll(' ', '%20')
}

function cleanSemantics(
  container: HTMLElement,
  localIDs: ReadonlySet<string>,
): void {
  for (const element of container.querySelectorAll('*')) {
    if (!semanticTags.has(element.tagName)) {
      if (
        /^(SCRIPT|STYLE|LINK|META|IFRAME|OBJECT|EMBED|BUTTON|INPUT|TEXTAREA|SELECT)$/.test(
          element.tagName,
        )
      )
        element.remove()
      else element.replaceWith(...Array.from(element.childNodes))
      continue
    }
    const classes = Array.from(element.classList).filter((name) =>
      printClasses.has(name),
    )
    const href = element.tagName === 'A' ? element.getAttribute('href') : null
    const src = element.tagName === 'IMG' ? element.getAttribute('src') : null
    const alt = element.tagName === 'IMG' ? element.getAttribute('alt') : null
    const width =
      element.tagName === 'IMG' ? element.getAttribute('width') : null
    const title = element.getAttribute('title')
    const id = element.getAttribute('id')
    const order =
      element.tagName === 'OL' ? element.getAttribute('start') : null
    const alignment =
      element instanceof HTMLElement ? element.style.textAlign : ''
    for (const attribute of [...element.attributes])
      element.removeAttribute(attribute.name)
    if (classes.length) element.setAttribute('class', classes.join(' '))
    const destination = href == null ? undefined : safeLink(href)
    if (destination != null) element.setAttribute('href', destination)
    const dataImage = src && /^data:([^;]+);base64,[A-Za-z0-9+/=]+$/.exec(src)
    if (dataImage && isPortableImageMIME(dataImage[1]!))
      element.setAttribute('src', src!)
    if (alt != null) element.setAttribute('alt', alt)
    if (width && /^\d+$/.test(width)) element.setAttribute('width', width)
    if (title) element.setAttribute('title', title)
    if (id && localIDs.has(id)) element.setAttribute('id', id)
    if (order && /^\d+$/.test(order)) element.setAttribute('start', order)
    if (
      (/^(left|center|right)$/.test(alignment) &&
        /^(TH|TD)$/.test(element.tagName)) ||
      (/^(center|right|justify)$/.test(alignment) && element.tagName === 'P')
    )
      element.setAttribute('style', `text-align: ${alignment}`)
  }
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_COMMENT)
  const comments: globalThis.Node[] = []
  while (walker.nextNode()) comments.push(walker.currentNode)
  for (const comment of comments) comment.parentNode?.removeChild(comment)
}

export async function printableMarkdown(
  content: Fragment,
  schema: Schema,
  adapter: Pick<ImageAdapter, 'exportImage'> | undefined,
  context: DocumentContext,
  files?: FileAdapter,
  signal: AbortSignal = new AbortController().signal,
  diagrams?: DiagramStore,
  diagramRoot?: HTMLElement,
  labels: ResolvedLabels = defaultLabels,
  missingImages: PrintableOptions['missingImages'] = 'reject',
): Promise<PrintableContent> {
  signal.throwIfAborted()
  const diagramTheme = captureDiagramTheme(diagramRoot)
  content = shareableFragment(content)
  const container = document.createElement('div')
  container.innerHTML = clipboardContent(content, schema).html
  if (container.innerHTML !== '<p></p>')
    for (const paragraph of container.querySelectorAll('p:empty'))
      paragraph.append(document.createElement('br'))
  const references: Node[] = []
  const tasks: (boolean | null)[] = []
  content.descendants((node) => {
    if (node.type.name === 'image') references.push(node)
    if (node.type.name === 'list_item') tasks.push(node.attrs.checked ?? null)
  })
  for (const [index, item] of [...container.querySelectorAll('li')].entries()) {
    if (tasks[index] == null) continue
    item.classList.add('inkkit-print-task')
    // The styles draw this as a box with borders, which print without backgrounds; its unseen text is what a copy from the PDF carries.
    const marker = document.createElement('span')
    marker.className = 'inkkit-print-task-marker'
    if (tasks[index]) marker.classList.add('inkkit-print-task-done')
    marker.textContent = tasks[index] ? '[x] ' : '[ ] '
    ;(item.firstElementChild?.tagName === 'P'
      ? item.firstElementChild
      : item
    ).prepend(marker)
  }
  const footnotes = new Map<string, string>()
  const localIDs = new Set<string>()
  for (const [index, definition] of [
    ...container.querySelectorAll('[data-inkkit-footnote-definition]'),
  ].entries()) {
    const identifier = definition.getAttribute(
      'data-inkkit-footnote-definition',
    )!
    const id = `inkkit-print-note-${index + 1}`
    localIDs.add(id)
    if (!footnotes.has(identifier)) footnotes.set(identifier, id)
    definition.setAttribute('id', id)
    definition.className = 'inkkit-print-footnote'
  }
  for (const reference of container.querySelectorAll(
    '[data-inkkit-footnote-reference]',
  )) {
    const id = footnotes.get(
      reference.getAttribute('data-inkkit-footnote-reference')!,
    )
    if (!id) continue
    const link = document.createElement('a')
    link.setAttribute('href', `#${id}`)
    link.textContent = reference.textContent
    reference.replaceChildren(link)
  }

  const images = new Map<Element, PortableImage>()
  const warnings: PrintableWarning[] = []
  for (const [index, element] of [
    ...container.querySelectorAll('img'),
  ].entries()) {
    const node = references[index]
    let description = ''
    try {
      if (!node) throw new Error('The authored image is unavailable.')
      const reference = fileReference(node)
      description = reference.label || ''
      const file = files
        ? await portableFile(node, files, context, signal, labels)
        : undefined
      if (file && file.presentation.kind !== 'image') {
        const fallback = document.createElement('span')
        fallback.textContent = file.description
        element.replaceWith(fallback)
        const unavailable =
          file.presentation.kind === 'missing' ||
          file.presentation.kind === 'error'
        warnings.push({
          code: unavailable ? 'attachment-unavailable' : 'attachment-fallback',
          message: unavailable
            ? `${file.label} is unavailable; its description is printed.`
            : `${file.label} is printed as a ${file.presentation.kind === 'pdf' ? 'PDF' : file.presentation.kind} description.`,
        })
        continue
      }
      description = file?.label || description
      if (!file && !adapter)
        throw new Error('The authored image is unavailable.')
      const image = await validatedImage(
        file
          ? await portableFileImage(file, files!, adapter, context, signal)
          : await withFileSignal(
              adapter!.exportImage(reference.reference, { ...context }),
              signal,
            ),
        signal,
      )
      signal.throwIfAborted()
      images.set(element, image)
      element.setAttribute('src', bytesToDataURL(image.bytes, image.mimeType))
      element.setAttribute('alt', description)
      if (reference.width != null && reference.width > 0)
        element.setAttribute('width', String(Math.min(4096, reference.width)))
    } catch (error) {
      signal.throwIfAborted()
      const message =
        error instanceof Error
          ? error.message
          : 'The authored image is unavailable.'
      if (missingImages !== 'describe')
        throw new InkKitError('image-unavailable', message, { cause: error })
      const note = document.createElement('span')
      note.className = 'inkkit-print-missing-image'
      note.textContent = fillLabel(labels.imageUnavailable, {
        alt: description || labels.imageFallbackName,
      })
      element.replaceWith(note)
      warnings.push({ code: 'image-unavailable', message, description })
    }
  }
  for (const code of container.querySelectorAll(
    'pre[data-language="mermaid"] > code',
  )) {
    const source = code.textContent ?? ''
    try {
      await withFileSignal(
        diagrams ? diagrams.render(source) : renderDiagram(source),
        signal,
      )
    } catch (error) {
      signal.throwIfAborted()
      const message = `${error instanceof Error ? error.message : labels.diagramNotRendered} ${labels.diagramSourcePrinted}`
      warnings.push({ code: 'diagram-unavailable', message })
      const warning = document.createElement('p')
      warning.textContent = message
      code.parentElement!.before(warning)
      continue
    }
    try {
      const image = await validatedImage(
        await withFileSignal(
          diagramImage(source, diagrams, diagramRoot, diagramTheme),
          signal,
        ),
        signal,
      )
      const figure = document.createElement('figure')
      figure.className = 'inkkit-print-diagram'
      const element = document.createElement('img')
      element.setAttribute('src', bytesToDataURL(image.bytes, image.mimeType))
      element.setAttribute('alt', labels.printedDiagramAlt)
      figure.append(element)
      images.set(element, image)
      code.parentElement!.replaceWith(figure)
    } catch (error) {
      throw new InkKitError(
        'diagram-unavailable',
        error instanceof Error
          ? error.message
          : 'The diagram image is unavailable.',
        { cause: error },
      )
    }
  }
  cleanSemantics(container, localIDs)
  const assets = [...container.querySelectorAll('img')].map((element) =>
    images.get(element)!,
  )
  signal.throwIfAborted()
  return documentOutput(container, assets, warnings)
}
