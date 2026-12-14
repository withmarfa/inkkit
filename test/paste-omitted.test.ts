import { describe, expect, test } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/kit/prose/state'
import { ctxOf } from './editor-access'
import {
  InkKitEditor,
  type EditorOptions,
  type ImageAdapter,
  type OmittedFiles,
} from '../src/core'

const bytes = new Uint8Array([1, 2, 3])
const adapter: ImageAdapter = {
  presentation: () => undefined,
  importImage: async () => ({ reference: 'stored.png' }),
  exportImage: async () => ({ bytes, mimeType: 'image/png' }),
}
const image = (name = 'Photo.png') =>
  new File([bytes], name, { type: 'image/png' })
const pdf = () => new File([bytes], 'Doc.pdf', { type: 'application/pdf' })
const untyped = () => new File([bytes], 'Mystery')
const literalSource =
  'Intro __bold__ and * star.\n\nA [^ref] x.\n\n* item _one_\n'

async function session(
  source: string,
  options: EditorOptions,
  run: (
    editor: InkKitEditor,
    root: HTMLElement,
    omitted: OmittedFiles[][],
    seen: string[],
  ) => Promise<void>,
  format: 'md' | 'txt' = 'md',
) {
  const root = document.createElement('div')
  document.body.append(root)
  const omitted: OmittedFiles[][] = []
  const seen: string[] = []
  const editor: InkKitEditor = await InkKitEditor.mount(
    root,
    {
      changed() {},
      filesOmitted: (report) => {
        omitted.push(report)
        seen.push(editor.snapshot().text)
      },
    },
    options,
  )
  try {
    editor.loadDocument({
      documentId: 'note',
      generation: 1,
      format,
      text: source,
    })
    await run(editor, root, omitted, seen)
  } finally {
    await editor.destroy()
    root.remove()
  }
}
const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0))
}
function pasteTo(
  target: Element,
  files: File[],
  data: Record<string, string> = {},
) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: (type: string) => data[type] ?? '', files, types: [] },
  })
  target.dispatchEvent(event)
}
const formatted = (root: HTMLElement) =>
  root.querySelector('[contenteditable]')!
function drop(editor: InkKitEditor, files: File[], html: string) {
  const view = ctxOf(editor).get(editorViewCtx)
  const event = {
    dataTransfer: {
      getData: (type: string) => (type === 'text/html' ? html : ''),
      files,
    },
    clientX: 0,
    clientY: 0,
    preventDefault() {},
  } as unknown as DragEvent
  view.someProp('handleDOMEvents', (handlers) => handlers.drop?.(view, event))
}
function dropOn(target: Element, files: File[], data: Record<string, string>) {
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', {
    value: { getData: (type: string) => data[type] ?? '', files, types: [] },
  })
  target.dispatchEvent(event)
}
function caretIn(editor: InkKitEditor, type: string) {
  const view = ctxOf(editor).get(editorViewCtx)
  let at = -1
  view.state.doc.descendants((node, pos) => {
    if (at < 0 && node.type.name === type) at = pos + 1
  })
  expect(at).toBeGreaterThan(0)
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, at)),
  )
}

