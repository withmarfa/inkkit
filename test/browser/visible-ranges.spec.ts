import type { InkKitEditor } from '../../src/index'
import { test, expect, operation } from './fixtures'

type Page = Parameters<typeof operation>[0]
type TextSnapshot = ReturnType<InkKitEditor['textSnapshot']>
type Viewport = ReturnType<InkKitEditor['viewport']>
type Rects = ReturnType<InkKitEditor['textRangesRects']>

const line = (n: number) =>
  `${n} lorem ipsum 😀 dolor sit é amet 寿司 consectetur adipiscing elit sed do`

const documents = {
  'a wrapped code block': (lines: number) =>
    `Before\n\n\`\`\`\n${Array.from({ length: lines }, (_, n) => line(n)).join('\n')}\n\`\`\`\n\nAfter\n`,
  'one long wrapped paragraph': (lines: number) =>
    `${Array.from({ length: lines }, (_, n) => line(n)).join(' ')}\n`,
  'one long code line': (lines: number) =>
    `\`\`\`\n${Array.from({ length: lines }, (_, n) => line(n)).join(' ')}\n\`\`\`\n`,
}

async function scrollToMiddle(page: Page) {
  await page.locator('#editor').evaluate((root) => {
    root.scrollTop = (root.scrollHeight - root.clientHeight) / 2
    root.scrollLeft = (root.scrollWidth - root.clientWidth) / 2
    for (const code of root.querySelectorAll('code'))
      code.scrollLeft = (code.scrollWidth - code.clientWidth) / 2
    const plain = root.querySelector('textarea')
    if (plain) {
      plain.scrollTop = (plain.scrollHeight - plain.clientHeight) / 2
      plain.scrollLeft = (plain.scrollWidth - plain.clientWidth) / 2
    }
  })
}

async function bruteForce(page: Page, snapshot: TextSnapshot) {
  const units: { from: number; to: number }[] = []
  for (let from = 0; from < snapshot.text.length;) {
    const to = from + (snapshot.text.codePointAt(from)! > 0xffff ? 2 : 1)
    units.push({ from, to })
    from = to
  }
  const rects = (await operation(page, 'textRangesRects', {
    ranges: units.map((unit) => ({ snapshotId: snapshot.snapshotId, ...unit })),
  })) as Rects
  const { rect } = (await operation(page, 'viewport')) as Viewport
  const expected: { from: number; to: number }[] = []
  units.forEach((unit, index) => {
    const seen =
      rect.width > 0 &&
      rect.height > 0 &&
      rects[index]!.some(
        (r) =>
          r.bottom > rect.top &&
          r.top < rect.bottom &&
          r.right >= rect.left &&
          r.left < rect.right,
      )
    if (!seen) return
    const previous = expected.at(-1)
    if (previous?.to === unit.from) previous.to = unit.to
    else expected.push({ ...unit })
  })
  return expected
}

// In WebKit a range's rects cost time in proportion to the whole line, so one long line gets a short one.
const identityLines: Record<keyof typeof documents, number> = {
  'a wrapped code block': 300,
  'one long wrapped paragraph': 300,
  'one long code line': 40,
}

for (const mode of ['formatted', 'txt'] as const)
  for (const [name, build] of Object.entries(documents)) {
    test(`visibleTextRanges matches a test of every code point on ${name} (${mode}) @native-search`, async ({
      page,
      openFixture,
    }) => {
      await openFixture('native-search')
      await page.evaluate(
        ([text, mode]) =>
          window.inkkitPlayground.replaceDocument(
            text!,
            mode === 'txt' ? 'txt' : 'md',
          ),
        [build(identityLines[name as keyof typeof documents]), mode],
      )
      await scrollToMiddle(page)
      const snapshot = (await operation(page, 'textSnapshot')) as TextSnapshot
      const expected = await bruteForce(page, snapshot)
      const visible = (await operation(page, 'visibleTextRanges', {
        snapshotId: snapshot.snapshotId,
      })) as { from: number; to: number }[]
      expect(expected.length).toBeGreaterThan(0)
      expect(expected[0]!.from).toBeGreaterThan(0)
      expect(expected.at(-1)!.to).toBeLessThan(snapshot.text.length)
      expect(visible.map(({ from, to }) => ({ from, to }))).toEqual(expected)
    })
  }

const large = [
  ['formatted', 'a wrapped code block'],
  ['formatted', 'one long code line'],
  ['txt', 'a wrapped code block'],
  ['txt', 'one long wrapped paragraph'],
] as const

const lines = { small: 125, large: 500 }

// The viewport decides how many rects one call needs: 180 to 1,500 here. A test of every code point needs 9,000 in the small document, and stopping it there saves minutes in WebKit.
const rectLimit = 3000

for (const [mode, name] of large) {
  test(`visibleTextRanges does not measure every code point of ${name} (${mode}) @native-search`, async ({
    page,
    browserName,
    openFixture,
  }) => {
    test.setTimeout(120_000)
    await openFixture('native-search')
    const samples = { small: [] as number[], large: [] as number[] }
    const rects = { small: 0, large: 0 }
    for (let round = 0; round < 3; round++)
      for (const size of ['small', 'large'] as const) {
        await page.evaluate(
          ([text, mode]) =>
            window.inkkitPlayground.replaceDocument(
              text!,
              mode === 'txt' ? 'txt' : 'md',
            ),
          [documents[name](lines[size]), mode],
        )
        await scrollToMiddle(page)
        const snapshot = (await operation(page, 'textSnapshot')) as TextSnapshot
        const { visible, calls, elapsed } = await page.evaluate(
          async ({ snapshotId, times, rectLimit }) => {
            const { getClientRects } = Range.prototype
            let calls = 0
            Range.prototype.getClientRects = function () {
              if (++calls > rectLimit * times)
                throw Error(`visibleTextRanges took over ${rectLimit} rects`)
              return getClientRects.call(this)
            }
            try {
              let visible: unknown
              const start = performance.now()
              for (let i = 0; i < times; i++)
                visible = await window.inkkitPlayground.operation(
                  'visibleTextRanges',
                  { snapshotId },
                )
              const elapsed = performance.now() - start
              return {
                visible: visible as { from: number; to: number }[],
                calls: calls / times,
                elapsed,
              }
            } finally {
              Range.prototype.getClientRects = getClientRects
            }
          },
          {
            snapshotId: snapshot.snapshotId,
            times: lines.large / lines[size],
            rectLimit,
          },
        )
        const covered = visible.reduce(
          (sum, { from, to }) => sum + to - from,
          0,
        )
        expect(covered).toBeGreaterThan(0)
        expect(covered).toBeLessThan(snapshot.text.length / 4)
        samples[size].push(Math.round(elapsed * 10) / 10)
        rects[size] = calls
      }
    console.log(
      `visibleTextRanges (${browserName}, ${mode}, ${name}): ${JSON.stringify({ rects, samples })}`,
    )
    // The large document is measured once for every four times the small one, so linear work takes both equally long and quadratic work takes the large one four times as long.
    expect(Math.min(...samples.large)).toBeLessThan(
      2 * Math.min(...samples.small),
    )
  })
}
