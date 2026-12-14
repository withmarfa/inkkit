import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { TextSelection as Selection } from '@milkdown/kit/prose/state'

// The YAML reader is a chunk of its own: each test starts from modules that have not loaded it and decides when, or whether, it arrives.

const recipe =
  '---\nmodified: 2024-01-16\ntags:\n  - personal\n  - draft\n---\nPREP TIME: 10 mins\n\nBody text.\n'
const plain = 'No front matter here.\n\nBody text.\n'

let generation = 0
const input = (text: string) => ({
  documentId: 'lazy',
  generation: ++generation,
  format: 'md' as const,
  text,
})

function chunk(options: { fail?: boolean } = {}) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const seen = { requested: 0, delivered: false }
  vi.doMock('../src/front-matter-yaml', async () => {
    seen.requested++
    await gate
    if (options.fail) throw new Error('chunk failed to load')
    const actual = await vi.importActual<object>('../src/front-matter-yaml')
    seen.delivered = true
    return actual
  })
  const arrive = async () => {
    release()
    await vi.waitFor(() =>
      expect(options.fail ? seen.requested : seen.delivered).toBeTruthy(),
    )
    // Let the editor see the result.
    for (let turn = 0; turn < 5; turn++)
      await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { seen, arrive, options }
}

function compose(view: { dom: HTMLElement }) {
  let composing = true
  Object.defineProperty(view, 'composing', {
    configurable: true,
    get: () => composing,
  })
  view.dom.dispatchEvent(
    new CompositionEvent('compositionstart', { bubbles: true }),
  )
  return () => {
    composing = false
    view.dom.dispatchEvent(
      new CompositionEvent('compositionend', { bubbles: true }),
    )
  }
}

// For a test that asserts nothing happens: there is no state to wait for.
const settle = async () => {
  for (let turn = 0; turn < 5; turn++)
    await new Promise((resolve) => setTimeout(resolve, 0))
}

async function mount(display: 'source' | 'properties' = 'properties') {
  const { InkKitEditor } = await import('../src/core')
  const { editorViewCtx } = await import('@milkdown/kit/core')
  const { TextSelection } = await import('@milkdown/kit/prose/state')
  const root = document.createElement('div')
  document.body.append(root)
  const changes: unknown[] = []
  const states: unknown[] = []
  const errors: unknown[] = []
  const editor = await InkKitEditor.mount(
    root,
    {
      changed: (snapshot) => changes.push(snapshot),
      commandStateChanged: (state) => states.push(state),
      error: (error) => errors.push(error),
    },
    { display: { frontMatter: display } },
  )
  const view = () =>
    (editor['editor'].ctx as { get(key: unknown): unknown }).get(
      editorViewCtx,
    ) as import('@milkdown/kit/prose/view').EditorView
  const select = (position: number) => {
    const { state } = view()
    view().dispatch(
      state.tr.setSelection(TextSelection.create(state.doc, position)),
    )
  }
  return {
    editor,
    root,
    changes,
    states,
    errors,
    view,
    select,
    card: () => root.querySelector<HTMLElement>('.inkkit-front-matter'),
    keys: () =>
      [...root.querySelectorAll('.inkkit-property > dt')].map(
        (key) => key.textContent,
      ),
    dispose: async () => {
      await editor.destroy()
      root.remove()
    },
  }
}

beforeEach(() => {
  vi.resetModules()
})
afterEach(() => {
  vi.doUnmock('../src/front-matter-yaml')
})

test('the reader loads only for a document with front matter shown as properties', async () => {
  const { seen } = chunk()
  const source = await mount('source')
  const properties = await mount('properties')
  try {
    source.editor.loadDocument(input(recipe))
    properties.editor.loadDocument(input(plain))
    for (let turn = 0; turn < 5; turn++)
      await new Promise((resolve) => setTimeout(resolve, 0))
    expect(seen.requested).toBe(0)
    expect(source.card()).toBeNull()
    expect(properties.card()).toBeNull()
  } finally {
    await source.dispose()
    await properties.dispose()
  }
})

