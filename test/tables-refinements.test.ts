import { ctxOf } from './editor-access'
import { expect, test, vi } from 'vitest'
import { commandsCtx, editorViewCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import { CellSelection, TableMap } from '@milkdown/kit/prose/tables'
import { TextSelection } from '@milkdown/kit/prose/state'
import { undo } from '@milkdown/kit/prose/history'
import { InkKitEditor, type ImageAdapter } from '../src/index'
import { pasteSpreadsheet } from '../src/spreadsheet'
import { moveRowCommand, moveColCommand } from '@milkdown/kit/preset/gfm'
import { configureTableMovement } from '../src/tables'

async function run(
  callback: (editor: InkKitEditor, ctx: Ctx) => void | Promise<void>,
  images?: ImageAdapter,
) {
  const root = document.createElement('div')
  document.body.append(root)
  const editor = await InkKitEditor.mount(
    root,
    {
      changed() {},
      copy() {},
      openLink() {},
    },
    { images },
  )
  const ctx = ctxOf(editor)
  try {
    await callback(editor, ctx)
  } finally {
    await editor.destroy()
    root.remove()
  }
}
const input = { documentId: 'tables', generation: 1, format: 'md' as const }
const source =
  '| Key | Value | Third |\n| :--- | ---: | :---: |\n| **z** | [link](/z) | `code` |\n| a | ~~strike~~ | ==highlight== |\n| b | last | end |\n'
function current(ctx: Ctx) {
  const view = ctx.get(editorViewCtx)
  let pos = -1
  view.state.doc.descendants((node, offset) => {
    if (node.type.name === 'table' && pos < 0) pos = offset
  })
  const table = view.state.doc.nodeAt(pos)!
  return { view, pos, table, map: TableMap.get(table) }
}
function select(
  ctx: Ctx,
  top: number,
  left: number,
  bottom = top + 1,
  right = left + 1,
  text = false,
) {
  const { view, pos, map } = current(ctx)
  const start = pos + 1 + map.map[top * map.width + left]!
  view.dispatch(
    view.state.tr.setSelection(
      text
        ? TextSelection.create(view.state.doc, start + 2)
        : CellSelection.create(
            view.state.doc,
            start,
            pos + 1 + map.map[(bottom - 1) * map.width + right - 1]!,
          ),
    ),
  )
}
function values(ctx: Ctx) {
  const { table } = current(ctx)
  const rows: string[][] = []
  table.forEach((row) => {
    const cells: string[] = []
    row.forEach((cell) => cells.push(cell.textContent))
    rows.push(cells)
  })
  return rows
}
function alignments(ctx: Ctx) {
  const { table } = current(ctx)
  const result: string[][] = []
  table.forEach((row) => {
    const cells: string[] = []
    row.forEach((cell) => cells.push(cell.attrs.alignment))
    result.push(cells)
  })
  return result
}
function reopen(editor: InkKitEditor, ctx: Ctx) {
  const before = values(ctx)
  const saved = editor.snapshot().text
  editor.loadDocument({ ...input, generation: 2, text: saved })
  expect(editor.snapshot().text).toBe(saved)
  expect(values(ctx)).toEqual(before)
}

test('row movement retains complete marked cell content, fixed header, selected block and isolated undo', () =>
  run((editor, ctx) => {
    editor.loadDocument({ ...input, text: source })
    select(ctx, 0, 0)
    expect(editor.table('moveRowDown')).toBe(false)
    select(ctx, 1, 0)
    expect(editor.table('moveRowUp')).toBe(false)
    select(ctx, 1, 0, 3, 3)
    expect(editor.table('moveRowDown')).toBe(true)
    expect(values(ctx).map((row) => row[0])).toEqual(['Key', 'b', 'z', 'a'])
    expect(editor.snapshot().text).toContain('**z**')
    expect(editor.snapshot().text).toContain('[link](/z)')
    expect(editor.snapshot().text).toContain('==highlight==')
    const view = ctx.get(editorViewCtx)
    expect(view.state.selection).toBeInstanceOf(CellSelection)
    undo(view.state, view.dispatch)
    expect(editor.snapshot().text).toBe(source)
    select(ctx, 2, 0, 3, 3)
    expect(editor.table('moveRowUp')).toBe(true)
    reopen(editor, ctx)
  }))

test('whole columns move complete content and alignment together, including header', () =>
  run((editor, ctx) => {
    editor.loadDocument({ ...input, text: source })
    select(ctx, 2, 1, 3, 3)
    expect(editor.table('moveColumnLeft')).toBe(true)
    expect(values(ctx)[0]).toEqual(['Value', 'Third', 'Key'])
    expect(
      alignments(ctx).every(
        (row) =>
          JSON.stringify(row) === JSON.stringify(['right', 'center', 'left']),
      ),
    ).toBe(true)
    expect(editor.table('moveColumnLeft')).toBe(false)
    const view = ctx.get(editorViewCtx)
    undo(view.state, view.dispatch)
    expect(editor.snapshot().text).toBe(source)
    select(ctx, 1, 0)
    expect(editor.table('moveColumnRight')).toBe(true)
    reopen(editor, ctx)
  }))

test('sort preserves complete rows, header and alignment; text order is explicit and stable', () =>
  run((editor, ctx) => {
    editor.loadDocument({
      ...input,
      text: '| Key | Identity |\n| --- | ---: |\n| b | first |\n| A | upper |\n| a | lower |\n| b | second |\n| | blank |\n',
    })
    select(ctx, 1, 1)
    expect(editor.table('sortRows', { column: 0 })).toBe(true)
    expect(values(ctx).map((row) => row[1])).toEqual([
      'Identity',
      'upper',
      'lower',
      'first',
      'second',
      'blank',
    ])
    expect(alignments(ctx).every((row) => row[1] === 'right')).toBe(true)
    expect(editor.table('sortRows', { column: 0 })).toBe(false)
    expect(editor.table('sortRows', { column: 0, order: 'descending' })).toBe(
      true,
    )
    expect(values(ctx).map((row) => row[1])).toEqual([
      'Identity',
      'first',
      'second',
      'lower',
      'upper',
      'blank',
    ])
    const view = ctx.get(editorViewCtx)
    undo(view.state, view.dispatch)
    expect(values(ctx).map((row) => row[1])).toEqual([
      'Identity',
      'upper',
      'lower',
      'first',
      'second',
      'blank',
    ])
    undo(view.state, view.dispatch)
    expect(values(ctx).map((row) => row[1])).toEqual([
      'Identity',
      'first',
      'upper',
      'lower',
      'second',
      'blank',
    ])
    select(ctx, 1, 0)
    editor.table('sortRows')
    reopen(editor, ctx)
  }))

test('numeric ordering supports finite decimals and exponents, stable ties and blanks last', () =>
  run((editor, ctx) => {
    editor.loadDocument({
      ...input,
      text: '| N | ID |\n| --- | --- |\n| 10 | ten |\n| 2e0 | first |\n| +2.0 | second |\n| -.5 | half |\n| | blank |\n',
    })
    select(ctx, 1, 0)
    expect(editor.table('sortRows', { comparison: 'number' })).toBe(true)
    expect(values(ctx).map((row) => row[1])).toEqual([
      'ID',
      'half',
      'first',
      'second',
      'ten',
      'blank',
    ])
    expect(
      editor.table('sortRows', { comparison: 'number', order: 'descending' }),
    ).toBe(true)
    expect(values(ctx).map((row) => row[1])).toEqual([
      'ID',
      'ten',
      'first',
      'second',
      'half',
      'blank',
    ])
    reopen(editor, ctx)
  }))

test.each(['NaN', 'Infinity', '1,000', '2kg', '0x10', '1e999'])(
  'numeric sort leaves a column holding %s unsorted, even beside blanks',
  (invalid) =>
    run((editor, ctx) => {
      const text = `| N |\n| --- |\n| |\n| ${invalid} |\n`
      editor.loadDocument({ ...input, text })
      select(ctx, 1, 0)
      expect(editor.table('sortRows', { comparison: 'number' })).toBe(false)
      expect(editor.snapshot()).toMatchObject({
        text,
        revision: 0,
        dirty: false,
      })
    }),
)

test('sort validates options and no active table returns false', () =>
  run((editor, ctx) => {
    editor.loadDocument({ ...input, text: 'Paragraph' })
    expect(editor.table('sortRows')).toBe(false)
    editor.loadDocument({ ...input, generation: 2, text: source })
    select(ctx, 1, 0)
    for (const options of [
      { column: 99 },
      { column: -1 },
      { comparison: 'locale' as 'text' },
      { order: 'random' as 'ascending' },
    ])
      expect(() => editor.table('sortRows', options)).toThrow(
        expect.objectContaining({ code: 'invalid-argument' }),
      )
  }))

test('spreadsheet TSV paste retains cells, quoted values and trailing empty cells while growing the table', () =>
  run(async (editor, ctx) => {
    editor.loadDocument({ ...input, text: source })
    select(ctx, 3, 1, 4, 2, true)
    expect(
      pasteSpreadsheet(ctx, { text: '"a ""quote"""\tb\t\r\nx\ty\tlast\r\n' }),
    ).toBe(true)
    expect(values(ctx).slice(3)).toEqual([
      ['b', 'a "quote"', 'b', ''],
      ['', 'x', 'y', 'last'],
    ])
    expect(
      alignments(ctx).every((row) => row[1] === 'right' && row[3] === 'left'),
    ).toBe(true)
    const clip = await editor.clipboardSnapshot()
    expect(clip.text).toContain('a "quote"')
    expect(clip.html).toContain('<table')
    const saved = editor.snapshot().text
    const view = ctx.get(editorViewCtx)
    undo(view.state, view.dispatch)
    expect(editor.snapshot().text).toBe(source)
    editor.loadDocument({ ...input, generation: 2, text: saved })
    expect(values(ctx).slice(3)).toEqual([
      ['b', 'a "quote"', 'b', ''],
      ['', 'x', 'y', 'last'],
    ])
  }))

test('spreadsheet selection replacement clears uncovered cells and pads ragged text rows', () =>
  run((editor, ctx) => {
    editor.loadDocument({ ...input, text: source })
    select(ctx, 1, 0, 3, 3)
    expect(pasteSpreadsheet(ctx, { text: 'one\ttwo\nthree' })).toBe(true)
    expect(values(ctx)).toEqual([
      ['Key', 'Value', 'Third'],
      ['one', 'two', ''],
      ['three', '', ''],
      ['b', 'last', 'end'],
    ])
    reopen(editor, ctx)
  }))

test('HTML spreadsheet paste retains inline marks and empties, uses destination alignment and can replace headers', () =>
  run((editor, ctx) => {
    editor.loadDocument({ ...input, text: source })
    select(ctx, 0, 0)
    expect(
      pasteSpreadsheet(ctx, {
        text: 'fallback',
        html: '<meta charset="utf-8"><table><tr><td><strong>Rich</strong></td><td></td></tr><tr><td><a href="/target">Link</a> <em>italic</em></td><td><p>two</p></td></tr></table>',
      }),
    ).toBe(true)
    expect(values(ctx).slice(0, 2)).toEqual([
      ['Rich', '', 'Third'],
      ['Link italic', 'two', 'code'],
    ])
    const saved = editor.snapshot().text
    expect(saved).toContain('**Rich**')
    expect(saved).toContain('[Link](/target)')
    expect(alignments(ctx)[0]).toEqual(['left', 'right', 'center'])
    reopen(editor, ctx)
  }))

test.each([
  { text: '"unfinished\tcell' },
  { text: '"closed"tail\tx' },
  { text: '"multi\nline"\tx' },
  { text: '"tab\tinside"\tx' },
  { text: '', html: '<table><tr><td colspan="2">merged</td></tr></table>' },
  {
    text: '',
    html: '<table><tr><td>a</td><td>b</td></tr><tr><td>ragged</td></tr></table>',
  },
  {
    text: '',
    html: '<table><tr><td><p>first</p><p>second</p></td></tr></table>',
  },
  {
    text: '',
    html: '<table><caption>authored</caption><tr><td>cell</td></tr></table>',
  },
  {
    text: '',
    html: '<table><tr><td><table><tr><td>nested</td></tr></table></td></tr></table>',
  },
  { text: '', html: '<table><tr><td><!--retain-->cell</td></tr></table>' },
  { text: '', html: '<table><tr><td><u>unsupported</u></td></tr></table>' },
])(
  'unsupported spreadsheet input rejects without losing original table: %j',
  (clipboard) =>
    run((editor, ctx) => {
      editor.loadDocument({ ...input, text: source })
      select(ctx, 1, 0)
      expect(() => pasteSpreadsheet(ctx, clipboard)).toThrow(
        'cannot be represented safely',
      )
      expect(editor.snapshot()).toMatchObject({
        text: source,
        dirty: false,
        revision: 0,
      })
    }),
)

test('spreadsheet rejects excessive growth and explicit/plain-text paths are left to normal paste', () =>
  run((editor, ctx) => {
    editor.loadDocument({ ...input, text: source })
    select(ctx, 1, 0)
    expect(() =>
      pasteSpreadsheet(ctx, { text: Array(101).fill('x').join('\t') }),
    ).toThrow()
    expect(() =>
      pasteSpreadsheet(ctx, { text: Array(101).fill('x\ty').join('\n') }),
    ).toThrow()
    expect(pasteSpreadsheet(ctx, { text: 'x\ty', plainText: true })).toBe(false)
    expect(pasteSpreadsheet(ctx, { text: 'x\ty', markdown: 'explicit' })).toBe(
      false,
    )
    expect(editor.snapshot().text).toBe(source)
  }))

test('public paste creates a TSV table with literal leading whitespace and punctuation and isolated undo', () =>
  run(async (editor, ctx) => {
    const text = 'Before\n\n\n'
    editor.loadDocument({ ...input, text })
    const view = ctx.get(editorViewCtx)
    view.dispatch(
      view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)),
    )
    await editor.paste({
      text: ' Header \tSecond\n **literal** | pipe \t&amp;\n',
    })
    expect(values(ctx)).toEqual([
      [' Header ', 'Second'],
      [' **literal** | pipe ', '&amp;'],
    ])
    const saved = editor.snapshot().text
    undo(view.state, view.dispatch)
    expect(editor.snapshot().text).toBe(text)
    editor.loadDocument({ ...input, generation: 2, text: saved })
    expect(values(ctx)).toEqual([
      [' Header', 'Second'],
      [' **literal** | pipe', '&amp;'],
    ])
  }))

