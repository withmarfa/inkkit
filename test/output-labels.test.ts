import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { AllSelection, TextSelection } from '@milkdown/kit/prose/state'
import { ctxOf } from './editor-access'
import {
  InkKitEditor,
  InkKitError,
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
  adapters: {
    images?: ImageAdapter
    files?: FileAdapter
    editable?: boolean
  } = { images },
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
    const described = await editor.printableSnapshot(1, {
      missingImages: 'describe',
    })
    expectNoEnglish(described.html)
    expect(described.html).toContain('«imageFallbackName»«imageUnavailable»')
    expect(described.html).toContain('Photo«imageUnavailable»')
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
    expect(copy.html).toContain(
      'alt="Mermaid diagram: flowchart LR\nA --&gt; B"',
    )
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

const bytes = new Uint8Array([1, 2, 3])

const failingImport = (code?: 'image-unavailable'): ImageAdapter => ({
  ...images,
  importImage: async () => {
    throw new InkKitError(code ?? 'image-unavailable', 'Store unavailable')
  },
})

test('a pasted image that cannot be imported leaves the label text in the saved document', async () => {
  for (const [labels, expected, fallback] of [
    [
      { imageUnavailable: '«{alt}» indisponible', imageFallbackName: 'Figure' },
      ['«Photo» indisponible', '«Figure» indisponible'],
      'Figure',
    ],
    [
      undefined,
      ['[Photo: image unavailable]', '[Image: image unavailable]'],
      '',
    ],
  ] as const) {
    const { editor, destroy } = await mount(labels, {
      images: failingImport(),
    })
    try {
      editor.loadDocument({ ...input, text: '' })
      await editor.paste({
        text: '',
        images: [
          { bytes, mimeType: 'image/png', filename: 'Photo' },
          { bytes: new Uint8Array([4]), mimeType: 'image/png' },
        ],
      })
      const saved = editor.snapshot().text
      for (const text of expected) expect(saved).toContain(text)
      expect(saved).not.toContain(fallback ? 'Image' : 'Figure')
    } finally {
      await destroy()
    }
  }
})

test('a pasted web image without alt text and one that cannot be imported use the fallback name', async () => {
  const { editor, destroy } = await mount(
    { imageUnavailable: '«{alt}» indisponible', imageFallbackName: 'Figure' },
    { images: failingImport() },
  )
  try {
    editor.loadDocument({ ...input, text: '' })
    await editor.paste({
      text: '',
      html: '<p><img src="captured"></p>',
      images: [{ bytes, mimeType: 'image/png' }],
    })
    const saved = editor.snapshot().text
    expect(saved).toContain('«Figure» indisponible')
    expect(saved).not.toContain('Image')
  } finally {
    await destroy()
  }
})

test('with no image adapter a pasted image is still refused when its placeholder carries custom labels', async () => {
  const { editor, destroy } = await mount(
    { imageUnavailable: '«{alt}» indisponible', imageFallbackName: 'Figure' },
    { files },
  )
  try {
    editor.loadDocument({ ...input, text: 'Start\n' })
    const before = editor.snapshot()
    await expect(
      editor.paste({ text: '', images: [{ bytes, mimeType: 'image/png' }] }),
    ).rejects.toMatchObject({ code: 'image-unsupported' })
    expect(editor.snapshot()).toEqual(before)
  } finally {
    await destroy()
  }
})

function copyEvent(): { event: Event; data: Record<string, string> } {
  const data: Record<string, string> = {}
  const event = new Event('copy', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: {
      setData: (type: string, value: string) => (data[type] = value),
      getData: (type: string) => data[type] ?? '',
    },
  })
  return { event, data }
}