test('front matter shows as source until the reader arrives, then as properties, and nothing else changes', async () => {
  const { arrive } = chunk()
  const mounted = await mount()
  try {
    mounted.editor.loadDocument(input(recipe))
    const before = mounted.editor.snapshot()
    expect(mounted.card()).toBeNull()
    expect(
      mounted.root.querySelector('.inkkit-literal-markdown')?.textContent,
    ).toContain('modified: 2024-01-16')

    const body = mounted.view().state.doc.firstChild!.nodeSize + 3
    mounted.select(body)
    const selected = mounted.view().state.selection.from
    const changes = mounted.changes.length
    const states = mounted.states.length
    await arrive()

    expect(mounted.card()?.dataset.state).toBe('properties')
    expect(mounted.keys()).toEqual(['modified', 'tags'])
    expect(mounted.editor.snapshot()).toEqual(before)
    expect(mounted.view().state.selection.from).toBe(selected)
    expect(mounted.changes).toHaveLength(changes)
    expect(mounted.states.slice(states - 1)).toSatisfy((sent: unknown[]) =>
      sent.every((state) => JSON.stringify(state) === JSON.stringify(sent[0])),
    )
    expect(mounted.errors).toEqual([])
    expect(mounted.editor.undo(mounted.editor.snapshot().generation)).toBe(
      false,
    )
  } finally {
    await mounted.dispose()
  }
})

test('switching to properties later loads the reader and draws the card', async () => {
  const { seen, arrive } = chunk()
  const mounted = await mount('source')
  try {
    mounted.editor.loadDocument(input(recipe))
    expect(seen.requested).toBe(0)
    mounted.editor.setDisplayPreferences({ frontMatter: 'properties' })
    expect(mounted.card()).toBeNull()
    await arrive()
    expect(seen.requested).toBe(1)
    expect(mounted.card()?.dataset.state).toBe('properties')
    mounted.editor.setDisplayPreferences({})
    expect(mounted.card()).toBeNull()
    mounted.editor.setDisplayPreferences({ frontMatter: 'properties' })
    expect(mounted.card()?.dataset.state).toBe('properties')
  } finally {
    await mounted.dispose()
  }
})

test('destroying the editor before the reader arrives does no work and reports nothing', async () => {
  const { arrive } = chunk()
  const mounted = await mount()
  const errors = vi.fn()
  const unhandled = (event: PromiseRejectionEvent) => errors(event.reason)
  window.addEventListener('unhandledrejection', unhandled)
  mounted.editor.loadDocument(input(recipe))
  const view = mounted.view()
  const dispatch = vi.spyOn(view, 'dispatch')
  await mounted.dispose()
  dispatch.mockClear()
  await arrive()
  window.removeEventListener('unhandledrejection', unhandled)
  expect(dispatch).not.toHaveBeenCalled()
  expect(mounted.errors).toEqual([])
  expect(errors).not.toHaveBeenCalled()
  expect(document.querySelector('.inkkit-front-matter')).toBeNull()
})

test('a document loaded before the reader arrives draws no card for the old one', async () => {
  const { arrive } = chunk()
  const mounted = await mount()
  try {
    mounted.editor.loadDocument(input(recipe))
    mounted.editor.loadDocument(input(plain))
    await arrive()
    expect(mounted.card()).toBeNull()
    expect(mounted.editor.snapshot().text).toBe(plain)
    mounted.editor.loadDocument(input(recipe))
    expect(mounted.card()?.dataset.state).toBe('properties')
  } finally {
    await mounted.dispose()
  }
})

test('a document with other front matter takes the reader that arrives for the first', async () => {
  const { arrive } = chunk()
  const mounted = await mount()
  try {
    mounted.editor.loadDocument(input(recipe))
    mounted.editor.loadDocument(input('---\nstatus: new\n---\n\nBody\n'))
    await arrive()
    expect(mounted.keys()).toEqual(['status'])
  } finally {
    await mounted.dispose()
  }
})

