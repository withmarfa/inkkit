import { documentOf, importsOf } from './editor-access'
import {
  load,
  unsafeAddresses,
  withEditor,
  type Session,
} from './paste-session'
import { expect, test } from 'vitest'
import { editorViewCtx, parserCtx } from '@milkdown/kit/core'
import { DOMSerializer, type Node } from '@milkdown/kit/prose/model'
import { AllSelection, TextSelection } from '@milkdown/kit/prose/state'
import { InkKitEditor } from '../src/editor'
import type { InkKitError } from '../src/types'
import { isSafeLinkTarget, isScriptAddress } from '../src/link-safety'
import { semanticSignature } from '../src/preserve'

const refusals = (session: Session) =>
  session.errors.filter((error) => !/image is unavailable/.test(error))

const structure = (doc: Node) =>
  semanticSignature(doc.type.create(null, doc.content))

async function insert(
  session: Session,
  html: string,
  via: 'paste' | 'drop',
  initial = '',
): Promise<{ text: string; doc: Node }> {
  load(session, initial)
  if (initial)
    session.view.dispatch(
      session.view.state.tr.setSelection(
        TextSelection.create(
          session.view.state.doc,
          session.view.state.doc.firstChild!.nodeSize - 1,
        ),
      ),
    )
  if (via === 'paste')
    await session.editor
      .paste({ text: 'text', html })
      .catch((error: InkKitError) => session.errors.push(error.message))
  else await drop(session, html)
  return {
    text: session.editor.snapshot().text,
    doc: documentOf(session.editor).savedDocument(session.view.state.doc),
  }
}

async function drop(session: Session, html: string, files: File[] = []) {
  const event = new Event('drop', { bubbles: true, cancelable: true })
  const data: Record<string, string> = {
    'text/plain': 'text',
    'text/html': html,
  }
  Object.defineProperties(event, {
    dataTransfer: {
      value: {
        getData: (type: string) => data[type] ?? '',
        types: Object.keys(data),
        files,
      },
    },
    clientX: { value: 0 },
    clientY: { value: 0 },
  })
  session.view.dom.dispatchEvent(event)
  const controller = importsOf(session.editor)
  for (let tick = 0; tick < 100 && controller.pending; tick++)
    await new Promise((resolve) => setTimeout(resolve, 0))
}

async function expectReadsBack(
  session: Session,
  html: string,
  via: 'paste' | 'drop',
): Promise<{ text: string; doc: Node }> {
  const result = await insert(session, html, via)
  const label = `${via}: ${html}\n${result.text}`
  expect(refusals(session), label).toEqual([])
  expect(structure(session.ctx.get(parserCtx)(result.text)), label).toBe(
    structure(result.doc),
  )
  expect(unsafeAddresses(result.text), label).toEqual([])
  result.doc.descendants((node) => {
    for (const mark of node.marks)
      if (mark.type.name === 'link')
        expect(isSafeLinkTarget(String(mark.attrs.href)), label).toBe(true)
  })
  return result
}

const names = (doc: Node) => {
  const found: string[] = []
  doc.descendants((node) => {
    found.push(node.type.name)
  })
  return found
}

const script = '[l](javascript:alert(1))'

