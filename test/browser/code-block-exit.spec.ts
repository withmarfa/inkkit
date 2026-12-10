import type { Page } from '@playwright/test'
import { test, expect, observe, operation } from './fixtures'

async function caretAtEnd(page: Page, marker: string) {
  await operation(page, 'textSnapshot')
  const readable = (await observe(page)).lastResult as {
    snapshotId: string
    text: string
  }
  const at = readable.text.indexOf(marker) + marker.length
  await operation(page, 'selectTextRange', {
    range: { snapshotId: readable.snapshotId, from: at, to: at },
    options: { focus: true },
  })
}

const exits: [string, string[]][] = [
  ['Down', ['ArrowDown']],
  ['Mod-Enter', ['ControlOrMeta+Enter']],
  ['Enter on an empty last line', ['Enter', 'Enter']],
]

for (const [name, keys] of exits)
  test(`${name} leaves a code block that ends the note`, async ({
    page,
    openFixture,
  }) => {
    await openFixture()
    await operation(page, 'reload', { text: 'Intro\n\n```\ncode\n```\n' })
    await caretAtEnd(page, 'code')
    for (const key of keys) await page.keyboard.press(key)
    await page.keyboard.type('after')
    const observed = await observe(page)
    expect(observed.diagnostics).toEqual([])
    expect(observed.snapshot!.text).toBe('Intro\n\n```\ncode\n```\n\nafter\n')
  })

for (const [name, keys] of exits)
  test(`an empty paragraph after a final code block left with ${name} is not saved`, async ({
    page,
    openFixture,
  }) => {
    await openFixture()
    await operation(page, 'reload', { text: 'Intro\n\n```\ncode\n```\n' })
    await caretAtEnd(page, 'code')
    for (const key of keys) await page.keyboard.press(key)
    const observed = await observe(page)
    expect(observed.diagnostics).toEqual([])
    expect(observed.snapshot!.text).toBe('Intro\n\n```\ncode\n```\n')
  })

test('a loaded empty paragraph after a final code block is still saved', async ({
  page,
  openFixture,
}) => {
  const source = 'Intro\n\n```\ncode\n```\n\n<br />\n'
  await openFixture()
  await operation(page, 'reload', { text: source })
  await caretAtEnd(page, 'code')
  await page.keyboard.press('ArrowDown')
  expect((await observe(page)).snapshot!.text).toBe(source)
})

test('Down moves from a code block into the block after it', async ({
  page,
  openFixture,
}) => {
  await openFixture()
  await operation(page, 'reload', { text: '```\ncode\n```\n\nafter\n' })
  await caretAtEnd(page, 'code')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.type('X')
  expect((await observe(page)).snapshot!.text).toBe(
    '```\ncode\n```\n\nXafter\n',
  )
})

test('Enter on an empty last line moves into the block after the code block', async ({
  page,
  openFixture,
}) => {
  await openFixture()
  await operation(page, 'reload', { text: '```\ncode\n```\n\nafter\n' })
  await caretAtEnd(page, 'code')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('X')
  expect((await observe(page)).snapshot!.text).toBe(
    '```\ncode\n```\n\nXafter\n',
  )
})
