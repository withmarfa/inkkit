import { test, expect, observe, operation } from './fixtures'
import type { Page } from '@playwright/test'

const paragraph =
  'It recently came to my attention that a site of mine did not have the right stuff in place for agents. Can you look at my companies-house.uk website and ensure that it does have the right stuff in place? Also, can you make the other address redirect to it?'

interface Line {
  top: number
  bottom: number
  left: number
  right: number
  start: number
  end: number
}

async function open(
  page: Page,
  openFixture: (fixture?: string, query?: string) => Promise<void>,
  query = '',
) {
  await openFixture('everyday', query)
  await page.addStyleTag({
    content:
      '.inkkit-root { --inkkit-line-height: 1.55; --inkkit-reading-width: 360px }',
  })
  await page.evaluate(
    (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
    `${paragraph}\n\nAfter.\n`,
  )
  // Room for the whole editor, so the page never scrolls and the measured lines stay put.
  await page.setViewportSize({ width: 1280, height: 1400 })
  await page
    .locator('.inkkit-root .ProseMirror p')
    .first()
    .evaluate((p) => p.scrollIntoView({ block: 'center', behavior: 'instant' }))
}

const lines = (page: Page) =>
  page
    .locator('.inkkit-root .ProseMirror p')
    .first()
    .evaluate((p): Line[] => {
      const text = p.firstChild as Text
      const range = document.createRange()
      const out: Line[] = []
      for (let i = 0; i < text.length; i++) {
        range.setStart(text, i)
        range.setEnd(text, i + 1)
        const rect = [...range.getClientRects()].find((r) => r.width > 0)
        if (!rect) continue
        const line = out.find((l) => Math.abs(l.top - rect.top) < 2)
        if (line) {
          line.end = i
          line.right = Math.max(line.right, rect.right)
        } else
          out.push({
            top: rect.top,
            bottom: rect.bottom,
            left: rect.left,
            right: rect.right,
            start: i,
            end: i,
          })
      }
      return out
    })

const bar = (page: Page) =>
  page.locator('.inkkit-caret').evaluate((node) => {
    const rect = node.getBoundingClientRect()
    const style = getComputedStyle(node)
    return {
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left + rect.width / 2,
      width: rect.width,
      blink: style.animationDuration,
      shown: style.display !== 'none' && style.visibility !== 'hidden',
      colour: style.backgroundColor,
    }
  })

const surface = (page: Page) =>
  page.locator('.inkkit-root .ProseMirror').evaluate((node) => ({
    drawn: node.classList.contains('inkkit-drawn-caret'),
    caretColor: getComputedStyle(node).caretColor,
  }))

async function expectOn(page: Page, line: Line, x?: number) {
  await expect
    .poll(async () => {
      const b = await bar(page)
      return (
        b.shown &&
        Math.abs(b.top - line.top) <= 1 &&
        Math.abs(b.bottom - line.bottom) <= 1 &&
        (x === undefined || Math.abs(b.left - x) <= 2)
      )
    })
    .toBe(true)
}

async function expectNative(page: Page) {
  await expect
    .poll(async () => {
      const state = await surface(page)
      const b = await bar(page)
      return !state.drawn && !b.shown
    })
    .toBe(true)
  expect((await surface(page)).caretColor).toBe('rgb(0, 105, 209)')
}

const lineEnd = process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End'
const lineStart = process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home'
// Extending to the line start moves the engine's caret only from the end of the upper line, and collapsing back resets its choice, so call this last before a click.
const engineOnUpperLine = (page: Page) =>
  page.evaluate(() => {
    const selection = getSelection()!
    const node = selection.focusNode!
    const offset = selection.focusOffset
    selection.modify('extend', 'backward', 'lineboundary')
    const moved =
      selection.focusNode !== node || selection.focusOffset !== offset
    selection.collapse(node, offset)
    return moved
  })

test('the caret is the height of the text on the first and on wrapped lines', async ({
  page,
  openFixture,
}) => {
  await open(page, openFixture)
  const wrapped = await lines(page)
  expect(wrapped.length).toBeGreaterThanOrEqual(3)
  // One click, then arrow keys: quick clicks on neighbouring lines sometimes don't move the selection on Linux Chromium.
  await page.mouse.click(
    (wrapped[0]!.left + wrapped[0]!.right) / 2,
    (wrapped[0]!.top + wrapped[0]!.bottom) / 2,
  )
  await expectOn(page, wrapped[0]!)
  for (const line of wrapped.slice(1, 3)) {
    await page.keyboard.press('ArrowDown')
    await expectOn(page, line)
  }
  expect(await surface(page)).toEqual({
    drawn: true,
    caretColor: 'rgba(0, 0, 0, 0)',
  })
  const drawn = await bar(page)
  expect(drawn.colour).toBe('rgb(0, 105, 209)')
  await page.keyboard.press('ArrowUp')
  await expectOn(page, wrapped[1]!)
})

test('at a soft wrap the caret stands on the line the input chose', async ({
  page,
  openFixture,
}) => {
  await open(page, openFixture)
  const [first, second] = await lines(page)
  const box = (await page.locator('.inkkit-root .ProseMirror').boundingBox())!
  const middleOfFirst = () =>
    page.mouse.click(
      (first!.left + first!.right) / 2,
      (first!.top + first!.bottom) / 2,
    )
  await page.mouse.click(
    box.x + box.width - 4,
    (first!.top + first!.bottom) / 2,
  )
  await expectOn(page, first!)
  expect(await engineOnUpperLine(page)).toBe(true)
  await page.mouse.click(second!.left - 2, (second!.top + second!.bottom) / 2)
  await expectOn(page, second!, second!.left)
  expect(await engineOnUpperLine(page)).toBe(false)
  await middleOfFirst()
  await page.keyboard.press(lineEnd)
  await expectOn(page, first!)
  expect(await engineOnUpperLine(page)).toBe(true)
  await middleOfFirst()
  await page.keyboard.press(lineStart)
  await expectOn(page, first!, first!.left)
  await page.keyboard.press('ArrowDown')
  await expectOn(page, second!, second!.left)
  expect(await engineOnUpperLine(page)).toBe(false)
})

test('the engine caret returns where the drawn caret cannot stand in', async ({
  page,
  openFixture,
}) => {
  await open(page, openFixture)
  const [first] = await lines(page)
  // Each click lands somewhere new, so the engine doesn't count a double or triple click.
  let clicks = 0
  const clickFirstLine = () =>
    page.mouse.click(
      first!.left + 20 + 25 * clicks++,
      (first!.top + first!.bottom) / 2,
    )
  await clickFirstLine()
  await expectOn(page, first!)

  await page.keyboard.press('Shift+ArrowRight')
  await expectNative(page)
  await page.keyboard.press('ArrowLeft')
  await expectOn(page, first!)

  await page
    .locator('.inkkit-root .ProseMirror')
    .evaluate((node) =>
      node.dispatchEvent(
        new CompositionEvent('compositionstart', { bubbles: true, data: '' }),
      ),
    )
  await expectNative(page)
  await page
    .locator('.inkkit-root .ProseMirror')
    .evaluate((node) =>
      node.dispatchEvent(
        new CompositionEvent('compositionend', { bubbles: true, data: '' }),
      ),
    )
  await expectOn(page, first!)

  await operation(page, 'blur')
  await expect.poll(async () => (await bar(page)).shown).toBe(false)

  await clickFirstLine()
  await expectOn(page, first!)
  await operation(page, 'editable', { editable: false })
  await expect.poll(async () => (await surface(page)).drawn).toBe(false)
  await expect.poll(async () => (await bar(page)).shown).toBe(false)
  await operation(page, 'editable', { editable: true })

  await clickFirstLine()
  await expectOn(page, first!)
  expect(await operation(page, 'editingMode', { mode: 'source' })).toBe(true)
  await expect.poll(async () => (await bar(page)).shown).toBe(false)
})

const table = (align: string) => `| A | B |\n| - | ${align} |\n| x |   |\n`
const picture = '![x](asset:example)'
const linked = `[${picture}](https://example.com)`

const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  )