for (const via of ['paste', 'drop'] as const) {
  test(`preserved Markdown from HTML is kept only when it reads back as itself (${via})`, async () => {
    await withEditor(async (session) => {
      for (const source of [
        `&lt;b&gt;x&lt;/b&gt; ${script}`,
        `# H\n\n${script}`,
        `&lt;div&gt;\n\n${script}\n&lt;/div&gt;`,
        '---\ntitle: x\n---',
        '&lt;!--x',
        '&lt;javascript:alert(1)&gt; &lt;b&gt;x&lt;/b&gt;',
      ]) {
        const { doc, text } = await expectReadsBack(
          session,
          `<p>a</p><pre class="inkkit-literal-markdown">${source}</pre><p>b</p>`,
          via,
        )
        expect(names(doc), text).not.toContain('literal_markdown')
        expect(names(doc), text).toContain('code_block')
      }
      const { doc, text } = await expectReadsBack(
        session,
        '<p>a</p><pre class="inkkit-literal-markdown">&lt;div&gt;\nhello\n&lt;/div&gt;</pre><p>b</p>',
        via,
      )
      expect(names(doc)).toContain('literal_markdown')
      expect(text).toBe('a\n\n<div>\nhello\n</div>\n\nb\n')
    })
  })

  test(`a pre with the old unprefixed class is plain code, not preserved Markdown (${via})`, async () => {
    await withEditor(async (session) => {
      const { doc, text } = await expectReadsBack(
        session,
        '<p>a</p><pre class="literal-markdown">&lt;div&gt;\nhello\n&lt;/div&gt;</pre><p>b</p>',
        via,
      )
      expect(names(doc)).not.toContain('literal_markdown')
      expect(names(doc)).toContain('code_block')
      expect(text).toContain('```\n<div>\nhello\n</div>\n```')
    })
  })

  test(`a callout title from visible text saves as the same plain title (${via})`, async () => {
    await withEditor(async (session) => {
      for (const title of [
        `T\n\n# H ${script}`,
        `Use *this* &lt;b&gt;now&lt;/b&gt;`,
        '+ - [!TIP]',
      ]) {
        const { doc, text } = await expectReadsBack(
          session,
          `<blockquote data-inkkit-callout="NOTE"><strong class="inkkit-callout-title">${title}</strong><div class="inkkit-callout-body"><p>body</p></div></blockquote>`,
          via,
        )
        expect(names(doc), text).toContain('inkkit_callout')
        expect(text.split('\n')[0], text).toMatch(/^> \[!NOTE\] /)
      }
    })
  })

  test(`comment elements in HTML save as their text (${via})`, async () => {
    await withEditor(async (session) => {
      for (const html of [
        `<p>a<span data-inkkit-comment="obsidian">x\n\n# H ${script}</span>b</p>`,
        `<p>a<span data-inkkit-comment="html">x\n\n# H</span>b</p>`,
        `<p>a<span data-inkkit-comment="obsidian">${script}</span>b</p>`,
        `<div data-inkkit-comment="obsidian">line\n\n# H\n${script}</div>`,
        `<p>a<span data-inkkit-comment="html">x --!&gt; ${script}</span>b</p>`,
        `<p>a<span data-inkkit-comment="html">&gt;${script}</span>b</p>`,
        `<p>a<span data-inkkit-comment="html">-&gt;${script}</span>b</p>`,
        `<div data-inkkit-comment="html">-&gt; ${script}</div>`,
        `<p>a<span data-inkkit-comment="obsidian">x %% ${script}</span>b</p>`,
        `<div data-inkkit-comment="obsidian">x\n%%\n${script}</div>`,
      ])
        await expectReadsBack(session, html, via)
      const kept = await expectReadsBack(
        session,
        '<p>a<span data-inkkit-comment="obsidian">plain note</span>b</p>',
        via,
      )
      expect(kept.text).toBe('aplain noteb\n')
      const hidden = await expectReadsBack(
        session,
        '<p>a<span data-inkkit-comment="obsidian">see [l](https://example.test/)</span>b</p>',
        via,
      )
      expect(hidden.text).toContain('asee \\[l]')
      expect(names(hidden.doc)).not.toContain('comment_inline')
      const text = await expectReadsBack(
        session,
        `<p>a<span data-inkkit-comment="obsidian">see ${script}</span>b</p>`,
        via,
      )
      expect(text.text).toBe('asee \\[l]\\(javascript:alert(1))b\n')
    })
  })

  test(`HTML with InkKit's metadata from earlier cases reads back as inserted (${via})`, async () => {
    const hostile = '&#10;&#10;[l](https://example.test/q) &lt;b&gt;h&lt;/b&gt;'
    const label = 'x]&#10;&#10;# H'
    const fence = (value: object) =>
      `<pre data-language="js" data-inkkit-fence='${JSON.stringify(value)}'><code>a</code></pre><p>after</p>`
    const base = { marker: '```', info: 'js', close: '```', trailing: '' }
    await withEditor(async (session) => {
      for (const html of [
        `<p><a href="javascript:alert(1)">t</a></p>`,
        `<p><a href="JaVaScRiPt&#58;alert(1)">t</a></p>`,
        `<div data-inkkit-reference-definition="x" data-inkkit-label="x" data-inkkit-url="javascript:alert(1)">d</div>`,
        `<div data-inkkit-reference-definition="x" data-inkkit-label="x" data-inkkit-url="https://example.test/" data-inkkit-title="a${hostile}">d</div>`,
        `<div data-inkkit-reference-definition="x" data-inkkit-label="${label}" data-inkkit-url="https://example.test/">d</div>`,
        `<p>a<sup data-inkkit-footnote-reference="x" data-inkkit-label="${label}">1</sup></p>`,
        `<p>a</p><div data-inkkit-footnote-definition="x" data-inkkit-label="${label}"><p>body</p></div>`,
        `<p><a href="https://example.test/" data-inkkit-reference="x" data-inkkit-label="${label}" data-inkkit-reference-type="full">t</a></p>`,
        `<p><a href="https://example.test/" title="a&#10;&#10;# H">t</a></p>`,
        fence({ ...base, ending: '\n' }),
        fence({ ...base, info: 'js `x', ending: '\n' }),
        fence({ ...base, close: '', ending: '\n' }),
        `<p><img src="javascript:alert(1)" alt="a${hostile}"></p>`,
        `<span data-type="html">&lt;b&gt;x&lt;/b&gt;</span>`,
        `<p>a<!--c--&gt; ${script} --></p>`,
        '<!--[if !supportLists]--><p>Word</p><!--[endif]-->',
      ])
        await expectReadsBack(session, html, via)
    })
  })
}

