import type { Page } from '@playwright/test'
import { test, expect, observe, operation } from './fixtures'

const picture = '![Fixture](images/native.png)'
const table = '| A | B |\n| - | - |\n| 1 | 2 |'
const code = '```js\nab\n```'
const properties = '---\ntitle: Note\n---'
const mac = process.platform === 'darwin'
const documentStart = mac ? 'Meta+ArrowUp' : 'Control+Home'
const documentEnd = mac ? 'Meta+ArrowDown' : 'Control+End'
// Home does not move the caret in WebKit on macOS.
const lineStart = mac ? 'Meta+ArrowLeft' : 'Home'

async function load(page: Page, source: string) {
  await page.evaluate(
    (text) => window.inkkitPlayground.replaceDocument(text, 'md'),
    source,
  )
  await operation(page, 'focus')
}

async function typed(page: Page, keys: string[]) {
  for (const key of keys) await page.keyboard.press(key)
  await page.keyboard.type('XYZ')
  return (await observe(page)).snapshot!.text
}

test('Up from the start of a code block lands at the start of an indented line above', async ({
  page,
  openFixture,
}) => {
  await openFixture('images')
  const blocks = [
    '- first\n- ^second item here',
    '1. first\n2. ^second item here',
    '- [ ] first\n- [ ] ^second item here',
    '- a\n  - b\n    - ^second item here',
    '> ^second item here',
    '> ^second item here\n>\n> %%c%%',
    '> [!note]\n> ^second item here',
    '- ^שלום עולם',
    '| A | B |\n| - | - |\n| ^1 | 2 |',
    `${code.replace('ab', '^ab')}\n\n<!-- c -->`,
  ]
  for (const block of blocks) {
    const source = (caret: string) =>
      `${block.replace('^', caret)}\n\n${code}\n`
    await load(page, source(''))
    // Up in a table keeps the caret's own side of the cell.
    const saved = block.startsWith('|')
      ? source('').replace('| 1 |', '| 1XYZ |')
      : source('XYZ')
    expect(await typed(page, [documentEnd, lineStart, 'ArrowUp']), block).toBe(
      saved,
    )
  }
})

test('front matter shown as properties is not the start of the document', async ({
  page,
  openFixture,
}) => {
  await openFixture('images')
  await operation(page, 'display', {
    preferences: { frontMatter: 'properties' },
  })
  const front = page.locator('.inkkit-front-matter')
  for (const [body, saved] of [
    [`One\n\n${picture}`, `XYZOne\n\n${picture}`],
    ['One\n\n---', 'XYZOne\n\n---'],
    [`One\n\n${table}`, `XYZOne\n\n${table}`],
    [`${table}\n\n${picture}`, `${table.replace('A', 'XYZA')}\n\n${picture}`],
    [`${picture}\n\nTwo`, `${picture}\n\nXYZ\n\nTwo`],
    [`%%c%%\n\n${picture}`, `%%c%%\n\n${picture}\n\nXYZ`],
    ['One\n\nEnd', 'XYZOne\n\nEnd'],
    [`${table}\n\nEnd`, `${table.replace('A', 'XYZA')}\n\nEnd`],
    [`${code}\n\nEnd`, `${code.replace('ab', 'XYZab')}\n\nEnd`],
    ['- [ ] task\n\nEnd', '- [ ] XYZtask\n\nEnd'],
    ['> [!note] T\n> Body\n\nEnd', '> [!note] T\n> XYZBody\n\nEnd'],
  ] as const) {
    await load(page, `${properties}\n\n${body}\n`)
    await expect(front).toHaveAttribute('data-state', 'properties')
    expect(await typed(page, [documentEnd, documentStart]), body).toBe(
      `${properties}\n\n${saved}\n`,
    )
    await expect(front).toHaveAttribute('data-state', 'properties')
  }
})

test('the start of the document is reached from text in a callout or code block there', async ({
  page,
  openFixture,
}) => {
  await openFixture('images')
  for (const [body, saved] of [
    [code, code.replace('ab', 'XYZab')],
    ['> [!note] T\n> Body', '> [!note] T\n> XYZBody'],
  ]) {
    await load(page, `${body}\n\nEnd\n`)
    expect(await typed(page, [documentStart]), body).toBe(`${saved}\n\nEnd\n`)
  }
})

