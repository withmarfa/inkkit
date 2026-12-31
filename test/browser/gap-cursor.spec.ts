import { test, expect, observe, operation } from './fixtures'
import type { Page } from '@playwright/test'

const intro = 'Intro line\n\n'
const cases = [
  {
    name: 'table',
    source: `${intro}| A | B |\n| - | - |\n| 1 | 2 |\n`,
    reach: async (page: Page) => {
      const rect = (await page.locator('.ProseMirror table').boundingBox())!
      await page.mouse.click(rect.x + 2, rect.y + rect.height + 12)
    },
  },
  {
    name: 'image',
    source: `${intro}![Example](asset:example)\n`,
    reach: async (page: Page) => operation(page, 'focus'),
  },
  {
    name: 'callout',
    source: `${intro}> [!note]\n> Body\n`,
    reach: async (page: Page) => {
      await page
        .locator('.ProseMirror blockquote p', { hasText: 'Body' })
        .click()
      await page.keyboard.press('End')
      await page.keyboard.press('ArrowDown')
    },
  },
  {
    name: 'divider',
    source: `${intro}---\n`,
    reach: async (page: Page) => {
      await operation(page, 'focus')
      await page.keyboard.press('ControlOrMeta+ArrowDown')
      await page.keyboard.press('ArrowDown')
    },
  },
  {
    name: 'callout with a fence',
    source: `${intro}> [!note]\n> \`\`\`js\n> const a = 1\n> \`\`\`\n`,
    reach: async (page: Page) => {
      await operation(page, 'focus')
      await page.keyboard.press('ControlOrMeta+ArrowDown')
      await page.keyboard.press('ArrowDown')
    },
  },
]

for (const { name, source, reach } of cases) {
  test(`a gap cursor after a final ${name} is a vertical caret one line tall`, async ({
    page,
    openFixture,
  }, testInfo) => {
    await openFixture()
    await page.evaluate(
      (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
      source,
    )
    await reach(page)
    const cursor = page.locator('.ProseMirror-gapcursor')
    await expect(cursor).toHaveCount(1)
    await expect(cursor).toHaveCSS('display', 'block')
    const line = await page
      .locator('.ProseMirror p')
      .first()
      .evaluate((p) => p.getBoundingClientRect().height)
    const caret = await cursor.evaluate((node) => {
      const style = getComputedStyle(node, '::after')
      return {
        width: parseFloat(style.width),
        height: parseFloat(style.height),
        colour: style.backgroundColor,
        animation: style.animationName,
        border: style.borderTopWidth,
      }
    })
    expect(caret).toMatchObject({
      colour: 'rgb(0, 105, 209)',
      animation: 'inkkit-caret-blink-a',
      border: '0px',
    })
    expect(caret.width).toBeGreaterThanOrEqual(1.5)
    expect(caret.width).toBeLessThanOrEqual(2)
    expect(Math.abs(caret.height - line)).toBeLessThanOrEqual(1.5)

    await page.addStyleTag({
      content: '.ProseMirror-gapcursor::after { animation: none !important }',
    })
    await cursor.evaluate((node) =>
      node.scrollIntoView({ block: 'center', behavior: 'instant' }),
    )
    // ProseMirror scrolls the selection into view a moment later; keep a capture only if the cursor stood still while it was taken.
    const place = () =>
      cursor.evaluate((node) => {
        const { x, y } = node.getBoundingClientRect()
        return { x, y }
      })
    let origin = await place()
    let screenshot: Awaited<ReturnType<typeof page.screenshot>> | undefined
    await expect
      .poll(async () => {
        origin = await place()
        screenshot = await page.screenshot()
        const after = await place()
        return after.x === origin.x && after.y === origin.y
      })
      .toBe(true)
    const drawn = await page.evaluate(
      async ({ origin, line, png }) => {
        const bitmap = await createImageBitmap(
          await (await fetch(`data:image/png;base64,${png}`)).blob(),
        )
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
        const context = canvas.getContext('2d')!
        context.drawImage(bitmap, 0, 0)
        const scale = bitmap.width / innerWidth
        // The accent also draws the focus ring, so look only beside the cursor.
        const region = {
          x: Math.floor((origin.x - 4) * scale),
          y: Math.floor((origin.y - 4) * scale),
          width: Math.ceil(12 * scale),
          height: Math.ceil((line + 8) * scale),
        }
        const { data, width, height } = context.getImageData(
          region.x,
          region.y,
          region.width,
          region.height,
        )
        const box = {
          left: Infinity,
          right: -Infinity,
          top: Infinity,
          bottom: -Infinity,
        }
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4
            const accent =
              Math.abs(data[i]! - 10) < 40 &&
              Math.abs(data[i + 1]! - 132) < 40 &&
              data[i + 2]! > 200
            if (!accent) continue
            box.left = Math.min(box.left, x)
            box.right = Math.max(box.right, x + 1)
            box.top = Math.min(box.top, y)
            box.bottom = Math.max(box.bottom, y + 1)
          }
        return {
          width: (box.right - box.left) / scale,
          height: (box.bottom - box.top) / scale,
          top: (region.y + box.top) / scale,
        }
      },
      { origin, line, png: screenshot!.toString('base64') },
    )
    testInfo.annotations.push({
      type: 'drawn',
      description: JSON.stringify({ origin, drawn, line }),
    })
    const above = await cursor.evaluate((node) => {
      const previous = node.previousElementSibling!
      return {
        bottom: previous.getBoundingClientRect().bottom,
        margin: parseFloat(getComputedStyle(previous).marginBottom),
      }
    })
    expect(
      Math.abs(drawn.top - above.bottom - above.margin),
    ).toBeLessThanOrEqual(3)
    expect(drawn.width).toBeGreaterThanOrEqual(1.5)
    expect(drawn.width).toBeLessThanOrEqual(3)
    expect(Math.abs(drawn.height - line)).toBeLessThanOrEqual(2)

    await page.keyboard.type('X')
    await expect
      .poll(async () => (await observe(page)).snapshot!.text)
      .toBe(`${source.replace(/\n+$/, '')}\n\nX\n`)
  })
}

