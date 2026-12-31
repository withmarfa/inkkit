import { withHistoryClock } from './history-clock.mjs'
import { InkKitEditor, InkKitError } from '@withmarfa/inkkit'
import '@withmarfa/inkkit/style.css'
import {
  ControlledImages,
  ControlledFiles,
  imageBytes,
  allFixtures as fixtures,
} from './fixtures'
const images = new ControlledImages(
  () => new InkKitError('image-unavailable', 'Fixture image unavailable'),
)
const files = new ControlledFiles()
let linkedEnabled = false
let receivedClipboard
let pendingFileOutput
const bytes = imageBytes()
const importedImages = images.imported
let currentCommandState
let pendingPaste
let pendingPrintable
let secondEditor
const openedLinks = []
const mountEditor = (configuration = 'rich', linked = false) =>
  InkKitEditor.mount(
    document.querySelector('#editor'),
    {
      changed() {},
      commandStateChanged(state) {
        currentCommandState = state
      },
      copy() {},
      clipboard(data) {
        receivedClipboard = data
      },
      openLink(href) {
        openedLinks.push(href)
      },
      error(error) {
        window.lastError = error.message
        window.lastErrorCode = error.code ?? null
        ;(window.interopErrors ??= []).push({
          code: error.code ?? null,
          message: error.message,
        })
      },
    },
    {
      formats: ['md', 'txt', 'rtf'],
      images: configuration === 'rich' ? images.adapter : undefined,
      files: configuration === 'rich' && linked ? files.adapter : undefined,
      wikiLinks: configuration === 'rich' && linked ? files.wiki : undefined,
      rendering:
        configuration === 'minimal'
          ? { codeHighlighting: false, diagramPreview: false }
          : undefined,
    },
  )
let editor = await mountEditor(
  new URL(location.href).searchParams.get('configuration') ?? 'rich',
)
const initialReadyMs = performance.now()
let generation = 0
let documentId = 'interop'
let documentFormat = 'md'
const settle = () => new Promise((resolve) => setTimeout(resolve, 100))
const view = () => document.querySelector('.ProseMirror')
const activeEditor = () =>
  editor.editingMode === 'source' || documentFormat === 'txt'
    ? document.querySelector('textarea.inkkit-plain')
    : view()
const selectedText = () => {
  const active = activeEditor()
  return active instanceof HTMLTextAreaElement
    ? active.value.slice(active.selectionStart, active.selectionEnd)
    : (getSelection()?.toString() ?? '')
}
const capture = () => ({
  snapshot: editor.snapshot(),
  html: view()?.innerHTML ?? '',
  selection: selectedText(),
  editingMode: editor.editingMode,
  caretState: currentCommandState?.caret ?? null,
  commandState: editor.commandState(),
  commandStateEvent: currentCommandState ?? null,
  editable: editor.editable,
  adapterEvents: [...images.events],
  fileEvents: [...files.events],
  openedLinks: [...openedLinks],
  openedWikiLinks: files.events
    .filter((event) => event.operation === 'wikiOpen')
    .map((event) => event.raw),
  error: window.lastError ?? null,
  errorCode: window.lastErrorCode ?? null,
  diagnostics: window.interopErrors ?? [],
})
const documentInput = (source, format) =>
  format === 'rtf'
    ? { documentId, generation: ++generation, format, document: source }
    : { documentId, generation: ++generation, format, text: source }
const load = (source, format = 'md', identity = 'interop') => {
  window.lastError = undefined
  window.lastErrorCode = undefined
  window.interopErrors = []
  documentId = identity
  documentFormat = format
  editor.loadDocument(documentInput(source, format))
  return editor.snapshot()
}
const portableImage = (image) => {
  if (!image) return undefined
  let binary = ''
  for (let offset = 0; offset < image.bytes.length; offset += 8192)
    binary += String.fromCharCode(
      ...image.bytes.subarray(offset, offset + 8192),
    )
  return { ...image, bytesBase64: btoa(binary), bytes: undefined }
}
const exportClipboard = async (all = true) => {
  const data = await editor.clipboardSnapshot(all ? 'document' : 'selection')
  return {
    ...data,
    images: data.images.map((image) => ({
      ...image,
      image: portableImage(image.image),
    })),
    ...(data.diagrams
      ? {
          diagrams: data.diagrams.map((diagram) => ({
            ...diagram,
            image: portableImage(diagram.image),
          })),
        }
      : {}),
  }
}
const printableOutput = async (generation) => {
  const data = await editor.printableSnapshot(generation)
  const assets = data.assets.map(portableImage)
  const document = new DOMParser().parseFromString(data.html, 'text/html')
  const images = [...document.querySelectorAll('img')]
  const assetGeometry = await Promise.all(
    assets.map(async (asset, index) => {
      const image = new Image()
      const src = `data:${asset.mimeType};base64,${asset.bytesBase64}`
      image.src = src
      await image.decode()
      return {
        width: image.naturalWidth,
        height: image.naturalHeight,
        htmlBytesMatch: images[index]?.getAttribute('src') === src,
      }
    }),
  )
  return { ...data, assets, assetGeometry, htmlImageCount: images.length }
}

