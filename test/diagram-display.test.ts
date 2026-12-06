import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { undoDepth } from '@milkdown/kit/prose/history'
import { GapCursor } from '@milkdown/kit/prose/gapcursor'
import { TextSelection } from '@milkdown/kit/prose/state'
import { ctxOf } from './editor-access'
import {
  InkKitEditor,
  InkKitError,
  type EditorEvents,
  type EditorOptions,
  type PortableImage,
} from '../src/index'
import { registerDiagram } from '../src/mermaid'
import { renderPele } from '../src/pele'

const originalURL = URL
const renderer = { render: vi.fn<(source: string) => Promise<string>>() }
const svg = '<svg viewBox="0 0 100 50"><text x="5" y="20">Diagram</text></svg>'
const text = 'Before\n\n```mermaid\nflowchart LR\nA --> B\n```\n\nAfter\n'
const input = { documentId: 'display', generation: 1, format: 'md' as const }

beforeEach(() => {
  renderer.render.mockReset().mockResolvedValue(svg)
  registerDiagram((source) => renderer.render(source))
  vi.stubGlobal(
    'URL',
    class extends originalURL {
      static createObjectURL = vi.fn(() => 'blob:inkkit-display-test')
      static revokeObjectURL = vi.fn()
    },
  )
  vi.stubGlobal(
    'Image',
    class {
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
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    'data:image/png;base64,BAUG',
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  registerDiagram(renderPele)
})

async function mount(
  run: (
    editor: InkKitEditor,
    root: HTMLElement,
    errors: InkKitError[],
  ) => Promise<void>,
  events: Partial<EditorEvents> = {},
  options: EditorOptions = {},
) {
  const root = document.createElement('div')
  document.body.append(root)
  const errors: InkKitError[] = []
  const editor = await InkKitEditor.mount(
    root,
    { changed() {}, error: (error) => errors.push(error), ...events },
    options,
  )
  try {
    editor.loadDocument({ ...input, text })
    await settled(root)
    await run(editor, root, errors)
  } finally {
    await editor.destroy()
    root.remove()
  }
}

const settled = (root: HTMLElement) =>
  vi.waitFor(() =>
    expect(
      root.querySelector<HTMLElement>('.inkkit-mermaid-preview')?.dataset.state,
    ).toMatch(/ready|error/),
  )
const view = (root: HTMLElement) =>
  /diagram-view-(\w+)/.exec(
    root.querySelector('pre.inkkit-diagram-block')!.className,
  )![1]
const choose = (root: HTMLElement, name: string) => {
  root.querySelector<HTMLButtonElement>('.inkkit-diagram-display')!.click()
  const item = [
    ...root.querySelectorAll<HTMLButtonElement>('.inkkit-diagram-menu button'),
  ].find((button) => button.textContent === name)!
  item.click()
}
const blockStart = (editor: InkKitEditor) => {
  let found = 0
  ctxOf(editor)
    .get(editorViewCtx)
    .state.doc.descendants((node, pos) => {
      if (node.type.name === 'code_block') found = pos
    })
  return found
}

test('switching the view leaves the bytes, revision, selection, a pending edit and undo untouched', () =>
  mount(async (editor, root, errors) => {
    const editorView = ctxOf(editor).get(editorViewCtx)
    const start = blockStart(editor)
    editorView.dispatch(editorView.state.tr.insertText('X', start + 1))
    editorView.dispatch(
      editorView.state.tr.setSelection(
        TextSelection.create(editorView.state.doc, 3),
      ),
    )
    const before = editor.snapshot()
    const selection = editorView.state.selection.toJSON()
    for (const name of ['Diagram', 'Code', 'Both']) {
      choose(root, name)
      expect(view(root)).toBe(name.toLowerCase())
      expect(editor.snapshot()).toEqual(before)
      expect(editorView.state.selection.toJSON()).toEqual(selection)
    }
    expect(before.text).toContain('```mermaid\nXflowchart LR')
    editor.undo()
    expect(editor.snapshot().text).toBe(text)
    expect(errors).toEqual([])
  }))

test('choosing Diagram with the selection inside the block moves it after the block and changes nothing else', () =>
  mount(async (editor, root) => {
    const editorView = ctxOf(editor).get(editorViewCtx)
    const start = blockStart(editor)
    editorView.dispatch(editorView.state.tr.insertText('X', start + 1))
    const end = start + editorView.state.doc.nodeAt(start)!.nodeSize
    editorView.dispatch(
      editorView.state.tr.setSelection(
        TextSelection.create(editorView.state.doc, start + 3),
      ),
    )
    const before = editor.snapshot()
    const depth = undoDepth(editorView.state)
    const docBefore = editorView.state.doc
    choose(root, 'Code')
    expect(editorView.state.selection.from).toBe(start + 3)
    choose(root, 'Diagram')
    expect(view(root)).toBe('diagram')
    expect(editorView.state.selection.empty).toBe(true)
    expect(editorView.state.selection.from).toBe(end + 1)
    expect(editorView.state.doc.textBetween(end + 1, end + 6)).toBe('After')
    expect(editorView.state.doc).toBe(docBefore)
    expect(editor.snapshot()).toEqual(before)
    expect(undoDepth(editorView.state)).toBe(depth)
  }))

test('choosing Diagram in a block at the end of the document moves the selection out of the code', () =>
  mount(async (editor, root) => {
    const editorView = ctxOf(editor).get(editorViewCtx)
    editor.loadDocument({
      ...input,
      generation: 2,
      text: '```mermaid\nflowchart LR\nA --> B\n```\n',
    })
    await settled(root)
    const node = editorView.state.doc.nodeAt(0)!
    const end = node.nodeSize
    editorView.dispatch(
      editorView.state.tr.setSelection(
        TextSelection.create(editorView.state.doc, 3),
      ),
    )
    choose(root, 'Diagram')
    expect(view(root)).toBe('diagram')
    const { selection } = editorView.state
    expect(selection).toBeInstanceOf(GapCursor)
    expect(selection.from).toBe(end)
  }))

test('a block pushed out of the memory of deleted blocks returns in the host view after undo', () =>
  mount(
    async (editor, root) => {
      const editorView = ctxOf(editor).get(editorViewCtx)
      const blocks = Array.from(
        { length: 17 },
        (_, index) => `\`\`\`mermaid\nflowchart LR\nA --> B${index}\n\`\`\``,
      )
      editor.loadDocument({
        ...input,
        generation: 2,
        text: blocks.join('\n\n') + '\n\nAfter\n',
      })
      await settled(root)
      expect(root.querySelectorAll('pre.inkkit-diagram-block')).toHaveLength(17)
      const { doc } = editorView.state
      editorView.dispatch(editorView.state.tr.delete(0, doc.content.size))
      expect(root.querySelector('pre.inkkit-diagram-block')).toBeNull()
      editor.undo()
      const views = [...root.querySelectorAll('pre.inkkit-diagram-block')].map(
        (pre) => /diagram-view-(\w+)/.exec(pre.className)![1],
      )
      expect(views).toEqual(Array(17).fill('diagram'))
    },
    {},
    { rendering: { diagramDisplay: 'diagram' } },
  ))

test('the choice survives an edit elsewhere and an undo, and a loaded document starts again', () =>
  mount(async (editor, root) => {
    choose(root, 'Code')
    const editorView = ctxOf(editor).get(editorViewCtx)
    editorView.dispatch(editorView.state.tr.insertText('Z', 1))
    expect(view(root)).toBe('code')
    editor.undo()
    expect(view(root)).toBe('code')
    editor.loadDocument({ ...input, generation: 2, text })
    expect(view(root)).toBe('both')
  }))

for (const [display, expected] of [
  [undefined, 'both'],
  ['both', 'both'],
  ['diagram', 'diagram'],
  ['code', 'code'],
] as const)
  test(`rendering.diagramDisplay ${display ?? 'left out'} starts a block in the ${expected} view`, () =>
    mount(
      async (_editor, root) => {
        expect(view(root)).toBe(expected)
      },
      {},
      display ? { rendering: { diagramDisplay: display } } : {},
    ))

test('a block the person adds shows both, and a bad option value is refused', async () => {
  await mount(
    async (editor, root) => {
      const editorView = ctxOf(editor).get(editorViewCtx)
      const end = editorView.state.doc.content.size
      const code = editorView.state.schema.nodes.code_block!
      editorView.dispatch(
        editorView.state.tr.insert(
          end,
          code.create(
            { language: 'mermaid' },
            editorView.state.schema.text('pie\n"A" : 1'),
          ),
        ),
      )
      const views = [...root.querySelectorAll('pre.inkkit-diagram-block')].map(
        (pre) => /diagram-view-(\w+)/.exec(pre.className)![1],
      )
      expect(views).toEqual(['diagram', 'both'])
    },
    {},
    { rendering: { diagramDisplay: 'diagram' } },
  )
  await expect(
    InkKitEditor.mount(
      document.createElement('div'),
      { changed() {} },
      { rendering: { diagramDisplay: 'wide' as 'both' } },
    ),
  ).rejects.toMatchObject({ code: 'invalid-argument' })
})

test('Copy Image hands the host a PNG, and Copy Code the source', () => {
  const images: PortableImage[] = []
  const copied: string[] = []
  return mount(
    async (_editor, root, errors) => {
      choose(root, 'Copy Image')
      await vi.waitFor(() => expect(images).toHaveLength(1))
      expect(images[0]).toMatchObject({ mimeType: 'image/png' })
      choose(root, 'Copy Code')
      expect(copied).toEqual(['flowchart LR\nA --> B'])
      expect(errors).toEqual([])
    },
    {
      copyImage: (image) => void images.push(image),
      copy: (t) => void copied.push(t),
    },
  )
})

test('a diagram that cannot render disables Copy Image and reports nothing as copied', () => {
  renderer.render.mockRejectedValue(new Error('Parse error'))
  const images: PortableImage[] = []
  return mount(
    async (_editor, root) => {
      await settled(root)
      root.querySelector<HTMLButtonElement>('.inkkit-diagram-display')!.click()
      const item = [
        ...root.querySelectorAll<HTMLButtonElement>(
          '.inkkit-diagram-menu button',
        ),
      ].find((button) => button.textContent === 'Copy Image')!
      expect(item.disabled).toBe(true)
      item.click()
      expect(images).toEqual([])
    },
    { copyImage: (image) => void images.push(image) },
  )
})

test('a PNG that cannot be made reports diagram-unavailable, and a host that fails reports clipboard-unavailable', () => {
  const images: PortableImage[] = []
  return mount(
    async (_editor, root, errors) => {
      vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
        'data:,',
      )
      choose(root, 'Copy Image')
      await vi.waitFor(() => expect(errors).toHaveLength(1))
      expect(errors[0]).toMatchObject({ code: 'diagram-unavailable' })
      expect(images).toEqual([])
      vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockReturnValue(
        'data:image/png;base64,BAUG',
      )
      fail = true
      choose(root, 'Copy Image')
      await vi.waitFor(() => expect(errors).toHaveLength(2))
      expect(errors[1]).toMatchObject({ code: 'clipboard-unavailable' })
    },
    {
      copyImage: (image) => {
        if (fail) return Promise.reject(new Error('denied'))
        images.push(image)
      },
    },
  )
})
let fail = false

test('a read-only editor still switches the view and copies, and changes nothing', () => {
  const copied: string[] = []
  return mount(
    async (editor, root) => {
      editor.setEditable(false)
      const before = editor.snapshot()
      choose(root, 'Code')
      expect(view(root)).toBe('code')
      choose(root, 'Copy Code')
      expect(copied).toHaveLength(1)
      expect(editor.snapshot()).toEqual(before)
    },
    { copy: (t) => void copied.push(t) },
  )
})

test("a deleted diagram comes back through undo with the host view and a person's choice", () =>
  mount(
    async (editor, root) => {
      const editorView = ctxOf(editor).get(editorViewCtx)
      const remove = () => {
        const start = blockStart(editor)
        const node = editorView.state.doc.nodeAt(start)!
        editorView.dispatch(
          editorView.state.tr.delete(start, start + node.nodeSize),
        )
      }
      expect(view(root)).toBe('diagram')
      remove()
      expect(root.querySelector('pre.inkkit-diagram-block')).toBeNull()
      editor.undo()
      expect(view(root)).toBe('diagram')
      choose(root, 'Code')
      remove()
      editor.undo()
      expect(view(root)).toBe('code')
    },
    {},
    { rendering: { diagramDisplay: 'diagram' } },
  ))

test('with rendering.diagramMenu false a block has no menu button and keeps the starting view', async () => {
  await mount(
    async (_editor, root) => {
      expect(root.querySelector('.inkkit-diagram-controls')).toBeNull()
      expect(root.querySelector('pre.inkkit-diagram-block')).toBeNull()
      expect(root.querySelector('pre.inkkit-diagram-view-code')).not.toBeNull()
    },
    {},
    { rendering: { diagramDisplay: 'code', diagramMenu: false } },
  )
  await mount(async (_editor, root) => {
    expect(root.querySelectorAll('.inkkit-diagram-controls')).toHaveLength(1)
  })
  await expect(
    InkKitEditor.mount(
      document.createElement('div'),
      { changed() {} },
      { rendering: { diagramMenu: 'no' as unknown as boolean } },
    ),
  ).rejects.toMatchObject({ code: 'invalid-argument' })
})

test('the code shows while the selection is inside a Diagram view block, and the choice is unchanged', () =>
  mount(
    async (editor, root) => {
      const editorView = ctxOf(editor).get(editorViewCtx)
      const start = blockStart(editor)
      expect(view(root)).toBe('diagram')
      editorView.dispatch(
        editorView.state.tr.setSelection(
          TextSelection.create(editorView.state.doc, start + 2),
        ),
      )
      expect(view(root)).toBe('both')
      editorView.dispatch(
        editorView.state.tr.setSelection(
          TextSelection.create(editorView.state.doc, 2),
        ),
      )
      expect(view(root)).toBe('diagram')
      editor.setEditable(false)
      editorView.dispatch(
        editorView.state.tr.setSelection(
          TextSelection.create(editorView.state.doc, start + 2),
        ),
      )
      expect(view(root)).toBe('both')
    },
    {},
    { rendering: { diagramDisplay: 'diagram' } },
  ))

test('a view choice made during a composition is ignored', () =>
  mount(async (editor, root) => {
    const editorView = ctxOf(editor).get(editorViewCtx)
    editorView.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    expect(editorView.composing).toBe(true)
    choose(root, 'Code')
    expect(view(root)).toBe('both')
    editorView.dom.dispatchEvent(new CompositionEvent('compositionend'))
    await vi.waitFor(() => expect(editorView.composing).toBe(false))
    choose(root, 'Code')
    expect(view(root)).toBe('code')
  }))
