import { expect, test } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { InkKitError } from '../src/types'
import { load, unsafeAddresses, withEditor } from './paste-session'

// Each caret must give the outcome in `fixtures/paste-wrapped-runs.json`: the saved bytes, or `error:<codes>`. RECORD_PASTE_OUTCOMES=<path> writes this run's outcomes to <path>.

const table = '<table><tr><td>a</td></tr></table>'
const refused = '<a href="javascript:alert(1)">'
const variants = [
  `${table}<li>x</li>`,
  `<li>x</li>${table}`,
  '<p>p</p><li>x</li><p>q</p>',
  `<p>p</p>${table}<li>x</li><li>y</li>`,
  '<table><tr><td><li>x</li></td></tr></table>',
  `<table><tr><td>a</td><td><li>x</li></td></tr></table><li>y</li>`,
  `${table}<li>${refused}x</a></li>`,
  `${table}<li>x</li>tail`,
  `<ul><li>x</li></ul>${table}<li>y</li>`,
  '<p>q</p><li>x</li>',
  '<li>x</li><p>q</p>',
  '<li>x</li><ul><li>z</li></ul>',
  '<h2>h</h2><li>x</li>',
  '<li>x</li><hr><li>y</li>',
  `<p>${refused}p</a></p><li>x</li>`,
  '<li>x</li><p><a href="data:text/html,x">q</a></p>',
  '<li>x</li><li>y</li>',
  '<li>x</li>',
  '<ol><li>x</li></ol><p>q</p>',
  '<blockquote>b</blockquote><li>x</li>',
  '<pre>code</pre><li>x</li>',
  '<li>x</li>tail',
  '<p>p</p><li>x<ul><li>n</li></ul></li><p>q</p>',
  '<li>x</li><h2>h</h2>',
  `${table}<p>q</p><li>x</li>`,
  `${table}<h2>h</h2><li>x</li>`,
  `${table}<p>q</p>`,
]

const documents = {
  paragraphs: 'one two\n\nthree four\n',
  bullets: '- aa bb\n- cc dd\n',
  ordered: '1. aa bb\n2. cc dd\n',
  table: '| aa bb | cc dd |\n| --- | --- |\n| ee ff | gg hh |\n',
  callout: '> [!NOTE]\n> aa bb\n',
  quote: '> aa bb\n',
  empty: '',
}

const record = process.env.RECORD_PASTE_OUTCOMES
const outcomes = new Map<string, string>()

test('loose list items pasted at every caret land as they did before, or are refused with a code', async () => {
  await withEditor(async (session) => {
    for (const [name, source] of Object.entries(documents)) {
      load(session, source)
      const carets: [string, number][] = []
      session.view.state.doc.descendants((node, pos) => {
        if (!node.isTextblock) return
        const size = node.content.size
        const offsets = [
          ['start', 0],
          ['middle', size >> 1],
          ['end', size],
        ] as const
        for (const [where, offset] of offsets)
          if (!carets.some(([label]) => label === `${pos}.${where}`))
            carets.push([`${pos}.${where}`, pos + 1 + offset])
      })
      expect(carets.length, name).toBeGreaterThan(0)
      for (const html of variants)
        for (const [label, caret] of carets) {
          const key = `${name} ${label} ${html}`
          load(session, source)
          session.view.dispatch(
            session.view.state.tr.setSelection(
              TextSelection.create(session.view.state.doc, caret),
            ),
          )
          await session.editor
            .paste({ text: 'text', html })
            .catch((error: InkKitError) => session.codes.push(error.code))
          const saved = session.editor.snapshot().text
          const codes = [...new Set(session.codes)]
          outcomes.set(key, codes.length ? `error:${codes.join(',')}` : saved)
          if (record) continue
          expect(codes, key).not.toContain('internal')
          if (codes.length) continue
          expect(unsafeAddresses(saved), key).toEqual([])
          load(session, saved)
          expect(session.editor.snapshot().text, key).toBe(saved)
          expect(session.codes, key).toEqual([])
        }
    }
  })
  expect(outcomes.size).toBeGreaterThan(800)
  if (record) {
    writeFileSync(
      record,
      `${JSON.stringify(Object.fromEntries(outcomes), null, 1)}\n`,
    )
    return
  }
  const before: Record<string, string> = JSON.parse(
    readFileSync('test/fixtures/paste-wrapped-runs.json', 'utf8'),
  )
  expect([...outcomes.keys()]).toEqual(Object.keys(before))
  const changed = Object.entries(before)
    .filter(([key, was]) => outcomes.get(key) !== was)
    .map(([key, was]) => ({ key, was, now: outcomes.get(key) }))
  expect(changed).toEqual([])
}, 300_000)
