import { test, expect, observe, operation, caretAfterMatch } from './fixtures'

const source = 'Before\n\n```mermaid\nflowchart LR\nA --> B\n```\n\nAfter\n'

test('the diagram display menu works from the keyboard and changes only what shows @diagrams', async ({
  page,
  openFixture,
}) => {
  await openFixture('mermaid')
  await operation(page, 'replaceSource', { text: source })
  const preview = page.locator('.inkkit-mermaid-preview')
  await expect(preview).toHaveAttribute('data-state', 'ready')
  const code = page.locator('.ProseMirror pre > code')
  const button = page.getByRole('button', {
    name: 'Diagram display',
    exact: true,
  })
  await button.focus()
  await page.keyboard.press('Enter')
  const menu = page.getByRole('menu', { name: 'Diagram display' })
  await expect(menu).toBeVisible()
  await expect(page.getByRole('menuitemradio', { name: 'Both' })).toBeFocused()
  await expect(
    page.getByRole('menuitemradio', { name: 'Both' }),
  ).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('ArrowUp')
  await expect(
    page.getByRole('menuitemradio', { name: 'Diagram' }),
  ).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(menu).toBeHidden()
  await expect(button).toBeFocused()
  await expect(preview).toBeVisible()
  expect((await code.boundingBox())?.height ?? 0).toBeLessThan(2)
  await page.keyboard.press('Enter')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(code).toBeVisible()
  await expect(preview).toBeHidden()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(button).toBeFocused()
  const saved = await observe(page)
  expect(saved.snapshot!.text).toBe(source)
})

test('a diagram that fails in the Diagram view shows its code @diagrams', async ({
  page,
  openFixture,
}) => {
  await openFixture('mermaid')
  await operation(page, 'replaceSource', {
    text: '```mermaid\nflowchart LR\nA -->\n```\n',
  })
  await expect(page.locator('.inkkit-mermaid-preview')).toHaveAttribute(
    'data-state',
    'error',
  )
  await page.getByRole('button', { name: 'Diagram display' }).click()
  await page.getByRole('menuitemradio', { name: 'Diagram' }).click()
  await expect(page.locator('.ProseMirror pre > code')).toBeVisible()
  await expect(page.locator('.inkkit-mermaid-preview')).toContainText(
    'Diagram unavailable',
  )
})

test('in the Diagram view the code shows while the caret is inside the block, and hides again @diagrams', async ({
  page,
  openFixture,
}) => {
  await openFixture('mermaid', '&diagramDisplay=diagram')
  await operation(page, 'replaceSource', { text: source })
  await expect(page.locator('.inkkit-mermaid-preview')).toHaveAttribute(
    'data-state',
    'ready',
  )
  const code = page.locator('.ProseMirror pre > code')
  const height = async () => (await code.boundingBox())?.height ?? 0
  expect(await height()).toBeLessThan(2)
  await caretAfterMatch(page, 'Before')
  expect(await height()).toBeLessThan(2)
  await page.keyboard.press('ArrowDown')
  await expect.poll(height).toBeGreaterThan(10)
  await page.keyboard.type('Q')
  await expect(code).toContainText('Q')
  expect((await observe(page)).snapshot!.text).not.toBe(source)
  await page.keyboard.press('Backspace')
  await expect
    .poll(async () => (await observe(page)).snapshot!.text)
    .toBe(source)
  expect(await height()).toBeGreaterThan(10)
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await expect.poll(height).toBeLessThan(2)
  await caretAfterMatch(page, 'Before')
  await page.keyboard.press('Shift+ArrowDown')
  await expect.poll(height).toBeGreaterThan(10)
  await page.keyboard.press('ArrowUp')
  await expect.poll(height).toBeLessThan(2)
  await page.getByRole('button', { name: 'Diagram display' }).click()
  await expect(
    page.getByRole('menuitemradio', { name: 'Diagram' }),
  ).toHaveAttribute('aria-checked', 'true')
})

test('a block that starts in the Code view still renders, so Copy Image is enabled @diagrams', async ({
  page,
  openFixture,
}) => {
  await openFixture('mermaid', '&diagramDisplay=code')
  await operation(page, 'replaceSource', { text: source })
  await expect(page.locator('.inkkit-mermaid-preview')).toHaveAttribute(
    'data-state',
    'ready',
  )
  await page.getByRole('button', { name: 'Diagram display' }).click()
  await expect(page.getByRole('menuitem', { name: 'Copy Image' })).toBeEnabled()
})

test('rendering.diagramMenu false draws no menu and leaves the block as it was @diagrams', async ({
  page,
  openFixture,
}) => {
  await openFixture('mermaid', '&diagramMenu=off')
  await operation(page, 'replaceSource', { text: source })
  await expect(page.locator('.inkkit-mermaid-preview')).toHaveAttribute(
    'data-state',
    'ready',
  )
  await expect(page.locator('.inkkit-diagram-controls')).toHaveCount(0)
  await expect(
    page.locator('.ProseMirror pre.inkkit-diagram-block'),
  ).toHaveCount(0)
  await expect(page.locator('.ProseMirror pre')).toHaveClass(
    /inkkit-diagram-view-both/,
  )
})
