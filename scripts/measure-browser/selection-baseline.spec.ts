import { test, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'

const output = process.env.INKKIT_MEASURE ?? '_local/measure'
const runs = Number(process.env.INKKIT_MEASURE_RUNS ?? 5)
const sizes = (process.env.INKKIT_MEASURE_SIZES ?? '1000,5000,20000')
  .split(',')
  .map(Number)
test.setTimeout(20 * 60_000)

// The browser's own cost of moving a selection end by one character, on a bare contenteditable with the paragraphs `drawn-selection.spec.ts` loads and none of InkKit.
// The same key-to-paint interval as `drawn-selection.spec.ts`.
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

test('bare contenteditable selection update', async ({ page, browserName }) => {
  const samples: Record<string, number[]> = {}
  for (const size of sizes)
    for (let run = 0; run < runs; run++) {
      await page.goto('about:blank')
      const times = await page.evaluate(async (size) => {
        const root = document.createElement('div')
        root.contentEditable = 'true'
        root.innerHTML = Array.from({ length: size }, (_, i) =>
          i % 50 === 0
            ? `<h2>Heading ${i}</h2>`
            : `<p>Paragraph ${i} alpha with some <em>emphasis</em> and text to select.</p>`,
        ).join('')
        document.body.append(root)
        root.focus()
        const first = root.firstChild!.firstChild as Text
        const last = root.lastChild!.lastChild as Text
        const frame = () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => setTimeout(resolve)),
          )
        const selection = getSelection()!
        selection.setBaseAndExtent(first, 0, last, last.length)
        await frame()
        const out: number[] = []
        for (let step = 0; step < 6; step++) {
          const start = performance.now()
          selection.setBaseAndExtent(
            first,
            0,
            last,
            last.length - (step % 2 === 0 ? 1 : 0),
          )
          await frame()
          out.push(performance.now() - start)
        }
        return out
      }, size)
      if (browserName === 'chromium')
        for (let press = 0; press < 3; press++)
          (samples[`${size} bare shift+arrow`] ??= []).push(
            await keyToPaint(page, 'Shift+ArrowLeft'),
          )
      for (const time of times)
        (samples[`${size} bare one character`] ??= []).push(time)
    }
  const medians = Object.fromEntries(
    Object.entries(samples).map(([name, values]) => [
      name,
      [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)],
    ]),
  )
  mkdirSync(output, { recursive: true })
  writeFileSync(
    `${output}/selection-baseline-${browserName}.json`,
    JSON.stringify({ samples, medians }, null, 2),
  )
  console.info(JSON.stringify(medians))
})