test('public HTML spreadsheet paste creates a complete table and preserves header column alignment', () =>
  run(async (editor, ctx) => {
    editor.loadDocument({ ...input, text: '' })
    await editor.paste({
      text: 'H\tN\na\t2',
      html: '<table><tr><td style="text-align:center">H</td><td align="right">N</td></tr><tr><td>a</td><td>2</td></tr></table>',
    })
    expect(values(ctx)).toEqual([
      ['H', 'N'],
      ['a', '2'],
    ])
    expect(alignments(ctx)).toEqual([
      ['center', 'right'],
      ['center', 'right'],
    ])
    const saved = editor.snapshot().text
    const view = ctx.get(editorViewCtx)
    undo(view.state, view.dispatch)
    expect(editor.snapshot().text).toBe('')
    editor.loadDocument({ ...input, generation: 2, text: saved })
    expect(alignments(ctx)).toEqual([
      ['center', 'right'],
      ['center', 'right'],
    ])
  }))

test.each([
  '<table><tr><td>data-inkkit-reference 雪</td><td title="data-inkkit-footnote-reference">é</td></tr></table>',
  '<TABLE/ ><TR><TD>data-inkkit-reference 雪</TD><TD title="data-inkkit-comment">é</TD></TR></TABLE>',
])(
  'HTML spreadsheet classification uses elements and attributes, not cell text: %s',
  (html) =>
    run(async (editor, ctx) => {
      editor.loadDocument({ ...input, text: source })
      select(ctx, 1, 0)
      await editor.paste({ text: 'fallback', html: `\r\n${html}\r\n` })
      expect(values(ctx)[1]).toEqual(['data-inkkit-reference 雪', 'é', 'code'])
      expect(values(ctx)[2]).toEqual(['a', 'strike', 'highlight'])
      const saved = editor.snapshot().text
      const view = ctx.get(editorViewCtx)
      undo(view.state, view.dispatch)
      expect(editor.snapshot().text).toBe(source)
      editor.loadDocument({ ...input, generation: 2, text: saved })
      expect(editor.snapshot().text).toBe(saved)
      expect(values(ctx)[1]).toEqual(['data-inkkit-reference 雪', 'é', 'code'])
    }),
)

