import { test, expect, operation } from './fixtures'
import type { Page } from '@playwright/test'

const paragraph =
  'It recently came to my attention that a site of mine did not have the right stuff in place for agents. Can you look at my companies-house.uk website and ensure that it does have the right stuff in place? Also, can you make the other address redirect to it?'

interface Line {
  top: number
  bottom: number
  left: number
  right: number
}

async function open(
  page: Page,
  openFixture: (fixture?: string, query?: string) => Promise<void>,
  query = '',
  source = `${paragraph}\n\nAfter.\n`,
) {
  await openFixture('everyday', query)
  await page.addStyleTag({
    content:
      '.inkkit-root { --inkkit-line-height: 1.55; --inkkit-reading-width: 360px }',
  })
  await page.evaluate(
    (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
    source,
  )
  // Room for the whole editor, so the page never scrolls and the measured lines stay put.
  await page.setViewportSize({ width: 1280, height: 1400 })
  await page
    .locator('.inkkit-root .ProseMirror')
    .evaluate((node) =>
      node.scrollIntoView({ block: 'center', behavior: 'instant' }),
    )
}

const lines = (page: Page, selector = '.inkkit-root .ProseMirror p') =>
  page
    .locator(selector)
    .first()
    .evaluate((block): Line[] => {
      const out: Line[] = []
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
      const range = document.createRange()
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node as Text
        for (let i = 0; i < text.length; i++) {
          range.setStart(text, i)
          range.setEnd(text, i + 1)
          const rect = [...range.getClientRects()].find((r) => r.width > 0)
          if (!rect) continue
          const line = out.find((l) => Math.abs(l.top - rect.top) < 2)
          if (line) {
            line.left = Math.min(line.left, rect.left)
            line.right = Math.max(line.right, rect.right)
          } else out.push({ ...rect.toJSON() })
        }
      }
      return out
    })

const drawn = (page: Page) =>
  page.evaluate(() => {
    const layer = document.querySelector('.inkkit-root .inkkit-selection-layer')
    const highlight = CSS.highlights?.get('inkkit-selection')
    return {
      layer: !!layer,
      bars: [...(layer?.children ?? [])].map((bar) => {
        const rect = bar.getBoundingClientRect()
        return {
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          right: rect.right,
          colour: getComputedStyle(bar).backgroundColor,
        }
      }),
      highlighted: highlight ? highlight.size : 0,
    }
  })

const lineHeight = (page: Page) =>
  page
    .locator('.inkkit-root .ProseMirror p')
    .first()
    .evaluate((p) => Number.parseFloat(getComputedStyle(p).lineHeight))

const middle = (line: Line) => ({
  x: (line.left + line.right) / 2,
  y: (line.top + line.bottom) / 2,
})

async function selectAcross(page: Page, from: Line, lines: number) {
  const start = middle(from)
  await page.mouse.click(start.x, start.y)
  for (let index = 0; index < lines; index++)
    await page.keyboard.press('Shift+ArrowDown')
}

test('a selection over wrapped lines is one bar per line, centred on its text', async ({
  page,
  openFixture,
}) => {
  await open(page, openFixture)
  const wrapped = await lines(page)
  expect(wrapped.length).toBeGreaterThanOrEqual(3)
  const height = await lineHeight(page)
  await selectAcross(page, wrapped[0]!, 2)
  await expect.poll(async () => (await drawn(page)).bars.length).toBe(3)
  const result = await drawn(page)
  expect(result.highlighted).toBe(0)
  for (const [index, bar] of result.bars.entries()) {
    const line = wrapped[index]!
    expect(Math.abs(bar.bottom - bar.top - height)).toBeLessThanOrEqual(1)
    expect(
      Math.abs((bar.top + bar.bottom) / 2 - (line.top + line.bottom) / 2),
    ).toBeLessThanOrEqual(1)
  }
  expect(Math.abs(result.bars[1]!.top - result.bars[0]!.bottom)).toBeLessThan(1)
  expect(Math.abs(result.bars[2]!.top - result.bars[1]!.bottom)).toBeLessThan(1)
  expect(Math.abs(result.bars[1]!.left - wrapped[1]!.left)).toBeLessThan(1)
  expect(result.bars[0]!.left).toBeGreaterThan(wrapped[0]!.left + 10)

  const active = result.bars[0]!.colour
  expect(result.bars.every((bar) => bar.colour === active)).toBe(true)
  await operation(page, 'blur')
  await expect
    .poll(async () => (await drawn(page)).bars[0]?.colour)
    .not.toBe(active)
  await page.mouse.click(middle(wrapped[1]!).x, middle(wrapped[1]!).y)
  await expect.poll(async () => (await drawn(page)).bars.length).toBe(0)
})