describe('files a paste leaves out', () => {
  test('a file that is not an image is reported, and the text goes in', () =>
    session('Start\n', { images: adapter }, async (editor, root, omitted) => {
      pasteTo(formatted(root), [pdf(), untyped()], { 'text/plain': 'Words' })
      await settle()
      expect(editor.snapshot().text).toContain('Words')
      expect(omitted).toEqual([[{ reason: 'not-an-image', count: 2 }]])
    }))

  test('images go in and only the other files are reported', () =>
    session('Start\n', { images: adapter }, async (editor, root, omitted) => {
      pasteTo(formatted(root), [image(), pdf(), untyped()], {
        'text/plain': 'Words',
      })
      await settle()
      expect(editor.snapshot().text).toContain('stored.png')
      expect(omitted).toEqual([[{ reason: 'not-an-image', count: 2 }]])
    }))

  test('a paste that leaves nothing out reports nothing', () =>
    session('Start\n', { images: adapter }, async (editor, root, omitted) => {
      pasteTo(formatted(root), [image()], { 'text/plain': 'Words' })
      pasteTo(formatted(root), [], { 'text/plain': 'More' })
      await settle()
      expect(editor.snapshot().text).toContain('stored.png')
      expect(omitted).toEqual([])
    }))

  test('a dropped file that is not an image is reported with the HTML that goes in', () =>
    session('Start\n', { images: adapter }, async (editor, _root, omitted) => {
      drop(editor, [pdf()], '<p>Dropped</p>')
      await settle()
      expect(editor.snapshot().text).toContain('Dropped')
      expect(omitted).toEqual([[{ reason: 'not-an-image', count: 1 }]])
    }))

  test('files pasted into a code block are reported and the text goes in', () =>
    session(
      '```\ncode\n```\n',
      { images: adapter },
      async (editor, root, omitted) => {
        caretIn(editor, 'code_block')
        pasteTo(formatted(root), [image(), image('B.png'), pdf()], {
          'text/plain': 'Words',
        })
        await settle()
        expect(editor.snapshot().text).toContain('Words')
        expect(omitted).toEqual([
          [
            { reason: 'not-an-image', count: 1 },
            { reason: 'code-block', count: 2 },
          ],
        ])
      },
    ))

  test('files pasted into a preserved Markdown block are reported, and the caret says where it is', () =>
    session(
      literalSource,
      { images: adapter },
      async (editor, root, omitted) => {
        caretIn(editor, 'literal_markdown')
        expect(editor.commandState().caret.block).toEqual({
          type: 'literalMarkdown',
        })
        pasteTo(formatted(root), [image()], { 'text/plain': 'Words' })
        await settle()
        expect(omitted).toEqual([[{ reason: 'code-block', count: 1 }]])
      },
    ))

  test('the plain-text preference leaves out images that come with text', () =>
    session(
      'Start\n',
      { images: adapter, textInput: { paste: 'plainText' } },
      async (editor, root, omitted) => {
        pasteTo(formatted(root), [image(), pdf()], { 'text/plain': 'Words' })
        await settle()
        expect(editor.snapshot().text).toContain('Words')
        expect(editor.snapshot().text).not.toContain('stored.png')
        expect(omitted).toEqual([
          [
            { reason: 'not-an-image', count: 1 },
            { reason: 'plain-text-preference', count: 1 },
          ],
        ])
      },
    ))

  test('with the plain-text preference and no text, images still go in', () =>
    session(
      'Start\n',
      { images: adapter, textInput: { paste: 'plainText' } },
      async (editor, root, omitted) => {
        pasteTo(formatted(root), [image(), pdf()])
        await settle()
        expect(editor.snapshot().text).toContain('stored.png')
        expect(omitted).toEqual([[{ reason: 'not-an-image', count: 1 }]])
      },
    ))

  for (const [format, text] of [
    ['md', 'Start\n'],
    ['txt', 'Start\n'],
  ] as const)
    test(`source mode reports every file when text is pasted (${format})`, () =>
      session(
        text,
        { images: adapter },
        async (editor, root, omitted) => {
          if (format === 'md') editor.setEditingMode('source')
          const area = root.querySelector('textarea')!
          pasteTo(area, [image(), pdf()], { 'text/plain': 'Words' })
          await settle()
          expect(omitted).toEqual([
            [
              { reason: 'not-an-image', count: 1 },
              { reason: 'source-mode', count: 1 },
            ],
          ])
        },
        format,
      ))

  test('a rich text document reports the files it cannot hold', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const omitted: OmittedFiles[][] = []
    const editor = await InkKitEditor.mount(
      root,
      { changed() {}, filesOmitted: (report) => omitted.push(report) },
      { formats: ['rtf', 'md', 'txt'], images: adapter },
    )
    try {
      editor.loadDocument({
        documentId: 'rich',
        generation: 1,
        format: 'rtf',
        document: {
          version: 1,
          blocks: [
            { type: 'paragraph', content: [{ type: 'text', text: 'A' }] },
          ],
        },
      })
      pasteTo(formatted(root), [image(), pdf()], { 'text/plain': 'Words' })
      await settle()
      expect(omitted).toEqual([
        [
          { reason: 'not-an-image', count: 1 },
          { reason: 'rich-text', count: 1 },
        ],
      ])
    } finally {
      await editor.destroy()
      root.remove()
    }
  })

  test('nothing is reported when the editor is read-only, refuses the paste or has gone stale', () =>
    session('Start\n', { images: adapter }, async (editor, root, omitted) => {
      editor.setEditable(false)
      pasteTo(formatted(root), [pdf()], { 'text/plain': 'Words' })
      await settle()
      editor.setEditable(true)
      pasteTo(formatted(root), [image(), pdf()], { 'text/plain': 'Words' })
      editor.loadDocument({
        documentId: 'note',
        generation: 2,
        format: 'md',
        text: 'Other\n',
      })
      await settle()
      expect(omitted).toEqual([])
    }))

  test('without an image adapter an image paste is still refused whole, with no omission report', () =>
    session('Start\n', {}, async (editor, root, omitted) => {
      pasteTo(formatted(root), [image(), pdf()], { 'text/plain': 'Words' })
      await settle()
      expect(editor.snapshot().text).not.toContain('Words')
      expect(omitted).toEqual([])
    }))

  test('a paste with the text already in reports after the text went in', () =>
    session('Start\n', { images: adapter }, async (_editor, root, _o, seen) => {
      pasteTo(formatted(root), [pdf()], { 'text/plain': 'Words' })
      await settle()
      expect(seen).toHaveLength(1)
      expect(seen[0]).toContain('Words')
    }))

  test('a paste into a code block reports after the text went in', () =>
    session(
      '```\ncode\n```\n',
      { images: adapter },
      async (editor, root, _o, seen) => {
        caretIn(editor, 'code_block')
        pasteTo(formatted(root), [image()], { 'text/plain': 'Words' })
        await settle()
        expect(seen).toHaveLength(1)
        expect(seen[0]).toContain('Words')
      },
    ))

  test('a source mode drop reports after the browser inserted the text', () =>
    session(
      'Start\n',
      { images: adapter },
      async (editor, root, omitted, seen) => {
        editor.setEditingMode('source')
        const area = root.querySelector('textarea')!
        area.addEventListener('drop', () => {
          area.value += 'Dropped'
          area.dispatchEvent(new Event('input', { bubbles: true }))
        })
        dropOn(area, [image(), pdf()], { 'text/plain': 'Dropped' })
        await settle()
        expect(omitted).toEqual([
          [
            { reason: 'not-an-image', count: 1 },
            { reason: 'source-mode', count: 1 },
          ],
        ])
        expect(seen[0]).toContain('Dropped')
      },
    ))

  test('a source mode drop of files alone is reported too', () =>
    session('Start\n', { images: adapter }, async (editor, root, omitted) => {
      editor.setEditingMode('source')
      dropOn(root.querySelector('textarea')!, [image(), pdf()], {})
      await settle()
      expect(omitted).toEqual([
        [
          { reason: 'not-an-image', count: 1 },
          { reason: 'source-mode', count: 1 },
        ],
      ])
    }))

  test('a source mode drop leaves image drops to a host that takes them', () =>
    session(
      'Start\n',
      { files: { imageDrops: 'host' } } as EditorOptions,
      async (editor, root, omitted) => {
        editor.setEditingMode('source')
        dropOn(root.querySelector('textarea')!, [image(), pdf()], {})
        await settle()
        expect(omitted).toEqual([[{ reason: 'not-an-image', count: 1 }]])
      },
    ))

  test('a source mode drop with images and files still reports the images', () =>
    session(
      'Start\n',
      { images: adapter, files: { imageDrops: 'host' } } as EditorOptions,
      async (editor, root, omitted) => {
        editor.setEditingMode('source')
        dropOn(root.querySelector('textarea')!, [image(), pdf()], {})
        await settle()
        expect(omitted).toEqual([
          [
            { reason: 'not-an-image', count: 1 },
            { reason: 'source-mode', count: 1 },
          ],
        ])
      },
    ))

  test('a source mode drop reports nothing once the editor is destroyed', () =>
    session('Start\n', { images: adapter }, async (editor, root, omitted) => {
      editor.setEditingMode('source')
      dropOn(root.querySelector('textarea')!, [pdf()], {})
      await editor.destroy()
      await settle()
      expect(omitted).toEqual([])
    }))

  test('a source mode drop reports nothing once another document loads', () =>
    session('Start\n', { images: adapter }, async (editor, root, omitted) => {
      editor.setEditingMode('source')
      dropOn(root.querySelector('textarea')!, [pdf()], {})
      editor.loadDocument({
        documentId: 'other',
        generation: 2,
        format: 'md',
        text: 'Other\n',
      })
      await settle()
      expect(omitted).toEqual([])
    }))

  test('a formatted drop of files with no HTML is reported', () =>
    session('Start\n', { images: adapter }, async (editor, root, omitted) => {
      void editor
      dropOn(formatted(root), [pdf(), image(), image('B.png')], {})
      await settle()
      expect(omitted).toEqual([
        [
          { reason: 'not-an-image', count: 1 },
          { reason: 'drop-without-html', count: 2 },
        ],
      ])
    }))

  test('a formatted drop of files with no HTML leaves images to a host that takes them but still reports other files', () =>
    session(
      'Start\n',
      { files: { imageDrops: 'host' } } as EditorOptions,
      async (_editor, root, omitted) => {
        dropOn(formatted(root), [pdf(), image()], {})
        await settle()
        expect(omitted).toEqual([[{ reason: 'not-an-image', count: 1 }]])
      },
    ))

  test('a formatted drop with images and files still reports the images', () =>
    session(
      'Start\n',
      { images: adapter, files: { imageDrops: 'host' } } as EditorOptions,
      async (_editor, root, omitted) => {
        dropOn(formatted(root), [image()], {})
        await settle()
        expect(omitted).toEqual([[{ reason: 'drop-without-html', count: 1 }]])
      },
    ))

  test('a drop of text and files with no HTML reports once', () =>
    session(
      'Start\n',
      { images: adapter },
      async (_editor, root, omitted, seen) => {
        dropOn(formatted(root), [pdf()], { 'text/plain': 'Dropped' })
        await settle()
        expect(omitted).toEqual([[{ reason: 'not-an-image', count: 1 }]])
        expect(seen).toHaveLength(1)
      },
    ))
})

