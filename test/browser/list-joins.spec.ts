import type { Page } from '@playwright/test'
import { test, expect, observe, operation } from './fixtures'

// Backspace through an empty task item needs the browser's own key handling and caret movement.

async function caretAt(page: Page, find: string) {
  await operation(page, 'textSnapshot')
  const { snapshotId, text } = (await observe(page)).lastResult as {
    snapshotId: string
    text: string
  }
  const at = text.indexOf(find)
  expect(at).toBeGreaterThanOrEqual(0)
  await operation(page, 'selectTextRange', {
    range: { snapshotId, from: at, to: at },
    options: { focus: true },
  })
}

test('Backspace in an empty task item moves its sub-items under the item above', async ({
  page,
  openFixture,
}) => {
  await openFixture()
  const source = '- [ ] A\n- [ ] <br />\n  - [x] C\n    - [ ] D\n- [ ] E\n'
  await operation(page, 'replaceSource', { text: source })
  await expect
    .poll(async () => (await observe(page)).snapshot?.text)
    .toBe(source)
  await caretAt(page, 'C')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Backspace')
  await expect
    .poll(async () => (await observe(page)).snapshot?.text)
    .toBe('- [ ] A\n  - [x] C\n    - [ ] D\n- [ ] E\n')
  expect((await observe(page)).diagnostics).toEqual([])
  await page.keyboard.press('ControlOrMeta+z')
  await expect
    .poll(async () => (await observe(page)).snapshot?.text)
    .toBe(source)
})
