import { expect, test, vi } from 'vitest'
import {
  InkKitEditor,
  type DocumentInput,
  type FindSession,
  type FindState,
} from '../src/core'
import { searchOf } from './editor-access'

const input: DocumentInput = {
  documentId: 'find',
  generation: 1,
  format: 'md',
  text: 'One cat, two cats.\r\n\r\n**Cat** and CAT.\r\n',
}

async function run(
  body: (
    editor: InkKitEditor,
    session: FindSession,
    states: FindState[],
  ) => void | Promise<void>,
  document_: DocumentInput = input,
) {
  const root = document.createElement('div')
  document.body.append(root)
  const editor = await InkKitEditor.mount(root, { changed() {} })
  const states: FindState[] = []
  try {
    editor.loadDocument(document_)
    const session = editor.findSession((state) => states.push(state))
    await body(editor, session, states)
  } finally {
    vi.useRealTimers()
    await editor.destroy()
    root.remove()
  }
}
const position = (session: FindSession) => {
  const { current, total } = session.state()
  return [current, total]
}

test('find reports the count and selects the first match at or after the selection', () =>
  run((editor, session, states) => {
    expect(session.state()).toMatchObject({
      query: '',
      current: 0,
      total: 0,
      documentId: 'find',
      generation: 1,
    })
    expect(session.find('cat')).toBe(true)
    expect(position(session)).toEqual([1, 4])
    expect(states.at(-1)).toMatchObject({ query: 'cat', current: 1, total: 4 })
    expect(session.find('absent')).toBe(false)
    expect(states.at(-1)).toMatchObject({ current: 0, total: 0 })
    // The editor's own selection is on the first match, so the count is not an index of text.
    expect(editor.snapshot().text).toBe(input.text)
  }))

test('next and previous wrap, and the handler hears only changes', () =>
  run((_editor, session, states) => {
    session.find('cat')
    for (const expected of [2, 3, 4, 1]) {
      expect(session.next()).toBe(true)
      expect(session.state().current).toBe(expected)
    }
    expect(session.previous()).toBe(true)
    expect(session.state().current).toBe(4)
    expect(states.map((state) => state.current)).toEqual([1, 2, 3, 4, 1, 4])
    expect(session.find('cat')).toBe(true)
    expect(session.state().current).toBe(4)
    expect(states).toHaveLength(6)
  }))

test('a new query starting in the middle chooses by direction', () =>
  run((_editor, session) => {
    session.find('cat')
    session.next()
    session.next()
    expect(session.find('cats', { direction: 'previous' })).toBe(true)
    expect(position(session)).toEqual([1, 1])
    expect(session.find('t', { direction: 'previous' })).toBe(true)
    const { total, current } = session.state()
    expect(current).toBeGreaterThan(0)
    expect(current).toBeLessThanOrEqual(total)
  }))

test('replace changes one match, advances and reports the new count', () =>
  run((editor, session, states) => {
    session.find('cat')
    expect(session.replace('cat', 'dog')).toBe(true)
    expect(editor.snapshot().text).toBe(
      'One dog, two cats.\r\n\r\n**Cat** and CAT.\r\n',
    )
    expect(states.at(-1)).toMatchObject({ query: 'cat', total: 3, current: 1 })
    expect(
      editor
        .textSnapshot()
        .text.slice(
          editor.textSnapshot().selection.from,
          editor.textSnapshot().selection.to,
        ),
    ).toBe('cat')
    expect(session.replace('cat', 'dog')).toBe(true)
    expect(session.replace('cat', 'dog')).toBe(true)
    expect(session.replace('cat', 'dog')).toBe(true)
    expect(editor.snapshot().text).toBe(
      'One dog, two dogs.\r\n\r\n**dog** and dog.\r\n',
    )
    expect(session.state().total).toBe(0)
    expect(session.replace('cat', 'dog')).toBe(false)
    expect(editor.undo()).toBe(true)
    expect(session.state().total).toBe(1)
  }))

test('a match that already reads as the replacement is passed over without an undo step', () =>
  run((editor, session) => {
    session.find('cat')
    const before = editor.snapshot()
    expect(session.replace('cat', 'cat')).toBe(false)
    expect(editor.snapshot().text).toBe(before.text)
    expect(editor.snapshot().revision).toBe(before.revision)
    expect(session.state().current).toBe(2)
  }))