describe('files that come through editor.paste', () => {
  const images = [
    { bytes, mimeType: 'image/png', filename: 'A.png' },
    { bytes, mimeType: 'image/png', filename: 'B.png' },
  ]
  const input = { text: 'Words', images }

  test('an image beside text pasted into a code block is reported', () =>
    session(
      '```\ncode\n```\n',
      { images: adapter },
      async (editor, _root, omitted) => {
        caretIn(editor, 'code_block')
        await editor.paste(input)
        expect(editor.snapshot().text).toContain('Words')
        expect(omitted).toEqual([[{ reason: 'code-block', count: 2 }]])
      },
    ))

  test('an image beside text pasted into a preserved Markdown block is reported', () =>
    session(
      literalSource,
      { images: adapter },
      async (editor, _root, omitted) => {
        caretIn(editor, 'literal_markdown')
        await editor.paste(input)
        expect(omitted).toEqual([[{ reason: 'code-block', count: 2 }]])
      },
    ))

  test('the plain-text preference reports images that came with text', () =>
    session(
      'Start\n',
      { images: adapter, textInput: { paste: 'plainText' } },
      async (editor, _root, omitted) => {
        await editor.paste(input)
        expect(omitted).toEqual([
          [{ reason: 'plain-text-preference', count: 2 }],
        ])
        await editor.paste({ text: '', images })
        expect(omitted).toHaveLength(1)
      },
    ))

  test('source mode reports images', () =>
    session('Start\n', { images: adapter }, async (editor, _root, omitted) => {
      editor.setEditingMode('source')
      await editor.paste(input)
      expect(editor.snapshot().text).toContain('Words')
      expect(omitted).toEqual([[{ reason: 'source-mode', count: 2 }]])
    }))

  test('an RTF document reports images', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const omitted: OmittedFiles[][] = []
    const editor = await InkKitEditor.mount(
      root,
      { changed() {}, filesOmitted: (report) => omitted.push(report) },
      { formats: ['rtf', 'md', 'txt'], images: adapter },
    )
    try {
      editor.loadDocument({
        documentId: 'rich',
        generation: 1,
        format: 'rtf',
        document: {
          version: 1,
          blocks: [
            { type: 'paragraph', content: [{ type: 'text', text: 'A' }] },
          ],
        },
      })
      await editor.paste(input)
      expect(omitted).toEqual([[{ reason: 'rich-text', count: 2 }]])
    } finally {
      await editor.destroy()
      root.remove()
    }
  })

  test('images the HTML refers to, and images that go in, are not reported', () =>
    session('Start\n', { images: adapter }, async (editor, _root, omitted) => {
      await editor.paste(input)
      await editor.paste({
        text: '',
        html: '<img src="x.png">',
        images: [{ bytes, mimeType: 'image/png', source: 'x.png' }],
      })
      expect(omitted).toEqual([])
    }))
})
