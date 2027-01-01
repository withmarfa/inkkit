import { expect, test, vi } from 'vitest'
import { InkKitEditor } from '../src/core'
import { edit, type Session } from './edit-source'

async function open(
  text: string,
  run: (editor: InkKitEditor, root: HTMLElement) => void,
) {
  const root = document.createElement('div')
  document.body.append(root)
  const editor = await InkKitEditor.mount(root, {
    changed() {},
    copy() {},
    openLink() {},
  })
  editor.loadDocument({
    documentId: 'tasks',
    format: 'md',
    text,
    generation: 1,
  })
  try {
    run(editor, root)
  } finally {
    await editor.destroy()
    root.remove()
  }
}

for (const marker of ['-', '*', '+', '3.', '4)']) {
  for (const newline of ['\n', '\r\n']) {
    test(`${JSON.stringify(marker + newline)} task toggles preserve bytes and history`, () => {
      const source = `Before${newline}${newline}${marker} [ ] Café 🐈${newline}${newline}After  ${newline}`
      return open(source, (editor, root) => {
        expect(editor.find('Café 🐈')).toBe(true)
        expect(editor.commandState().commands.format.toggleTask).toBe(true)
        expect(editor.format('toggleTask')).toBe(true)
        const checked = source.replace('[ ]', '[x]')
        expect(editor.snapshot().text).toBe(checked)
        expect(
          root.querySelector('[role="checkbox"]')?.getAttribute('aria-checked'),
        ).toBe('true')
        editor.undo()
        expect(editor.snapshot().text).toBe(source)
        editor.redo()
        expect(editor.snapshot().text).toBe(checked)
        expect(editor.format('toggleTask')).toBe(true)
        expect(editor.snapshot().text).toBe(source)
        editor.loadDocument({
          documentId: 'reopened',
          format: 'md',
          text: editor.snapshot().text,
          generation: 2,
        })
        expect(editor.snapshot().text).toBe(source)
        expect(
          root.querySelector('[role="checkbox"]')?.getAttribute('aria-checked'),
        ).toBe('false')
      })
    })

    test(`${JSON.stringify(marker + newline)} task-list formatting preserves markers`, () => {
      const source = `${marker} Café 🐈${newline}`
      return open(source, (editor) => {
        expect(editor.format('taskList')).toBe(true)
        const task = `${marker} [ ] Café 🐈${newline}`
        expect(editor.snapshot().text).toBe(task)
        editor.undo()
        expect(editor.snapshot().text).toBe(source)
        editor.redo()
        expect(editor.snapshot().text).toBe(task)
        expect(editor.format('taskList')).toBe(true)
        expect(editor.snapshot().text).toBe(source)
        editor.loadDocument({
          documentId: 'reopened',
          format: 'md',
          text: task,
          generation: 2,
        })
        expect(editor.snapshot().text).toBe(task)
      })
    })
  }
}

test('task command has an optional shortcut and obeys mutation guards', () =>
  open('- [ ] Task\n', (editor, root) => {
    editor.setKeymap({ toggleTask: ['Ctrl-Enter'] })
    expect(editor.keyDown({ key: 'Enter', ctrlKey: true }, 1)).toBe(true)
    expect(editor.snapshot().text).toBe('- [x] Task\n')
    editor.setEditable(false)
    expect(editor.commandState().commands.format.toggleTask).toBe(false)
    expect(() => editor.format('toggleTask')).toThrow(
      expect.objectContaining({ code: 'read-only' }),
    )
    const checkbox = root.querySelector<HTMLElement>('[role="checkbox"]')!
    expect(checkbox.getAttribute('aria-readonly')).toBe('true')
    checkbox.click()
    expect(editor.snapshot().text).toBe('- [x] Task\n')
    editor.setEditable(true)
    expect(() => editor.format('toggleTask', undefined, 0)).toThrow(
      expect.objectContaining({ code: 'stale-document' }),
    )
    const surface = root.querySelector<HTMLElement>('.ProseMirror')!
    surface.dispatchEvent(
      new CompositionEvent('compositionstart', { bubbles: true }),
    )
    expect(editor.commandState().commands.format.toggleTask).toBe(false)
    expect(() => editor.format('toggleTask')).toThrow(
      expect.objectContaining({ code: 'composition' }),
    )
    checkbox.click()
    surface.dispatchEvent(
      new CompositionEvent('compositionend', { bubbles: true }),
    )
    expect(editor.snapshot().text).toBe('- [x] Task\n')
  }))