test('a bare web address in pasted text imports as the link it reads back as', async () => {
  await withEditor(async (session) => {
    for (const via of ['paste', 'drop'] as const) {
      const { text } = await expectReadsBack(
        session,
        '<p>Visit https://example.com/a <b>today</b> or www.example.com</p><p>[https://example.test/: x]</p>',
        via,
      )
      expect(text).toBe(
        'Visit https://example.com/a **today** or www.example.com\n\n\\[https://example.test/: x]\n',
      )
    }
  })
})

test('a drop and a paste of the same HTML save the same Markdown', async () => {
  const pixel =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  const images = {
    presentation: (reference: string) => ({ url: `private://${reference}` }),
    importImage: async () => ({ reference: 'images/photo.png' }),
    exportImage: async () => ({
      bytes: new Uint8Array(),
      mimeType: 'image/png',
    }),
  }
  await withEditor(
    async (session) => {
      for (const html of [
        '<p>Read <a href="https://example.com/">the notes</a> and <a href="javascript:alert(1)">this</a>.</p>',
        `<p>Before</p><p><img src="${pixel}" alt="Pixel"></p><p>After</p>`,
        '<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>',
        '<p>Before</p><x-widget title="t">kept</x-widget><p>After</p>',
        '<ol><li>a</li></ol><ol start="5"><li>b</li></ol>',
        '<ol><li>a<ol><li>b</li></ol></li></ol>',
        '<p>a</p><pre><code></code></pre><p>b</p>',
        '<p>a <!--note--> b</p>',
        '<p>  spaced\n   text  </p>',
      ]) {
        const pasted = await insert(session, html, 'paste')
        expect(refusals(session), html).toEqual([])
        const dropped = await insert(session, html, 'drop')
        expect(refusals(session), html).toEqual([])
        expect(dropped.text, html).toBe(pasted.text)
        expect(pasted.text.trim(), html).not.toBe('')
        if (html.includes('<img'))
          expect(dropped.text).toContain('![Pixel](images/photo.png)')
      }
    },
    { images },
  )
})

