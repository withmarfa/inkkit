import type { Page } from '@playwright/test'
import { test, expect, observe, operation } from './fixtures'

const standalone = 'Before\n\n![Fixture](images/native.png)\n\nAfter\n'

async function open(page: Page, text: string, fixture = 'images') {
  await page.goto(`/?fixture=${fixture}&configuration=rich`)
  await expect
    .poll(() =>
      page.evaluate(
        () => window.inkkitPlayground?.observe().snapshot?.documentId,
      ),
    )
    .toBe(`fixture:${fixture}`)
  await page.evaluate(
    (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
    text,
  )
  await expect(
    page.locator('.ProseMirror .inkkit-image img').first(),
  ).toBeVisible()
}

const text = async (page: Page) => (await observe(page)).snapshot!.text
const selectedImage = (page: Page) =>
  page.locator('.inkkit-image-block.ProseMirror-selectednode')

/** Waits until the page stops scrolling: WebKit reveals a typed caret a frame or more after the keystroke. */
async function scrollSettled(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let previous = NaN
        let still = 0
        const frame = () => {
          const top = document
            .querySelector('.ProseMirror')!
            .getBoundingClientRect().top
          still = top === previous ? still + 1 : 0
          previous = top
          if (still >= 3) resolve()
          else requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
      }),
  )
}

async function caretIn(page: Page, content: string, side: 'start' | 'end') {
  const line = page.locator('.ProseMirror p', { hasText: content })
  await scrollSettled(page)
  const box = (await line.boundingBox())!
  await page.mouse.click(
    side === 'start' ? box.x + 1 : box.x + box.width - 1,
    box.y + box.height / 2,
  )
  await page.keyboard.press(side === 'start' ? 'Home' : 'End')
  await expect
    .poll(async () => {
      const snapshot = (await observe(page)).textSnapshot!
      const at = snapshot.text.indexOf(content)
      return snapshot.selection.from - at
    })
    .toBe(side === 'start' ? 0 : content.length)
}

async function clickBesideImage(page: Page, index = 0) {
  const card = page.locator('.inkkit-image-block > .inkkit-image').nth(index)
  const row = page.locator('.inkkit-image-block').nth(index)
  await scrollSettled(page)
  const cardBox = (await card.boundingBox())!
  const rowBox = (await row.boundingBox())!
  expect(rowBox.x + rowBox.width).toBeGreaterThan(
    cardBox.x + cardBox.width + 20,
  )
  await page.mouse.click(
    cardBox.x + cardBox.width + 20,
    cardBox.y + cardBox.height / 2,
  )
}

test('typing after clicking beside an image writes a paragraph below it', async ({
  page,
}) => {
  await open(page, standalone)
  await clickBesideImage(page)
  await expect(page.locator('.ProseMirror-gapcursor')).toHaveCount(1)
  await page.keyboard.type('Typed')
  expect(await text(page)).toBe(
    'Before\n\n![Fixture](images/native.png)\n\nTyped\n\nAfter\n',
  )
  const card = (await page.locator('.inkkit-image-block').boundingBox())!
  const typed = (await page
    .locator('.ProseMirror p', { hasText: 'Typed' })
    .boundingBox())!
  expect(typed.y).toBeGreaterThanOrEqual(card.y + card.height)
  await operation(page, 'undo')
  expect(await text(page)).toBe(standalone)
  await operation(page, 'redo')
  expect(await text(page)).toBe(
    'Before\n\n![Fixture](images/native.png)\n\nTyped\n\nAfter\n',
  )
})

test('Enter beside an image opens a paragraph, and typing on a selected image keeps it', async ({
  page,
}) => {
  await open(page, standalone)
  await clickBesideImage(page)
  await page.keyboard.press('Enter')
  await page.keyboard.type('Line')
  expect(await text(page)).toBe(
    'Before\n\n![Fixture](images/native.png)\n\nLine\n\nAfter\n',
  )
  await page.locator('.inkkit-image-block img').click()
  await expect(selectedImage(page)).toHaveCount(1)
  await page.keyboard.type('Z')
  expect(await text(page)).toBe(
    'Before\n\n![Fixture](images/native.png)\n\nZ\n\nLine\n\nAfter\n',
  )
})