test('toggleTask uses the innermost task and does nothing elsewhere', () =>
  open('- [ ] Parent\n  - [ ] Child\n  - Ordinary\n\nAfter\n', (editor) => {
    editor.find('Child')
    editor.format('toggleTask')
    expect(editor.snapshot().text).toBe(
      '- [ ] Parent\n  - [x] Child\n  - Ordinary\n\nAfter\n',
    )
    for (const text of ['Ordinary', 'After']) {
      editor.find(text)
      expect(editor.commandState().commands.format.toggleTask).toBe(false)
      expect(editor.format('toggleTask')).toBe(false)
    }
  }))

test('checkboxes follow edits, list conversions, undo and document replacement', () =>
  open('Intro\n\n- [ ] First\n- [x] Second\n', (editor, root) => {
    const boxes = () =>
      [...root.querySelectorAll('[role="checkbox"]')].map((node) => [
        node.getAttribute('aria-label'),
        node.getAttribute('aria-checked'),
      ])
    editor.find('Intro')
    editor.insertText('Longer intro', 1)
    expect(boxes()).toEqual([
      ['First', 'false'],
      ['Second', 'true'],
    ])
    editor.find('First')
    editor.insertText('Edited 🐈', 1)
    expect(boxes()).toEqual([
      ['Edited 🐈', 'false'],
      ['Second', 'true'],
    ])
    editor.format('taskList')
    expect(boxes()).toEqual([['Second', 'true']])
    editor.undo()
    expect(boxes()).toEqual([
      ['Edited 🐈', 'false'],
      ['Second', 'true'],
    ])
    editor.redo()
    editor.format('taskList')
    expect(boxes()).toEqual([
      ['Edited 🐈', 'false'],
      ['Second', 'true'],
    ])
    const detached = root.querySelector<HTMLElement>('[role="checkbox"]')!
    editor.loadDocument({
      documentId: 'new',
      format: 'md',
      text: '- [ ] Replacement\n',
      generation: 2,
    })
    detached.click()
    expect(editor.snapshot().text).toBe('- [ ] Replacement\n')
    expect(boxes()).toEqual([['Replacement', 'false']])
  }))

test('editing one task refreshes only changed checkbox labels and keeps read-only controls current', () => {
  const source =
    Array.from(
      { length: 500 },
      (_, index) => `+ [ ] Item ${index} café 😀`,
    ).join('\r\n') + '\r\n'
  return open(source, (editor, root) => {
    expect(editor.find('Item 250')).toBe(true)
    const boxes = () => [
      ...root.querySelectorAll<HTMLElement>('[role="checkbox"]'),
    ]
    const first = boxes()[0]!
    const setAttribute = Element.prototype.setAttribute
    let labels = 0
    const spy = vi
      .spyOn(Element.prototype, 'setAttribute')
      .mockImplementation(function (this: Element, name, value) {
        if (name === 'aria-label' && this.getAttribute('role') === 'checkbox')
          labels++
        setAttribute.call(this, name, value)
      })
    try {
      expect(editor.insertText('Edited 雪', 1)).toBe(true)
      expect(labels).toBeLessThan(10)
      expect(labels).toBeGreaterThan(0)
      expect(boxes()[250]!.getAttribute('aria-label')).toBe('Edited 雪 café 😀')
      expect(boxes()[0]).toBe(first)
      const saved = source.replace('Item 250', 'Edited 雪')
      expect(editor.snapshot().text).toBe(saved)
      editor.setEditable(false)
      expect(
        boxes().every((box) => box.getAttribute('aria-readonly') === 'true'),
      ).toBe(true)
      editor.setEditable(true)
      expect(
        boxes().every((box) => box.getAttribute('aria-readonly') === 'false'),
      ).toBe(true)
      editor.undo()
      expect(editor.snapshot().text).toBe(source)
      expect(boxes()[250]!.getAttribute('aria-label')).toBe('Item 250 café 😀')
      editor.redo()
      expect(editor.snapshot().text).toBe(saved)
      editor.loadDocument({
        documentId: 'reopened',
        generation: 2,
        format: 'md',
        text: saved,
      })
      expect(editor.snapshot().text).toBe(saved)
      expect(boxes()[250]!.getAttribute('aria-label')).toBe('Edited 雪 café 😀')
    } finally {
      spy.mockRestore()
    }
  })
})