test('replaceAll is one undo step and updates the count', () =>
  run((editor, session, states) => {
    session.find('cat')
    expect(session.replaceAll('cat', 'owl')).toBe(4)
    expect(editor.snapshot().text).toBe(
      'One owl, two owls.\r\n\r\n**owl** and owl.\r\n',
    )
    expect(states.at(-1)).toMatchObject({ total: 0 })
    expect(editor.undo()).toBe(true)
    expect(editor.snapshot().text).toBe(input.text)
    expect(session.state().total).toBe(4)
    expect(session.replaceAll('absent', 'x')).toBe(0)
  }))

test('edits, undo and mode changes refresh the state without a call', () =>
  run((editor, session, states) => {
    session.find('cat')
    editor.selectTextRange({
      ...editor.textSnapshot().selection,
      from: 0,
      to: 0,
    })
    editor.insertText('cat ', 1)
    expect(states.at(-1)).toMatchObject({ total: 5 })
    editor.undo()
    expect(states.at(-1)).toMatchObject({ total: 4 })
    expect(editor.setEditingMode('source')).toBe(true)
    expect(states.at(-1)).toMatchObject({ query: 'cat', total: 4 })
    expect(editor.setEditingMode('formatted')).toBe(true)
    expect(states.at(-1)).toMatchObject({ query: 'cat', total: 4 })
    expect(session.next()).toBe(true)
  }))

for (const mode of ['formatted', 'source'] as const)
  test(`typing in ${mode} mode searches again only once typing pauses`, () =>
    run((editor, session, states) => {
      editor.setEditingMode(mode)
      session.find('cat')
      vi.useFakeTimers()
      const searches = vi.spyOn(searchOf(editor), 'matches')
      // The selection is on the first match, so the typed text replaces it.
      for (const letter of 'dog') editor.insertText(letter, 1)
      expect(states.at(-1)).toMatchObject({ current: 0, total: 3 })
      editor.selectTextRange({
        ...editor.textSnapshot().selection,
        from: 0,
        to: 0,
      })
      for (const letter of 'cat ') editor.insertText(letter, 1)
      vi.advanceTimersByTime(249)
      expect(searches).not.toHaveBeenCalled()
      // Formatted mode counts from the highlights, which follow each edit; source mode moves the earlier matches past it.
      expect(states.at(-1)).toMatchObject({
        query: 'cat',
        total: mode === 'formatted' ? 4 : 3,
      })
      vi.advanceTimersByTime(1)
      expect(searches).toHaveBeenCalledTimes(1)
      expect(states.at(-1)).toMatchObject({ query: 'cat', total: 4 })
      expect(session.next()).toBe(true)
      expect(session.state()).toMatchObject({ current: 2, total: 4 })
      expect(searches).toHaveBeenCalledTimes(1)
    }))

test('closing a session cancels its pending search', () =>
  run((editor, session) => {
    session.find('cat')
    vi.useFakeTimers()
    const searches = vi.spyOn(searchOf(editor), 'matches')
    editor.insertText('x', 1)
    session.close()
    vi.runAllTimers()
    expect(searches).not.toHaveBeenCalled()
  }))

test('a query with more than 10,000 matches counts and highlights the first 10,000 and still reaches the rest', () =>
  run(
    (editor, session, states) => {
      editor.selectTextRange({
        ...editor.textSnapshot().selection,
        from: 0,
        to: 0,
      })
      expect(session.find('a')).toBe(true)
      expect(states.at(-1)).toMatchObject({
        current: 1,
        total: 10_000,
        capped: true,
      })
      expect(
        document.querySelectorAll(
          '.ProseMirror-search-match, .ProseMirror-active-search-match',
        ),
      ).toHaveLength(10_000)
      expect(editor.searchMatches('a')).toHaveLength(10_005)
      expect(session.previous()).toBe(true)
      expect(editor.textSnapshot().selection).toMatchObject({
        from: 20_008,
        to: 20_009,
      })
      expect(session.state()).toMatchObject({
        current: 10_005,
        total: 10_005,
        capped: false,
      })
      expect(session.next()).toBe(true)
      expect(session.state()).toMatchObject({ current: 1 })
      editor.selectTextRange({
        ...editor.textSnapshot().selection,
        from: 19_998,
        to: 19_999,
      })
      expect(session.state()).toMatchObject({ current: 10_000 })
      // The replacement still matches, so the next match is past the first 10,000.
      expect(session.replace('a', 'A')).toBe(true)
      expect(editor.textSnapshot().selection).toMatchObject({
        from: 20_000,
        to: 20_001,
      })
      expect(session.state()).toMatchObject({ current: 10_001 })
    },
    { ...input, text: 'a '.repeat(10_005) },
  ))