test('arrow keys move past an image, selecting it on the way', async ({
  page,
}) => {
  await open(page, standalone)
  await caretIn(page, 'Before', 'end')
  await page.keyboard.press('ArrowDown')
  await expect(selectedImage(page)).toHaveCount(1)
  await page.keyboard.press('ArrowDown')
  await expect(selectedImage(page)).toHaveCount(0)
  await page.keyboard.type('X')
  expect(await text(page)).toBe(
    'Before\n\n![Fixture](images/native.png)\n\nXAfter\n',
  )
  await page.keyboard.press('Backspace')
  await page.keyboard.press('ArrowUp')
  await expect(selectedImage(page)).toHaveCount(1)
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('End')
  await page.keyboard.type('Y')
  expect(await text(page)).toBe(
    'BeforeY\n\n![Fixture](images/native.png)\n\nAfter\n',
  )
  await page.keyboard.press('Backspace')
  await page.keyboard.press('ArrowRight')
  await expect(selectedImage(page)).toHaveCount(1)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.type('Z')
  expect(await text(page)).toBe(
    'Before\n\n![Fixture](images/native.png)\n\nZAfter\n',
  )
  await page.keyboard.press('Backspace')
  await page.keyboard.press('ArrowLeft')
  await expect(selectedImage(page)).toHaveCount(1)
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.type('W')
  expect(await text(page)).toBe(
    'BeforeW\n\n![Fixture](images/native.png)\n\nAfter\n',
  )
})

const image = '![Fixture](images/native.png)'
const grid = '| A |\n| - |\n| 1 |'
const fence = '```js\nab\n```'

const place = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector('.inkkit-root .ProseMirror')!
    if (root.querySelector('.ProseMirror-gapcursor')) return 'gap'
    const node = root.querySelector('.ProseMirror-selectednode')
    if (node) return node.nodeName === 'HR' ? 'divider' : 'picture'
    const { focusNode, focusOffset } = getSelection()!
    const block = (
      focusNode instanceof Element ? focusNode : focusNode!.parentElement
    )!.closest('p, code')!
    const text =
      [...block.childNodes]
        .filter((n) => n.nodeType === 3 || n.nodeName === 'SPAN')
        .at(-1)?.textContent ?? ''
    const rest = document.createRange()
    rest.selectNodeContents(block)
    rest.setStart(focusNode!, focusOffset)
    const at = text.length - rest.toString().length
    return `${text.slice(0, at)}|${text.slice(at)}`
  })

const documentStart =
  process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home'
const documentEnd =
  process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End'
// Home does not move the caret in WebKit on macOS.
const lineStart = process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home'