test('table-like text in an HTML attribute does not reject ordinary cell paste', () =>
  run(async (editor, ctx) => {
    editor.loadDocument({ ...input, text: source })
    select(ctx, 1, 0, 2, 1, true)
    await editor.paste({
      text: '雪',
      html: '<span title="<table> data-inkkit-comment">雪</span>',
    })
    expect(values(ctx)[1]).toEqual(['雪z', 'link', 'code'])
    reopen(editor, ctx)
  }))

test.each([
  'data-inkkit-reference="target"',
  'DATA-INKKIT-FOOTNOTE-REFERENCE="note"',
  'data-inkkit-comment="obsidian"',
])(
  'actual clipboard metadata still refuses a table-cell replacement: %s',
  (attribute) =>
    run(async (editor, ctx) => {
      editor.loadDocument({ ...input, text: source })
      select(ctx, 1, 0)
      await expect(
        editor.paste({
          text: '雪',
          html: `<TABLE/><TR><TD><span ${attribute}>雪</span></TD></TR></TABLE>`,
        }),
      ).rejects.toMatchObject({ code: 'preservation' })
      expect(editor.snapshot()).toMatchObject({
        text: source,
        dirty: false,
        revision: 0,
      })
      const view = ctx.get(editorViewCtx)
      expect(undo(view.state, view.dispatch)).toBe(false)
    }),
)

