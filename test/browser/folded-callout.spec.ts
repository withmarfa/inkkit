import type { Page } from '@playwright/test'
import { test, expect, observe, operation } from './fixtures'

const picture = '![Fixture](images/native.png)'
const mac = process.platform === 'darwin'
const documentStart = mac ? 'Meta+ArrowUp' : 'Control+Home'
const documentEnd = mac ? 'Meta+ArrowDown' : 'Control+End'

async function load(page: Page, source: string) {
  await page.evaluate(
    (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
    source,
  )
  await operation(page, 'focus')
}

const callouts = (page: Page) => page.locator('.ProseMirror .inkkit-callout')

const folds = (page: Page) =>
  callouts(page).evaluateAll((all) =>
    all.map((callout) => callout.getAttribute('data-inkkit-folded')),
  )

const saved = async (page: Page) => (await observe(page)).snapshot!

async function select(page: Page, first: string, last: string) {
  await operation(page, 'textSnapshot')
  const { snapshotId, text } = (await observe(page)).lastResult as {
    snapshotId: string
    text: string
  }
  const to = text.indexOf(last) + last.length
  await operation(page, 'selectTextRange', {
    range: { snapshotId, from: first ? text.indexOf(first) : to, to },
    options: { focus: true },
  })
}

// Chromium gives the button focus, where a key does not reach the text.
async function collapse(page: Page) {
  await page.getByRole('button', { name: 'Collapse T' }).click()
  expect(await folds(page)).toEqual(['true'])
  await operation(page, 'focus')
}

async function copied(page: Page) {
  await page.evaluate(() => {
    const store = window as unknown as { copied?: string }
    delete store.copied
    document.querySelector('.inkkit-root')!.addEventListener(
      'copy',
      (event) => {
        store.copied = (event as ClipboardEvent).clipboardData!.getData(
          'text/plain',
        )
      },
      { once: true, capture: true },
    )
  })
  await page.keyboard.press('ControlOrMeta+c')
  return page.evaluate(
    () => (window as unknown as { copied?: string }).copied ?? null,
  )
}

const endings: [string, (body: string) => string][] = [
  ['below a paragraph', (body) => `Two\n\n> [!note]- T\n> ${body}\n`],
  ['that is the whole note', (body) => `> [!note]- T\n> ${body}\n`],
  ['with CRLF line endings', (body) => `> [!note]- T\r\n> ${body}\r\n`],
  ['in a quote', (body) => `> > [!note]- T\n> > ${body}\n`],
  [
    'in a folded callout',
    (body) => `> [!note]- T\n> Out\n>\n> > [!tip]- In\n> > ${body}\n`,
  ],
]

for (const [where, source] of endings)
  test(`the first key in a folded callout ${where} opens it and is kept @preservation`, async ({
    page,
    openFixture,
  }) => {
    for (const [press, body] of [
      [() => page.keyboard.type('XYZ'), 'Bodyé👍XYZ'],
      [() => page.keyboard.press('Backspace'), 'Bodyé'],
    ] as const) {
      await openFixture()
      await load(page, source('Bodyé👍'))
      await press()
      expect((await saved(page)).text).toBe(source(body))
      const shown = callouts(page).last().locator('.inkkit-callout-body > p')
      await expect(shown).toBeVisible()
      expect(await shown.textContent()).toBe(body)
      expect(new Set(await folds(page))).toEqual(new Set(['false']))
      await page.keyboard.press('ControlOrMeta+z')
      await expect
        .poll(() => saved(page))
        .toMatchObject({ text: source('Bodyé👍'), dirty: false })
    }
  })

for (const [what, press, body] of [
  ['a letter', (page: Page) => page.keyboard.type('XYZ'), 'BodyXYZ'],
  ['Backspace', (page: Page) => page.keyboard.press('Backspace'), 'Bod'],
] as const)
  test(`${what} after collapsing a callout around the cursor opens it and is kept @preservation`, async ({
    page,
    openFixture,
  }) => {
    for (const around of [
      (body: string) => `> [!note]+ T\n> ${body}\n`,
      (body: string) => `Two\n\n> [!note]+ T\n> ${body}\n\nEnd\n`,
    ]) {
      await openFixture()
      await load(page, around('Body'))
      await select(page, '', 'Body')
      await collapse(page)
      await press(page)
      expect((await saved(page)).text).toBe(around(body))
      await expect(page.getByText(body, { exact: true })).toBeVisible()
      await page.keyboard.press('ControlOrMeta+z')
      await expect
        .poll(() => saved(page))
        .toMatchObject({ text: around('Body'), dirty: false })
    }
  })

test('a composition started in a folded callout opens it and is kept @preservation', async ({
  page,
  openFixture,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'Composing needs the Chrome DevTools Protocol.',
  )
  const source = (body: string) => `> [!note]- T\n> ${body}\n`
  await openFixture()
  await load(page, source('Body'))
  const input = await page.context().newCDPSession(page)
  await input.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Process',
    windowsVirtualKeyCode: 229,
  })
  for (const text of ['に', 'にほん'])
    await input.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    })
  await input.send('Input.insertText', { text: '日本' })
  await expect
    .poll(async () => (await saved(page)).text)
    .toBe(source('Body日本'))
  await expect(page.getByText('Body日本', { exact: true })).toBeVisible()
})