// Every stop from the start of the document to its end and back; `|` is the cursor.
const walks: [name: string, blocks: string[], down: string[], up: string[]][] =
  [
    [
      'pictures between text',
      ['One', image, image, 'Two'],
      ['|One', 'picture', 'picture', '|Two'],
      ['|Two', 'picture', 'picture', 'One|'],
    ],
    [
      'pictures at both ends',
      [image, 'One', image],
      ['gap', 'picture', '|One', 'picture', 'gap'],
      ['gap', 'picture', 'One|', 'picture', 'gap'],
    ],
    [
      'dividers',
      ['One', '---', image, '---', 'Two'],
      ['|One', 'divider', 'gap', 'picture', 'divider', '|Two'],
      ['|Two', 'divider', 'picture', 'gap', 'divider', 'One|'],
    ],
    [
      'tables',
      ['One', image, grid, grid, 'Two'],
      ['|One', 'picture', '|A', '|1', 'gap', '|A', '|1', '|Two'],
      ['|Two', '|1', '|A', 'gap', '1|', '|A', 'picture', 'One|'],
    ],
    [
      'a picture that starts a quote',
      [`> ${image}\n>\n> ${image}`, 'One'],
      ['gap', 'gap', 'picture', 'picture', '|One'],
      ['|One', 'picture', 'picture', 'gap', 'gap'],
    ],
    [
      'a list item',
      [`- One\n\n  ${image}\n\n  ${image}`, 'Two'],
      ['|One', 'picture', 'picture', '|Two'],
      ['|Two', 'picture', 'picture', 'One|'],
    ],
    [
      'a hidden comment',
      ['One', image, '%%c%%', image, 'Two'],
      ['|One', 'picture', 'picture', '|Two'],
      ['|Two', 'picture', 'picture', 'One|'],
    ],
    [
      'hidden comments beside text',
      ['One', '%%c%%', image, '%%c%%', 'Two'],
      ['|One', 'picture', '|Two'],
      ['|Two', 'picture', 'One|'],
    ],
    [
      'hidden comments at both ends',
      ['%%c%%', image, 'One', image, '%%c%%', '<!-- d -->'],
      ['gap', 'picture', '|One', 'picture', 'gap'],
      ['gap', 'picture', 'One|', 'picture', 'gap'],
    ],
    [
      'a hidden comment between tables',
      ['One', grid, '%%c%%', grid, 'Two'],
      ['|One', '|A', '|1', 'gap', '|A', '|1', '|Two'],
      ['|Two', '|1', '|A', 'gap', '1|', '|A', 'One|'],
    ],
    [
      'code after code',
      [image, fence, fence],
      ['gap', 'picture', '|ab', '|ab'],
      ['|ab', '|ab', 'picture', 'gap'],
    ],
    [
      'code',
      ['One', image, fence, image, 'Two'],
      ['|One', 'picture', '|ab', 'picture', '|Two'],
      ['|Two', 'picture', 'ab|', 'picture', 'One|'],
    ],
  ]

