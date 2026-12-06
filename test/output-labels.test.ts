import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/kit/prose/state'
import { ctxOf } from './editor-access'
import {
  InkKitEditor,
  type EditorLabels,
  type FileAdapter,
  type ImageAdapter,
} from '../src/index'
import { defaultLabels } from '../src/labels'
import { registerDiagram } from '../src/mermaid'
import { renderPele } from '../src/pele'

const events = { changed() {}, openLink() {}, copy() {} }
const input = { documentId: 'labels', generation: 1, format: 'md' as const }
const originalURL = URL
const renderer = { render: vi.fn<(source: string) => Promise<string>>() }
const pixel =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const svg = '<svg viewBox="0 0 100 50"><text x="5" y="20">Diagram</text></svg>'

// Every label becomes a marker that shares no text with the default, keeping its placeholders.
const marked: EditorLabels = Object.fromEntries(
  Object.entries(defaultLabels).map(([key, value]) => [
    key,
    value.replace(/\{\w+\}|[^{}]+/g, (part) =>
      part.startsWith('{') ? part : `«${key}»`,
    ),
  ]),
) as unknown as EditorLabels

const files: FileAdapter = {
  async resolve(reference) {
    return reference.reference.endsWith('.pdf')
      ? { kind: 'pdf', url: 'private://file', label: 'Report' }
      : { kind: 'missing', label: 'Gone' }
  },
}

beforeEach(() => {
  renderer.render.mockReset().mockResolvedValue(svg)
  registerDiagram((source) => renderer.render(source))
  vi.stubGlobal(
    'URL',
    class extends originalURL {
      static createObjectURL = vi.fn(() => 'blob:inkkit-diagram-test')
      static revokeObjectURL = vi.fn()
    },
  )
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 1
      naturalHeight = 1
      onload?: () => void
      set src(_value: string) {
        queueMicrotask(() => this.onload?.())
      }
    },
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    fillStyle: '',
  } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(pixel)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  registerDiagram(renderPele)
})

const images: ImageAdapter = {
  presentation: () => undefined,
  async importImage() {
    return { reference: 'unused' }
  },
  async exportImage() {
    throw new Error('offline')
  },
}

async function mount(
  labels?: Partial<EditorLabels>,
  adapters: { images?: ImageAdapter; files?: FileAdapter } = { images },
) {
  const root = document.createElement('div')
  document.body.append(root)
  const editor = await InkKitEditor.mount(root, events, { labels, ...adapters })
  return {
    editor,
    root,
    async destroy() {
      await editor.destroy()
      root.remove()
    },
  }
}

const diagram = '```mermaid\nflowchart LR\nA --> B\n```'
const pictures = `![](missing.png)\n\n![Photo](missing.png)\n\n${diagram}`
const cards = '![[gone.txt]]\n\n![[report.pdf]]'

const english = [
  'Mermaid diagram',
  'Diagram unavailable',
  'image unavailable',
  'could not be rendered',
  'source is printed',
  '[File:',
  '[PDF:',
  '[Image:',
]
const expectNoEnglish = (...outputs: string[]) => {
  for (const output of outputs)
    for (const phrase of english) expect(output).not.toContain(phrase)
}

test('copied images and diagrams take their text from labels', async () => {
  const { editor, destroy } = await mount(marked)
  try {
    editor.loadDocument({ ...input, text: pictures })
    const copy = await editor.clipboardSnapshot()
    expectNoEnglish(copy.text, copy.html)
    expect(copy.text).toContain('«imageFallbackName»')
    expect(copy.text).toContain('«imageUnavailable»')
    expect(copy.html).toContain('«diagramImageAlt»')
    const printed = await editor.printableSnapshot().catch((error) => error)
    expect(printed.code).toBe('image-unavailable')
  } finally {
    await destroy()
  }
})

test('copied and printed file descriptions and diagram alt text take their text from labels', async () => {
  const { editor, destroy } = await mount(marked, { files })
  try {
    editor.loadDocument({ ...input, text: `${cards}\n\n${diagram}` })
    const copy = await editor.clipboardSnapshot()
    const printed = await editor.printableSnapshot()
    expectNoEnglish(copy.text, copy.html, printed.html)
    expect(copy.text).toContain('«fileDescriptionMissing»')
    expect(copy.text).toContain('«fileDescription»')
    expect(printed.html).toContain('«fileDescriptionMissing»')
    expect(printed.html).toContain('«printedDiagramAlt»')
  } finally {
    await destroy()
  }
})