const formats = [
  ['bold', '**', '**'],
  ['italic', '*', '*'],
  ['strikethrough', '~~', '~~'],
  ['highlight', '==', '=='],
  ['code', '`', '`'],
  ['underline', '<u>', '</u>'],
  ['link', '[', '](https://example.org)'],
] as const

// The text to format is between angle quotes.
test.each([
  ['a task', '- [ ] ‹buy› milk\n'],
  ['a whole task', '- [x] ‹buy milk›'],
  ['part of a word', '* [X] ‹bu›y milk\n'],
  ['a numbered task', '1. [ ] eggs\n2. [x] ‹buy› milk\n3. bread\n'],
  ['a nested task', '- [ ] shop\n  - [ ] ‹buy› milk\n    - [x] oat\n'],
  ['a parent task', '+   [x] ‹buy› milk\n    + [ ] oat\n'],
  ['a loose CRLF list', '- [ ] ‹buy› milk\r\n\r\n- [x] eggs\r\n\r\n  six\r\n'],
  ['a quote', '> - [ ] ‹buy› milk\n> - [x]\teggs\n'],
  ['a wrapped task', '- [ ] ‹buy› milk\nand **eggs**\n'],
  ['two spaces', '- [ ]  ‹buy› milk\n'],
  ['a tab', '- [ ]\t‹buy› milk\n'],
  ['a space and a tab', '- [x] \t‹buy› milk\n'],
  ['text on the next line', '- [ ]\n  ‹buy› milk\n'],
  ['unindented text on the next line', '- [ ] \n‹buy› milk\n'],
  ['CRLF text on the next line', '> * [X]\r\n>   ‹buy› milk\r\n'],
  ['a hard break first', '- [ ]  \n  ‹buy› milk\n'],
  ['a hidden comment first', '- [ ] <!-- a -->‹buy› milk\n'],
  ['an escaped box', '- \\[ \\] ‹buy› milk\n'],
  ['a box with no space', '- [ ]‹buy› milk\n'],
])(
  'formatting the first word and back keeps the bytes around it: %s',
  async (_, marked) => {
    const source = marked.replace(/[‹›]/g, '')
    const text = /‹(.*)›/.exec(marked)![1]!
    for (const [format, open, close] of formats) {
      const formatted = marked.replace('‹', open).replace('›', close)
      const apply = (from: string) =>
        edit(from, ({ editor }) => {
          expect(editor.find(text)).toBe(true)
          expect(
            editor.format(
              format,
              format === 'link'
                ? { destination: 'https://example.org' }
                : undefined,
            ),
          ).toBe(true)
        })
      expect(await apply(source)).toBe(formatted)
      if (format !== 'link') expect(await apply(formatted)).toBe(source)
    }
  },
)