test('the cursor shows at the end of a folded callout that ends without text', async ({
  page,
  openFixture,
}) => {
  for (const [block, folded] of [
    ['***', ['false']],
    ['| A | B |\n> | - | - |\n> | 1 | 2 |', ['false']],
    ['> [!tip] In\n> > Deep', ['false', 'false']],
    // The cursor stands after the inner callout, which stays folded.
    ['> [!tip]- In\n> > Deep', ['false', 'true']],
  ] as const) {
    const callout = `> [!note]- T\n> Body\n>\n> ${block}`
    const rest = `${picture}\n\nTwo\n`
    await openFixture('images')
    await load(page, `${callout}\n\n${rest}`)
    await page.keyboard.press(documentEnd)
    for (let step = 0; step < 3; step++) await page.keyboard.press('ArrowUp')
    expect(await folds(page), block).toEqual(folded)
    // The cursor itself has no box, only its drawn line does.
    expect(
      await page
        .locator('.ProseMirror-gapcursor')
        .evaluate((cursor) => cursor.checkVisibility()),
    ).toBe(true)
    await page.keyboard.type('XYZ')
    expect((await saved(page)).text).toBe(`${callout}\n>\n> XYZ\n\n${rest}`)
  }
})

test('a key pressed outside a folded callout leaves it folded', async ({
  page,
  openFixture,
}) => {
  const source = 'Two\n\n> [!note]- T\n> Body\n\nThree\n'
  await openFixture()
  await load(page, source)
  await page.keyboard.press(documentStart)
  for (const key of [
    'Escape',
    'ArrowRight',
    'ArrowLeft',
    'Shift+ArrowRight',
    'ControlOrMeta+k',
    documentEnd,
    'ArrowLeft',
    'x',
    'Backspace',
    'Tab',
  ]) {
    await page.keyboard.press(key)
    expect(await folds(page), key).toEqual(['true'])
  }
})

test('copy across a folded callout leaves it folded', async ({
  page,
  openFixture,
}) => {
  const source = 'Two\n\n> [!note]- T\n> Body\n\nThree\n'
  await openFixture()
  await load(page, source)
  await select(page, 'Two', 'Three')
  expect(await copied(page)).toMatch(/^Two[^]*Body[^]*Three$/)
  await page.keyboard.press('ControlOrMeta+a')
  expect(await copied(page)).toMatch(/^Two[^]*Body[^]*Three$/)
  expect(await folds(page)).toEqual(['true'])
  expect((await saved(page)).dirty).toBe(false)
})

test('a key that types nothing keeps a selection that a collapse hid', async ({
  page,
  openFixture,
}) => {
  const source = 'Two\n\n> [!note]+ T\n> Body here\n'
  await openFixture()
  await load(page, source)
  await select(page, 'Body', 'Body')
  for (const key of ['Shift', 'Escape', 'ControlOrMeta+s']) {
    await collapse(page)
    await page.keyboard.press(key)
    expect(await copied(page), key).toBe('T\nBody')
    expect(await folds(page), key).toEqual(['false'])
  }
  await collapse(page)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.type('XYZ')
  expect((await saved(page)).text).toBe(source.replace('Body', 'BodyXYZ'))
})

test('a modifier key alone leaves a callout around the cursor folded', async ({
  page,
  openFixture,
  browserName,
}) => {
  test.skip(
    browserName === 'chromium',
    'Chromium moves a selection focused in hidden text, and putting it back opens the callout.',
  )
  await openFixture()
  await load(page, 'Two\n\n> [!note]- T\n> Body\n')
  for (const key of ['Shift', 'Control', 'Alt', 'Meta']) {
    await page.keyboard.press(key)
    expect(await folds(page), key).toEqual(['true'])
  }
})

test('a key in a read-only editor leaves a folded callout folded', async ({
  page,
  openFixture,
}) => {
  const source = 'Two\n\n> [!note]- T\n> Body\n'
  await openFixture()
  await load(page, source)
  await operation(page, 'editable', { editable: false })
  await operation(page, 'focus')
  for (const key of ['x', 'Delete', 'Escape', 'ControlOrMeta+c']) {
    await page.keyboard.press(key)
    expect(await folds(page), key).toEqual(['true'])
  }
  expect(await saved(page)).toMatchObject({ text: source, dirty: false })
})

test('the button folds and opens a callout around the cursor from the keyboard', async ({
  page,
  openFixture,
}) => {
  await openFixture()
  await load(page, '> [!note]- T\n> Body\n')
  const button = callouts(page).locator('[data-inkkit-callout-toggle]')
  await button.focus()
  for (const [key, folded] of [
    ['Enter', 'false'],
    ['Enter', 'true'],
    ['Space', 'false'],
    ['Space', 'true'],
  ] as const) {
    await page.keyboard.press(key)
    expect(await folds(page)).toEqual([folded])
  }
})