test('Up and Down go from picture to picture, and stop at a gap nothing else reaches', async ({
  page,
}) => {
  await open(page, standalone)
  for (const [name, blocks, down, up] of walks) {
    const source = `${blocks.join('\n\n')}\n`
    await page.evaluate(
      (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
      source,
    )
    await operation(page, 'focus')
    const walk = async (key: string, expected: string[]) => {
      for (const [index, stop] of expected.entries()) {
        if (index) await page.keyboard.press(key)
        await expect
          .poll(() => place(page), { message: `${name}: ${key} ${index}` })
          .toBe(stop)
      }
    }
    await page.keyboard.press(documentStart)
    await walk('ArrowDown', down)
    await page.keyboard.press(documentEnd)
    // From the start of the line, where WebKit takes Up into a code block's controls.
    if (up[0] !== 'gap') await page.keyboard.press(lineStart)
    await walk('ArrowUp', up)
    expect(await text(page), name).toBe(source)
  }
})

test('Left and Right go from picture to picture', async ({ page }) => {
  const source = `One\n\n${image}\n\n${image}\n\nTwo\n`
  await open(page, source)
  await caretIn(page, 'One', 'end')
  for (const [key, stops] of [
    ['ArrowRight', ['picture', 'picture', '|Two']],
    ['ArrowLeft', ['picture', 'picture', 'One|']],
  ] as const)
    for (const stop of stops) {
      await page.keyboard.press(key)
      await expect.poll(() => place(page)).toBe(stop)
    }
  expect(await text(page)).toBe(source)
})

test('an arrow key at the first or last gap stays there', async ({ page }) => {
  for (const block of [image, grid, '***']) {
    await open(page, `${standalone}`)
    const source = `${block}\n\nMid\n\n${block}\n`
    await page.evaluate(
      (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
      source,
    )
    await operation(page, 'focus')
    for (const [edge, keys, saved] of [
      [documentEnd, ['ArrowDown', 'ArrowRight'], `${source}\nX\n`],
      [documentStart, ['ArrowUp', 'ArrowLeft'], `X\n\n${source}`],
    ] as const) {
      await page.keyboard.press(edge)
      for (const key of [keys[0], ...keys, ...keys]) {
        await page.keyboard.press(key)
        await expect.poll(() => place(page), { message: block }).toBe('gap')
      }
      await page.keyboard.type('X')
      expect(await text(page)).toBe(saved)
      await operation(page, 'undo')
      expect(await text(page)).toBe(source)
    }
  }
})

test('typing at each stop beside pictures starts a paragraph there', async ({
  page,
}) => {
  const source = `${image}\n\n${image}\n`
  await open(page, source)
  await operation(page, 'focus')
  for (const [downs, saved] of [
    `X\n\n${image}\n\n${image}\n`,
    `${image}\n\nX\n\n${image}\n`,
    `${image}\n\n${image}\n\nX\n`,
    `${image}\n\n${image}\n\nX\n`,
  ].entries()) {
    await page.keyboard.press(documentStart)
    for (let i = 0; i < downs; i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.type('X')
    expect(await text(page)).toBe(saved)
    await operation(page, 'undo')
    expect(await text(page)).toBe(source)
  }
})

test('Backspace and Delete next to an image select it first and never join text to it', async ({
  page,
}) => {
  await open(page, standalone)
  await caretIn(page, 'After', 'start')
  await page.keyboard.press('Backspace')
  await expect(selectedImage(page)).toHaveCount(1)
  expect(await text(page)).toBe(standalone)
  await page.keyboard.press('Backspace')
  expect(await text(page)).toBe('Before\n\nAfter\n')
  await operation(page, 'undo')
  expect(await text(page)).toBe(standalone)
  await caretIn(page, 'Before', 'end')
  await page.keyboard.press('Delete')
  await expect(selectedImage(page)).toHaveCount(1)
  expect(await text(page)).toBe(standalone)
  await page.keyboard.press('Delete')
  expect(await text(page)).toBe('Before\n\nAfter\n')
})

test('inserting images leaves the caret below the last one, by API and at a drop point', async ({
  page,
}) => {
  await open(page, 'Start\n\n![Fixture](images/native.png)\n')
  await caretIn(page, 'Start', 'end')
  await operation(page, 'insertImages', {
    images: [
      { reference: 'images/one.png', alt: 'One' },
      { reference: 'images/two.png', alt: 'Two' },
    ],
  })
  await page.keyboard.type('Typed')
  expect(await text(page)).toBe(
    'Start\n\n![One](images/one.png)\n\n![Two](images/two.png)\n\nTyped\n\n![Fixture](images/native.png)\n',
  )
  await scrollSettled(page)
  const last = (await page.locator('.inkkit-image-block').last().boundingBox())!
  await operation(page, 'insertImages', {
    images: [{ reference: 'images/drop.png', alt: 'Drop' }],
    at: { clientX: last.x + 10, clientY: last.y + last.height / 2 },
  })
  await page.keyboard.type('End')
  expect(await text(page)).toBe(
    'Start\n\n![One](images/one.png)\n\n![Two](images/two.png)\n\nTyped\n\n![Fixture](images/native.png)\n\n![Drop](images/drop.png)\n\nEnd\n',
  )
})

test('inserting images with the caret in a table cell puts them inline in it', async ({
  page,
}) => {
  const source = '| Name | Size |\n| --- | --- |\n| one | two |\n'
  await open(page, `${source}\n![Fixture](images/native.png)\n`)
  await caretIn(page, 'two', 'end')
  await operation(page, 'insertImages', {
    images: [
      { reference: 'images/one.png', alt: 'One' },
      { reference: 'images/two.png', alt: 'Two' },
    ],
  })
  await page.keyboard.type('!')
  const saved = `| Name | Size |\n| --- | --- |\n| one | two![One](images/one.png)![Two](images/two.png)! |\n\n![Fixture](images/native.png)\n`
  expect(await text(page)).toBe(saved)
  await expect(page.locator('td .inkkit-image')).toHaveCount(2)
  await operation(page, 'undo')
  await operation(page, 'undo')
  expect(await text(page)).toBe(`${source}\n![Fixture](images/native.png)\n`)
  await operation(page, 'redo')
  await operation(page, 'redo')
  expect(await text(page)).toBe(saved)
})

test('inserting images with the caret in a code block places them after it', async ({
  page,
}) => {
  await open(page, '```\ncode\n```\n\n![Fixture](images/native.png)\n')
  const code = page.locator('.ProseMirror pre', { hasText: 'code' })
  const box = (await code.boundingBox())!
  await page.mouse.click(box.x + 20, box.y + box.height / 2)
  await expect
    .poll(async () => (await observe(page)).commandState!.caret.block.type)
    .toBe('codeBlock')
  await operation(page, 'insertImages', {
    images: [{ reference: 'images/one.png', alt: 'One' }],
  })
  expect(await text(page)).toBe(
    '```\ncode\n```\n\n![One](images/one.png)\n\n![Fixture](images/native.png)\n',
  )
})

test('pasting text beside an image writes a separate paragraph', async ({
  page,
}) => {
  await open(page, standalone)
  await clickBesideImage(page)
  await page.evaluate(() => {
    const data = new DataTransfer()
    data.setData('text/plain', 'Pasted')
    document.querySelector('.ProseMirror.editor')!.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
  await expect
    .poll(() => text(page))
    .toBe('Before\n\n![Fixture](images/native.png)\n\nPasted\n\nAfter\n')
})

test('IME composition beside a selected image composes below it (Chromium IME emulation)', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Uses the Chromium DevTools protocol')
  await open(page, standalone)
  await page.locator('.inkkit-image-block img').click()
  await expect(selectedImage(page)).toHaveCount(1)
  const client = await page.context().newCDPSession(page)
  await client.send('Input.imeSetComposition', {
    text: 'か',
    selectionStart: 1,
    selectionEnd: 1,
  })
  await client.send('Input.imeSetComposition', {
    text: 'かな',
    selectionStart: 2,
    selectionEnd: 2,
  })
  await client.send('Input.insertText', { text: '仮名' })
  await expect
    .poll(() => text(page))
    .toBe('Before\n\n![Fixture](images/native.png)\n\n仮名\n\nAfter\n')
  await expect(page.locator('.inkkit-image-block img')).toBeVisible()
})

test('a card that shares a paragraph with text sits on its own line @linked-files', async ({
  page,
}) => {
  const mixed = 'Text before ![[Photo|120]] and after.\n'
  await open(page, mixed, 'linked-files')
  const card = (await page.locator('.inkkit-file').boundingBox())!
  const paragraph = page.locator('.ProseMirror p').first()
  const lines = await paragraph.evaluate((element) => {
    const range = document.createRange()
    const rects: DOMRect[] = []
    for (const node of element.childNodes)
      if (node.nodeType === Node.TEXT_NODE) {
        range.selectNodeContents(node)
        rects.push(...range.getClientRects())
      }
    return rects.map((rect) => ({ top: rect.top, bottom: rect.bottom }))
  })
  expect(lines.length).toBeGreaterThanOrEqual(2)
  for (const line of lines)
    expect(
      line.bottom <= card.y + 1 || line.top >= card.y + card.height - 1,
    ).toBe(true)
  expect(await text(page)).toBe(mixed)
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`a picture that loads is drawn bare with a centred grip in ${colorScheme} @linked-files`, async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ colorScheme })
    await open(page, '![[Photo|160]]\n\nAfter\n', 'linked-files')
    const card = page.locator('.inkkit-file')
    await card.hover()
    const layout = await card.evaluate((element) => {
      const style = getComputedStyle(element)
      const image = element.querySelector('img')!
      return {
        card: element.getBoundingClientRect().toJSON(),
        image: image.getBoundingClientRect().toJSON(),
        grip: element
          .querySelector('.inkkit-image-handle')!
          .getBoundingClientRect()
          .toJSON(),
        border: style.borderTopWidth,
        padding: style.paddingTop + style.paddingLeft,
        radius: getComputedStyle(image).borderTopLeftRadius,
        title: element.getAttribute('title'),
        text: element.textContent,
        controls: element.querySelectorAll('button').length,
      }
    })
    expect(layout.border).toBe('0px')
    expect(layout.padding).toBe('0px0px')
    expect(layout.radius).not.toBe('0px')
    expect(Math.abs(layout.card.height - layout.image.height)).toBeLessThan(1)
    expect(Math.abs(layout.card.width - layout.image.width)).toBeLessThan(1)
    expect(layout.title).toBe('Photo')
    expect(layout.text).toBe('')
    expect(layout.controls).toBe(0)
    const centre = (rect: { top: number; height: number }) =>
      rect.top + rect.height / 2
    expect(Math.abs(centre(layout.grip) - centre(layout.card))).toBeLessThan(2)
    expect(layout.grip.right).toBeLessThanOrEqual(layout.card.right + 1)
    await testInfo.attach(`${colorScheme}-picture`, {
      body: await card.screenshot(),
      contentType: 'image/png',
    })
  })

  test(`a file card's Open icon waits in its corner until the card is hovered in ${colorScheme} @linked-files`, async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ colorScheme })
    await open(page, '![[Archive]]\n\n![[Photo|60]]\n', 'linked-files')
    const card = page.locator('.inkkit-file[data-inkkit-file-kind="file"]')
    const button = card.getByRole('button', { name: 'Open Archive' })
    const corner = card.locator('.inkkit-file-actions')
    await page.mouse.move(0, 0)
    await expect(corner).toHaveCSS('opacity', '0')
    expect(await button.textContent()).toBe('')
    expect(
      await card
        .locator('.inkkit-file-label')
        .evaluate((label) => Boolean(label.closest('button'))),
    ).toBe(false)
    await testInfo.attach(`${colorScheme}-file-rest`, {
      body: await card.screenshot(),
      contentType: 'image/png',
    })
    await card.hover()
    await expect(corner).toHaveCSS('opacity', '1')
    const rest = await button.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    )
    await button.hover()
    const over = await button.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    )
    expect(over).not.toBe(rest)
    await testInfo.attach(`${colorScheme}-file-hover`, {
      body: await card.screenshot(),
      contentType: 'image/png',
    })
    const level = await card.evaluate((element) => {
      const icon = element
        .querySelector('.inkkit-file-open')!
        .getBoundingClientRect()
      const text = element
        .querySelector('.inkkit-file-label')!
        .getBoundingClientRect()
      const bounds = element.getBoundingClientRect()
      return {
        offset: icon.top + icon.height / 2 - (text.top + text.height / 2),
        right: bounds.right - icon.right,
      }
    })
    expect(Math.abs(level.offset)).toBeLessThanOrEqual(1)
    expect(level.right).toBeLessThan(16)
    await button.click()
    const events = (await operation(page, 'fileEvents')) as {
      operation: string
      reference?: string
    }[]
    expect(
      events.filter((e) => e.operation === 'open' && e.reference === 'Archive'),
    ).toHaveLength(1)
  })
}

test('the readable range of a standalone image covers its card, not the whole row', async ({
  page,
}) => {
  await open(page, standalone)
  const snapshot = (await operation(page, 'textSnapshot')) as {
    snapshotId: string
    text: string
  }
  const from = snapshot.text.indexOf('Fixture')
  const rects = (
    (await operation(page, 'textRangesRects', {
      ranges: [{ snapshotId: snapshot.snapshotId, from, to: from + 7 }],
    })) as { left: number; width: number }[][]
  )[0]!
  const card = (await page
    .locator('.inkkit-image-block > .inkkit-image')
    .boundingBox())!
  const row = (await page.locator('.inkkit-image-block').boundingBox())!
  expect(row.width).toBeGreaterThan(card.width + 20)
  expect(rects).toHaveLength(1)
  expect(Math.abs(rects[0]!.width - card.width)).toBeLessThan(2)
  expect(Math.abs(rects[0]!.left - card.x)).toBeLessThan(2)
})