test('a drop of inline content followed by a block imports as a paste does', async () => {
  await withEditor(async (session) => {
    for (const html of [
      '<span>end of para</span><p>next para</p>',
      'Lead text<ul><li>a</li></ul>',
      '<b>x</b><p>p</p>',
    ])
      for (const initial of ['', 'First\n\nLast\n']) {
        const pasted = await insert(session, html, 'paste', initial)
        const dropped = await insert(session, html, 'drop', initial)
        expect(refusals(session), html).toEqual([])
        expect(dropped.text, html).not.toBe(initial)
        if (!initial) expect(dropped.text, html).toBe(pasted.text)
      }
  })
})

test('a callout with an empty body pasted into an empty note is kept', async () => {
  await withEditor(async (session) => {
    for (const via of ['paste', 'drop'] as const) {
      const { text } = await insert(
        session,
        '<blockquote data-inkkit-callout="NOTE"><strong class="inkkit-callout-title">Title</strong><div class="inkkit-callout-body"><p> </p></div></blockquote>',
        via,
      )
      expect(refusals(session)).toEqual([])
      expect(text, via).toMatch(/^> \[!NOTE\] Title/)
    }
  })
})

test('typing after pasted or dropped content continues after it', async () => {
  await withEditor(async (session) => {
    for (const via of ['paste', 'drop'] as const)
      for (const [html, kept] of [
        ['<p>a</p><hr>', /^a\n\n---\n/],
        [
          '<table><tr><th>A</th></tr><tr><td>1</td></tr></table>',
          /\| A +\|[\s\S]*\| 1 +\|/,
        ],
      ] as const) {
        await insert(session, html, via)
        const { state } = session.view
        session.view.dispatch(
          state.tr.replaceSelectionWith(state.schema.text('Z')),
        )
        const text = session.editor.snapshot().text
        expect(refusals(session), `${via} ${html}`).toEqual([])
        expect(text, `${via} ${html}`).toMatch(kept)
        expect(text, `${via} ${html}`).toContain('Z')
      }
  })
})

test('typing after a dropped table that stays HTML continues after it', async () => {
  await withEditor(async (session) => {
    const html =
      '<table><tr><td colspan="2">merged</td></tr><tr><td>a</td><td>b</td></tr></table>'
    await insert(session, html, 'drop', 'one\n\ntwo\n')
    const { state } = session.view
    session.view.dispatch(state.tr.replaceSelectionWith(state.schema.text('Z')))
    expect(refusals(session)).toEqual([])
    expect(session.editor.snapshot().text).toBe(`${html}Z\n\none\n\ntwo\n`)
  })
})

test('typing after a drop that ends in a rule goes to the next text', async () => {
  await withEditor(async (session) => {
    await insert(session, '<p>a</p><hr>', 'drop', 'one\n\ntwo\n')
    const { state } = session.view
    session.view.dispatch(state.tr.replaceSelectionWith(state.schema.text('Z')))
    expect(refusals(session)).toEqual([])
    expect(session.editor.snapshot().text).toBe('a\n\n---\n\nZone\n\ntwo\n')
  })
})

test('list items pasted at the end of a list item join that list', async () => {
  await withEditor(async (session) => {
    load(session, '- one\n')
    session.view.dispatch(
      session.view.state.tr.setSelection(
        TextSelection.atEnd(session.view.state.doc),
      ),
    )
    await session.editor.paste({ text: 'x\ny', html: '<li>x</li><li>y</li>' })
    expect(session.editor.snapshot().text).toBe('- onex\n- y\n')
  })
})

test('text typed while a dropped image imports is kept', async () => {
  let release!: () => void
  const images = {
    presentation: (reference: string) => ({ url: `private://${reference}` }),
    importImage: () =>
      new Promise<{ reference: string }>((resolve) => {
        release = () => resolve({ reference: 'images/photo.png' })
      }),
    exportImage: async () => ({
      bytes: new Uint8Array(),
      mimeType: 'image/png',
    }),
  }
  const pixel =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  await withEditor(
    async (session) => {
      load(session)
      const dropped = drop(session, `<p><img src="${pixel}" alt="Pixel"></p>`)
      for (let tick = 0; tick < 20 && !release; tick++)
        await new Promise((resolve) => setTimeout(resolve, 0))
      session.view.dispatch(session.view.state.tr.insertText('Typed', 1))
      release()
      await dropped
      expect(refusals(session)).toEqual([])
      const text = session.editor.snapshot().text
      expect(text).toContain('Typed')
      expect(text).toContain('![Pixel](images/photo.png)')
    },
    { images },
  )
})