test('copying an image without alt text, with no clipboard event, uses the fallback name in both modes', async () => {
  const { editor, root, destroy } = await mount({
    imageFallbackName: 'Figure',
    imageUnavailable: '«{alt}» indisponible',
  })
  try {
    editor.loadDocument({ ...input, text: 'Before\n\n![](a.png)\n' })
    const view = ctxOf(editor).get(editorViewCtx)
    view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)))
    const formatted = copyEvent()
    view.dom.dispatchEvent(formatted.event)
    expect(formatted.data['text/plain']).toContain('Figure')
    expect(formatted.data['text/plain']).not.toContain('Image')
    editor.setEditingMode('source')
    const textarea = root.querySelector('textarea')!
    textarea.setSelectionRange(0, textarea.value.length)
    const source = copyEvent()
    textarea.dispatchEvent(source.event)
    expect(source.data['text/plain']).toContain('Figure')
    expect(source.data['text/plain']).not.toContain('Image')
  } finally {
    await destroy()
  }
})

const failing = new Error('Parse error\nA -->\n-----^')
const blocks = (count: number) =>
  Array.from(
    { length: count },
    (_, index) => `\`\`\`mermaid\nflowchart LR\nA${index} --> B\n\`\`\``,
  ).join('\n\n')
const regionsOf = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLElement>('.inkkit-diagram-status'),
]

function typeInBlock(view: ReturnType<typeof viewOf>, index: number) {
  let found = -1
  let position = 0
  view.state.doc.descendants((node, pos) => {
    if (node.type.name === 'code_block' && ++found === index)
      position = pos + node.nodeSize - 1
    return false
  })
  view.dispatch(
    view.state.tr
      .setSelection(TextSelection.create(view.state.doc, position))
      .insertText('x'),
  )
}
const viewOf = (editor: InkKitEditor) => ctxOf(editor).get(editorViewCtx)

// Counts every write to a region, which a screen reader would hear again.
function writes(region: HTMLElement): { count: () => number } {
  let total = 0
  const observer = new MutationObserver((records) => (total += records.length))
  observer.observe(region, {
    subtree: true,
    childList: true,
    characterData: true,
  })
  return {
    count: () => {
      total += observer.takeRecords().length
      return total
    },
  }
}

test('each diagram block has its own live region, empty before the first error, speaking only the short label', async () => {
  const { editor, root, destroy } = await mount()
  try {
    renderer.render.mockRejectedValue(failing)
    vi.useFakeTimers()
    editor.loadDocument({ ...input, text: blocks(2) })
    const created = regionsOf(root)
    expect(created).toHaveLength(2)
    expect(created.map((region) => region.textContent)).toEqual(['', ''])
    await vi.advanceTimersByTimeAsync(2000)
    expect(regionsOf(root).map((region) => region.textContent)).toEqual([
      '',
      '',
    ])
    const view = viewOf(editor)
    const [first, second] = created as [HTMLElement, HTMLElement]
    const untouched = writes(second)
    for (let typed = 0; typed < 3; typed++) {
      typeInBlock(view, 0)
      await vi.advanceTimersByTimeAsync(100)
      expect(first.textContent).toBe('')
    }
    await vi.advanceTimersByTimeAsync(1000)
    expect(regionsOf(root)).toEqual(created)
    expect(first.getAttribute('role')).toBe('status')
    expect(first.textContent).toBe('Diagram unavailable')
    expect(second.textContent).toBe('')
    expect(untouched.count()).toBe(0)
    const preview = root.querySelector('.inkkit-mermaid-preview')!
    expect(preview.hasAttribute('role')).toBe(false)
    const description = root.querySelector(
      `#${preview.getAttribute('aria-describedby')}`,
    )!
    expect(description.textContent).toBe('Parse error\nA -->')
    expect(first.contains(description)).toBe(false)
    expect(description.closest('[aria-live]')).toBeNull()
  } finally {
    vi.useRealTimers()
    await destroy()
  }
})