test('unsupported image table classification parses captured HTML once and keeps the original markup', () =>
  run(async (editor, ctx) => {
    editor.loadDocument({ ...input, text: '' })
    const html =
      '<table><caption>雪</caption>\r\n<tr><td><img/src="opaque:source" alt="é"></td><td><!--private-->cell</td></tr></table>'
    const writes = vi.spyOn(Element.prototype, 'innerHTML', 'set')
    try {
      await editor.paste({ text: 'fallback', html })
      expect(
        writes.mock.calls.filter(([value]) => value === html),
      ).toHaveLength(1)
    } finally {
      writes.mockRestore()
    }
    const saved = editor.snapshot().text
    expect(saved).toBe(
      '<table><caption>雪</caption>\n<tr><td><img/src="opaque:source" alt="é"></td><td>cell</td></tr></table>\n',
    )
    expect(ctx.get(editorViewCtx).dom.querySelector('img')).toBeNull()
    const view = ctx.get(editorViewCtx)
    undo(view.state, view.dispatch)
    expect(editor.snapshot().text).toBe('')
    editor.loadDocument({ ...input, generation: 2, text: saved })
    expect(editor.snapshot().text).toBe(saved)
  }))

test('an HTML image recognised by the parser uses managed import inside a table', () => {
  const importImage = vi.fn(async () => ({ reference: 'host:managed' }))
  return run(
    async (editor, ctx) => {
      editor.loadDocument({ ...input, text: '' })
      await editor.paste({
        text: 'H\n雪',
        html: '<table><tr><th>H</th></tr><tr><td><img/src="data:image/png;base64,AQ==" alt="雪"></td></tr></table>',
      })
      expect(importImage).toHaveBeenCalledOnce()
      expect(editor.snapshot().text).toBe(
        '| H                  |\n| ------------------ |\n| ![雪](host:managed) |\n',
      )
      reopen(editor, ctx)
    },
    {
      presentation: () => undefined,
      importImage,
      async exportImage() {
        return { bytes: new Uint8Array([1]), mimeType: 'image/png' }
      },
    },
  )
})