test('after a drop the caret follows the dropped content', async () => {
  await withEditor(async (session) => {
    load(session, 'First\n\nLast\n')
    await drop(session, '<p>Dropped</p>')
    session.view.dispatch(session.view.state.tr.insertText(' typed'))
    // jsdom resolves every drop point to the start of the note.
    expect(session.editor.snapshot().text).toBe(
      'Dropped typed\n\nFirst\n\nLast\n',
    )
  })
})

test('HTML that ProseMirror parses itself is still checked', async () => {
  await withEditor(async (session) => {
    load(session)
    session.view.pasteHTML(
      '<p>a</p><pre class="inkkit-literal-markdown">&lt;b&gt;x&lt;/b&gt; [l](javascript:alert(1))</pre>',
      new Event('paste') as ClipboardEvent,
    )
    const text = session.editor.snapshot().text
    expect(unsafeAddresses(text)).toEqual([])
    expect(names(session.view.state.doc)).not.toContain('literal_markdown')
  })
})

test('HTML comments in pasted or dropped web pages are left out', async () => {
  await withEditor(async (session) => {
    for (const via of ['paste', 'drop'] as const) {
      const block = await expectReadsBack(
        session,
        '<p>Before</p><!--note--><p>After</p>',
        via,
      )
      expect(block.text).toBe('Before\n\nAfter\n')
      expect(names(block.doc)).not.toContain('comment_block')
      const inline = await expectReadsBack(
        session,
        '<p>a <!--note--> b</p>',
        via,
      )
      expect(inline.text).toBe('a b\n')
      const nested = await expectReadsBack(
        session,
        '<p>a</p><x-widget>shown<!--note--></x-widget><table><tr><td><!--note-->cell</td><td>x</td></tr><tr><td>y</td></tr></table>',
        via,
      )
      expect(nested.text).not.toContain('note')
      expect(nested.text).toContain('shown')
    }
    // A browser ends this comment at once, so the rest is text.
    const ended = await expectReadsBack(
      session,
      `<p>a<!-->${script}--></p>`,
      'paste',
    )
    expect(ended.doc.textContent).toBe(`a${script}-->`)
  })
})

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const tokens = [
  '\n',
  '\n\n',
  ' ',
  'x',
  'word',
  '#',
  '>',
  '-',
  '[',
  ']',
  '(',
  ')',
  '`',
  '```',
  '%%',
  '<!--',
  '-->',
  '--!>',
  '<',
  '*',
  '|',
  '\\',
  '!',
  ':',
  '[^1]',
  '[!NOTE]',
  'javascript:alert(1)',
  '[l](javascript:alert(1))',
  '&',
]