test.each<[string, string, (session: Session) => unknown, string]>([
  [
    'typing formatting',
    '- [ ] buy milk\n',
    ({ editor, type }) => (editor.find('buy'), type('**X**')),
    '- [ ] **X** milk\n',
  ],
  [
    'pasting formatting',
    '- [ ]\tbuy milk\r\n',
    ({ editor, paste }) => (
      editor.find('buy'),
      paste({ text: 'X', html: '<b>X</b>' })
    ),
    '- [ ]\t**X** milk\r\n',
  ],
  [
    'a footnote',
    '- [ ]\n  **buy** milk\n',
    ({ editor, caret }) => (caret('buy', 'before'), editor.insertFootnote('n')),
    '- [ ]\n  [^n]**buy** milk\n\n[^n]: <br />\n',
  ],
  [
    'a hard break',
    '- [x] buy milk\n',
    ({ caret, key }) => (
      caret('buy', 'before'),
      key('Enter', { shiftKey: true })
    ),
    '- [x] \\\n  buy milk\n',
  ],
  [
    'deleting a formatted word',
    '- [ ] **buy** milk\n',
    ({ editor, key }) => (editor.find('buy'), key('Backspace')),
    '- [ ] &#x20;milk\n',
  ],
  [
    'typing after two spaces',
    '- [ ]  buy milk\n',
    ({ caret, type }) => (caret('milk'), type('s')),
    '- [ ]  buy milks\n',
  ],
  [
    'typing on the line after the box',
    '- [ ]\r\n  buy milk\r\n',
    ({ caret, type }) => (caret('milk'), type('s')),
    '- [ ]\r\n  buy milks\r\n',
  ],
  [
    'typing a letter before a literal >',
    '- [ ]\n      > buy milk\n',
    ({ caret, type }) => (caret('milk'), type('s')),
    '- [ ]\n      > buy milks\n',
  ],
  [
    'deleting up to a line ending after a literal >',
    '- [ ]\n      > buy\n  milk\n',
    ({ editor, key }) => (editor.find('buy'), key('Backspace')),
    '- [ ]\n      >&#x20;\n  milk\n',
  ],
  [
    'moving a numbered task down',
    '9. [ ] **buy** milk\n   see __notes__\n   * one\n10. [ ] eggs\n',
    ({ editor, caret }) => (caret('buy'), editor.moveBlock('down')),
    '9. [ ] eggs\n10. [ ] **buy** milk\n    see __notes__\n    * one\n',
  ],
  [
    'moving a numbered task with its text on the next line down',
    '1. [ ]\n   **buy** milk\n2. eggs\n',
    ({ editor, caret }) => (caret('buy'), editor.moveBlock('down')),
    '1. eggs\n2. [ ]\n   **buy** milk\n',
  ],
  [
    'moving a task numbered with a tab from 10 to 9',
    '9.\t[x] Order *food*\n10.\t[ ] Call Anna\n    - ring at noon\n    * ask about __rent__\n',
    ({ editor, caret }) => (caret('Anna'), editor.moveBlock('up')),
    '9.\t[ ] Call Anna\n    - ring at noon\n    * ask about __rent__\n10.\t[x] Order *food*\n',
  ],
  [
    'moving a formatted task numbered with a tab from 9 to 10',
    '9.\t[ ] **Call** Anna\n    see __notes__\n10.\tPay\n',
    ({ editor, caret }) => (caret('Anna'), editor.moveBlock('down')),
    '9.\tPay\n10.\t[ ] **Call** Anna\n    see __notes__\n',
  ],
  [
    'splitting a task with unindented text on the next line',
    '- [ ]\n**buy** milk\n  - oat\n',
    ({ caret, key, type }) => (caret('milk'), key('Enter'), type('tea')),
    '- [ ]\n**buy** milk\n- [ ] tea\n  - oat\n',
  ],
  [
    'splitting a CRLF task with its text indented on the next line',
    '- [ ] \r\n    buy milk\r\n  * oat __x__\r\n',
    ({ caret, key, type }) => (caret('milk'), key('Enter'), type('tea')),
    '- [ ] \r\n    buy milk\r\n- [ ] tea\r\n  * oat __x__\r\n',
  ],
  [
    'indenting an item under a task with unindented text on the next line',
    '- [ ]\nbuy milk\n- eggs\n',
    ({ caret, key }) => (caret('eggs'), key('Tab')),
    '- [ ]\nbuy milk\n  - eggs\n',
  ],
])(
  '%s keeps the rest of the task list as written',
  async (_, source, run, saved) => {
    expect(
      await edit(source, async (session) => {
        await run(session)
      }),
    ).toBe(saved)
  },
)

test('a footnote before a hard break whose spaces include the one after the box keeps the break', () =>
  open('- [ ]  \n  buy milk\n', (editor) => {
    const { snapshotId } = editor.textSnapshot()
    editor.selectTextRange({ snapshotId, from: 0, to: 0 })
    expect(editor.insertFootnote('n')).toBe(true)
    expect(editor.snapshot().text).toBe(
      '- [ ] [^n]\\\n  buy milk\n\n[^n]: <br />\n',
    )
  }))