async function drawnWhereTypingLands(
  page: Page,
  name: string,
  letter = 'E',
): Promise<{ left: number }> {
  // The engine reports the caret's move after the key that made it.
  await settle(page)
  expect((await surface(page)).drawn, name).toBe(true)
  const before = await bar(page)
  expect(before.shown, name).toBe(true)
  expect(before.blink, name).toBe('1.1s')
  await page.keyboard.type(letter)
  await settle(page)
  const after = await bar(page)
  expect(after.width, name).toBe(before.width)
  expect(Math.abs(before.top - after.top), name).toBeLessThanOrEqual(1)
  expect(Math.abs(before.bottom - after.bottom), name).toBeLessThanOrEqual(1)
  return before
}

async function load(page: Page, source: string, keys: string[]) {
  await page.evaluate(
    (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
    source,
  )
  await operation(page, 'focus')
  for (const key of keys) await page.keyboard.press(key)
}

test('an empty line draws the caret that the next letter keeps', async ({
  page,
  openFixture,
}) => {
  await openFixture()
  await page.addStyleTag({
    content: '.inkkit-root { --inkkit-line-height: 1.8 }',
  })
  const cases: [name: string, source: string, keys: string[], saved: string][] =
    [
      ['new document', '', [], 'E\n'],
      ['heading', '# \n', [], '# E\n'],
      ['paragraph', 'One\n', [lineEnd, 'Enter'], 'One\n\nE\n'],
      ['emptied', 'a\n', [lineEnd, 'Backspace'], 'E\n'],
      ['list item', '- One\n', [lineEnd, 'Enter'], '- One\n- E\n'],
      ['task', '- [ ] One\n', [lineEnd, 'Enter'], '- [ ] One\n- [ ] E\n'],
      ['quote', '> One\n', [lineEnd, 'Enter'], '> One\n>\n> E\n'],
      ['line break', 'One\n', [lineEnd, 'Shift+Enter'], 'One\\\nE\n'],
      ['code block', '```\n```\n', [], '```\nE\n```\n'],
      ['code line', '```\nab\n```\n', [lineEnd, 'Enter'], '```\nab\nE\n```\n'],
    ]
  for (const [name, source, keys, saved] of cases) {
    await load(page, source, keys)
    await drawnWhereTypingLands(page, name)
    expect((await observe(page)).snapshot!.text, name).toBe(saved)
  }
  await load(page, 'One\n', [lineEnd, 'Enter'])
  await operation(page, 'format', { command: 'bold' })
  await drawnWhereTypingLands(page, 'stored mark')
  expect((await observe(page)).snapshot!.text).toBe('One\n\n**E**\n')
  for (const [index, align] of ['-', ':-:', '-:'].entries()) {
    await load(page, table(align), [])
    const cell = page.locator('.inkkit-root td').nth(1)
    // Each click lands somewhere new, so the engine doesn't count a double click.
    await cell.click({ position: { x: 20 + 40 * index, y: 10 } })
    const box = (await cell.locator('p').boundingBox())!
    const caret = await drawnWhereTypingLands(page, `cell ${align}`)
    expect(
      Math.abs(caret.left - box.x - (box.width * index) / 2),
      align,
    ).toBeLessThanOrEqual(1)
  }
})

type Beside = [selector: string, source: string, end: boolean]
const note = '\n\n[^1]: Note\n'
const besides: Record<string, Beside[]> = {
  everyday: [
    ['.inkkit-image', `~ ${picture}\n`, true],
    ['.inkkit-image', `${picture} ~\n`, false],
    ['.inkkit-image', `${linked}\n`, false],
    ['.inkkit-image', `${linked}\n`, true],
    ['.inkkit-footnote-reference', `[^1] ~${note}`, false],
    ['.inkkit-footnote-reference', `~[^1]${note}`, true],
    ['.inkkit-inline-source', '~ <wbr>\n', true],
  ],
  'linked-files': [
    ['.inkkit-wiki-link', '[[Projects/Overview|Overview]]\n', false],
    ['.inkkit-wiki-link', '~ [[Projects/Overview|Overview]]\n', true],
  ],
}

for (const [fixture, cases] of Object.entries(besides))
  test(`beside an inline object the caret stands at its edge, as tall as the text (${fixture})`, async ({
    page,
    openFixture,
  }) => {
    await openFixture(fixture)
    await page.addStyleTag({
      content: '.inkkit-root { --inkkit-line-height: 1.8 }',
    })
    for (const [dir, letter] of [
      ['ltr', 'E'],
      ['rtl', 'ש'],
    ] as const) {
      await page
        .locator('.inkkit-root')
        .evaluate((root, dir) => root.setAttribute('dir', dir), dir)
      for (const [selector, source, end] of cases) {
        const name = `${dir} ${end ? 'after' : 'before'} ${source}`
        await load(page, source.replace('~', letter), [])
        const line = page.locator('.inkkit-root .ProseMirror p').first()
        const object = line.locator(selector)
        if (selector === '.inkkit-image')
          await object
            .locator('img')
            .evaluate((node: HTMLImageElement) => node.decode())
        await line.click()
        const right = end === (dir === 'ltr')
        // Command with an arrow goes to a side of the line, and Home and End to an end of its text.
        const toEnd = process.platform === 'darwin' ? right : end
        await page.keyboard.press(toEnd ? lineEnd : lineStart)
        const box = (await object.boundingBox())!
        const caret = await drawnWhereTypingLands(page, name, letter)
        expect(
          Math.abs(caret.left - box.x - (right ? box.width : 0)),
          name,
        ).toBeLessThanOrEqual(1)
      }
    }
  })

test('after a file card, which has a line to itself, the caret stands on the line below', async ({
  page,
  openFixture,
}) => {
  await openFixture('linked-files')
  await load(page, 'a ![[Archive]]\n', [])
  const card = page.locator('.inkkit-root .ProseMirror .inkkit-file')
  await expect(card).toContainText('Archive')
  await page.keyboard.press('ArrowRight')
  await drawnWhereTypingLands(page, 'after')
  const box = (await card.boundingBox())!
  expect((await bar(page)).top).toBeGreaterThanOrEqual(box.y + box.height)
})

test('the caret stays at the edge of an image that finishes loading', async ({
  page,
  openFixture,
}) => {
  await openFixture()
  await page.addStyleTag({
    content: '.inkkit-root .inkkit-image img { max-width: 12px !important }',
  })
  await load(page, `a ${picture}\n`, [lineEnd])
  const image = page.locator('.inkkit-root .ProseMirror .inkkit-image')
  const img = image.locator('img')
  await img.evaluate(async (node: HTMLImageElement) => {
    await node.decode()
    const { src } = node
    node.src =
      'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='
    await node.decode()
    getSelection()!.modify('move', 'backward', 'character')
    getSelection()!.modify('move', 'forward', 'character')
    await new Promise((done) => setTimeout(done, 100))
    node.src = src
    await node.decode()
  })
  await expect
    .poll(async () => {
      const box = (await image.boundingBox())!
      return Math.abs((await bar(page)).left - box.x - box.width)
    })
    .toBeLessThanOrEqual(1)
})

test('a hidden comment beside the caret takes no room', async ({
  page,
  openFixture,
}) => {
  await openFixture()
  await load(page, 'Text%%c%%\n', [])
  const text = await page
    .locator('.inkkit-root .ProseMirror p')
    .evaluate((p) => {
      const range = document.createRange()
      range.selectNodeContents(p.firstChild!)
      return range.getBoundingClientRect().right
    })
  const { left } = await drawnWhereTypingLands(page, 'comment')
  expect(Math.abs(left - text)).toBeLessThanOrEqual(1)
})

test('rendering.drawnSelection false keeps the engine caret', async ({
  page,
  openFixture,
}) => {
  await open(page, openFixture, '&drawnSelection=false')
  const [first] = await lines(page)
  await page.mouse.click(
    (first!.left + first!.right) / 2,
    (first!.top + first!.bottom) / 2,
  )
  await expect(page.locator('.inkkit-caret')).toHaveCount(0)
  expect(await surface(page)).toEqual({
    drawn: false,
    caretColor: 'rgb(0, 105, 209)',
  })
})