test('Up into front matter shown as properties goes where text can be typed', async ({
  page,
  openFixture,
}) => {
  await openFixture('images')
  await operation(page, 'display', {
    preferences: { frontMatter: 'properties' },
  })
  const front = page.locator('.inkkit-front-matter')
  for (const [body, keys] of [
    [`${picture}\n\nTwo`, ['ArrowUp', 'ArrowUp']],
    ['***\n\nTwo', ['ArrowUp', 'ArrowUp']],
    [`%%c%%\n\n${code}`, [lineStart, 'ArrowUp']],
    [code, [lineStart, 'ArrowUp']],
    [`${table}\n\nTwo`, ['ArrowUp', 'ArrowUp', 'ArrowUp']],
    [`%%c%%\n\n${table}\n\nTwo`, ['ArrowUp', 'ArrowUp', 'ArrowUp']],
  ] as const) {
    await load(page, `${properties}\n\n${body}\n`)
    await expect(front).toHaveAttribute('data-state', 'properties')
    expect(await typed(page, [documentEnd, ...keys]), body).toBe(
      `---\ntitle: NoteXYZ\n---\n\n${body}\n`,
    )
    await expect(front).toHaveAttribute('data-state', 'editing')
  }
})

test('front matter shown as source is the start of the document', async ({
  page,
  openFixture,
}) => {
  await openFixture('images')
  await load(page, `${properties}\n\nOne\n\n${picture}\n`)
  for (const key of [documentEnd, documentStart]) await page.keyboard.press(key)
  expect(
    await page.evaluate(() => {
      const { anchorNode, anchorOffset } = getSelection()!
      return [
        !!anchorNode?.parentElement?.closest('.inkkit-literal-markdown'),
        anchorOffset,
      ]
    }),
  ).toEqual([true, 0])
})

test('a hidden comment at the edge of the document turns no key back', async ({
  page,
  openFixture,
}) => {
  await openFixture('images')
  for (const comment of ['%%c%%', '<!-- c -->', '%%c%%\n\n%%d%%'])
    for (const [source, keys, saved] of [
      [
        `Two\n\n${picture}\n\n${comment}`,
        [documentStart, 'ArrowDown', documentEnd],
        `Two\n\n${picture}\n\nXYZ\n\n${comment}`,
      ],
      [
        `Two\n\n${picture}\n\n${comment}`,
        [documentStart, 'ArrowDown', 'ArrowDown', 'ArrowDown', documentEnd],
        `Two\n\n${picture}\n\nXYZ\n\n${comment}`,
      ],
      [
        `${comment}\n\n${picture}\n\nTwo`,
        [documentEnd, 'ArrowUp', documentStart],
        `${comment}\n\nXYZ\n\n${picture}\n\nTwo`,
      ],
      [
        `${comment}\n\n${picture}\n\nTwo`,
        [documentEnd, 'ArrowUp', 'ArrowUp', 'ArrowUp'],
        `${comment}\n\nXYZ\n\n${picture}\n\nTwo`,
      ],
      [
        `Two\n\n${picture}\n\nThree\n\n${comment}`,
        [documentStart, 'ArrowDown', documentEnd],
        `Two\n\n${picture}\n\nThreeXYZ\n\n${comment}`,
      ],
      [comment, [documentEnd, documentStart], `XYZ\n\n${comment}`],
    ] as const) {
      await load(page, `${source}\n`)
      expect(await typed(page, [...keys]), source).toBe(`${saved}\n`)
    }
})

test('the end of the document stops at a folded heading', async ({
  page,
  openFixture,
}) => {
  await openFixture('images')
  await operation(page, 'display', { preferences: { foldHeadings: true } })
  for (const body of ['Body', picture]) {
    await load(page, `Two\n\n${picture}\n\n# Head\n\n${body}\n`)
    await page.locator('[data-inkkit-heading-toggle]').click()
    await operation(page, 'focus')
    expect(
      await typed(page, [documentStart, 'ArrowDown', documentEnd]),
      body,
    ).toBe(`Two\n\n${picture}\n\n# HeadXYZ\n\n${body}\n`)
    await expect(page.locator('.inkkit-folded-content')).toHaveCount(1)
  }
})

test('letters typed right after the arrow keys open a folded callout are kept', async ({
  page,
  openFixture,
}) => {
  const folded = (body: string) => `> [!note]- Title\n> ${body}`
  for (const [source, keys] of [
    [
      (body: string) => `${folded(body)}\n\n${picture}\n\nTwo\n`,
      [documentEnd, 'ArrowUp', 'ArrowUp', 'ArrowUp'],
    ],
    [
      (body: string) => `${folded(body)}\n\n${code}\n`,
      [documentEnd, lineStart, 'ArrowUp'],
    ],
    [
      (body: string) => `Two\n\n${picture}\n\n${folded(body)}\n`,
      [documentStart, 'ArrowDown', documentEnd],
    ],
    [
      (body: string) => `Two\n\n${folded(body)}\n`,
      [documentStart, documentEnd],
    ],
  ] as const) {
    // A page of its own, as a callout loaded in place of an open one stays open.
    await openFixture('images')
    await load(page, source('Body'))
    const callout = page.locator('.inkkit-callout')
    await expect(callout).toHaveAttribute('data-inkkit-folded', 'true')
    expect(await typed(page, [...keys]), source('Body')).toBe(source('BodyXYZ'))
    await expect(callout).toHaveAttribute('data-inkkit-folded', 'false')
  }
})
