import { expect, test, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'

const output = process.env.INKKIT_MEASURE ?? '_local/measure'
const runs = Number(process.env.INKKIT_MEASURE_RUNS ?? 5)
const sizes = (process.env.INKKIT_MEASURE_SIZES ?? '1000,5000,20000')
  .split(',')
  .map(Number)
test.setTimeout(20 * 60_000)

// WebKit reports a selection change in a later task than the key, so a frame after the key can finish before the editor reads it.
async function keyToPaint(page: Page, key: string): Promise<number> {
  await page.evaluate(() => {
    const probe = window as unknown as { keyToPaint: Promise<number> }
    probe.keyToPaint = new Promise((resolve) =>
      document.addEventListener(
        'keydown',
        () => {
          const start = performance.now()
          document.addEventListener(
            'selectionchange',
            () =>
              requestAnimationFrame(() =>
                setTimeout(() => resolve(performance.now() - start)),
              ),
            { once: true },
          )
        },
        { capture: true, once: true },
      ),
    )
  })
  await page.keyboard.press(key)
  return page.evaluate(
    () => (window as unknown as { keyToPaint: Promise<number> }).keyToPaint,
  )
}

test('drawn selection after select all', async ({ page, browserName }) => {
  const samples: Record<string, number[]> = {}
  for (const size of sizes)
    for (let run = 0; run < runs; run++) {
      await page.goto('/?fixture=everyday&configuration=minimal&observe=false')
      await page.waitForFunction(() => window.inkkitPlayground?.observe)
      await page.evaluate(async (size) => {
        const text =
          Array.from({ length: size }, (_, i) =>
            i % 50 === 0
              ? `## Heading ${i}`
              : `Paragraph ${i} alpha with some *emphasis* and text to select.`,
          ).join('\n\n') + '\n'
        await window.inkkitPlayground.replaceDocument(text, 'md', 'selection')
      }, size)
      await page.locator('.inkkit-root .ProseMirror.editor').focus()
      await page.keyboard.press('ControlOrMeta+A')
      await expect
        .poll(() => page.locator('.inkkit-selection-layer > *').count())
        .toBeGreaterThan(0)
      const scrolled = await page.evaluate(async () => {
        const frame = () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => setTimeout(resolve)),
          )
        await frame()
        const root = document.querySelector('.inkkit-root')!
        root.scrollTo(0, 0)
        await frame()
        const times: number[] = []
        const work: number[] = []
        let callbacks = 0
        const original = window.requestAnimationFrame.bind(window)
        window.requestAnimationFrame = (callback) =>
          original((time) => {
            const begin = performance.now()
            callback(time)
            callbacks += performance.now() - begin
          })
        for (let step = 0; step < 15; step++) {
          callbacks = 0
          const start = performance.now()
          root.scrollBy(0, 900)
          await frame()
          times.push(performance.now() - start)
          work.push(callbacks)
        }
        window.requestAnimationFrame = original
        const at = root.scrollTop
        return { times, work, at }
      })
      expect(scrolled.at).toBeGreaterThan(0)
      const key = `${size}`
      ;(samples[`${key} scroll frame`] ??= []).push(
        [...scrolled.times].sort((a, b) => a - b)[
          Math.floor(scrolled.times.length / 2)
        ]!,
      )
      ;(samples[`${key} scroll callbacks`] ??= []).push(
        [...scrolled.work].sort((a, b) => a - b)[
          Math.floor(scrolled.work.length / 2)
        ]!,
      )
      const selectedLength = () =>
        page.evaluate(() => getSelection()!.toString().length)
      const full = await selectedLength()
      expect(full).toBeGreaterThan(size)
      // The same painting path as Shift+Arrow, through the facade, because this WebKit reports no selection change for a key.
      const shrunk = await page.evaluate(async () => {
        const api = window.inkkitPlayground
        const snapshot = (await api.operation('textSnapshot', {})) as {
          snapshotId: string
          text: string
        }
        const frame = () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => setTimeout(resolve)),
          )
        const times: number[] = []
        const calls: number[] = []
        for (let step = 0; step < 6; step++) {
          const start = performance.now()
          await api.operation('selectTextRange', {
            range: {
              snapshotId: snapshot.snapshotId,
              from: 0,
              to: snapshot.text.length - (step % 2 === 0 ? 1 : 0),
            },
            options: { focus: false },
          })
          calls.push(performance.now() - start)
          await frame()
          times.push(performance.now() - start)
        }
        return { times, calls }
      })
      for (const time of shrunk.times)
        (samples[`${key} one character`] ??= []).push(time)
      for (const time of shrunk.calls)
        (samples[`${key} one character, InkKit call`] ??= []).push(time)
      if (browserName === 'chromium') {
        await page.keyboard.press('ControlOrMeta+A')
        for (let press = 0; press < 3; press++)
          (samples[`${key} shift+arrow`] ??= []).push(
            await keyToPaint(page, 'Shift+ArrowLeft'),
          )
        expect(await selectedLength()).toBeLessThan(full)
      }
      expect(
        await page.locator('.inkkit-selection-layer > *').count(),
      ).toBeGreaterThan(0)
    }
  const medians = Object.fromEntries(
    Object.entries(samples).map(([name, values]) => [
      name,
      [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)],
    ]),
  )
  mkdirSync(output, { recursive: true })
  writeFileSync(
    `${output}/drawn-selection-${browserName}.json`,
    JSON.stringify({ samples, medians }, null, 2),
  )
  console.info(JSON.stringify(medians))
})
