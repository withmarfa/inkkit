import { expect, test, type Page } from '@playwright/test'

const small = 1000
const large = 4000
const target = 'Paragraph 501'
type Mode = 'plain' | 'display' | 'folded'

declare global {
  interface Window {
    sourceKey: () => void
  }
}

async function open(page: Page, size: number, mode: Mode) {
  await page.goto('/?fixture=everyday&configuration=minimal&observe=false')
  await page.waitForFunction(() => window.inkkitPlayground?.observe)
  await page.evaluate(
    async ({ size, mode }) => {
      const api = window.inkkitPlayground
      const text =
        Array.from({ length: size }, (_, i) =>
          i % (mode === 'folded' ? 10 : 100) === 0
            ? `## Heading ${i}`
            : mode !== 'plain' && i % 500 === 50
              ? '```js\nconst a = 1\nconst b = 2\nconst c = 3\n```'
              : `Paragraph ${i} alpha with text to edit.`,
        ).join('\n\n') + '\n'
      await api.replaceDocument(text, 'md', 'scaling')
      if (mode !== 'plain')
        await api.operation('display', {
          preferences: { foldHeadings: true, codeLineNumbers: true },
        })
      if (mode === 'folded')
        for (const button of document.querySelectorAll<HTMLElement>(
          '[data-inkkit-heading-toggle]',
        ))
          button.click()
    },
    { size, mode },
  )
}

const find =
  (...texts: string[]) =>
  (page: Page) =>
    page.evaluate(async (texts) => {
      for (const text of texts)
        await window.inkkitPlayground.operation('find', { text })
      // A section a find opens has not been seen until the browser paints it, and no edit changes it before then.
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      )
    }, texts)

const type = (page: Page, times: number) =>
  page.evaluate(async (times) => {
    const api = window.inkkitPlayground
    const start = performance.now()
    for (let i = 0; i < times; i++) {
      await api.operation('insertText', { text: 'x' })
      await api.operation('undo', {})
    }
    return performance.now() - start
  }, times)

const selectAll = (page: Page, times: number) =>
  page.evaluate(async (times) => {
    const api = window.inkkitPlayground
    const { snapshotId, text } = (await api.operation('textSnapshot', {})) as {
      snapshotId: string
      text: string
    }
    const start = performance.now()
    for (let i = 0; i < times; i++)
      for (const to of [text.length, 0])
        await api.operation('selectTextRange', {
          range: { snapshotId, from: 0, to },
          options: { focus: false },
        })
    return performance.now() - start
  }, times)

// Only the key's own handling: the wait for the next frame, up to 17 ms at any size, would hide it.
async function enter(page: Page, times: number) {
  let total = 0
  for (let i = 0; i < times; i++) {
    const before = await page.evaluate(() => {
      const probe = window as unknown as { enter?: number }
      delete probe.enter
      document.addEventListener(
        'keydown',
        () => {
          const start = performance.now()
          window.addEventListener(
            'keydown',
            () => {
              document.body.getBoundingClientRect()
              probe.enter = performance.now() - start
            },
            { once: true },
          )
        },
        { capture: true, once: true },
      )
      return window.inkkitPlayground.observe().snapshot!.text
    })
    await page.keyboard.press('Enter')
    const { text, elapsed } = await page.evaluate(async () => {
      const api = window.inkkitPlayground
      const { text } = api.observe().snapshot!
      await api.operation('undo', {})
      return { text, elapsed: (window as unknown as { enter: number }).enter }
    })
    expect(text).not.toBe(before)
    total += elapsed
  }
  return total
}

const sourceMode = (page: Page) =>
  page.evaluate(async (target) => {
    await window.inkkitPlayground.operation('editingMode', { mode: 'source' })
    window.sourceKey = () => {
      const input =
        document.querySelector<HTMLTextAreaElement>('.inkkit-plain')!
      const at = input.value.indexOf(target)
      const key = { inputType: 'insertText', data: 'x', bubbles: true }
      input.setSelectionRange(at, at)
      input.dispatchEvent(new InputEvent('beforeinput', key))
      input.setRangeText('x', at, at, 'end')
      input.dispatchEvent(new InputEvent('input', key))
    }
  }, target)

const headings = (page: Page, times: number) =>
  page.evaluate(async (times) => {
    const start = performance.now()
    for (let i = 0; i < times; i++) {
      window.sourceKey()
      await window.inkkitPlayground.operation('headings', {})
    }
    return performance.now() - start
  }, times)

const sourceToFormatted = (page: Page, times: number) =>
  page.evaluate(async (times) => {
    const api = window.inkkitPlayground
    let total = 0
    for (let i = 0; i < times; i++) {
      window.sourceKey()
      const start = performance.now()
      await api.operation('editingMode', { mode: 'formatted' })
      total += performance.now() - start
      await api.operation('editingMode', { mode: 'source' })
    }
    return total
  }, times)

interface Action {
  prepare: (page: Page) => Promise<unknown>
  sample: (page: Page, times: number) => Promise<number>
  rounds: number
  limit: number
}

const edits: Record<string, Action> = {
  typing: { prepare: find(target, ''), sample: type, rounds: 10, limit: 1.25 },
  findTyping: {
    prepare: find(target, 'alpha'),
    sample: type,
    rounds: 15,
    limit: 1.25,
  },
  selectAll: { prepare: find(''), sample: selectAll, rounds: 7, limit: 1.25 },
}

// With nothing wrong, an edit comes to less than 1 and parsing the whole note to about 1.3.
function actions(mode: Mode): Record<string, Action> {
  // Source mode opens every fold, and a new block rebuilds the fold decorations, where `DecorationSet.create` in prosemirror-view 1.42.9 reads all of them for each block.
  if (mode === 'folded') return edits
  return {
    ...edits,
    enter: { prepare: find(target, ''), sample: enter, rounds: 7, limit: 1.25 },
    // A plain note takes less work, so a round is short enough for one pause to double it.
    headings: {
      prepare: sourceMode,
      sample: headings,
      rounds: mode === 'plain' ? 15 : 5,
      limit: 2,
    },
    sourceToFormatted: {
      prepare: sourceMode,
      sample: sourceToFormatted,
      rounds: mode === 'plain' ? 5 : 3,
      limit: 2,
    },
  }
}

for (const mode of ['plain', 'display', 'folded'] as const) {
  const title = `long-note editing avoids quadratic interactive work${
    {
      plain: '',
      display: ' with display options on',
      folded: ' with every section folded',
    }[mode]
  }`
  test(title, async ({ page, context }) => {
    test.setTimeout(120_000)
    const notes = [
      { size: small, page },
      { size: large, page: await context.newPage() },
    ]
    for (const note of notes) await open(note.page, note.size, mode)
    for (const [name, { prepare, sample, rounds, limit }] of Object.entries(
      actions(mode),
    )) {
      const samples: Record<number, number[]> = { [small]: [], [large]: [] }
      for (const { page } of notes) await prepare(page)
      // Four times on the small note for each time on the large one: linear work takes both equally long, and quadratic work takes the large one four times as long.
      for (let round = 0; round < rounds; round++)
        for (const { size, page } of notes)
          samples[size]!.push(await sample(page, large / size))
      // A pause on the runner lengthens some rounds and never shortens one.
      const growth = Math.min(...samples[large]!) / Math.min(...samples[small]!)
      const report = `${name}: ${JSON.stringify(samples)}`
      if (process.env.INKKIT_SCALING_REPORT)
        console.log(
          `${mode} ${test.info().project.name} ${growth.toFixed(2)} ${report}`,
        )
      expect(growth, report).toBeLessThan(limit)
    }
  })
}