const highlightCount = () =>
  document.querySelectorAll(
    '.ProseMirror-search-match, .ProseMirror-active-search-match',
  ).length

test('deleting matches and undoing keeps every match highlighted', () =>
  run(
    (editor, session, states) => {
      expect(session.find('a')).toBe(true)
      expect(highlightCount()).toBe(4_000)
      for (let round = 0; round < 3; round++) {
        const matches = editor.searchMatches('a')
        expect(
          editor.replaceTextRange(
            {
              ...matches[0]!,
              from: matches[500]!.from,
              to: matches[3_500]!.to,
            },
            '',
          ),
        ).toBe(true)
        expect(highlightCount()).toBe(editor.searchMatches('a').length)
        expect(editor.undo(1)).toBe(true)
        expect(highlightCount()).toBe(editor.searchMatches('a').length)
        expect(highlightCount()).toBe(4_000)
        expect(states.at(-1)).toMatchObject({ total: 4_000, capped: false })
      }
    },
    { ...input, text: 'a '.repeat(4_000) },
  ))

test('edits to a capped note keep the first 10,000 matches highlighted', () =>
  run(
    (editor, session, states) => {
      editor.selectTextRange({
        ...editor.textSnapshot().selection,
        from: 0,
        to: 0,
      })
      expect(session.find('a')).toBe(true)
      const last = () =>
        document
          .querySelector('.ProseMirror > p:last-child')!
          .querySelectorAll('.ProseMirror-search-match').length
      const edit = (from: number, to: number, text: string) => {
        const matches = editor.searchMatches('a')
        expect(
          editor.replaceTextRange(
            {
              ...matches[0]!,
              from: matches[from]!.from,
              to: to < 0 ? matches[from]!.from : matches[to]!.to,
            },
            text,
          ),
        ).toBe(true)
      }
      const expectHighlights = (
        matches: number,
        highlights: number,
        inLast: number,
      ) => {
        expect(editor.searchMatches('a')).toHaveLength(matches)
        expect(highlightCount()).toBe(highlights)
        expect(last()).toBe(inLast)
        expect(states.at(-1)).toMatchObject({
          total: highlights,
          capped: matches > highlights,
        })
      }
      expectHighlights(10_050, 10_000, 0)
      edit(0, 0, 'b')
      expectHighlights(10_049, 10_000, 1)
      edit(49, 98, '')
      expectHighlights(9_999, 9_999, 50)
      edit(0, -1, 'a ')
      expectHighlights(10_000, 10_000, 50)
      edit(0, -1, 'a ')
      expectHighlights(10_001, 10_000, 49)
    },
    { ...input, text: `${'a '.repeat(49)}a\n\n`.repeat(201) },
  ))

test('a reload keeps the query and a load clears it', () =>
  run((editor, session, states) => {
    session.find('cat')
    editor.reloadDocument({
      ...input,
      generation: 2,
      text: `${input.text}More cat.\r\n`,
    })
    expect(states.at(-1)).toMatchObject({
      query: 'cat',
      total: 5,
      generation: 2,
    })
    expect(
      document.querySelectorAll('.ProseMirror-search-match').length,
    ).toBeGreaterThan(0)
    editor.loadDocument({ ...input, documentId: 'other', generation: 3 })
    expect(states.at(-1)).toMatchObject({
      query: '',
      total: 0,
      documentId: 'other',
    })
    expect(document.querySelectorAll('.ProseMirror-search-match')).toHaveLength(
      0,
    )
  }))

test('a failed replacement puts the query and selection back', () =>
  run((editor, session) => {
    session.find('cat')
    session.next()
    const selection = editor.textSnapshot().selection
    editor.setEditable(false)
    expect(() => session.replace('cats', 'x')).toThrow(
      expect.objectContaining({ code: 'read-only' }),
    )
    expect(editor.textSnapshot().selection).toEqual(selection)
    expect(session.state()).toMatchObject({ query: 'cat', current: 2 })
    expect(() => session.find('cat', undefined, 99)).toThrow(
      expect.objectContaining({ code: 'stale-document' }),
    )
  }))