function generate(next: () => number): string {
  const pick = <T>(items: readonly T[]): T =>
    items[Math.floor(next() * items.length)]!
  const raw = () =>
    Array.from({ length: 1 + Math.floor(next() * 6) }, () => pick(tokens)).join(
      '',
    )
  const escape = (value: string) =>
    value
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;')
  const t = () => escape(raw())
  const a = () => escape(next() < 0.3 ? 'https://example.test/' : raw())
  const templates = [
    () => `${t()}<b>${t()}</b><p>${t()}</p>`,
    () => `<pre class="inkkit-literal-markdown">${t()}</pre>`,
    () =>
      `<blockquote data-inkkit-callout="${pick(['NOTE', 'TIP', 'X'])}"${next() < 0.5 ? ` data-inkkit-title="${a()}"` : ''}><strong class="inkkit-callout-title">${t()}</strong><div class="inkkit-callout-body"><p>${t()}</p></div></blockquote>`,
    () =>
      `<p>${t()}<span data-inkkit-comment="${pick(['html', 'obsidian'])}">${t()}</span>${t()}</p>`,
    () =>
      `<div data-inkkit-comment="${pick(['html', 'obsidian'])}">${t()}</div>`,
    () =>
      `<div data-inkkit-reference-definition="${a()}" data-inkkit-label="${a()}" data-inkkit-url="${a()}" data-inkkit-title="${a()}">d</div>`,
    () =>
      `<p><a href="${a()}" title="${a()}" data-inkkit-reference="${a()}" data-inkkit-label="${a()}" data-inkkit-reference-type="${pick(['full', 'collapsed', 'shortcut'])}">${t()}</a></p>`,
    () =>
      `<p>${t()}<sup data-inkkit-footnote-reference="${a()}" data-inkkit-label="${a()}">1</sup></p><div data-inkkit-footnote-definition="${a()}" data-inkkit-label="${a()}"><p>${t()}</p></div>`,
    () =>
      `<pre data-language="${a()}" data-inkkit-fence="${escape(JSON.stringify({ marker: pick(['```', '~~~', '````']), info: raw(), close: pick(['```', '~~~', '']), trailing: '', ending: '\n' }))}"><code>${t()}</code></pre>`,
    () => `<h2>${t()}</h2><ul><li>${t()}</li></ul>`,
    () => `<blockquote><p>${t()}</p></blockquote>`,
    () => `<table><tr><th>${t()}</th></tr><tr><td>${t()}</td></tr></table>`,
    () => `<p><img src="${a()}" alt="${a()}" title="${a()}"></p>`,
    () => `<p>${t()}<!--${raw().replaceAll('-->', '')}-->${t()}</p>`,
    () => `<x-widget title="${a()}">${t()}</x-widget>`,
    () =>
      `<p>${t()}<span data-inkkit-wiki="${a()}" data-inkkit-wiki-raw="${escape(pick(['[[', '![[', '']) + raw() + pick([']]', '|' + raw() + ']]', '']))}">${t()}</span></p>`,
  ]
  return Array.from({ length: 1 + Math.floor(next() * 3) }, () =>
    pick(templates)(),
  ).join('')
}

const pastedImages = {
  presentation: () => undefined,
  importImage: async () => ({ reference: 'images/photo.png' }),
  exportImage: async () => ({ bytes: new Uint8Array(), mimeType: 'image/png' }),
}

test('generated HTML with InkKit metadata and untidy text reads back as inserted', async () => {
  await withEditor(
    async (session) => {
      for (let seed = 1; seed <= 300; seed++) {
        const html = generate(random(seed))
        const saved: string[] = []
        for (const via of ['paste', 'drop'] as const) {
          const initial = seed % 2 ? '' : 'Before\n\nAfter\n'
          const result = await insert(session, html, via, initial)
          const label = `seed ${seed} ${via}: ${html}\n${result.text}`
          saved.push(result.text)
          if (via === 'drop' && !initial) expect(saved[1], label).toBe(saved[0])
          // Into an empty document the content always lands; beside other text the editor may refuse the edit and keep the document.
          if (initial && refusals(session).length) {
            expect(result.text, label).toBe(initial)
            continue
          }
          expect(refusals(session), label).toEqual([])
          expect(
            structure(session.ctx.get(parserCtx)(result.text)),
            label,
          ).toBe(structure(result.doc))
          expect(unsafeAddresses(result.text), label).toEqual([])
        }
      }
    },
    { images: pastedImages, wikiLinks: { open() {} } },
  )
}, 60000)

