import { expect, test, type Page } from '@playwright/test'

const small = 1000
const large = 4000
const rounds = 3
const target = 'Paragraph 501'
type Mode = 'plain' | 'display' | 'folded'
type Timings = Record<string, number>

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

const edits = (page: Page, times: number): Promise<Timings> =>
  page.evaluate(
    async ({ target, times }) => {
      const api = window.inkkitPlayground
      const result: Record<string, number> = {}
      const timed = async (name: string, action: () => Promise<unknown>) => {
        const start = performance.now()
        for (let i = 0; i < times; i++) await action()
        result[name] = performance.now() - start
      }
      const find = (text: string) => api.operation('find', { text })
      // A section a find opens has not been seen until the browser paints it, and no edit changes it before then.
      const painted = () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        )
      const edit = async () => {
        await api.operation('insertText', { text: 'x' })
        await api.operation('undo', {})
      }
      await find(target)
      await find('')
      await painted()
      await timed('typing', edit)
      await find('alpha')
      await painted()
      await timed('findTyping', edit)
      await find('')
      const { snapshotId, text } = (await api.operation(
        'textSnapshot',
        {},
      )) as { snapshotId: string; text: string }
      const select = (to: number) =>
        api.operation('selectTextRange', {
          range: { snapshotId, from: 0, to },
          options: { focus: false },
        })
      await timed('selectAll', async () => {
        await select(text.length)
        await select(0)
      })
      return result
    },
    { target, times },
  )

// The key's own handling, which ends in a layout. The wait for the next frame, up to 17 ms at any size, would hide it.
async function enter(page: Page, times: number): Promise<Timings> {
  await page.evaluate(async (target) => {
    const api = window.inkkitPlayground
    await api.operation('find', { text: target })
    await api.operation('find', { text: '' })
  }, target)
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
  return { enter: total }
}

const sourceMode = (page: Page, times: number): Promise<Timings> =>
  page.evaluate(
    async ({ target, times }) => {
      const api = window.inkkitPlayground
      const result = { headings: 0, sourceToFormatted: 0 }
      const timed = async (
        name: keyof typeof result,
        action: () => Promise<unknown>,
      ) => {
        const start = performance.now()
        await action()
        result[name] += performance.now() - start
      }
      await api.operation('editingMode', { mode: 'source' })
      const input =
        document.querySelector<HTMLTextAreaElement>('.inkkit-plain')!
      const at = input.value.indexOf(target)
      input.setSelectionRange(at, at)
      const sourceKey = (text: string) => {
        input.dispatchEvent(
          new InputEvent('beforeinput', {
            inputType: 'insertText',
            data: text,
            bubbles: true,
          }),
        )
        input.setRangeText(
          text,
          input.selectionStart,
          input.selectionEnd,
          'end',
        )
        input.dispatchEvent(
          new InputEvent('input', {
            inputType: 'insertText',
            data: text,
            bubbles: true,
          }),
        )
      }
      for (let i = 0; i < 3 * times; i++) {
        sourceKey('x')
        await timed('headings', () => api.operation('headings', {}))
      }
      for (let i = 0; i < times; i++) {
        sourceKey('y')
        await timed('sourceToFormatted', () =>
          api.operation('editingMode', { mode: 'formatted' }),
        )
        await api.operation('editingMode', { mode: 'source' })
      }
      await api.operation('editingMode', { mode: 'formatted' })
      return result
    },
    { target, times },
  )

for (const mode of ['plain', 'display', 'folded'] as const) {
  const title = `long-note editing avoids quadratic interactive work${
    {
      plain: '',
      display: ' with display options on',
      folded: ' with every section folded',
    }[mode]
  }`
  test(title, async ({ page, context }) => {
    test.setTimeout(90_000)
    const notes = [
      { size: small, page },
      { size: large, page: await context.newPage() },
    ]
    for (const note of notes) await open(note.page, note.size, mode)
    const samples: Record<string, { small: number[]; large: number[] }> = {}
    // Source mode opens every fold, so the folded run leaves it out. It leaves out Enter too: a new block rebuilds the fold decorations, and `DecorationSet.create` in prosemirror-view 1.42.9 reads all of them for each block.
    for (const phase of mode === 'folded'
      ? [edits]
      : [edits, enter, sourceMode])
      for (let round = 0; round < rounds; round++)
        for (const { size, page } of notes)
          for (const [name, ms] of Object.entries(
            await phase(page, large / size),
          ))
            (samples[name] ??= { small: [], large: [] })[
              size === small ? 'small' : 'large'
            ].push(Math.round(ms * 10) / 10)
    // The large note does each action once for every four times on the small one. Linear work then takes both equally long, and quadratic work takes the large one four times as long. The lowest round leaves out a pause on the runner.
    const growth = Object.fromEntries(
      Object.entries(samples).map(([name, { small, large }]) => [
        name,
        Math.round((Math.min(...large) / Math.min(...small)) * 100) / 100,
      ]),
    )
    if (process.env.INKKIT_SCALING_REPORT)
      console.log(
        `${mode} ${test.info().project.name} ${JSON.stringify({ growth, samples })}`,
      )
    // With nothing wrong, parsing the whole note comes to about 1.3 and the edits to under 1.
    for (const [name, ratio] of Object.entries(growth))
      expect(ratio, `${name}: ${JSON.stringify(samples[name])}`).toBeLessThan(
        name === 'headings' || name === 'sourceToFormatted' ? 2 : 1.25,
      )
  })
}