test('a failed diagram copy and print use the diagram labels', async () => {
  const { editor, destroy } = await mount(marked)
  try {
    renderer.render.mockRejectedValue(new Error('Parse failed'))
    editor.loadDocument({ ...input, text: diagram })
    const copy = await editor.clipboardSnapshot()
    expect(copy.html).toContain('«diagramUnavailable» Parse failed')
    const printed = await editor.printableSnapshot()
    expect(printed.html).toContain('Parse failed «diagramSourcePrinted»')
    renderer.render.mockRejectedValue('no message')
    const fallback = await editor.printableSnapshot()
    expect(fallback.html).toContain(
      '«diagramNotRendered» «diagramSourcePrinted»',
    )
    expectNoEnglish(fallback.html)
  } finally {
    await destroy()
  }
})

test('a host that sets no new label keeps the English', async () => {
  const plain = await mount()
  const withFiles = await mount(undefined, { files })
  try {
    plain.editor.loadDocument({ ...input, text: pictures })
    const copy = await plain.editor.clipboardSnapshot()
    expect(copy.text).toContain('[Image: image unavailable]')
    expect(copy.text).toContain('[Photo: image unavailable]')
    expect(copy.html).toContain('alt="Mermaid diagram: flowchart LR\nA --> B"')
    withFiles.editor.loadDocument({ ...input, text: `${cards}\n\n${diagram}` })
    const cardCopy = await withFiles.editor.clipboardSnapshot()
    expect(cardCopy.text).toContain('[File: Gone (unavailable)]')
    expect(cardCopy.text).toContain('[PDF: Report]')
    const printed = await withFiles.editor.printableSnapshot()
    expect(printed.html).toContain('alt="Mermaid diagram"')
    renderer.render.mockRejectedValue('no message')
    withFiles.editor.loadDocument({
      ...input,
      generation: 2,
      text: '```mermaid\nflowchart LR\nB --> C\n```',
    })
    expect((await withFiles.editor.printableSnapshot()).html).toContain(
      'This diagram could not be rendered. The source is printed below.',
    )
  } finally {
    await plain.destroy()
    await withFiles.destroy()
  }
})

test('a copied diagram pastes as source into an editor with other labels, and with default labels', async () => {
  const source = 'flowchart LR\nA --> B'
  const text = `\`\`\`mermaid\n${source}\n\`\`\`\n`
  for (const [from, to] of [
    [{ diagramImageAlt: 'Schéma : {source}' }, { diagramImageAlt: 'Other' }],
    [undefined, undefined],
    [{ diagramImageAlt: 'Schéma : {source}' }, undefined],
  ] as const) {
    const a = await mount(from)
    const b = await mount(to)
    try {
      a.editor.loadDocument({ ...input, text })
      const copy = await a.editor.clipboardSnapshot()
      b.editor.loadDocument({ ...input, text: '' })
      await b.editor.paste({ text: copy.text, html: copy.html })
      expect(b.editor.snapshot().text).toBe(text)
    } finally {
      await a.destroy()
      await b.destroy()
    }
  }
})

test('typing in a diagram block keeps one live region, announced only after a pause, with the diagnostic as its description', async () => {
  const { editor, root, destroy } = await mount()
  try {
    renderer.render.mockRejectedValue(new Error('Parse error\nA -->\n-----^'))
    editor.loadDocument({ ...input, text: '```mermaid\nflowchart LR\n```' })
    vi.useFakeTimers()
    const view = ctxOf(editor).get(editorViewCtx)
    const end = () => view.state.doc.firstChild!.nodeSize - 1
    for (const character of 'abcdef') {
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(view.state.doc, end()))
          .insertText(character),
      )
      await vi.advanceTimersByTimeAsync(100)
      const regions = root.querySelectorAll('.inkkit-diagram-status')
      expect(regions.length).toBeLessThanOrEqual(1)
      expect(regions[0]?.textContent ?? '').toBe('')
    }
    await vi.advanceTimersByTimeAsync(1000)
    const regions = root.querySelectorAll('.inkkit-diagram-status')
    expect(regions).toHaveLength(1)
    const region = regions[0]!
    expect(region.getAttribute('role')).toBe('status')
    expect(region.firstElementChild?.textContent).toBe('Diagram unavailable')
    const description = root.querySelector(
      `#${region.getAttribute('aria-describedby')}`,
    )!
    expect(description.textContent).toBe('Parse error\nA -->')
    expect(
      root.querySelector('.inkkit-mermaid-preview')!.hasAttribute('role'),
    ).toBe(false)
  } finally {
    vi.useRealTimers()
    await destroy()
  }
})