test('Markdown typed or pasted as Markdown source keeps its text', async () => {
  const source = `a %%${script}%% <!--x -- y-->\n\n<b>x</b> ${script}\n\n> [!NOTE] T *e*\n> body\n\n<div>\n[y](javascript:alert(1))\n</div>\n\nc<!--[y](javascript:alert(1))-->d\n\n[^1]: javascript:alert(1)\n`
  await withEditor(async (session) => {
    load(session)
    await session.editor.paste({ text: source, markdown: source })
    expect(session.errors).toEqual([])
    expect(session.editor.snapshot().text).toBe(
      source.replace(
        `<b>x</b> ${script}`,
        '<b>x</b> [l](javascript:alert\\(1\\))',
      ),
    )
    load(session)
    session.editor.pasteAsPlainText(source)
    expect(session.editor.snapshot().text).not.toMatch(/^<b>/m)
    const generation = load(session, source)
    expect(session.editor.snapshot().text).toBe(source)
    session.editor.insertText(' more', generation)
    expect(session.editor.snapshot().text).toContain(script)
  })
})

test('Markdown pasted as source that would end a new comment early is refused', async () => {
  await withEditor(async (session) => {
    load(session)
    await expect(
      session.editor.paste({
        text: 'a <!--x--!>-->',
        markdown: 'a <!--x--!>-->\n',
      }),
    ).rejects.toMatchObject({ code: 'preservation' })
    expect(session.errors).toEqual([])
    expect(session.editor.snapshot().text).toBe('')
  })
})

test('a wiki link from HTML saves no address that other readers would follow', async () => {
  await withEditor(
    async (session) => {
      for (const via of ['paste', 'drop'] as const)
        for (const raw of [
          '[[x|&lt;javascript:alert(1)&gt;]]',
          '[[&lt;javascript:alert(1)&gt;]]',
          '[[x]]',
        ])
          await expectReadsBack(
            session,
            `<p>a <span data-inkkit-wiki="x" data-inkkit-wiki-raw="${raw}">x</span> b</p>`,
            via,
          )
    },
    { wikiLinks: { open() {} } },
  )
})

test('Markdown kept inside HTML saves no address that a reader without raw HTML would follow', async () => {
  await withEditor(async (session) => {
    for (const via of ['paste', 'drop'] as const)
      for (const html of [
        '<p>a<span data-inkkit-comment="html">[y](javascript:alert(1))</span>b</p>',
        '<p>a<span data-inkkit-comment="obsidian">&lt;javascript:alert(1)&gt;</span>b</p>',
        '<p>a</p><pre class="inkkit-literal-markdown">&lt;div&gt;\n[y](javascript:alert(1))\n&lt;/div&gt;</pre><p>b</p>',
        '<p>a</p><pre class="inkkit-literal-markdown">&lt;x-a&gt;\n[y](javascript:alert(1))\n&lt;/x-a&gt;</pre><p>b</p>',
      ]) {
        const { doc } = await expectReadsBack(session, html, via)
        expect(names(doc), html).not.toContain('literal_markdown')
        expect(names(doc), html).not.toContain('comment_inline')
      }
  })
})

test('a footnote from HTML saves no address that strict CommonMark would follow', async () => {
  await withEditor(async (session) => {
    for (const via of ['paste', 'drop'] as const) {
      const { text } = await expectReadsBack(
        session,
        '<p>a<sup data-inkkit-footnote-reference="1" data-inkkit-label="1">1</sup></p><div data-inkkit-footnote-definition="1" data-inkkit-label="1"><p>javascript:alert(1)</p></div>',
        via,
      )
      expect(text).not.toMatch(/^\[\^1\]: javascript/m)
    }
  })
})

function copied(session: Session): Record<string, string> {
  const data: Record<string, string> = {}
  const event = new Event('copy', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: {
      setData: (type: string, value: string) => (data[type] = value),
      getData: (type: string) => data[type] ?? '',
    },
  })
  session.view.dispatch(
    session.view.state.tr.setSelection(
      new AllSelection(session.view.state.doc),
    ),
  )
  session.view.dom.dispatchEvent(event)
  return data
}

