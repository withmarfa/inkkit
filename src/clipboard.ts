import { bytesToDataURL, isPortableImageMIME } from './portable-image'
import {
  DOMSerializer,
  type Fragment,
  type Node,
  type Schema,
} from '@milkdown/kit/prose/model'
import { schemaCtx } from '@milkdown/kit/core'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { $prose } from '@milkdown/kit/utils'
import { shareableFragment } from './comments'
import { diagramImage, type DiagramStore } from './mermaid'
import { captureDiagramTheme } from './diagram-theme'
import { fileFields } from './linked-syntax'
import { definitionText } from './references'
import { editorLinkSchemes, isSafeLinkTarget } from './link-safety'
import {
  defaultLabels,
  editorLabels,
  fillLabel,
  type ResolvedLabels,
} from './labels'
import { portableFile, portableFileImage } from './portable-files'
import { withFileSignal } from './files'
import type {
  ClipboardImage,
  ClipboardDiagram,
  ClipboardOutput,
  DocumentContext,
  DocumentVersion,
  ImageAdapter,
  FileAdapter,
} from './types'

function onlyDefinitions(content: Fragment): boolean {
  let only = content.childCount > 0
  content.forEach((node) => {
    if (node.type.name !== 'reference_definition') only = false
  })
  return only
}

// An empty paragraph is one empty line in text, as in portable Markdown.
function isEmptyParagraph(node: Node): boolean {
  return node.type.name === 'paragraph' && node.childCount === 0
}

interface ClipboardContent {
  text: string
  html: string
}

// Clipboard text is the visible document: escaping punctuation or trailing spaces would leak source syntax into other apps.
export function clipboardText(
  content: Fragment,
  missingImages: ReadonlySet<string> = new Set(),
  fileDescriptions: ReadonlyMap<object, string> = new Map(),
  labels: ResolvedLabels = defaultLabels,
): string {
  content = shareableFragment(content)
  const definitions = onlyDefinitions(content)
  const inline = content.firstChild?.isInline ?? false
  let result: string | undefined
  content.forEach((node) => {
    if (!definitions && node.type.name === 'reference_definition') return
    const text = definitions
      ? definitionText(node.attrs.label, node.attrs.url, node.attrs.title)
      : nodeText(node, missingImages, fileDescriptions, labels)
    if (result === undefined) result = text
    else result += (inline ? '' : isEmptyParagraph(node) ? '\n' : '\n\n') + text
  })
  return result ?? ''
}

function nodeText(
  node: Node,
  missingImages: ReadonlySet<string>,
  fileDescriptions: ReadonlyMap<object, string>,
  labels: ResolvedLabels,
): string {
  if (node.type.name === 'inkkit_wiki_link')
    return String(node.attrs.label || node.attrs.target || 'Link')
  if (node.type.name === 'inkkit_callout')
    return `${
      node.attrs.title ||
      String(node.attrs.kind)
        .toLowerCase()
        .replace(/^./, (letter) => letter.toUpperCase())
    }\n${clipboardText(node.content, missingImages, fileDescriptions, labels)}`
  if (node.type.name === 'reference_definition') return ''
  if (node.type.name === 'footnote_reference') return `[${node.attrs.label}]`
  if (node.type.name === 'footnote_definition')
    return `[${node.attrs.label}] ${clipboardText(node.content, missingImages, fileDescriptions, labels)}`
  if (node.isText) return node.text ?? ''
  if (node.type.name === 'html') return String(node.attrs.value)
  if (node.type.name === 'hardbreak' || node.type.name === 'hard_break')
    return '\n'
  if (node.type.name === 'bullet_list' || node.type.name === 'ordered_list') {
    const items: string[] = []
    node.forEach((item, _offset, index) => {
      const marker =
        node.type.name === 'ordered_list'
          ? `${Number(node.attrs.order ?? 1) + index}. `
          : '- '
      const task =
        item.attrs.checked == null ? '' : item.attrs.checked ? '[x] ' : '[ ] '
      const prefix = marker + task
      const indent = ' '.repeat(marker.length)
      const blocks: string[] = []
      item.forEach((child, _childOffset, childIndex) => {
        const text = nodeText(child, missingImages, fileDescriptions, labels)
        const nestedList =
          child.type.name === 'bullet_list' ||
          child.type.name === 'ordered_list'
        const lines = text.split('\n')
        const indented = lines
          .map((line, lineIndex) =>
            childIndex === 0 && lineIndex === 0 ? prefix + line : indent + line,
          )
          .join('\n')
        const apart = childIndex > 0 && !nestedList && !isEmptyParagraph(child)
        blocks.push((apart ? '\n' : '') + indented)
      })
      items.push(blocks.length ? blocks.join('\n') : prefix.trimEnd())
    })
    return items.join('\n')
  }
  if (node.type.name === 'image') {
    const description = fileDescriptions.get(node.attrs)
    if (description != null) return description
    const alt = fileFields(node).label || labels.imageFallbackName
    return missingImages.has(String(node.attrs.src ?? ''))
      ? fillLabel(labels.imageUnavailable, { alt })
      : alt
  }
  if (node.type.name === 'table') {
    const rows: string[] = []
    node.forEach((row) => {
      const cells: string[] = []
      row.forEach((cell) =>
        cells.push(
          clipboardText(cell.content, missingImages, fileDescriptions, labels),
        ),
      )
      rows.push(cells.join('\t'))
    })
    return rows.join('\n')
  }
  return clipboardText(node.content, missingImages, fileDescriptions, labels)
}