const hundredLines = Array.from({ length: 101 }, (_, index) => `line ${index}`)

// [pasted text, saved text of { text, markdown: text }, extra end-of-note
// break the paste rule adds to { text } only]
test.each([
  ['one\ttwo\t', 'one\ttwo\n', ''],
  ['def f():\n\treturn 1', 'def f():\nreturn 1\n', ''],
  ['\tfirst\n\tsecond', '```\nfirst\nsecond\n```\n', ''],
  ['def f():\r\n\treturn "雪"\r\n', 'def f():\nreturn "雪"\n', '\n<br />\n'],
  ['one\ttwo\nthree', 'one\ttwo\nthree\n', ''],
  ['"**unfinished\tcell', '"\\*\\*unfinished\tcell\n', ''],
  [
    hundredLines.map((line) => `\t${line}`).join('\n'),
    `\`\`\`\n${hundredLines.join('\n')}\n\`\`\`\n`,
    '',
  ],
])(
  'ambiguous tabbed plain text follows the Markdown route: %j',
  (text, markdownSaved, finalBreak) =>
    run(async (editor, ctx) => {
      editor.loadDocument({ ...input, text: '' })
      await editor.paste({ text, markdown: text })
      expect(editor.snapshot().text).toBe(markdownSaved)
      editor.loadDocument({ ...input, generation: 2, text: '' })
      await editor.paste({ text })
      expect(editor.snapshot().text).toBe(markdownSaved + finalBreak)
      expect(ctx.get(editorViewCtx).dom.querySelector('table')).toBeNull()
      const saved = editor.snapshot().text
      const view = ctx.get(editorViewCtx)
      undo(view.state, view.dispatch)
      expect(editor.snapshot().text).toBe('')
      editor.loadDocument({ ...input, generation: 3, text: saved })
      expect(editor.snapshot().text).toBe(saved)
    }),
)