test("InkKit's own copied and dragged HTML imports as the same structure", async () => {
  const source = [
    '<div>\nhello\n</div>',
    'a <b>b</b> c',
    '> [!TIP] Plain title\n> body',
    'See [the site][site] and a note[^1] %%secret%% <!--hidden-->.',
    '%%\nblock note\n%%',
    '```js\nlet x = 1\n```',
    '[site]: https://example.test/ "Site"',
    '[^1]: The note.',
  ].join('\n\n')
  await withEditor(async (session) => {
    load(session, `${source}\n`)
    const expected = session.view.state.doc
    const data = copied(session)
    expect(data['text/html']).toContain('class="inkkit-literal-markdown"')
    expect(data['text/html']).not.toMatch(/class="literal-markdown"/)
    load(session)
    await session.editor.paste({
      text: data['text/plain'] ?? '',
      html: data['text/html'],
    })
    expect(session.errors).toEqual([])
    const pasted = session.editor.snapshot().text
    expect(structure(session.ctx.get(parserCtx)(pasted))).toBe(
      structure(session.view.state.doc),
    )
    for (const part of [
      '<div>\nhello\n</div>\n\na <b>b</b> c\n\n> [!TIP] Plain title\n> body',
      'See [the site][site] and a note[^1]',
      '```js\nlet x = 1\n```',
      '[site]: https://example.test/ "Site"',
      '[^1]: The note.',
    ])
      expect(pasted).toContain(part)
    expect(names(session.view.state.doc)).not.toContain('comment_inline')

    const container = document.createElement('div')
    container.append(
      DOMSerializer.fromSchema(expected.type.schema).serializeFragment(
        expected.content,
      ),
    )
    load(session)
    session.view.pasteHTML(
      container.innerHTML,
      new Event('paste') as ClipboardEvent,
    )
    expect(session.errors).toEqual([])
    const dragged = session.view.state.doc
    expect(names(dragged)).not.toContain('comment_inline')
    expect(names(dragged)).not.toContain('footnote_definition')
    for (const name of [
      'literal_markdown',
      'inkkit_callout',
      'code_block',
      'reference_definition',
    ])
      expect(names(dragged)).toContain(name)
    expect(dragged.textContent).toContain('secret')
    expect(dragged.textContent).toContain('The note.')
  })
})

test('loose list items pasted beside tables and paragraphs land and reopen the same', async () => {
  const table = '<table><tr><td>a</td></tr></table>'
  const inputs = [
    `${table}<li>x</li>`,
    `<li>x</li>${table}`,
    `<p>p</p><li>x</li><p>q</p>`,
    `<p>p</p>${table}<li>x</li><li>y</li>`,
    `<table><tr><td><li>x</li></td></tr></table>`,
    `<table><tr><td>a</td><td><li>x</li></td></tr></table><li>y</li>`,
    `${table}<li><a href="javascript:alert(1)">x</a></li>`,
    `${table}<li>x</li>tail`,
    `<ul><li>x</li></ul>${table}<li>y</li>`,
  ]
  await withEditor(async (session) => {
    for (const html of inputs)
      for (const initial of ['', 'one\n\ntwo\n']) {
        const label = `${html} into ${JSON.stringify(initial)}`
        const result = await insert(session, html, 'paste', initial)
        expect(session.errors, label).toEqual([])
        expect(result.text, label).not.toBe(initial)
        expect(unsafeAddresses(result.text), label).toEqual([])
        const saved = session.editor.snapshot().text
        load(session, saved)
        expect(session.editor.snapshot().text, label).toBe(saved)
        expect(session.errors, label).toEqual([])
      }
  })
})

test('a pasted list that names its marker keeps its items and numbers', async () => {
  await withEditor(async (session) => {
    for (const [html, expected] of [
      ['<ol data-delimiter="."><li>x</li><li>y</li></ol>', '1. x\n2. y\n'],
      ['<ol data-delimiter=")"><li>x</li><li>y</li></ol>', '1. x\n2. y\n'],
      ['<ul data-marker="*"><li>x</li><li>y</li></ul>', '- x\n- y\n'],
      [
        '<ul data-marker="+"><li>x<ol data-delimiter=")"><li>y</li></ol></li></ul>',
        '- x\n  1. y\n',
      ],
    ] as const) {
      const result = await insert(session, html, 'paste')
      expect(session.errors, html).toEqual([])
      expect(result.text, html).toBe(expected)
    }
  })
})