test('clear and close remove the highlights and stop the handler', () =>
  run((_editor, session, states) => {
    session.find('cat')
    session.clear()
    expect(states.at(-1)).toMatchObject({ query: '', total: 0 })
    session.find('cat')
    const count = states.length
    session.close()
    session.close()
    expect(document.querySelectorAll('.ProseMirror-search-match')).toHaveLength(
      0,
    )
    expect(() => session.next()).toThrow(
      expect.objectContaining({ code: 'destroyed' }),
    )
    expect(states).toHaveLength(count)
  }))

test('source mode counts and replaces over the displayed text', () =>
  run((editor, session) => {
    editor.setEditingMode('source')
    session.find('cat')
    expect(position(session)).toEqual([1, 4])
    expect(session.replace('cat', 'x')).toBe(true)
    expect(editor.snapshot().text).toBe(
      'One x, two cats.\r\n\r\n**Cat** and CAT.\r\n',
    )
    expect(session.state().total).toBe(3)
  }))

test('a handler that throws does not break the session', () =>
  run(async (editor) => {
    const report = vi.spyOn(globalThis, 'reportError').mockReturnValue()
    const failure = new Error('host failure')
    const session = editor.findSession(() => {
      throw failure
    })
    expect(session.find('cat')).toBe(true)
    expect(session.state().total).toBe(4)
    expect(report).toHaveBeenCalledWith(failure)
    report.mockRestore()
  }))

test('closing a session after the editor is destroyed does nothing, and so does closing twice', async () => {
  const root = document.createElement('div')
  document.body.append(root)
  const editor = await InkKitEditor.mount(root, { changed() {} })
  const states: FindState[] = []
  editor.loadDocument(input)
  const session = editor.findSession((state) => states.push(state))
  const idle = editor.findSession(() => {})
  session.find('cat')
  const count = states.length
  await editor.destroy()
  expect(() => session.close()).not.toThrow()
  expect(() => session.close()).not.toThrow()
  expect(() => idle.close()).not.toThrow()
  expect(() => session.next()).toThrow(
    expect.objectContaining({ code: 'destroyed' }),
  )
  expect(states).toHaveLength(count)
  root.remove()
})

test('a direction other than next, previous or omitted is refused and changes nothing', () =>
  run((editor, session, states) => {
    session.find('cat')
    const before = session.state()
    const selection = editor.textSnapshot().selection
    const count = states.length
    for (const direction of ['prev', 'forward', '', 'NEXT', 1, true, {}])
      expect(() =>
        session.find('cat', { direction } as unknown as { direction: 'next' }),
      ).toThrow(expect.objectContaining({ code: 'invalid-argument' }))
    expect(() =>
      session.find('dog', { direction: 'prev' } as unknown as {
        direction: 'next'
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid-argument' }))
    expect(session.state()).toEqual(before)
    expect(editor.textSnapshot().selection).toEqual(selection)
    expect(states).toHaveLength(count)
    expect(session.find('cat', {})).toBe(true)
    expect(
      session.find('cat', { direction: null } as unknown as {
        direction: 'next'
      }),
    ).toBe(true)
    expect(session.find('cat', { direction: 'previous' })).toBe(true)
    expect(session.find('cat', { direction: 'next' })).toBe(true)
  }))

test('a query or replacement that is not text is refused and changes nothing', () =>
  run((editor, session, states) => {
    session.find('cat')
    const before = session.state()
    const { text, selection } = editor.textSnapshot()
    const count = states.length
    for (const value of [5, {}, ['a'], true, null, undefined]) {
      const query = value as unknown as string
      for (const call of [
        () => session.find(query),
        () => session.replace(query, 'dog'),
        () => session.replace('cat', query),
        () => session.replaceAll(query, 'dog'),
        () => session.replaceAll('cat', query),
      ])
        expect(call).toThrow(
          expect.objectContaining({ code: 'invalid-argument' }),
        )
    }
    expect(session.state()).toEqual(before)
    expect(editor.textSnapshot()).toMatchObject({ text, selection })
    expect(states).toHaveLength(count)
  }))
