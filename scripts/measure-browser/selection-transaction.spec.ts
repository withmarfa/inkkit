import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'

const output = process.env.INKKIT_MEASURE ?? '_local/measure'
const runs = Number(process.env.INKKIT_MEASURE_RUNS ?? 5)
const sizes = (process.env.INKKIT_MEASURE_SIZES ?? '1000,5000,20000')
  .split(',')
  .map(Number)
test.setTimeout(20 * 60_000)

// A document change would also run the walks, so every move here is a caret placed in another paragraph.
test('caret moves between paragraphs', async ({ page, browserName }) => {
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
              : i % 25 === 0
                ? '```js\nconst value = 1\n```'
                : i % 10 === 0
                  ? '1. first\n2. second\n3. third'
                  : `Paragraph ${i} alpha with some *emphasis* and text.`,
          ).join('\n\n') + '\n'
        await window.inkkitPlayground.replaceDocument(text, 'md', 'selection')
      }, size)
      await page.locator('.inkkit-root .ProseMirror.editor').focus()
      const times = await page.evaluate(async () => {
        const paragraphs = [
          ...document.querySelectorAll('.ProseMirror.editor > p'),
        ]
        const times: number[] = []
        let start = 0
        window.addEventListener(
          'selectionchange',
          () => (start = performance.now()),
          true,
        )
        const moved = (): Promise<void> =>
          new Promise((resolve) =>
            document.addEventListener(
              'selectionchange',
              () => {
                times.push(performance.now() - start)
                resolve()
              },
              { once: true },
            ),
          )
        for (let step = 0; step < 24; step++) {
          const target =
            paragraphs[(step * 7) % Math.min(paragraphs.length, 40)]!
          const done = moved()
          getSelection()!.collapse(target.firstChild, 3 + (step % 5))
          await Promise.race([
            done,
            new Promise((resolve) => setTimeout(resolve, 500)),
          ])
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        return times.slice(4)
      })
      for (const time of times)
        (samples[`${size} selection change`] ??= []).push(time)
    }
  expect(Object.keys(samples)).toHaveLength(sizes.length)
  const medians = Object.fromEntries(
    Object.entries(samples).map(([name, values]) => [
      name,
      [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)],
    ]),
  )
  mkdirSync(output, { recursive: true })
  writeFileSync(
    `${output}/selection-transaction-${browserName}.json`,
    JSON.stringify({ samples, medians }, null, 2),
  )
  console.info(JSON.stringify(medians))
})