test('the preference set back to source before the reader arrives draws no card', async () => {
  const { arrive } = chunk()
  const mounted = await mount()
  try {
    mounted.editor.loadDocument(input(recipe))
    mounted.editor.setDisplayPreferences({})
    await arrive()
    expect(mounted.card()).toBeNull()
    expect(mounted.editor.snapshot().text).toBe(recipe)
  } finally {
    await mounted.dispose()
  }
})

test('a reader that cannot load leaves the front matter as source and reports an InkKitError once', async () => {
  const { InkKitError } = await import('../src/core')
  const { arrive } = chunk({ fail: true })
  const mounted = await mount()
  try {
    mounted.editor.loadDocument(input(recipe))
    await arrive()
    expect(mounted.card()).toBeNull()
    expect(
      mounted.root.querySelector('.inkkit-literal-markdown')?.textContent,
    ).toContain('modified: 2024-01-16')
    expect(mounted.errors).toHaveLength(1)
    const [error] = mounted.errors as InstanceType<typeof InkKitError>[]
    expect(error).toBeInstanceOf(InkKitError)
    expect(error!.code).toBe('internal')
    expect(error!.cause).toBeInstanceOf(Error)
    expect(mounted.editor.snapshot()).toMatchObject({
      text: recipe,
      dirty: false,
    })
    mounted.editor.insertText('x', mounted.editor.snapshot().generation)
    mounted.editor.setDisplayPreferences({ foldHeadings: false })
    expect(mounted.errors).toHaveLength(1)
  } finally {
    await mounted.dispose()
  }
})

test('a reader that failed is tried again for a new document and for a new preference', async () => {
  const { seen, arrive, options } = chunk({ fail: true })
  const mounted = await mount()
  try {
    mounted.editor.loadDocument(input(recipe))
    await arrive()
    await vi.waitFor(() => expect(mounted.errors).toHaveLength(1))
    expect(seen.requested).toBe(1)

    mounted.editor.loadDocument(input(recipe))
    await vi.waitFor(() => expect(mounted.errors).toHaveLength(2))
    expect(seen.requested).toBe(2)
    expect(mounted.card()).toBeNull()

    options.fail = false
    mounted.editor.setDisplayPreferences({})
    mounted.editor.setDisplayPreferences({ frontMatter: 'properties' })
    await vi.waitFor(() =>
      expect(mounted.card()?.dataset.state).toBe('properties'),
    )
    expect(seen.requested).toBe(3)
    expect(mounted.errors).toHaveLength(2)
  } finally {
    await mounted.dispose()
  }
})

test('a reader that fails while the editor shows source is still reported', async () => {
  const { arrive } = chunk({ fail: true })
  const mounted = await mount()
  try {
    mounted.editor.loadDocument(input(recipe))
    mounted.editor.setEditingMode('source')
    await arrive()
    expect(mounted.errors).toHaveLength(1)
  } finally {
    await mounted.dispose()
  }
})

test('a failure while drawing the card is reported and leaves the editor usable', async () => {
  const { arrive } = chunk()
  const mounted = await mount()
  try {
    mounted.editor.loadDocument(input(recipe))
    const view = mounted.view()
    const dispatch = view.dispatch.bind(view)
    vi.spyOn(view, 'dispatch').mockImplementationOnce(() => {
      throw new Error('draw failed')
    })
    await arrive()
    expect(mounted.errors).toHaveLength(1)
    expect((mounted.errors[0] as Error & { code: string }).code).toBe(
      'internal',
    )
    expect(mounted.card()).toBeNull()
    view.dispatch = dispatch
    mounted.select(view.state.doc.firstChild!.nodeSize + 2)
    expect(mounted.card()?.dataset.state).toBe('properties')
  } finally {
    await mounted.dispose()
  }
})