const selectText = async ({ text, occurrence = 0, from = 0, to, selector }) => {
  editor.focus()
  const plain = document.querySelector('textarea')
  if (documentFormat === 'txt' || editor.editingMode === 'source') {
    const start = findOccurrence(plain.value, text, occurrence)
    plain.setSelectionRange(start + from, start + (to ?? text.length))
    return plain.value.slice(plain.selectionStart, plain.selectionEnd)
  }
  const root = selector ? view().querySelector(selector) : view()
  if (!root) throw Error(`Selection root not found: ${selector}`)
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes = []
  let node
  while ((node = walker.nextNode())) nodes.push(node)
  const content = nodes.map((entry) => entry.textContent).join('')
  const start = findOccurrence(content, text, occurrence)
  const positions = [start + from, start + (to ?? text.length)]
  if (positions[0] > positions[1] || positions[1] > start + text.length)
    throw Error('Invalid selection offsets')
  const points = positions.map((position, index) => {
    let offset = 0
    for (const entry of nodes) {
      const length = entry.textContent.length
      if (
        position < offset + length ||
        (position === offset + length &&
          ((index === 1 && positions[0] !== positions[1]) ||
            (positions[0] === positions[1] && from === text.length))) ||
        (entry === nodes.at(-1) && position === offset + length)
      )
        return [entry, position - offset]
      offset += length
    }
    throw Error('Selection position is outside editor text')
  })
  const range = document.createRange()
  range.setStart(...points[0])
  range.setEnd(...points[1])
  const selection = getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
  document.dispatchEvent(new Event('selectionchange'))
  await settle()
  return selection.toString()
}
const findOccurrence = (source, text, occurrence) => {
  let index = -1
  for (let count = 0; count <= occurrence; count++) {
    index = source.indexOf(text, index + 1)
    if (index < 0) throw Error(`Selection text not found: ${text}`)
  }
  return index
}
const inspectDOM = (selector) => {
  const nodes = [...view().querySelectorAll(selector)]
  return {
    count: nodes.length,
    nodes: nodes.map((node) => ({
      text: node.textContent,
      html: node.innerHTML,
      attributes: Object.fromEntries(
        [...node.attributes].map(({ name, value }) => [name, value]),
      ),
      hidden: node.hidden,
      display: getComputedStyle(node).display,
      visibility: getComputedStyle(node).visibility,
      ...(node.matches('li[data-item-type="task"]')
        ? (() => {
            const before = getComputedStyle(node, '::before')
            const after = getComputedStyle(node, '::after')
            const left = Number.parseFloat(before.left)
            const width = Number.parseFloat(before.width)
            const tickLeft = Number.parseFloat(after.left)
            const tickWidth = Number.parseFloat(after.width)
            return {
              markerInGutter: left + width < 0,
              tickInsideMarker:
                tickLeft > left && tickLeft + tickWidth < left + width,
            }
          })()
        : {}),
      ...(node.matches('.ProseMirror-gapcursor')
        ? (() => {
            const caret = getComputedStyle(node, '::after')
            const line = view()
              .querySelector('p')
              .getBoundingClientRect().height
            const width = Number.parseFloat(caret.width)
            const height = Number.parseFloat(caret.height)
            return {
              verticalCaret:
                width >= 1.5 &&
                width <= 2 &&
                Math.abs(height - line) <= 1.5 &&
                caret.borderTopWidth === '0px' &&
                caret.backgroundColor !== 'rgba(0, 0, 0, 0)',
              width,
              height,
              line,
            }
          })()
        : {}),
    })),
  }
}
const valueAt = (result, path) =>
  path ? path.split('.').reduce((value, key) => value?.[key], result) : result

const scopedRange = (operation, results) => {
  if (operation.range) return operation.range
  const snapshot = operation.sourceName
    ? results[operation.sourceName]
    : editor.textSnapshot()
  const from =
    operation.from ??
    findOccurrence(snapshot.text, operation.text, operation.occurrence ?? 0) +
      (operation.offset ?? 0)
  return {
    snapshotId: snapshot.snapshotId,
    from,
    to: operation.to ?? from + (operation.length ?? operation.text.length),
  }
}
// Where the drawn caret stands against its text line. Reading WebKit's own caret choice resets it, so it ends a step.
function caretGeometry(engineLine: boolean) {
  const surface = view()
  const bar = surface.parentElement?.querySelector(':scope > .inkkit-caret')
  const selection = getSelection()!
  let node = selection.focusNode
  let offset = selection.focusOffset
  // After the first letter on an empty line, WebKit 27 leaves the caret in the paragraph, behind its text.
  const behind = node?.childNodes[offset - 1]
  if (behind instanceof Text) {
    node = behind
    offset = behind.length
  }
  if (!node) throw Error('The page has no caret')
  if (node.nodeType !== Node.TEXT_NODE) {
    const line = (node as Element)
      .querySelector('br.ProseMirror-trailingBreak')
      ?.getBoundingClientRect()
    if (!line) throw Error('The caret is not in text or on an empty line')
    const rect = bar?.getBoundingClientRect()
    return {
      drawn: surface.classList.contains('inkkit-drawn-caret'),
      caretColor: getComputedStyle(surface).caretColor,
      shown: !!bar && getComputedStyle(bar).display !== 'none',
      width: rect?.width,
      onEmptyLine:
        !!rect &&
        Math.abs(rect.top - line.top) <= 1 &&
        Math.abs(rect.bottom - line.bottom) <= 1 &&
        Math.abs(rect.left + rect.width / 2 - line.left) <= 1,
    }
  }
  const text = node as Text
  const range = document.createRange()
  const charLine = (index: number) => {
    if (index < 0 || index >= text.length) return null
    range.setStart(text, index)
    range.setEnd(text, index + 1)
    const rect = [...range.getClientRects()].find((r) => r.width > 0)
    return rect ? { top: rect.top, bottom: rect.bottom } : null
  }
  const before = charLine(offset - 1)
  const after = charLine(offset)
  const wrap = !!before && !!after && Math.abs(before.top - after.top) > 2
  const shown = !!bar && getComputedStyle(bar).display !== 'none'
  const rect = bar?.getBoundingClientRect()
  const on = (line: { top: number; bottom: number } | null) =>
    !!line &&
    !!rect &&
    Math.abs(rect.top - line.top) <= 1 &&
    Math.abs(rect.bottom - line.bottom) <= 1
  let engineOnUpperLine: boolean | null = null
  if (engineLine) {
    selection.modify('extend', 'backward', 'lineboundary')
    engineOnUpperLine =
      selection.focusNode !== node || selection.focusOffset !== offset
    selection.collapse(node, offset)
  }
  const first = text.length ? charLine(0) : null
  return {
    drawn: surface.classList.contains('inkkit-drawn-caret'),
    caretColor: getComputedStyle(surface).caretColor,
    shown,
    width: rect?.width,
    wrap,
    wrappedLine:
      !!first && !!(before ?? after) && (before ?? after)!.top > first.top + 2,
    onText: shown && (on(before) || on(after)),
    onUpperLine: shown && on(before) && (!wrap || !on(after)),
    engineOnUpperLine,
  }
}

function selectionBars() {
  const layer = view().parentElement?.querySelector(
    ':scope > .inkkit-selection-layer',
  )
  const bars = [...(layer?.children ?? [])].map((bar) =>
    bar.getBoundingClientRect(),
  )
  const block = getSelection()!.anchorNode?.parentElement?.closest('p')
  if (!block) throw Error('The selection is not in a paragraph')
  const lineHeight = Number.parseFloat(getComputedStyle(block).lineHeight)
  const text = block.firstChild as Text
  const range = document.createRange()
  const lines: { top: number; bottom: number }[] = []
  for (let i = 0; i < text.length; i++) {
    range.setStart(text, i)
    range.setEnd(text, i + 1)
    const rect = [...range.getClientRects()].find((r) => r.width > 0)
    if (rect && !lines.some((line) => Math.abs(line.top - rect.top) < 2))
      lines.push({ top: rect.top, bottom: rect.bottom })
  }
  const centred = bars.every((bar) => {
    const line = lines.find(
      (candidate) =>
        candidate.top >= bar.top - 1 && candidate.bottom <= bar.bottom + 1,
    )
    return (
      !!line &&
      Math.abs(bar.height - lineHeight) <= 1 &&
      Math.abs((bar.top + bar.bottom) / 2 - (line.top + line.bottom) / 2) <= 1
    )
  })
  const meet = bars.every(
    (bar, index) =>
      index === 0 || Math.abs(bar.top - bars[index - 1]!.bottom) < 1,
  )
  return {
    bars: bars.length,
    lines: bars.length > 1,
    centred,
    meet,
    highlighted: CSS.highlights?.get('inkkit-selection')?.size ?? 0,
  }
}

