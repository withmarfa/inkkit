import { expect, test, vi } from 'vitest'
import { textPieces } from '../src/drawn-selection'

function document(blocks: number): { root: HTMLElement; texts: Text[] } {
  const root = window.document.createElement('div')
  const texts: Text[] = []
  for (let i = 0; i < blocks; i++) {
    const block = window.document.createElement(i % 10 === 0 ? 'h2' : 'p')
    if (i % 10 === 0) block.append(window.document.createElement('span'))
    const text = window.document.createTextNode(`Block ${i}`)
    block.append(text)
    texts.push(text)
    root.append(block)
  }
  window.document.body.append(root)
  return { root, texts }
}

test('a range reads only the text it covers, wherever it starts in the document', () => {
  const { root, texts } = document(400)
  const range = window.document.createRange()
  range.setStart(texts[300]!, 2)
  range.setEnd(texts[305]!, 4)
  const spy = vi.spyOn(Range.prototype, 'comparePoint')
  const walked = vi.spyOn(TreeWalker.prototype, 'nextNode')
  const pieces = [...textPieces(range)].map((piece) => piece.toString())
  expect(pieces).toEqual([
    'ock 300',
    'Block 301',
    'Block 302',
    'Block 303',
    'Block 304',
    'Bloc',
  ])
  // The walk passes neither the 300 text nodes before the range nor any after it, and compares no positions.
  expect(spy).not.toHaveBeenCalled()
  expect(walked.mock.calls.length).toBeLessThanOrEqual(pieces.length)
  walked.mockRestore()
  spy.mockRestore()
  root.remove()
})

test('a range that starts between two children does not read the text before them', () => {
  const { root, texts } = document(400)
  const range = window.document.createRange()
  range.setStart(root, 300)
  range.setEnd(root, 303)
  const spy = vi.spyOn(Range.prototype, 'intersectsNode')
  expect([...textPieces(range)].map((piece) => piece.toString())).toEqual(
    texts.slice(300, 303).map((text) => text.data),
  )
  expect(spy).not.toHaveBeenCalled()
  spy.mockRestore()
  root.remove()
})

test('a range that starts at an element covers the text from that element', () => {
  const { root, texts } = document(30)
  const range = window.document.createRange()
  range.setStart(root.children[10]!, 1)
  range.setEnd(texts[12]!, 3)
  expect([...textPieces(range)].map((piece) => piece.toString())).toEqual([
    'Block 10',
    'Block 11',
    'Blo',
  ])
  root.remove()
})

test('a range inside one text node yields itself', () => {
  const { root, texts } = document(3)
  const range = window.document.createRange()
  range.setStart(texts[1]!, 1)
  range.setEnd(texts[1]!, 4)
  expect([...textPieces(range)].map((piece) => piece.toString())).toEqual([
    'loc',
  ])
  root.remove()
})

test('a range ending at an element stops at the last text before that point', () => {
  const { root, texts } = document(30)
  const range = window.document.createRange()
  range.setStart(texts[3]!, 2)
  range.setEnd(root.children[6]!, 0)
  expect([...textPieces(range)].map((piece) => piece.toString())).toEqual([
    'ock 3',
    'Block 4',
    'Block 5',
  ])
  range.setEnd(root.children[6]!, 1)
  expect([...textPieces(range)].map((piece) => piece.toString()).at(-1)).toBe(
    'Block 6',
  )
  root.remove()
})

test('a range holding no text yields nothing and does not walk on', () => {
  const { root } = document(400)
  const range = window.document.createRange()
  range.setStart(root, 10)
  range.setEnd(root, 10)
  const walked = vi.spyOn(TreeWalker.prototype, 'nextNode')
  expect([...textPieces(range)]).toEqual([])
  const between = window.document.createRange()
  between.setStart(root.children[11]!.lastChild!, 8)
  between.setEnd(root.children[12]!.firstChild!, 0)
  expect([...textPieces(between)]).toEqual([])
  expect(walked.mock.calls.length).toBeLessThanOrEqual(3)
  walked.mockRestore()
  root.remove()
})