test('rectangular TSV with CRLF, quotes, Unicode and empty cells creates a table', () =>
  run(async (editor, ctx) => {
    editor.loadDocument({ ...input, text: '' })
    await editor.paste({ text: '"名"\t"quote ""here"""\t\r\n雪\t2\t\r\n' })
    expect(values(ctx)).toEqual([
      ['名', 'quote "here"', ''],
      ['雪', '2', ''],
    ])
    reopen(editor, ctx)
  }))

test('non-table HTML takes precedence over rectangular tabbed fallback text', () =>
  run(async (editor, ctx) => {
    editor.loadDocument({ ...input, text: '' })
    await editor.paste({
      text: 'a\tb\nc\td',
      html: '<p><strong>Keep this</strong></p>',
    })
    expect(editor.snapshot().text).toBe('**Keep this**\n')
    expect(ctx.get(editorViewCtx).dom.querySelector('table')).toBeNull()
  }))

test('drag commands use fixed-header complete-content movement, follow selection and isolate undo', () =>
  run((editor, ctx) => {
    editor.loadDocument({ ...input, text: source })
    select(ctx, 1, 0)
    const commands = ctx.get(commandsCtx)
    expect(commands.call(moveRowCommand.key, { from: 0, to: 2 })).toBe(false)
    expect(commands.call(moveRowCommand.key, { from: 2, to: 0 })).toBe(false)
    expect(
      commands.call(moveRowCommand.key, {
        from: 1,
        to: 3,
        pos: current(ctx).pos + 1,
      }),
    ).toBe(true)
    expect(values(ctx).map((row) => row[0])).toEqual(['Key', 'a', 'b', 'z'])
    expect(editor.snapshot().text).toContain('[link](/z)')
    expect(current(ctx).view.state.selection).toBeInstanceOf(CellSelection)
    expect(commands.call(moveColCommand.key, { from: 2, to: 0 })).toBe(true)
    expect(values(ctx)[0]).toEqual(['Third', 'Key', 'Value'])
    expect(
      alignments(ctx).every(
        (row) =>
          JSON.stringify(row) === JSON.stringify(['center', 'left', 'right']),
      ),
    ).toBe(true)
    const view = ctx.get(editorViewCtx)
    undo(view.state, view.dispatch)
    expect(values(ctx)[0]).toEqual(['Key', 'Value', 'Third'])
    undo(view.state, view.dispatch)
    expect(editor.snapshot().text).toBe(source)
    configureTableMovement(ctx, () => false)
    expect(commands.call(moveRowCommand.key, { from: 1, to: 2 })).toBe(false)
    expect(editor.snapshot().text).toBe(source)
  }))