test('a change to one block leaves the other regions alone, and a block inserted above keeps each region with its own block', async () => {
  const { editor, root, destroy } = await mount()
  try {
    renderer.render.mockRejectedValue(failing)
    vi.useFakeTimers()
    editor.loadDocument({ ...input, text: blocks(2) })
    await vi.advanceTimersByTimeAsync(2000)
    const view = viewOf(editor)
    const [first, second] = regionsOf(root) as [HTMLElement, HTMLElement]
    typeInBlock(view, 1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(second.textContent).toBe('Diagram unavailable')
    const quiet = writes(second)
    const firstWrites = writes(first)
    const code = view.state.schema.nodes.code_block!
    view.dispatch(
      view.state.tr.insert(
        0,
        code.create(
          { language: 'mermaid' },
          view.state.schema.text('graph TD'),
        ),
      ),
    )
    await vi.advanceTimersByTimeAsync(1000)
    const regions = regionsOf(root)
    expect(regions).toHaveLength(3)
    expect(regions).toContain(first)
    expect(regions).toContain(second)
    expect(regions[2]!.textContent).toBe('Diagram unavailable')
    expect(quiet.count()).toBe(0)
    expect(firstWrites.count()).toBe(0)
    typeInBlock(view, 2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(quiet.count()).toBe(0)
  } finally {
    vi.useRealTimers()
    await destroy()
  }
})

test('a block that goes from error to rendered while the user edits announces the rendered label once, and later successes stay silent', async () => {
  const { editor, root, destroy } = await mount({
    diagramErrorAnnouncement: 'Erreur',
    diagramRendered: 'Rendu',
  })
  try {
    renderer.render.mockRejectedValue(failing)
    vi.useFakeTimers()
    editor.loadDocument({ ...input, text: blocks(1) })
    await vi.advanceTimersByTimeAsync(2000)
    const view = viewOf(editor)
    const [region] = regionsOf(root) as [HTMLElement]
    typeInBlock(view, 0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(region.textContent).toBe('Erreur')
    renderer.render.mockResolvedValue(svg)
    typeInBlock(view, 0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(region.textContent).toBe('Rendu')
    expect(
      root
        .querySelector('.inkkit-mermaid-preview')!
        .hasAttribute('aria-describedby'),
    ).toBe(false)
    const quiet = writes(region)
    typeInBlock(view, 0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(region.textContent).toBe('Rendu')
    expect(quiet.count()).toBe(0)
  } finally {
    vi.useRealTimers()
    await destroy()
  }
})

test('an error is not announced for a rendered success the user never saw fail', async () => {
  const { editor, root, destroy } = await mount()
  try {
    vi.useFakeTimers()
    editor.loadDocument({ ...input, text: blocks(1) })
    await vi.advanceTimersByTimeAsync(2000)
    typeInBlock(viewOf(editor), 0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(regionsOf(root).map((region) => region.textContent)).toEqual([''])
  } finally {
    vi.useRealTimers()
    await destroy()
  }
})

test('opening a note announces nothing, in an editable and in a read-only editor', async () => {
  for (const editable of [true, false]) {
    const { editor, root, destroy } = await mount(undefined, {
      images,
      editable,
    })
    try {
      renderer.render.mockRejectedValue(failing)
      vi.useFakeTimers()
      editor.loadDocument({ ...input, text: blocks(2) })
      await vi.advanceTimersByTimeAsync(3000)
      const previews = root.querySelectorAll('.inkkit-mermaid-preview')
      expect([...previews].map((p) => p.getAttribute('data-state'))).toEqual([
        'error',
        'error',
      ])
      expect(regionsOf(root).map((region) => region.textContent)).toEqual([
        '',
        '',
      ])
      editor.loadDocument({ ...input, generation: 2, text: blocks(1) })
      await vi.advanceTimersByTimeAsync(3000)
      expect(regionsOf(root).map((region) => region.textContent)).toEqual([''])
    } finally {
      vi.useRealTimers()
      await destroy()
    }
  }
})

test('deleting a diagram block removes its region', async () => {
  const { editor, root, destroy } = await mount()
  try {
    vi.useFakeTimers()
    editor.loadDocument({ ...input, text: blocks(2) })
    await vi.advanceTimersByTimeAsync(2000)
    expect(regionsOf(root)).toHaveLength(2)
    const view = viewOf(editor)
    view.dispatch(view.state.tr.delete(0, view.state.doc.firstChild!.nodeSize))
    await vi.advanceTimersByTimeAsync(1000)
    expect(regionsOf(root)).toHaveLength(1)
    expect(root.querySelectorAll('.inkkit-diagram-detail')).toHaveLength(1)
  } finally {
    vi.useRealTimers()
    await destroy()
  }
})

test('no timer survives destroy', async () => {
  const { editor, root, destroy } = await mount()
  try {
    renderer.render.mockRejectedValue(failing)
    vi.useFakeTimers()
    editor.loadDocument({ ...input, text: blocks(2) })
    await vi.advanceTimersByTimeAsync(2000)
    typeInBlock(viewOf(editor), 0)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    await destroy()
    expect(vi.getTimerCount()).toBe(0)
    expect(root.querySelectorAll('.inkkit-diagram-status')).toHaveLength(0)
  } finally {
    vi.useRealTimers()
  }
})

const described = (root: HTMLElement) =>
  [...root.querySelectorAll('.inkkit-mermaid-preview')].map((preview) => {
    const id = preview.getAttribute('aria-describedby')
    return id ? root.querySelector(`#${id}`)?.textContent : undefined
  })

const keeps: [
  string,
  (editor: InkKitEditor, view: ReturnType<typeof viewOf>) => void,
][] = [
  [
    'replaceSource',
    (editor) =>
      void editor.replaceSource(editor.snapshot().text.replace('A1', 'A9')),
  ],
  [
    'a round trip through source mode',
    (editor) => {
      editor.setEditingMode('source')
      const { snapshotId, text } = editor.textSnapshot()
      editor.replaceTextRange(
        { snapshotId, from: text.length, to: text.length },
        '\n\nend',
      )
      editor.setEditingMode('formatted')
    },
  ],
  [
    'setNodeMarkup on the block',
    (_editor, view) => {
      const node = view.state.doc.firstChild!
      view.dispatch(view.state.tr.setNodeMarkup(0, undefined, node.attrs))
    },
  ],
]

for (const [name, change] of keeps)
  test(`a failed diagram kept through ${name} keeps its description and its announcement state`, async () => {
    const { editor, root, destroy } = await mount({
      diagramErrorAnnouncement: 'Erreur',
      diagramRendered: 'Rendu',
    })
    try {
      renderer.render.mockRejectedValue(failing)
      vi.useFakeTimers()
      editor.loadDocument({ ...input, text: blocks(2) })
      await vi.advanceTimersByTimeAsync(2000)
      typeInBlock(viewOf(editor), 0)
      await vi.advanceTimersByTimeAsync(1000)
      const [region] = regionsOf(root) as [HTMLElement]
      expect(region.textContent).toBe('Erreur')
      change(editor, viewOf(editor))
      await vi.advanceTimersByTimeAsync(2000)
      expect(regionsOf(root)[0]).toBe(region)
      expect(described(root)).toEqual([
        'Parse error\nA -->',
        'Parse error\nA -->',
      ])
      renderer.render.mockResolvedValue(svg)
      typeInBlock(viewOf(editor), 0)
      await vi.advanceTimersByTimeAsync(1000)
      expect(region.textContent).toBe('Rendu')
    } finally {
      vi.useRealTimers()
      await destroy()
    }
  })

test('a host replacing the source announces nothing for the diagrams it changed', async () => {
  const { editor, root, destroy } = await mount()
  try {
    renderer.render.mockRejectedValue(failing)
    vi.useFakeTimers()
    editor.loadDocument({ ...input, text: blocks(2) })
    await vi.advanceTimersByTimeAsync(2000)
    editor.replaceSource(editor.snapshot().text.replace('A0', 'A9'))
    await vi.advanceTimersByTimeAsync(3000)
    expect(regionsOf(root).map((region) => region.textContent)).toEqual([
      '',
      '',
    ])
  } finally {
    vi.useRealTimers()
    await destroy()
  }
})

test('the readable text names an image without alt text with the fallback label', async () => {
  const { editor, destroy } = await mount({ imageFallbackName: 'Figure' })
  try {
    editor.loadDocument({ ...input, text: 'Before\n\n![](a.png)\n' })
    expect(editor.textSnapshot().text).toContain('Figure')
    expect(editor.textSnapshot().text).not.toContain('Image')
  } finally {
    await destroy()
  }
})