test('a reader that arrives during a composition outside the block waits for the composition to end', async () => {
  const { arrive } = chunk()
  const mounted = await mount()
  try {
    mounted.editor.loadDocument(input(recipe))
    const body = mounted.view().state.doc.firstChild!.nodeSize + 3
    mounted.select(body)
    const dom = mounted.root.querySelector('.inkkit-literal-markdown')
    const end = compose(mounted.view())
    const dispatch = vi.spyOn(mounted.view(), 'dispatch')
    await arrive()
    expect(dispatch).not.toHaveBeenCalled()
    expect(mounted.card()).toBeNull()
    expect(mounted.root.querySelector('.inkkit-literal-markdown')).toBe(dom)

    const view = mounted.view()
    view.dispatch(view.state.tr.insertText('ni', body))
    view.dispatch(view.state.tr.insertText('nih', body))
    expect(mounted.card()).toBeNull()
    expect(mounted.root.querySelector('.inkkit-literal-markdown')).toBe(dom)

    end()
    await vi.waitFor(() =>
      expect(mounted.card()?.dataset.state).toBe('properties'),
    )
    expect(mounted.keys()).toEqual(['modified', 'tags'])
    expect(mounted.errors).toEqual([])
  } finally {
    await mounted.dispose()
  }
})

test('a composition that ends before anything else happens still draws the card', async () => {
  const { arrive } = chunk()
  const mounted = await mount()
  try {
    mounted.editor.loadDocument(input(recipe))
    mounted.select(mounted.view().state.doc.firstChild!.nodeSize + 3)
    const end = compose(mounted.view())
    await arrive()
    expect(mounted.card()).toBeNull()
    end()
    await vi.waitFor(() =>
      expect(mounted.card()?.dataset.state).toBe('properties'),
    )
  } finally {
    await mounted.dispose()
  }
})

test('a reader that arrives during a composition inside the block leaves the block alone, then the card follows the caret out', async () => {
  const { arrive } = chunk()
  const mounted = await mount()
  try {
    mounted.editor.loadDocument(input(recipe))
    const inside = 1 + recipe.indexOf('draft') + 'draft'.length
    mounted.select(inside)
    const dom = mounted.root.querySelector('.inkkit-literal-markdown')
    const end = compose(mounted.view())
    await arrive()
    const view = mounted.view()
    view.dispatch(view.state.tr.insertText('s', inside))
    expect(mounted.card()).toBeNull()
    end()
    await settle()
    expect(mounted.card()).toBeNull()
    expect(mounted.root.querySelector('.inkkit-literal-markdown')).toBe(dom)
    expect(mounted.editor.snapshot().text).toContain('draft')

    mounted.select(mounted.view().state.doc.firstChild!.nodeSize + 2)
    expect(mounted.card()?.dataset.state).toBe('properties')
  } finally {
    await mounted.dispose()
  }
})

test('a caret in the front matter when the reader arrives stays there, and the card follows when it leaves', async () => {
  const { arrive } = chunk()
  const mounted = await mount()
  try {
    mounted.editor.loadDocument(input(recipe))
    const inside = 1 + recipe.indexOf('draft') + 'draft'.length
    mounted.select(inside)
    const dom = mounted.root.querySelector('.inkkit-literal-markdown')
    await arrive()
    const selection: Selection = mounted.view().state.selection as Selection
    expect(selection.from).toBe(inside)
    expect(mounted.card()).toBeNull()
    expect(mounted.root.querySelector('.inkkit-literal-markdown')).toBe(dom)

    mounted.editor.insertText(
      '\n  - baking',
      mounted.editor.snapshot().generation,
    )
    expect(mounted.card()).toBeNull()
    expect(mounted.editor.snapshot().text).toContain('  - baking\n')

    mounted.select(mounted.view().state.doc.firstChild!.nodeSize + 2)
    expect(mounted.card()?.dataset.state).toBe('properties')
    expect(
      [...mounted.root.querySelectorAll('.inkkit-property-chip')].map(
        (chip) => chip.textContent,
      ),
    ).toEqual(['personal', 'draft', 'baking'])
  } finally {
    await mounted.dispose()
  }
})