test('sort keys use readable clipboard content excluding author comments and retaining inline atom labels', () =>
  run(
    (editor, ctx) => {
      editor.loadDocument({
        ...input,
        text: '| N | ID |\n| --- | --- |\n| 10%%secret%% | ten |\n| 2<!--note--> | two |\n| %%blank%% | empty |\n',
      })
      select(ctx, 1, 0)
      expect(editor.table('sortRows', { comparison: 'number' })).toBe(true)
      expect(values(ctx).map((row) => row[1])).toEqual([
        'ID',
        'two',
        'ten',
        'empty',
      ])
      expect(editor.snapshot().text).toContain('%%secret%%')
      expect(editor.snapshot().text).toContain('<!--note-->')
      const view = ctx.get(editorViewCtx)
      undo(view.state, view.dispatch)
      editor.loadDocument({
        ...input,
        generation: 2,
        text: '| N | ID |\n| --- | --- |\n| ![z](/image) | image |\n| a | text |\n| [^a] | footnote |\n\n[^a]: body\n',
      })
      select(ctx, 1, 0)
      expect(editor.table('sortRows')).toBe(true)
      expect(values(ctx).map((row) => row[1])).toEqual([
        'ID',
        'footnote',
        'text',
        'image',
      ])
      expect(editor.snapshot().text).toContain('![z](/image)')
      expect(editor.snapshot().text).toContain('[^a]: body')
    },
    {
      presentation: () => undefined,
      async importImage() {
        return { reference: '/image' }
      },
      async exportImage() {
        return { bytes: new Uint8Array([1]), mimeType: 'image/png' }
      },
    },
  ))