/** `linkSchemes` are the extra schemes a copied link keeps; print and paste omit it. */
function clipboardDOM(
  content: Fragment,
  schema: Schema,
  linkSchemes?: ReadonlySet<string>,
): HTMLElement {
  content = shareableFragment(content)
  const container = document.createElement('div')
  const serializer = DOMSerializer.fromSchema(schema)
  // Image elements are built without a source so detached clipboard DOM never fetches authored references.
  const nodes: DOMSerializer['nodes'] = {
    ...serializer.nodes,
    inkkit_wiki_link: (node) => [
      'span',
      String(node.attrs.label || node.attrs.target || 'Link'),
    ],
    image: (node) => [
      'img',
      {
        alt: String(node.attrs.alt ?? ''),
        title: String(node.attrs.title ?? ''),
      },
    ],
  }
  const safe = new DOMSerializer(nodes, {
    ...serializer.marks,
    // The editor shows such a link without an address; as an element it would paste back as a link to nothing.
    link: (mark, inline) =>
      isSafeLinkTarget(String(mark.attrs.href ?? ''), linkSchemes)
        ? serializer.marks.link!(mark, inline)
        : ['span', 0],
  })
  for (const type of Object.values(schema.nodes)) {
    const draw = type.spec.serializeWith
    if (draw) nodes[type.name] = (node) => draw(node, safe)
  }
  container.append(safe.serializeFragment(content))
  if (!onlyDefinitions(content))
    for (const definition of container.querySelectorAll(
      '[data-inkkit-reference-definition]',
    ))
      definition.remove()
  for (const reference of container.querySelectorAll(
    '[data-inkkit-footnote-reference]',
  )) {
    reference.removeAttribute('tabindex')
    reference.removeAttribute('role')
  }
  for (const element of container.querySelectorAll(
    '[data-inkkit-footnote-definition], .inkkit-literal-markdown',
  )) {
    element.removeAttribute('role')
    element.removeAttribute('aria-label')
  }
  for (const definition of container.querySelectorAll(
    '[data-inkkit-footnote-definition]',
  )) {
    const label = document.createElement('span')
    label.textContent = `[${definition.getAttribute('data-inkkit-label')}] `
    definition.prepend(label)
  }
  return container
}

export function clipboardContent(
  content: Fragment,
  schema: Schema,
  linkSchemes?: ReadonlySet<string>,
  labels: ResolvedLabels = defaultLabels,
): ClipboardContent {
  return {
    text: clipboardText(content, undefined, undefined, labels),
    html: clipboardDOM(content, schema, linkSchemes).innerHTML,
  }
}

function clipboardSerializer(
  schema: Schema,
  linkSchemes: ReadonlySet<string>,
): DOMSerializer {
  const serializer = DOMSerializer.fromSchema(schema)
  const safe = new DOMSerializer(serializer.nodes, serializer.marks)
  // Drag transport keeps the original slice for moves within this editor; only DOM sent outside loses private data.
  safe.serializeFragment = (content, options = {}, target) => {
    const output =
      target ?? (options.document ?? document).createDocumentFragment()
    output.append(...clipboardDOM(content, schema, linkSchemes).childNodes)
    return output
  }
  return safe
}

export const visibleClipboard = $prose(
  (ctx) =>
    new Plugin({
      key: new PluginKey('visibleClipboard'),
      props: {
        clipboardSerializer: clipboardSerializer(
          ctx.get(schemaCtx),
          editorLinkSchemes(ctx),
        ),
        clipboardTextSerializer: (slice) =>
          clipboardText(slice.content, undefined, undefined, editorLabels(ctx)),
      },
    }),
)