const picture = '![Example](asset:example)'
const table = '| A | B |\n| - | - |\n| 1 | 2 |'

async function unbroken(page: Page) {
  const clip = await page.locator('.ProseMirror-gapcursor').evaluate((node) => {
    const { x, y } = node.getBoundingClientRect()
    const { height } = getComputedStyle(node, '::after')
    return { x, y: y + 2, width: 2, height: parseFloat(height) - 4 }
  })
  const png = (await page.screenshot({ clip })).toString('base64')
  return page.evaluate(async (png) => {
    const bitmap = await createImageBitmap(
      await (await fetch(`data:image/png;base64,${png}`)).blob(),
    )
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height)
    for (let i = 0; i < data.length; i += 4)
      if (data[i]! > 60 || data[i + 2]! < 180) return false
    return true
  }, png)
}

for (const query of ['', '&drawnSelection=false']) {
  test(`a gap cursor stands clear of the block after it${query && ' without the drawn caret'}`, async ({
    page,
    openFixture,
  }) => {
    await openFixture('everyday', query)
    await page.setViewportSize({ width: 1280, height: 1400 })
    await page.addStyleTag({
      content: '.ProseMirror-gapcursor::after { animation: none !important }',
    })
    const cursor = page.locator('.ProseMirror-gapcursor')
    let clicks = 0
    // Each click lands somewhere new, so the engine doesn't count a double click.
    const besidePicture = async () => {
      const box = (await page
        .locator('.inkkit-image-block > .inkkit-image')
        .first()
        .boundingBox())!
      await page.mouse.click(
        box.x + box.width + 40 * ++clicks,
        box.y + box.height / 2,
      )
    }
    for (const [name, next] of [
      ['picture', picture],
      ['divider', '---'],
      ['table', table],
      ['callout', '> [!note]\n> Body'],
      ['quoted picture', `> ${picture}`],
    ] as const) {
      const source = `Intro\n\n${picture}\n\n${next}\n\nEnd\n`
      await page.evaluate(
        (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
        source,
      )
      await besidePicture()
      await expect(cursor, name).toHaveCount(1)
      if (name === 'table')
        await page.locator('.ProseMirror th').first().hover()
      const place = await cursor.evaluate((node) => {
        const after = getComputedStyle(node, '::after')
        const grip = document.querySelector(
          '.inkkit-table-grip[data-inkkit-axis="row"]',
        )
        return {
          left: node.getBoundingClientRect().left,
          width: parseFloat(after.width),
          blink: after.animationDuration,
          editor: node.closest('.ProseMirror')!.getBoundingClientRect().left,
          next: Math.min(
            node.nextElementSibling!.getBoundingClientRect().left,
            grip?.getBoundingClientRect().left ?? Infinity,
          ),
        }
      })
      expect(place.width, name).toBe(2)
      expect(place.left + 2, name).toBeLessThan(place.next)
      expect(place.left, name).toBeGreaterThan(place.editor)
      await expect.poll(() => unbroken(page), { message: name }).toBe(true)
      expect((await observe(page)).snapshot!.text, name).toBe(source)
    }

    await page.addStyleTag({
      content: '.inkkit-root { --inkkit-column-inset: 0px }',
    })
    await page.evaluate(
      (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
      `Intro\n\n${picture}\n\n${picture}\n`,
    )
    await besidePicture()
    const [left, editor] = await cursor.evaluate((node) => [
      node.getBoundingClientRect().left,
      node.closest('.ProseMirror')!.getBoundingClientRect().left,
    ])
    expect(left).toBe(editor)
    await expect.poll(() => unbroken(page)).toBe(true)
  })
}