test('unsupported HTML table outside a table retains its captured source without HTML comments, and coherent undo', () =>
  run(async (editor, ctx) => {
    editor.loadDocument({ ...input, text: '' })
    const html =
      '<table><caption>Do not drop</caption><colgroup><col span="2"></colgroup><tr><td>first</td><td>second<!--private--></td></tr></table>'
    const shown = html.replace('<!--private-->', '')
    await editor.paste({ text: 'first\tsecond', html })
    expect(editor.snapshot().text).toContain(shown)
    expect(editor.snapshot().text).not.toContain('private')
    const copied = await editor.clipboardSnapshot()
    expect(copied.markdown).toContain(shown)
    expect(copied.text).not.toContain('private')
    expect(copied.html).not.toContain('private')
    const saved = editor.snapshot().text
    const view = ctx.get(editorViewCtx)
    undo(view.state, view.dispatch)
    expect(editor.snapshot().text).toBe('')
    editor.loadDocument({ ...input, generation: 2, text: saved })
    expect(editor.snapshot().text).toBe(saved)
  }))

test('mixed heading and spreadsheet HTML retains the ordinary formatted clipboard path', () =>
  run(async (editor, ctx) => {
    editor.loadDocument({ ...input, text: '' })
    await editor.paste({
      text: 'Heading\nA\tB\none\ttwo',
      html: '<meta charset="utf-8"><h1>Heading</h1><p>Before <strong>bold</strong></p><table><tr><th>A</th><th>B</th></tr><tr><td>one</td><td>two</td></tr></table><p>After</p>',
    })
    const saved = editor.snapshot().text
    expect(saved).toMatch(/^# Heading\n/)
    expect(saved).toContain('Before **bold**')
    expect(saved).toContain('After')
    expect(values(ctx)).toEqual([
      ['A', 'B'],
      ['one', 'two'],
    ])
    expect(ctx.get(editorViewCtx).dom.querySelector('h1')?.textContent).toBe(
      'Heading',
    )
  }))

test('unsupported standalone image tables retain their complete raw structure without importing bytes', () =>
  run(async (editor, ctx) => {
    editor.loadDocument({ ...input, text: '' })
    const html =
      '<table><caption>Keep caption</caption><colgroup><col span="2"></colgroup><tr><td><img src="opaque:source" alt="Authored"></td><td>cell<!--private--></td></tr></table>'
    await editor.paste({
      text: 'Authored\tcell',
      html,
      images: [{ bytes: new Uint8Array([1]), mimeType: 'image/png' }],
    })
    const shown = html.replace('<!--private-->', '')
    const saved = editor.snapshot().text
    expect(saved).toContain(shown)
    expect(saved).not.toContain('private')
    expect(ctx.get(editorViewCtx).dom.querySelector('img')).toBeNull()
    const copy = await editor.clipboardSnapshot()
    expect(copy.markdown).toContain(shown)
    expect(copy.text).not.toContain('private')
    expect(copy.html).not.toContain('private')
    const view = ctx.get(editorViewCtx)
    undo(view.state, view.dispatch)
    expect(editor.snapshot().text).toBe('')
    editor.loadDocument({ ...input, generation: 2, text: source })
    select(ctx, 1, 0)
    await expect(
      editor.paste({ text: 'Authored\tcell', html }),
    ).rejects.toMatchObject({ code: 'preservation' })
    expect(editor.snapshot().text).toBe(source)
  }))

test('supported standalone image tables retain the existing managed-image importer', () => {
  let imports = 0
  return run(
    async (editor, ctx) => {
      editor.loadDocument({ ...input, text: '' })
      await editor.paste({
        text: 'H\nAuthored',
        html: '<table><tr><th>H</th></tr><tr><td><img src="opaque:source" alt="Authored"></td></tr></table>',
        images: [{ bytes: new Uint8Array([1]), mimeType: 'image/png' }],
      })
      expect(imports).toBe(1)
      expect(editor.snapshot().text).toContain('![Authored](host:managed)')
      expect(current(ctx).table.type.name).toBe('table')
    },
    {
      presentation: () => undefined,
      async importImage() {
        imports++
        return { reference: 'host:managed' }
      },
      async exportImage() {
        return { bytes: new Uint8Array([1]), mimeType: 'image/png' }
      },
    },
  )
})