test('text behind an opaque background keeps the engine highlight', async ({
  page,
  openFixture,
}) => {
  await open(
    page,
    openFixture,
    '',
    'Before.\n\n```\nconst code = "selected text in a code block"\n```\n',
  )
  await page.addStyleTag({
    content: '.inkkit-root { --inkkit-code-background: rgb(240, 240, 240) }',
  })
  await page.locator('.inkkit-root .ProseMirror pre code').evaluate((code) => {
    // The code controls' labels sit in the same element but aren't editable text.
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.parentElement?.closest('[contenteditable="false"]')
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    })
    const first = walker.nextNode()!
    let last = first
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      last = node
    ;(code.closest('[contenteditable="true"]') as HTMLElement).focus()
    getSelection()!.setBaseAndExtent(first, 0, last, last.textContent!.length)
  })
  await expect
    .poll(async () => (await drawn(page)).highlighted)
    .toBeGreaterThan(0)
  expect((await drawn(page)).bars).toEqual([])
})

test('text behind an opaque background outside the window is highlighted once it scrolls into view', async ({
  page,
  openFixture,
}) => {
  await openFixture('everyday')
  await page.addStyleTag({
    content: '.inkkit-root { --inkkit-code-background: rgb(240, 240, 240) }',
  })
  await page.evaluate(
    (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
    [
      '```\nconst code = "selected text in a code block"\n```',
      ...Array.from({ length: 1500 }, (_, i) => `Paragraph ${i} of the note.`),
    ].join('\n\n'),
  )
  const highlighted = () =>
    page.evaluate(() => {
      const highlight = CSS.highlights.get('inkkit-selection')
      return [...(highlight ?? [])].map((range) => range.toString()).join('')
    })
  const scrollTo = (where: 'top' | 'middle' | 'bottom') =>
    page.evaluate(async (target) => {
      const root = document.querySelector('.inkkit-root')!
      root.scrollTo(
        0,
        target === 'top'
          ? 0
          : target === 'middle'
            ? root.scrollHeight / 2
            : root.scrollHeight,
      )
      for (let i = 0; i < 4; i++)
        await new Promise((done) => requestAnimationFrame(done))
    }, where)
  await page.locator('.inkkit-root .ProseMirror').focus()
  await page.keyboard.press('ControlOrMeta+A')
  await scrollTo('bottom')
  await expect.poll(highlighted).toBe('')
  await scrollTo('middle')
  expect(await highlighted()).toBe('')
  await scrollTo('top')
  await expect.poll(highlighted).toContain('selected text in a code block')
  const untouched = await page.evaluate(async () => {
    const before = CSS.highlights.get('inkkit-selection')
    document.querySelector('.inkkit-root')!.scrollBy(0, 20)
    for (let i = 0; i < 4; i++)
      await new Promise((done) => requestAnimationFrame(done))
    const after = CSS.highlights.get('inkkit-selection')
    return { held: before !== undefined, same: before === after }
  })
  expect(untouched).toEqual({ held: true, same: true })
  await scrollTo('bottom')
  await expect.poll(highlighted).toBe('')
})

test('rendering.drawnSelection false keeps the engine highlight', async ({
  page,
  openFixture,
}) => {
  await open(page, openFixture, '&drawnSelection=false')
  const wrapped = await lines(page)
  await selectAcross(page, wrapped[0]!, 2)
  await expect.poll(async () => (await drawn(page)).highlighted).toBe(1)
  expect((await drawn(page)).layer).toBe(false)
})

test('scrolling past a shrunk selection does not paint the dropped blocks', async ({
  page,
  openFixture,
}) => {
  await openFixture('everyday')
  const blocks = 200
  await page.evaluate(
    (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
    Array.from({ length: blocks }, (_, index) => `Paragraph ${index}.`).join(
      '\n\n',
    ),
  )
  await page.locator('.inkkit-root .ProseMirror').focus()
  await page.keyboard.press('ControlOrMeta+A')
  const root = page.locator('.inkkit-root')
  await root.evaluate((node) => node.scrollTo(0, 0))
  await expect
    .poll(() =>
      page.evaluate(() => {
        const bars = [
          ...document.querySelectorAll('.inkkit-selection-layer > *'),
        ]
        if (!bars.length) return false
        const lowest = Math.max(
          ...bars.map((bar) => bar.getBoundingClientRect().bottom),
        )
        return lowest < innerHeight * 3
      }),
    )
    .toBe(true)
  const cut = await page.evaluate(() => {
    const bars = [
      ...document.querySelectorAll('.inkkit-selection-layer > *'),
    ].map((bar) => bar.getBoundingClientRect().bottom)
    const lowest = Math.max(...bars)
    const past = [
      ...document.querySelectorAll('.inkkit-root .ProseMirror > p'),
    ].find(
      (block) => block.getBoundingClientRect().top > lowest + innerHeight * 2,
    )
    return past?.textContent ?? ''
  })
  const cutAt = Number(cut.match(/\d+/)?.[0])
  expect(cut.startsWith('Paragraph')).toBe(true)
  expect(cutAt).toBeGreaterThan(40)
  const snapshot = (await operation(page, 'textSnapshot')) as {
    snapshotId: string
    text: string
  }
  const offset = snapshot.text.indexOf(cut)
  expect(offset).toBeGreaterThan(0)
  await operation(page, 'selectTextRange', {
    range: { snapshotId: snapshot.snapshotId, from: 0, to: offset },
    options: { focus: false },
  })
  await root.evaluate(
    (node) =>
      new Promise<void>((resolve) => {
        node.scrollTo(0, node.scrollHeight)
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      }),
  )
  await expect
    .poll(() =>
      page.evaluate((cutAt) => {
        const rootRect = document
          .querySelector('.inkkit-root')!
          .getBoundingClientRect()
        const bars = [
          ...document.querySelectorAll('.inkkit-selection-layer > *'),
        ].map((bar) => bar.getBoundingClientRect())
        const late = [
          ...document.querySelectorAll('.inkkit-root .ProseMirror > p'),
        ].filter((block) => {
          const number = Number(block.textContent?.match(/\d+/)?.[0])
          return number > cutAt + 5
        })
        const shown = late.filter((block) => {
          const rect = block.getBoundingClientRect()
          return rect.bottom > rootRect.top && rect.top < rootRect.bottom
        })
        if (!shown.length) return 'hidden'
        const painted = shown.some((block) => {
          const rect = block.getBoundingClientRect()
          return bars.some(
            (bar) => bar.top < rect.bottom && bar.bottom > rect.top,
          )
        })
        return painted ? 'painted' : 'clear'
      }, cutAt),
    )
    .toBe('clear')
})

test('a selection of a long note draws only the blocks near the screen and follows a scroll', async ({
  page,
  openFixture,
}) => {
  await openFixture('everyday')
  const blocks = 3000
  await page.evaluate(
    (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
    Array.from(
      { length: blocks },
      (_, i) => `Paragraph ${i} of the note.`,
    ).join('\n\n'),
  )
  await page.locator('.inkkit-root .ProseMirror').focus()
  await page.keyboard.press('ControlOrMeta+A')
  const reading = () =>
    page.evaluate(() => {
      const viewport = innerHeight
      const bars = [
        ...document.querySelectorAll('.inkkit-selection-layer > *'),
      ].map((bar) => bar.getBoundingClientRect())
      const root = document.querySelector('.inkkit-root')!
      const rootRect = root.getBoundingClientRect()
      const visible = [
        ...document.querySelectorAll('.inkkit-root .ProseMirror > p'),
      ].filter((block) => {
        const rect = block.getBoundingClientRect()
        return rect.bottom > rootRect.top && rect.top < rootRect.bottom
      })
      return {
        bars: bars.length,
        near: bars.every(
          (bar) => bar.bottom > -viewport - 50 && bar.top < 2 * viewport + 50,
        ),
        covered: visible.every((block) => {
          const rect = block.getBoundingClientRect()
          return bars.some(
            (bar) => bar.top <= rect.bottom && bar.bottom >= rect.top,
          )
        }),
        visible: visible.length,
      }
    })
  await expect.poll(async () => (await reading()).bars).toBeGreaterThan(0)
  const top = await reading()
  expect(top.bars).toBeLessThan(blocks / 4)
  expect(top.near && top.covered && top.visible > 3).toBe(true)

  const measured = await page.evaluate(async () => {
    let calls = 0
    const original = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function (this: Element) {
      calls++
      return original.call(this)
    }
    const root = document.querySelector('.inkkit-root')!
    root.scrollTo(0, root.scrollHeight / 2)
    const frame = () => new Promise((done) => requestAnimationFrame(done))
    for (let i = 0; i < 4; i++) await frame()
    Element.prototype.getBoundingClientRect = original
    return calls
  })
  // Measuring every selected block would take thousands of calls.
  expect(measured).toBeLessThan(blocks / 4)
  await expect
    .poll(async () => (await reading()).covered && (await reading()).near)
    .toBe(true)
  const middle = await reading()
  expect(middle.visible).toBeGreaterThan(3)
  expect(middle.bars).toBeLessThan(blocks / 4)
})

test('revealing a selection taller than the screen measures only as far as the screen', async ({
  page,
  openFixture,
}) => {
  await openFixture('everyday')
  const blocks = 3000
  await page.evaluate(
    (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
    Array.from(
      { length: blocks },
      (_, i) => `Paragraph ${i} of the note.`,
    ).join('\n\n'),
  )
  await page.locator('.inkkit-root .ProseMirror').focus()
  await page.keyboard.press('ControlOrMeta+A')
  const snapshot = (await operation(page, 'textSnapshot')) as {
    snapshotId: string
    text: string
  }
  const result = await page.evaluate(async (snapshot) => {
    const root = document.querySelector('.inkkit-root')!
    root.scrollTo(0, root.scrollHeight / 2)
    const middle = root.scrollTop
    let calls = 0
    const original = Range.prototype.getClientRects
    Range.prototype.getClientRects = function (this: Range) {
      calls++
      return original.call(this)
    }
    await window.inkkitPlayground.operation('revealTextRange', {
      range: {
        snapshotId: snapshot.snapshotId,
        from: 0,
        to: snapshot.text.length,
      },
    })
    Range.prototype.getClientRects = original
    return { calls, middle, after: root.scrollTop }
  }, snapshot)
  expect(result.middle).toBeGreaterThan(0)
  expect(result.after).toBeLessThan(20)
  expect(result.calls).toBeLessThan(blocks / 4)
})

const longNote = (blocks: number, tail = '') =>
  Array.from({ length: blocks }, (_, i) =>
    i % 5 === 0 ? `## Section ${i}` : `Paragraph ${i} of the note.`,
  ).join('\n\n') + `\n\n${tail}Last paragraph.\n`

async function openLongNote(
  page: Page,
  openFixture: (fixture?: string, query?: string) => Promise<void>,
  text: string,
  preferences?: Record<string, boolean>,
) {
  await openFixture('everyday')
  await page.evaluate(
    (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
    text,
  )
  if (preferences) await operation(page, 'display', { preferences })
  await page.locator('.inkkit-root .ProseMirror').focus()
}

// A range comparison costs as many steps as the root has children in Chromium, so a key must not make one per drawn text node.
async function pressCounting(
  page: Page,
  act: string | (() => Promise<unknown>),
) {
  await page.evaluate(() => {
    const counts = { walked: 0, intersect: 0, compare: 0, rects: 0 }
    const probe = window as unknown as { selectionWork: typeof counts }
    probe.selectionWork = counts
    const patch = <T extends object>(
      proto: T,
      name: keyof T,
      field: keyof typeof counts,
    ) => {
      const original = proto[name] as (...args: unknown[]) => unknown
      Object.defineProperty(proto, name, {
        configurable: true,
        value: function (this: unknown, ...args: unknown[]) {
          counts[field]++
          return original.apply(this, args)
        },
      })
    }
    patch(TreeWalker.prototype, 'nextNode', 'walked')
    patch(Range.prototype, 'intersectsNode', 'intersect')
    patch(Range.prototype, 'comparePoint', 'compare')
    patch(Range.prototype, 'getClientRects', 'rects')
  })
  if (typeof act === 'string') await page.keyboard.press(act)
  else await act()
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  )
  return page.evaluate(() => {
    const probe = window as unknown as {
      selectionWork: Record<string, number>
    }
    return probe.selectionWork
  })
}

const shrinkByOneCharacter = (page: Page) => async () => {
  const snapshot = (await operation(page, 'textSnapshot')) as {
    snapshotId: string
    text: string
  }
  await operation(page, 'selectTextRange', {
    range: {
      snapshotId: snapshot.snapshotId,
      from: 0,
      to: snapshot.text.length - 1,
    },
    options: { focus: false },
  })
}

async function expectBoundedPaint(
  page: Page,
  work: Record<string, number>,
  blocks: number,
) {
  expect(work.intersect).toBe(0)
  expect(work.compare).toBeLessThan(16)
  expect(work.walked).toBeLessThan(blocks / 4)
  expect(work.rects).toBeLessThan(blocks / 4)
  const reading = await page.evaluate(() => {
    const bars = [
      ...document.querySelectorAll('.inkkit-selection-layer > *'),
    ].map((bar) => bar.getBoundingClientRect())
    const rootRect = document
      .querySelector('.inkkit-root')!
      .getBoundingClientRect()
    const shown = [
      ...document.querySelectorAll('.inkkit-root .ProseMirror > p'),
    ].filter((block) => {
      const rect = block.getBoundingClientRect()
      return rect.bottom > rootRect.top && rect.top < rootRect.bottom
    })
    return {
      bars: bars.length,
      shown: shown.length,
      // The last block holds the end that moved, so it may end early.
      covered: shown.slice(0, -1).every((block) => {
        const rect = block.getBoundingClientRect()
        return bars.some(
          (bar) => bar.top <= rect.bottom && bar.bottom >= rect.top,
        )
      }),
    }
  })
  expect(reading.shown).toBeGreaterThan(3)
  expect(reading.bars).toBeGreaterThan(0)
  expect(reading.bars).toBeLessThan(blocks / 4)
  expect(reading.covered).toBe(true)
}

test('shrinking a selection by one character reads only the text near the screen', async ({
  page,
  openFixture,
}) => {
  const blocks = 3000
  await openLongNote(page, openFixture, longNote(blocks))
  await page.keyboard.press('ControlOrMeta+A')
  await expect
    .poll(() => page.locator('.inkkit-selection-layer > *').count())
    .toBeGreaterThan(0)
  for (let press = 0; press < 3; press++)
    await expectBoundedPaint(
      page,
      await pressCounting(page, 'Shift+ArrowLeft'),
      blocks,
    )
})

test('a selection made backwards past the screen shrinks from its start without reading every block', async ({
  page,
  openFixture,
}) => {
  const blocks = 3000
  await openLongNote(page, openFixture, longNote(blocks))
  await page.evaluate(async () => {
    const root = document.querySelector('.inkkit-root .ProseMirror')!
    const first = root.firstChild!.firstChild as Text
    const last = root.lastChild!.lastChild as Text
    getSelection()!.setBaseAndExtent(last, last.length, first, 0)
    await new Promise((done) => requestAnimationFrame(done))
  })
  await expect
    .poll(() => page.locator('.inkkit-selection-layer > *').count())
    .toBeGreaterThan(0)
  for (let press = 0; press < 3; press++)
    await expectBoundedPaint(
      page,
      await pressCounting(page, 'Shift+ArrowRight'),
      blocks,
    )
})

test('a selection grown after an edit inside it and after a reload is drawn from the new text', async ({
  page,
  openFixture,
}) => {
  const blocks = 3000
  await openLongNote(page, openFixture, longNote(blocks))
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('edited ')
  await page.keyboard.press('ControlOrMeta+A')
  await expectBoundedPaint(
    page,
    await pressCounting(page, 'Shift+ArrowLeft'),
    blocks,
  )
  await page.evaluate(
    (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
    longNote(blocks, 'Reloaded. '),
  )
  await page.locator('.inkkit-root .ProseMirror').focus()
  await page.keyboard.press('ControlOrMeta+A')
  await expectBoundedPaint(
    page,
    await pressCounting(page, 'Shift+ArrowLeft'),
    blocks,
  )
  await expect(page.locator('.inkkit-root .ProseMirror')).toContainText(
    'Reloaded. Last paragraph',
  )
})

test('a selection across folded sections is drawn on the open text only', async ({
  page,
  openFixture,
}) => {
  const blocks = 3000
  await openLongNote(page, openFixture, longNote(blocks), {
    foldHeadings: true,
  })
  await page.keyboard.press('ControlOrMeta+Home')
  for (const name of ['Section 0', 'Section 5', 'Section 10'])
    await page
      .getByRole('button', { name: `Fold section ${name}`, exact: true })
      .click()
  await page.locator('.inkkit-root .ProseMirror').focus()
  await page.keyboard.press('ControlOrMeta+A')
  await expect
    .poll(() => page.locator('.inkkit-selection-layer > *').count())
    .toBeGreaterThan(0)
  await expectBoundedPaint(
    page,
    await pressCounting(page, shrinkByOneCharacter(page)),
    blocks,
  )
  await page.evaluate(() =>
    document.querySelector('.inkkit-root')!.scrollTo(0, 0),
  )
  const visibleBars = await page.evaluate(() => {
    const hidden = document.querySelector('.inkkit-folded-content')!
    const rect = hidden.getBoundingClientRect()
    return [...document.querySelectorAll('.inkkit-selection-layer > *')].filter(
      (bar) => {
        const box = bar.getBoundingClientRect()
        return rect.height > 0 && box.top < rect.bottom && box.bottom > rect.top
      },
    ).length
  })
  expect(visibleBars).toBe(0)
})

test('a selection across a table draws its cells', async ({
  page,
  openFixture,
}) => {
  const blocks = 3000
  const table = '| A | B |\n| - | - |\n| one | two |\n| three | four |'
  await openLongNote(page, openFixture, longNote(blocks, `${table}\n\n`))
  await page.keyboard.press('ControlOrMeta+A')
  await expect
    .poll(() => page.locator('.inkkit-selection-layer > *').count())
    .toBeGreaterThan(0)
  await page.evaluate(
    () =>
      new Promise((done) => {
        const root = document.querySelector('.inkkit-root')!
        root.scrollTo(0, root.scrollHeight)
        requestAnimationFrame(() => requestAnimationFrame(done))
      }),
  )
  const work = await pressCounting(page, shrinkByOneCharacter(page))
  expect(work.intersect).toBe(0)
  expect(work.walked).toBeLessThan(blocks / 4)
  const cells = await page.evaluate(() => {
    const bars = [
      ...document.querySelectorAll('.inkkit-selection-layer > *'),
    ].map((bar) => bar.getBoundingClientRect())
    return [...document.querySelectorAll('.inkkit-root .ProseMirror td')].map(
      (cell) => {
        const rect = cell.getBoundingClientRect()
        return bars.some(
          (bar) =>
            bar.top < rect.bottom &&
            bar.bottom > rect.top &&
            bar.left < rect.right &&
            bar.right > rect.left,
        )
      },
    )
  })
  expect(cells.length).toBe(4)
  expect(cells.every(Boolean)).toBe(true)
})