export async function portableClipboard(
  content: Fragment,
  schema: Schema,
  markdown: string,
  adapter: ImageAdapter | undefined,
  context: DocumentContext,
  completeDiagrams?: ReadonlySet<string>,
  files?: FileAdapter,
  signal: AbortSignal = new AbortController().signal,
  linkSchemes?: ReadonlySet<string>,
  diagramStore?: DiagramStore,
  diagramRoot?: HTMLElement,
  labels: ResolvedLabels = defaultLabels,
): Promise<Omit<ClipboardOutput, keyof DocumentVersion>> {
  signal.throwIfAborted()
  content = shareableFragment(content)
  const base = clipboardContent(content, schema, linkSchemes, labels)
  const container = document.createElement('div')
  container.innerHTML = base.html
  const images: ClipboardImage[] = []
  const references: Node[] = []
  const fileDescriptions = new Map<object, string>()
  content.descendants((node) => {
    if (node.type.name === 'image') references.push(node)
  })
  const captured = [...container.querySelectorAll('img')].map(
    (element, index) => {
      const node = references[index]!
      const reference = String(node?.attrs.src ?? '')
      const { label: authoredAlt, width } = fileFields(node)
      const alt = authoredAlt || labels.imageFallbackName
      if (width != null && width > 0)
        element.setAttribute('width', String(Math.min(4096, width)))
      element.removeAttribute('src')
      element.removeAttribute('srcset')
      return { element, node, reference, alt }
    },
  )
  await Promise.all(
    captured.map(async ({ element, node, reference, alt }, index) => {
      let label = alt
      element.setAttribute('data-inkkit-image-slot', String(index))
      element.setAttribute('data-inkkit-authored-image-slot', String(index))
      try {
        const file = files
          ? await portableFile(node, files, context, signal, labels)
          : undefined
        if (file && file.presentation.kind !== 'image') {
          const fallback = document.createElement('span')
          fallback.textContent = file.description
          element.replaceWith(fallback)
          fileDescriptions.set(node.attrs, file.description)
          return
        }
        label = file?.label || alt
        if (!files && !adapter) throw new Error('The image is unavailable.')
        const input = file
          ? await portableFileImage(file, files!, adapter, context, signal)
          : await withFileSignal(
              adapter!.exportImage(reference, { ...context }),
              signal,
            )
        signal.throwIfAborted()
        const image = { ...input, bytes: new Uint8Array(input.bytes) }
        if (!isPortableImageMIME(`${image.mimeType}`.toLowerCase()))
          throw new Error('The image format cannot be exported.')
        const portable = bytesToDataURL(image.bytes, image.mimeType)
        element.setAttribute('src', portable)
        element.setAttribute('alt', label)
        fileDescriptions.set(node.attrs, label)
        images[index] = { reference, alt: label, image }
      } catch (error) {
        signal.throwIfAborted()
        const message =
          error instanceof Error ? error.message : 'The image is unavailable.'
        const warning = document.createElement('span')
        warning.textContent = fillLabel(labels.imageUnavailable, { alt: label })
        element.replaceWith(warning)
        fileDescriptions.set(node.attrs, warning.textContent)
        images[index] = { reference, alt: label, error: message }
      }
    }),
  )
  const diagramTheme = captureDiagramTheme(diagramRoot)
  const diagrams: ClipboardDiagram[] = []
  for (const code of container.querySelectorAll(
    'pre[data-language="mermaid"] > code',
  )) {
    const source = code.textContent ?? ''
    if (completeDiagrams && !completeDiagrams.has(source)) continue
    const result: ClipboardDiagram = { source }
    diagrams.push(result)
    try {
      const image = await withFileSignal(
        diagramImage(source, diagramStore, diagramRoot, diagramTheme),
        signal,
      )
      const figure = document.createElement('figure')
      figure.setAttribute('data-inkkit-mermaid', source)
      const fence = code.parentElement!.getAttribute('data-inkkit-fence')
      if (fence) figure.setAttribute('data-inkkit-fence', fence)
      const element = document.createElement('img')
      element.src = bytesToDataURL(image.bytes, 'image/png')
      element.alt = fillLabel(labels.diagramImageAlt, { source })
      element.setAttribute('data-inkkit-mermaid-image', '')
      figure.append(element)
      code.parentElement!.replaceWith(figure)
      result.image = image
    } catch (error) {
      signal.throwIfAborted()
      result.error =
        error instanceof Error
          ? error.message
          : 'The diagram could not be exported.'
      const warning = document.createElement('p')
      warning.setAttribute('data-inkkit-diagram-error', '')
      warning.textContent = `${labels.diagramUnavailable} ${result.error}`
      code.parentElement!.before(warning)
    }
  }
  // Native attachment slots follow DOM order, including generated diagrams.
  const orderedImages: ClipboardImage[] = []
  for (const element of container.querySelectorAll('img')) {
    const diagram = element.closest('[data-inkkit-mermaid]')
    const item = diagram
      ? {
          reference: '',
          alt: element.alt,
          image: diagrams.find(
            (entry) =>
              entry.source === diagram.getAttribute('data-inkkit-mermaid'),
          )!.image,
        }
      : images[Number(element.getAttribute('data-inkkit-image-slot'))]!
    element.setAttribute('data-inkkit-image-slot', String(orderedImages.length))
    orderedImages.push(item)
  }
  // Scriptable links and event attributes are not part of semantic rich text.
  for (const element of container.querySelectorAll('*')) {
    for (const attribute of [...element.attributes])
      if (
        attribute.name.startsWith('on') ||
        ((attribute.name === 'href' || attribute.name === 'src') &&
          /^javascript:/i.test(attribute.value))
      )
        element.removeAttribute(attribute.name)
  }
  const missing = new Set(
    images.filter((image) => image?.error).map((image) => image.reference),
  )
  signal.throwIfAborted()
  return {
    text: clipboardText(content, missing, fileDescriptions, labels),
    html: container.innerHTML,
    markdown,
    images: [...orderedImages, ...images.filter((image) => image?.error)],
    diagrams,
  }
}