const viewportState = () => ({
  viewport: editor.viewport(),
  hostFocused:
    document.activeElement === document.querySelector('#host-search'),
  editorFocused: document.activeElement === activeEditor(),
  selection: editor.textSnapshot().selection,
})

window.interop = {
  load,
  export: exportClipboard,
  select: selectText,
  async paste(input) {
    await editor.paste(input)
    return {
      snapshot: editor.snapshot(),
      html: document.querySelector('.ProseMirror').innerHTML,
      error: window.lastError,
      importedImages: [...importedImages].map(([reference, image]) => ({
        reference,
        mimeType: image.mimeType,
        bytesBase64: btoa(String.fromCharCode(...image.bytes)),
      })),
    }
  },
  selectPartial() {
    const text = [...document.querySelector('.ProseMirror').childNodes].find(
      (node) => node.textContent?.includes('bold'),
    )
    document.querySelector('.ProseMirror').focus()
    const range = document.createRange()
    range.selectNodeContents(text)
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  },
  get: capture,
  async run(input, historyBoundary) {
    if (input.configuration || input.files) {
      if (
        input.configuration &&
        !['minimal', 'rich'].includes(input.configuration)
      )
        throw Error(`Unknown configuration: ${input.configuration}`)
      await editor.destroy()
      images.dispose()
      files.dispose()
      linkedEnabled = Boolean(input.files)
      editor = await mountEditor(input.configuration, linkedEnabled)
    }
    if (input.fixture && !fixtures[input.fixture])
      throw Error(`Unknown fixture: ${input.fixture}`)
    const fixture = fixtures[input.fixture ?? 'everyday']
    load(
      input.source ??
        (fixture.format === 'rtf' ? fixture.document : fixture.text),
      input.format ?? fixture.format,
      input.documentId ?? 'interop',
    )
    const results = {}
    const steps = []
    let saved
    for (const [index, operation] of (input.operations ?? []).entries()) {
      let result
      try {
        switch (operation.op) {
          case 'historyBoundary':
            result = historyBoundary()
            break
          case 'insertImages':
            result = editor.insertImages(
              operation.images,
              operation.at,
              operation.generation ?? generation,
            )
            break
          case 'insertPaths':
            result = editor.insertPaths(
              operation.paths,
              operation.at ?? { clientX: -100, clientY: -100 },
              operation.generation ?? generation,
            )
            break
          case 'pasteAsPlainText':
            result = editor.pasteAsPlainText(
              operation.text,
              operation.generation ?? generation,
            )
            break
          case 'pageError':
            dispatchEvent(
              new ErrorEvent('error', { message: operation.message }),
            )
            break
          case 'textSnapshot':
            result = editor.textSnapshot()
            break
          case 'searchMatches':
            result = editor.searchMatches(operation.text, operation.generation)
            break
          case 'selectTextRange': {
            const range = scopedRange(operation, results)
            const target =
              operation.instance === 'second' ? secondEditor : editor
            target.selectTextRange(range, operation.options)
            const snapshot = target.textSnapshot()
            result = {
              selection: snapshot.selection,
              text: snapshot.text.slice(
                snapshot.selection.from,
                snapshot.selection.to,
              ),
            }
            break
          }
          case 'replaceTextRange':
            result = editor.replaceTextRange(
              scopedRange(operation, results),
              operation.replacement,
            )
            break
          case 'revealTextRange':
            result = editor.revealTextRange(scopedRange(operation, results))
            break
          case 'textRangeRects':
            result = editor.textRangesRects([
              scopedRange(operation, results),
            ])[0]
            break
          case 'textRangesRects':
            result = editor.textRangesRects(
              operation.ranges.map((range) => scopedRange(range, results)),
            )
            break
          case 'rangeGeometry': {
            const range = scopedRange(operation, results)
            const [rects] = editor.textRangesRects([range])
            const viewport = editor.viewport()
            const visible = editor.visibleTextRanges(range.snapshotId)
            result = {
              rects,
              viewport,
              hasRects: rects.length > 0,
              wrapped:
                new Set(rects.map((rect) => Math.round(rect.top))).size > 1,
              fitsViewport:
                rects.length > 0 &&
                Math.max(...rects.map((rect) => rect.bottom)) -
                  Math.min(...rects.map((rect) => rect.top)) <=
                  viewport.rect.height,
              insideViewport:
                rects.length > 0 &&
                rects.every(
                  (rect) =>
                    rect.top >= viewport.rect.top - 1 &&
                    rect.bottom <= viewport.rect.bottom + 1,
                ),
              visibleContains: visible.some(
                (entry) => entry.from <= range.from && entry.to >= range.to,
              ),
            }
            break
          }
          case 'setViewport':
            result = editor.setViewport({ insets: operation.insets })
            break
          case 'viewportState':
            result = viewportState()
            break
          case 'focus':
            editor.focus()
            result = true
            break
          case 'hostFocus': {
            const host = document.querySelector('#host-search')
            host.hidden = false
            host.focus()
            result = { focused: document.activeElement === host }
            break
          }
          case 'layout': {
            const root = document.querySelector('#editor')
            if (operation.height !== undefined)
              root.style.height = `${operation.height}px`
            if (operation.width !== undefined)
              root.style.width = `${operation.width}px`
            if (operation.top !== undefined) {
              root.scrollTop = operation.top
              const surface = activeEditor()
              if (surface instanceof HTMLTextAreaElement)
                surface.scrollTop = operation.top
            }
            await settle()
            result = viewportState()
            break
          }
          case 'caretGeometry': {
            const root = document.querySelector<HTMLElement>('#editor')!
            for (const [name, value] of Object.entries(operation.style ?? {}))
              root.style.setProperty(name, String(value))
            await settle()
            result = caretGeometry(operation.engineLine === true)
            break
          }
          case 'selectionBars':
            await settle()
            result = selectionBars()
            break
          case 'mountSecond': {
            const root = document.querySelector('#second-editor')
            root.hidden = false
            root.style.height = '200px'
            root.style.width = '300px'
            secondEditor = await InkKitEditor.mount(root, {
              changed() {},
              copy() {},
              openLink() {},
            })
            secondEditor.loadDocument({
              documentId: 'second',
              generation: 1,
              format: 'md',
              text: operation.source ?? 'Independent 😀 text.',
            })
            result = secondEditor.textSnapshot()
            break
          }
          case 'secondState': {
            const comment = document.querySelector(
              '#second-editor .inkkit-comment',
            )
            result = {
              snapshot: secondEditor.snapshot(),
              commentDisplay: comment
                ? getComputedStyle(comment).display
                : null,
            }
            break
          }
          case 'awaitDOM': {
            const deadline = performance.now() + (operation.timeout ?? 15_000)
            do {
              result = inspectDOM(operation.selector)
              if (result.count === (operation.count ?? 1)) break
              await settle()
            } while (performance.now() < deadline)
            if (result.count !== (operation.count ?? 1))
              throw Error(
                `Timed out waiting for ${operation.selector}: expected ${operation.count ?? 1}, got ${result.count}`,
              )
            break
          }
          case 'select':
            result = await selectText(operation)
            break
          case 'selectContents': {
            editor.focus()
            const candidates = [
              ...view().querySelectorAll(operation.selector),
            ].filter(
              (node) =>
                operation.text === undefined ||
                node.textContent.includes(operation.text),
            )
            const target = candidates[operation.occurrence ?? 0]
            if (!target)
              throw Error(`Selection root not found: ${operation.selector}`)
            const range = document.createRange()
            range.selectNodeContents(target)
            const selection = getSelection()
            selection.removeAllRanges()
            selection.addRange(range)
            document.dispatchEvent(new Event('selectionchange'))
            await settle()
            result = selection.toString()
            break
          }
          case 'domSelectAll': {
            editor.focus()
            const range = document.createRange()
            range.selectNodeContents(view())
            const selection = getSelection()
            selection.removeAllRanges()
            selection.addRange(range)
            document.dispatchEvent(new Event('selectionchange'))
            await settle()
            result = selection.toString()
            break
          }
          case 'selectBlocks': {
            editor.focus()
            const first = view().querySelectorAll(operation.fromSelector)[
              operation.fromOccurrence ?? 0
            ]
            const last = view().querySelectorAll(operation.toSelector)[
              operation.toOccurrence ?? 0
            ]
            if (!first || !last) throw Error('Selection block not found')
            const range = document.createRange()
            range.setStartBefore(first)
            range.setEndAfter(last)
            const selection = getSelection()
            selection.removeAllRanges()
            selection.addRange(range)
            document.dispatchEvent(new Event('selectionchange'))
            await settle()
            result = selection.toString()
            break
          }
          case 'security':
            result = {
              callbackExecuted: Boolean(window.inkkitUnsafeCallback),
              externalResources: performance
                .getEntriesByType('resource')
                .map((entry) => entry.name)
                .filter((name) => /^https?:/i.test(name)),
              activeElements: view().querySelectorAll(
                'script, iframe, object, embed, [onclick], [onerror]',
              ).length,
            }
            break
          case 'imageFixture': {
            const canvas = document.createElement('canvas')
            canvas.width = operation.width
            canvas.height = operation.height
            const context = canvas.getContext('2d')
            for (const [index, color] of [
              '#f02020',
              '#20c040',
              '#2040f0',
            ].entries()) {
              context.fillStyle = color
              context.fillRect(
                0,
                (index * canvas.height) / 3,
                canvas.width,
                canvas.height / 3,
              )
            }
            const data = canvas.toDataURL('image/png').split(',')[1]
            const image = {
              bytes: Uint8Array.from(atob(data), (character) =>
                character.charCodeAt(0),
              ),
              mimeType: 'image/png',
            }
            importedImages.set(operation.reference, image)
            result = {
              ...portableImage(image),
              width: canvas.width,
              height: canvas.height,
            }
            break
          }
          case 'fileState': {
            if (operation.ready) {
              for (
                let count = 0;
                count < 50 &&
                view().querySelector('[data-inkkit-file-state="loading"]');
                count++
              )
                await settle()
            }
            const nodes = [
              ...view().querySelectorAll('[data-inkkit-file-kind]'),
            ]
            const media = [...view().querySelectorAll('audio, video')]
            result = {
              kinds: nodes.map((node) => node.dataset.inkkitFileKind),
              states: nodes.map((node) => node.dataset.inkkitFileState),
              cards: nodes.map((node) => ({
                role: node.getAttribute('role'),
                tabIndex: node.tabIndex,
                fillsColumn:
                  Math.abs(
                    node.getBoundingClientRect().width -
                      node.parentElement.getBoundingClientRect().width,
                  ) < 1,
                openButtons: node.querySelectorAll('.inkkit-file-open').length,
              })),
              media: media.map((node) => ({
                kind: node.tagName.toLowerCase(),
                controls: node.controls,
                autoplay: node.autoplay,
                source: Boolean(node.getAttribute('src')),
                duration: Number.isFinite(node.duration) ? node.duration : null,
              })),
              widths: [...view().querySelectorAll('.inkkit-image img')].map(
                (node) => Math.round(node.getBoundingClientRect().width),
              ),
              pdfSandbox:
                view().querySelector('iframe')?.getAttribute('sandbox') ?? null,
              pdfTabIndex: view().querySelector('iframe')?.tabIndex ?? null,
              opens: files.events
                .filter((event) => event.operation === 'open')
                .map((event) => event.reference),
              pdfFallback: view().textContent.includes('Open to view this PDF'),
              wikiOpens: files.events.filter(
                (event) => event.operation === 'wikiOpen',
              ).length,
              pending: nodes.filter(
                (node) => node.dataset.inkkitFileState === 'loading',
              ).length,
            }
            break
          }
          case 'fileContextMenu':
            view()
              .querySelector(operation.selector)
              .dispatchEvent(
                new MouseEvent('contextmenu', {
                  bubbles: true,
                  clientX: 12,
                  clientY: 18,
                }),
              )
            result = [...files.events]
            break
          case 'nativeInput': {
            const bridge = window.webkit?.messageHandlers?.nativeInput
            if (!bridge) throw Error('Native input bridge is unavailable')
            let findStarted: number | null = null
            if (operation.find !== undefined) {
              findStarted = performance.now()
              for (let count = 0; count < (operation.findCount ?? 1); count++)
                if (!editor.find(operation.find))
                  throw Error('Native input find failed')
            }
            const target = operation.selector
              ? view().querySelector(operation.selector)
              : activeEditor()
            if (!target) throw Error('Native input target is missing')
            if (operation.focus !== false || operation.find !== undefined) {
              if (operation.selector) target.focus()
              else editor.focus()
            }
            if (document.activeElement !== target)
              throw Error('Editor is not the DOM active element')
            const eventTarget = operation.selector ? view() : target
            const events = []
            const keyToFrame: number[] = []
            const measure = () => {
              const start = performance.now()
              requestAnimationFrame(() =>
                setTimeout(() => keyToFrame.push(performance.now() - start)),
              )
            }
            if (operation.measure)
              target.addEventListener('keydown', measure, true)
            const observe = (event) =>
              events.push({
                type: event.type,
                key: event.key,
                trusted: event.isTrusted,
                inputType: event.inputType ?? null,
                elapsedFromFind:
                  findStarted === null ? null : performance.now() - findStarted,
                selection: selectedText(),
                collapsed: getSelection()?.isCollapsed ?? null,
                anchorOffset: getSelection()?.anchorOffset ?? null,
              })
            const types = [
              'keydown',
              'keyup',
              'beforeinput',
              'input',
              'compositionstart',
              'compositionend',
            ]
            // Controls may consume keys before they bubble to the editor.
            for (const type of types)
              eventTarget.addEventListener(type, observe, true)
            try {
              const native = await bridge.postMessage(operation)
              await settle()
              if (
                operation.compose
                  ? !events.some(
                      (event) =>
                        event.type === 'compositionend' && event.trusted,
                    )
                  : events.filter(
                      (event) => event.type === 'keydown' && event.trusted,
                    ).length !== (operation.keys?.length ?? 1)
              )
                throw Error(
                  operation.compose
                    ? 'No trusted compositionend for the native composition'
                    : 'Trusted DOM keydown count does not match AppKit key batch',
                )
              result = {
                ...native,
                events,
                ...(operation.measure ? { keyToFrame } : {}),
                active:
                  document.activeElement ===
                  (operation.selector
                    ? view().querySelector(operation.selector)
                    : target),
              }
            } finally {
              target.removeEventListener('keydown', measure, true)
              for (const type of types)
                eventTarget.removeEventListener(type, observe, true)
            }
            break
          }
          case 'controlState': {
            const control = view().querySelector(operation.selector)
            if (!control) throw Error('Control is missing')
            result = {
              focused: document.activeElement === control,
              role: control.getAttribute('role'),
              value: control.getAttribute('aria-valuenow'),
              visible:
                getComputedStyle(control).opacity !== '0' &&
                getComputedStyle(control).display !== 'none',
            }
            break
          }
          case 'nativeClipboard': {
            const bridge = window.webkit?.messageHandlers?.nativeClipboard
            if (!bridge) throw Error('Native clipboard bridge is unavailable')
            if (operation.action === 'hostCopy') {
              const exported = await exportClipboard(false)
              result = await bridge.postMessage({
                action: 'write',
                text: exported.text,
                html: exported.html,
              })
            } else if (operation.action === 'hostPaste') {
              result = await bridge.postMessage({ action: 'read' })
              await editor.paste({ text: result.text, html: result.html })
            } else if (operation.action === 'hostPastePlain') {
              result = await bridge.postMessage({ action: 'read' })
              editor.pasteAsPlainText(result.text)
            } else {
              result = await bridge.postMessage({
                action: operation.action,
                text: operation.text,
                html: operation.html,
              })
            }
            break
          }
          case 'domCopy': {
            receivedClipboard = undefined
            activeEditor().dispatchEvent(
              new ClipboardEvent('copy', {
                bubbles: true,
                cancelable: true,
                clipboardData: new DataTransfer(),
              }),
            )
            for (let count = 0; count < 50 && !receivedClipboard; count++)
              await settle()
            if (!receivedClipboard)
              throw Error('Host clipboard callback did not run')
            result = {
              ...receivedClipboard,
              images: receivedClipboard.images.map((item) => ({
                ...item,
                image: portableImage(item.image),
              })),
            }
            break
          }
          case 'fileMode':
            files.setMode(operation.mode ?? 'normal')
            result = true
            break
          case 'fileRelease':
            files.release()
            result = true
            break
          case 'fileEvents':
            result = [...files.events]
            break
          case 'fileAbortCount':
            result = {
              aborted: files.events.filter((event) => event.phase === 'aborted')
                .length,
            }
            break
          case 'startFileOutput':
            pendingFileOutput = (
              operation.kind === 'print' ? printableOutput() : exportClipboard()
            ).then(
              (value) => ({ value }),
              (error) => ({ error }),
            )
            await settle()
            if (!files.started.resolve && !files.started.export)
              throw Error('Held file output did not start')
            result = { pending: true }
            break
          case 'finishFileOutput': {
            if (!pendingFileOutput) throw Error('No file output is pending')
            const completed = await pendingFileOutput
            pendingFileOutput = undefined
            if (completed.error) throw completed.error
            result = completed.value
            break
          }
          case 'fileResize': {
            const image = view().querySelectorAll(
              operation.selector ?? '.inkkit-image img',
            )[operation.occurrence ?? 0]
            const handle = image
              ?.closest('.inkkit-image')
              ?.querySelector(':scope > .inkkit-image-handle')
            if (!handle) throw Error('Resize handle not found')
            const width = image.getBoundingClientRect().width
            const capturePointer = handle.setPointerCapture
            handle.setPointerCapture = () => {}
            handle.dispatchEvent(
              new PointerEvent('pointerdown', {
                bubbles: true,
                pointerId: 1,
                clientX: 0,
              }),
            )
            handle.dispatchEvent(
              new PointerEvent('pointermove', {
                bubbles: true,
                pointerId: 1,
                clientX: operation.width - width,
              }),
            )
            handle.dispatchEvent(
              new PointerEvent(
                operation.cancel ? 'pointercancel' : 'pointerup',
                { bubbles: true, pointerId: 1 },
              ),
            )
            handle.setPointerCapture = capturePointer
            result = capture()
            break
          }
          case 'imageImport':
            images.setMode('import', operation.mode ?? 'normal')
            result = true
            break
          case 'imageExport':
            images.setMode('export', operation.mode ?? 'normal')
            result = true
            break
          case 'startPrintable':
            pendingPrintable = printableOutput(operation.generation).then(
              (value) => ({ value }),
              (error) => ({ error }),
            )
            for (let count = 0; count < 100 && !images.started.export; count++)
              await settle()
            if (!images.started.export)
              throw Error('Held image export did not start')
            result = { pending: true }
            break
          case 'finishPrintable': {
            images.release('export')
            if (!pendingPrintable)
              throw Error('No printable capture is pending')
            const completed = await pendingPrintable
            pendingPrintable = undefined
            if (completed.error) throw completed.error
            result = completed.value
            break
          }
          case 'startImagePaste':
            images.setMode('import', 'hold')
            pendingPaste = editor
              .paste({
                text: operation.html ? 'cancelled text' : '',
                ...(operation.html
                  ? { html: '<p>cancelled text<img src="held" alt="Held"></p>' }
                  : {}),
                images: [
                  {
                    bytes,
                    mimeType: 'image/png',
                    filename: 'held.png',
                    source: 'held',
                  },
                ],
              })
              .then(
                (value) => ({ value }),
                (error) => ({ error }),
              )
            for (let count = 0; count < 100 && !images.started.import; count++)
              await settle()
            if (!images.started.import)
              throw Error('Held image import did not start')
            result = { pending: true }
            break
          case 'cancelPendingImports':
            editor.cancelPendingImports(operation.generation)
            result = capture()
            break
          case 'releaseImageImport':
            images.release('import')
            result = true
            break
          case 'finishImagePaste': {
            if (operation.release !== false) images.release('import')
            if (!pendingPaste) throw Error('No image paste is pending')
            const completed = await pendingPaste
            pendingPaste = undefined
            if (completed.error) throw completed.error
            result = capture()
            break
          }
          case 'editable':
            result = editor.setEditable(operation.editable)
            break
          case 'textInput':
            result = editor.setTextInputPreferences(operation.preferences ?? {})
            break
          case 'commandState':
            result = JSON.parse(
              JSON.stringify(editor.commandState(operation.generation)),
            )
            break
          case 'setDiagnosticsEnabled':
            editor.setDiagnosticsEnabled(operation.enabled)
            result = true
            break
          case 'diagnosticReport': {
            const report = editor.diagnosticReport()
            result = { report, serialized: JSON.stringify(report) }
            break
          }
          case 'inputAttributes': {
            const surface = activeEditor()
            result = {
              spellcheck: surface.getAttribute('spellcheck'),
              autocorrect: surface.getAttribute('autocorrect'),
              autocapitalize: surface.getAttribute('autocapitalize'),
              readOnly:
                surface instanceof HTMLTextAreaElement
                  ? surface.readOnly
                  : null,
              ariaReadOnly: surface.getAttribute('aria-readonly'),
              contenteditable: surface.getAttribute('contenteditable'),
              focused: document.activeElement === surface,
            }
            break
          }
          case 'composition':
            activeEditor().dispatchEvent(
              new CompositionEvent(
                operation.active ? 'compositionstart' : 'compositionend',
                { bubbles: true },
              ),
            )
            result = true
            break
          case 'insertPrintable': {
            editor.insertText(
              operation.text,
              operation.generation ?? generation,
            )
            const sourceSnapshot = editor.snapshot()
            result = {
              ...(await printableOutput(operation.generation)),
              sourceSnapshot,
            }
            break
          }
          case 'printable':
            result = await printableOutput(operation.generation)
            break
          case 'dom':
            result = inspectDOM(operation.selector)
            break
          case 'domKeyDown': {
            const target = view().querySelector(operation.selector)
            if (!target)
              throw Error(`Keyboard target not found: ${operation.selector}`)
            target.focus()
            target.dispatchEvent(
              new KeyboardEvent('keydown', {
                key: operation.key,
                code: operation.code ?? '',
                bubbles: true,
                cancelable: true,
              }),
            )
            result = inspectDOM(operation.selector)
            break
          }
          case 'taskMarkerClick': {
            const target = view().querySelector(operation.selector)
            if (!target) throw Error(`Task not found: ${operation.selector}`)
            const rect = target.getBoundingClientRect()
            const marker = getComputedStyle(target, '::before')
            const options = {
              bubbles: true,
              cancelable: true,
              button: 0,
              clientX:
                rect.left +
                parseFloat(marker.left) +
                parseFloat(marker.width) / 2,
              clientY:
                rect.top +
                parseFloat(marker.top) +
                parseFloat(marker.height) / 2,
            }
            const prevented = !target.dispatchEvent(
              new MouseEvent('mousedown', options),
            )
            target.dispatchEvent(new MouseEvent('mouseup', options))
            target.dispatchEvent(new MouseEvent('click', options))
            result = { prevented, ...editor.textSnapshot() }
            break
          }
          case 'click': {
            const target = view().querySelector(operation.selector)
            if (!target)
              throw Error(`Click target not found: ${operation.selector}`)
            target.click()
            result = inspectDOM(operation.selector)
            break
          }
          case 'setCommentsVisible':
            editor.setCommentsVisible(operation.visible)
            result = capture()
            break
          case 'setKeymap':
            editor.setKeymap(operation.bindings)
            result = true
            break
          case 'capture':
            result = capture()
            break
          case 'find':
            editor.find(operation.text, operation.generation)
            await settle()
            result = selectedText()
            break
          case 'editingMode':
            result = editor.setEditingMode(operation.mode, operation.generation)
            break
          case 'replaceSource':
            result = editor.replaceSource(
              operation.text ??
                valueAt(results[operation.sourceName], operation.path),
              operation.generation,
            )
            break
          case 'removeDOM': {
            const target = view().querySelector(operation.selector)
            if (!target)
              throw Error(`DOM target not found: ${operation.selector}`)
            target.remove()
            await settle()
            result = capture()
            break
          }
          case 'formattedInput': {
            const target = activeEditor()
            if (target instanceof HTMLTextAreaElement)
              throw Error(
                'Formatted input requires the contenteditable surface',
              )
            target.focus()
            // Exercise WebKit's DOM input path, including its mutation observer.
            result = document.execCommand('insertText', false, operation.text)
            await settle()
            break
          }
          case 'sourceInput': {
            const target = activeEditor()
            if (!(target instanceof HTMLTextAreaElement))
              throw Error('Source input requires the source textarea')
            target.focus()
            target.dispatchEvent(
              new InputEvent('beforeinput', {
                bubbles: true,
                inputType: operation.inputType ?? 'insertText',
                data: operation.text ?? null,
                isComposing: operation.composing ?? false,
              }),
            )
            if (operation.value !== undefined) target.value = operation.value
            else
              target.setRangeText(
                operation.text,
                target.selectionStart,
                target.selectionEnd,
                'end',
              )
            target.dispatchEvent(
              new InputEvent('input', {
                bubbles: true,
                inputType: operation.inputType ?? 'insertText',
                data: operation.text ?? null,
                isComposing: operation.composing ?? false,
              }),
            )
            result = true
            break
          }
          case 'sourceState': {
            const target = activeEditor()
            if (!(target instanceof HTMLTextAreaElement))
              throw Error('Source state requires the source textarea')
            result = {
              text: target.value,
              start: target.selectionStart,
              end: target.selectionEnd,
              focused: document.activeElement === target,
              scrollTop: target.scrollTop,
              scrollLeft: target.scrollLeft,
              clientHeight: target.clientHeight,
              scrollHeight: target.scrollHeight,
              lineHeight: getComputedStyle(target).lineHeight,
            }
            break
          }
          case 'selectSourceRange': {
            const target = activeEditor()
            if (!(target instanceof HTMLTextAreaElement))
              throw Error('Source selection requires the source textarea')
            target.focus()
            target.setSelectionRange(
              operation.from,
              operation.to ?? operation.from,
            )
            if (operation.scrollTop !== undefined)
              target.scrollTop = operation.scrollTop
            result = selectedText()
            break
          }
          case 'acknowledgeError': {
            const diagnostics = window.interopErrors ?? []
            if (
              !diagnostics.length ||
              diagnostics.some(
                (error) =>
                  error.code !== operation.code ||
                  error.message !== operation.message,
              )
            )
              throw Error(
                `Unexpected diagnostics: ${JSON.stringify(diagnostics)}`,
              )
            result = diagnostics
            window.interopErrors = []
            window.lastError = undefined
            window.lastErrorCode = undefined
            break
          }
          case 'surface': {
            const source = document.querySelector('textarea.inkkit-plain')
            const formatted = view()?.parentElement
            result = {
              sourceHidden: source?.hidden,
              sourceDisplay: source ? getComputedStyle(source).display : null,
              formattedHidden: formatted?.hidden,
              formattedDisplay: formatted
                ? getComputedStyle(formatted).display
                : null,
            }
            break
          }
          case 'sourceViewport': {
            const target = activeEditor()
            if (!(target instanceof HTMLTextAreaElement))
              throw Error('Source viewport requires the source textarea')
            const style = getComputedStyle(target)
            // Textarea selections do not expose caret geometry.
            const mirror = document.createElement('div')
            for (const property of [
              'font-family',
              'font-size',
              'font-weight',
              'font-style',
              'font-stretch',
              'font-variant',
              'line-height',
              'letter-spacing',
              'word-spacing',
              'text-indent',
              'direction',
              'tab-size',
              'padding',
              'box-sizing',
            ])
              mirror.style.setProperty(
                property,
                style.getPropertyValue(property),
              )
            Object.assign(mirror.style, {
              position: 'absolute',
              visibility: 'hidden',
              left: '-10000px',
              top: '0',
              width: `${target.clientWidth}px`,
              whiteSpace: 'pre-wrap',
              overflowWrap: 'break-word',
            })
            mirror.append(
              document.createTextNode(
                target.value.slice(0, target.selectionStart),
              ),
            )
            const caret = document.createElement('span')
            caret.textContent =
              target.value.slice(target.selectionStart) || '\u200b'
            mirror.append(caret)
            document.body.append(mirror)
            try {
              const caretRect =
                caret.getClientRects()[0] ?? caret.getBoundingClientRect()
              const caretTop =
                caretRect.top - mirror.getBoundingClientRect().top
              result = {
                caretTop,
                caretBottom: caretTop + caretRect.height,
                scrollTop: target.scrollTop,
                clientHeight: target.clientHeight,
                inView:
                  caretTop >= target.scrollTop &&
                  caretTop + caretRect.height <=
                    target.scrollTop + target.clientHeight,
              }
            } finally {
              mirror.remove()
            }
            break
          }
          case 'sourceScroll': {
            const target = activeEditor()
            if (!(target instanceof HTMLTextAreaElement))
              throw Error('Source scroll requires the source textarea')
            target.scrollTop = operation.top
            if (operation.left !== undefined) target.scrollLeft = operation.left
            result = { top: target.scrollTop, left: target.scrollLeft }
            break
          }
          case 'activeKeyDown': {
            const event = new KeyboardEvent('keydown', {
              key: operation.key,
              code: operation.code ?? '',
              metaKey: operation.metaKey ?? false,
              ctrlKey: operation.ctrlKey ?? false,
              shiftKey: operation.shiftKey ?? false,
              bubbles: true,
              cancelable: true,
            })
            activeEditor().dispatchEvent(event)
            result = { prevented: event.defaultPrevented }
            break
          }
          case 'undo':
            result = editor.undo(operation.generation)
            break
          case 'redo':
            result = editor.redo(operation.generation)
            break
          case 'replace':
            result = editor.replace(
              operation.search,
              operation.replacement,
              operation.generation,
            )
            break
          case 'replaceAll':
            result = editor.replaceAll(
              operation.search,
              operation.replacement,
              operation.generation,
            )
            break
          case 'headings':
            result = editor.headings(operation.generation)
            break
          case 'navigateHeading':
            result = editor.navigateHeading(
              operation.entry ??
                JSON.parse(
                  JSON.stringify(
                    results[operation.sourceName]?.[operation.index ?? 0],
                  ),
                ),
            )
            break
          case 'insertText':
            result = editor.insertText(
              operation.text,
              operation.generation ?? generation,
            )
            break
          case 'format':
            result = editor.format(
              operation.command,
              operation.options,
              operation.generation,
            )
            break
          case 'table':
            result = editor.table(
              operation.command,
              operation.options,
              operation.generation,
            )
            break
          case 'tableCells':
            result = [...view().querySelectorAll('table')].map((table) =>
              [...table.querySelectorAll('tr')].map((row) =>
                [...row.querySelectorAll('th,td')].map((cell) => ({
                  text: cell.textContent,
                  html: cell.innerHTML,
                  alignment: cell.getAttribute('style'),
                })),
              ),
            )
            break
          case 'domPaste': {
            const clipboardData = new DataTransfer()
            for (const [type, text] of Object.entries(operation.types))
              clipboardData.setData(type, String(text))
            const event = new ClipboardEvent('paste', {
              clipboardData,
              bubbles: true,
              cancelable: true,
            })
            activeEditor().dispatchEvent(event)
            await settle()
            result = { prevented: event.defaultPrevented, ...capture() }
            break
          }
          case 'keyDown':
            result = editor.keyDown(
              {
                key: operation.key,
                code: operation.code,
                metaKey: operation.metaKey,
                ctrlKey: operation.ctrlKey,
                altKey: operation.altKey,
                shiftKey: operation.shiftKey,
              },
              operation.generation ?? generation,
            )
            break
          case 'pasteExport': {
            const exported = results[operation.sourceName]
            if (!exported)
              throw Error(`Clipboard result not found: ${operation.sourceName}`)
            if (exported.images?.length)
              throw Error('pasteExport requires an image-free fixture')
            await editor.paste({
              text: exported.text,
              html: exported.html,
              ...(operation.markdown ? { markdown: exported.markdown } : {}),
            })
            result = capture()
            break
          }
          case 'paste':
            await editor.paste(operation.input)
            result = capture()
            break
          case 'snapshot':
            result = editor.snapshot(operation.generation)
            break
          case 'save':
            saved = editor.snapshot()
            result = saved
            break
          case 'reopen':
            if (!saved && operation.source === undefined)
              throw Error('Reopen requires a saved snapshot or explicit source')
            result = load(
              operation.source ??
                (saved.format === 'rtf' ? saved.document : saved.text),
              operation.format ?? saved?.format ?? documentFormat,
              operation.documentId ?? documentId,
            )
            break
          case 'load':
            result = load(
              operation.source ?? '',
              operation.format ?? documentFormat,
              operation.documentId ?? documentId,
            )
            break
          case 'reload':
            editor.reloadDocument(
              documentInput(
                operation.source,
                operation.format ?? documentFormat,
              ),
            )
            documentFormat = operation.format ?? documentFormat
            result = capture()
            break
          case 'export':
            result = await exportClipboard(operation.all ?? true)
            break
          case 'insertFootnote':
            result = editor.insertFootnote(operation.label)
            break
          case 'navigateFootnote':
            result = editor.navigateFootnote(operation.target)
            break
          case 'editReferenceDefinition':
            result = editor.editReferenceDefinition(
              operation.label,
              operation.destination,
              operation.title,
            )
            break
          case 'assert': {
            const actual = valueAt(
              operation.name ? results[operation.name] : capture(),
              operation.path,
            )
            const expected = operation.equalsFrom
              ? valueAt(
                  results[operation.equalsFrom.name],
                  operation.equalsFrom.path,
                )
              : operation.equals
            if (
              ('equals' in operation || operation.equalsFrom) &&
              JSON.stringify(actual) !== JSON.stringify(expected)
            )
              throw Error(
                `Expected ${operation.path} to equal ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
              )
            if (
              'includes' in operation &&
              !actual?.includes(operation.includes)
            )
              throw Error(
                `Expected ${operation.path} to include ${JSON.stringify(operation.includes)}, got ${JSON.stringify(actual)}`,
              )
            if ('excludes' in operation && actual?.includes(operation.excludes))
              throw Error(
                `Expected ${operation.path} to exclude ${JSON.stringify(operation.excludes)}, got ${JSON.stringify(actual)}`,
              )
            if ('truthy' in operation && Boolean(actual) !== operation.truthy)
              throw Error(
                `Expected ${operation.path} truthiness to equal ${operation.truthy}, got ${JSON.stringify(actual)}`,
              )
            result = { passed: true, actual }
            break
          }
          default:
            throw Error(`Unknown operation: ${operation.op}`)
        }
        await settle()
        if (operation.expectedError) {
          const error = Error(
            `Expected error ${operation.expectedError} was not raised`,
          )
          error.code = 'harness-expected-error-missing'
          throw error
        }
        if (operation.name && operation.op !== 'assert')
          results[operation.name] = result ?? null
        steps.push({
          index,
          operation: operation.op,
          passed: true,
          result: result ?? null,
        })
      } catch (error) {
        const expected =
          operation.expectedError &&
          error.code !== 'harness-expected-error-missing' &&
          (error.code === operation.expectedError ||
            error.message.includes(operation.expectedError))
        const failure = { code: error.code ?? null, message: error.message }
        if (operation.name && operation.op !== 'assert')
          results[operation.name] = failure
        steps.push({
          index,
          operation: operation.op,
          passed: Boolean(expected),
          error: failure,
        })
        if (!expected) break
      }
    }
    let final
    try {
      final = capture()
    } catch (error) {
      final = { error: error.message, code: error.code ?? null }
    }
    return {
      passed: steps.every((step) => step.passed) && !final.error,
      steps,
      results,
      final,
    }
  },
}
const runScenario = window.interop.run
window.interop.run = (input) =>
  withHistoryClock(input.historyClock, (historyBoundary) =>
    runScenario(input, historyBoundary),
  )
window.interop.measure = async (
  configuration,
  document,
  minimalPreviewsDisabled = true,
) => {
  await editor.destroy()
  images.dispose()
  files.dispose()
  const start = performance.now()
  editor = await mountEditor(configuration, true)
  const mounted = performance.now()
  const text =
    document === 'large'
      ? '# Large\n\n' +
        Array.from(
          { length: 1000 },
          (_, i) =>
            `Paragraph ${i}: A😀B é 中文 ${'ordinary text '.repeat(8)}\n\n`,
        ).join('') +
        'Final sentinel.\n'
      : document === 'mixed'
        ? '# Mixed\n\n' +
          Array.from(
            { length: 120 },
            (_, i) =>
              `## Section ${i}\n\nBody ${i} **bold** [link][shared].\n\n\x60\x60\x60typescript\nconst value${i} = ${i};\n\x60\x60\x60\n\n| Key | Value |\n| --- | --- |\n| item | ${i} |\n\n${i < 4 ? `\x60\x60\x60mermaid\nflowchart LR\nA${i} --> B${i}\n\x60\x60\x60\n\n` : ''}${i < 8 ? '![[Photo|80]]\n\n' : ''}`,
          ).join('') +
          '[shared]: https://example.com\n\nFinal sentinel.\n'
        : fixtures.everyday.text
  load(text)
  const loaded = performance.now()
  const previews = [
    ...view().querySelectorAll<HTMLElement>('.inkkit-mermaid-preview'),
  ]
  for (const preview of previews) {
    preview.scrollIntoView({ block: 'center' })
    for (let i = 0; i < 300 && !preview.dataset.state; i++)
      await new Promise((resolve) => setTimeout(resolve, 20))
    if (!preview.dataset.state)
      throw Error('Performance diagram did not settle')
  }
  const expectedPreviews =
    document === 'mixed' &&
    (configuration === 'rich' || !minimalPreviewsDisabled)
      ? 4
      : 0
  if (
    previews.length !== expectedPreviews ||
    previews.some((preview) => preview.dataset.state !== 'ready')
  )
    throw Error('Performance preview count or readiness is incorrect')
  await new Promise(requestAnimationFrame)
  const settled = performance.now()
  const readable = editor.textSnapshot()
  const range = { snapshotId: readable.snapshotId, from: 2, to: 2 }
  editor.selectTextRange(range, { focus: false, reveal: false })
  const edits = []
  for (let i = 0; i < 10; i++) {
    const began = performance.now()
    editor.insertText('x', generation)
    edits.push(performance.now() - began)
  }
  const captureStart = performance.now()
  const snapshot = editor.snapshot()
  const snapshotMs = performance.now() - captureStart
  if (snapshot.text !== text.replace(/^# (.{2})/, '# $1' + 'x'.repeat(10)))
    throw Error('Performance editing changed unrelated authored source')
  if (document !== 'everyday' && !snapshot.text.includes('Final sentinel.'))
    throw Error('Performance document lost its final sentinel')
  if (document === 'mixed' && !snapshot.text.includes('const value119 = 119;'))
    throw Error('Performance document lost authored code')
  const result = {
    initialReadyMs,
    mountMs: mounted - start,
    loadMs: loaded - mounted,
    renderReadyMs: settled - loaded,
    editMs: edits,
    snapshotMs,
    sourceBytes: new TextEncoder().encode(text).length,
    errors: window.interopErrors ?? [],
    diagramCount: view().querySelectorAll('.inkkit-mermaid-preview').length,
  }
  if (result.errors.length)
    throw Error(
      `Performance consumer reported errors: ${JSON.stringify(result.errors)}`,
    )
  await editor.destroy()
  files.dispose()
  images.dispose()
  return result
}
window.initialReadyMs = initialReadyMs
window.ready = true
