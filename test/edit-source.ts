import { ctxOf, importsOf } from './editor-access'
import { expect } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { InkKitEditor, type ClipboardInput } from '../src/index'

export interface Session {
  editor: InkKitEditor
  view: EditorView
  caret(text: string, side?: 'before' | 'after'): void
  key(key: string, modifiers?: { shiftKey?: boolean }): boolean
  type(text: string): void
  paste(input: ClipboardInput): Promise<void>
  drop(html: string): Promise<void>
  text(): string
}

export async function edit(
  source: string,
  body: (session: Session) => void | Promise<void>,
): Promise<string> {
  const root = document.createElement('div')
  document.body.append(root)
  const errors: string[] = []
  const editor = await InkKitEditor.mount(root, {
    changed() {},
    copy() {},
    openLink() {},
    error: (error) => errors.push(`${error.code}: ${error.message}`),
  })
  const view = ctxOf(editor).get(editorViewCtx) as EditorView
  const session: Session = {
    editor,
    view,
    caret(text, side = 'after') {
      let position = -1
      view.state.doc.descendants((node, from) => {
        if (position < 0 && node.isText && node.text!.includes(text))
          position =
            from +
            node.text!.indexOf(text) +
            (side === 'after' ? text.length : 0)
        return position < 0
      })
      expect(position, `"${text}" is in the document`).toBeGreaterThanOrEqual(0)
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(view.state.doc, position),
        ),
      )
    },
    key: (key, modifiers = {}) =>
      editor.keyDown({ key, code: key, ...modifiers }, 1),
    type(text) {
      for (const character of text)
        expect(editor.insertText(character, 1)).toBe(true)
    },
    async paste(input) {
      await editor.paste(input)
    },
    async drop(html) {
      const event = new Event('drop', { bubbles: true, cancelable: true })
      const data: Record<string, string> = { 'text/html': html }
      Object.defineProperties(event, {
        dataTransfer: {
          value: {
            getData: (type: string) => data[type] ?? '',
            types: Object.keys(data),
            files: [],
          },
        },
        clientX: { value: 0 },
        clientY: { value: 0 },
      })
      // jsdom has no layout, so the drop lands where the caret is.
      view.posAtCoords = () => ({
        pos: view.state.selection.from,
        inside: -1,
      })
      view.dom.dispatchEvent(event)
      const controller = importsOf(editor)
      for (let tick = 0; tick < 100 && controller.pending; tick++)
        await new Promise((resolve) => setTimeout(resolve, 0))
    },
    text: () => editor.snapshot().text,
  }
  try {
    editor.loadDocument({
      documentId: 'note',
      generation: 1,
      format: 'md',
      text: source,
    })
    await body(session)
    expect(errors).toEqual([])
    const saved = editor.snapshot().text
    expect(editor.snapshot().dirty).toBe(saved !== source)
    while (editor.undo(1));
    expect(editor.snapshot().text).toBe(source)
    expect(editor.snapshot().dirty).toBe(false)
    while (editor.snapshot().text !== saved && editor.redo(1));
    expect(editor.snapshot().text).toBe(saved)
    editor.loadDocument({
      documentId: 'note',
      generation: 2,
      format: 'md',
      text: saved,
    })
    expect(editor.snapshot().text).toBe(saved)
    return saved
  } finally {
    await editor.destroy()
    root.remove()
  }
}
