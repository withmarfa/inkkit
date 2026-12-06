import { load, withEditor, type Session } from './paste-session'
import { expect, test } from 'vitest'
import type { Node } from '@milkdown/kit/prose/model'
import { TextSelection } from '@milkdown/kit/prose/state'

const links = (doc: Node) => {
  const found: string[] = []
  doc.descendants((node) => {
    const mark = node.marks.find((candidate) => candidate.type.name === 'link')
    if (node.isText && mark) found.push(String(mark.attrs.href))
  })
  return found
}

function atEnd(session: Session, text: string) {
  load(session, text)
  const { view } = session
  let end = 0
  view.state.doc.descendants((node, pos) => {
    if (node.isTextblock) end = pos + node.nodeSize - 1
  })
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, end)),
  )
}

// The loaded link keeps its source until edited, so only a pasted link reaches the writer.
async function pasteAfter(
  session: Session,
  document: string,
  paste: { text: string; html: string },
) {
  atEnd(session, document)
  await session.editor.paste(paste)
  expect(session.errors).toEqual([])
  return session.editor.snapshot().text
}

function reopens(session: Session, saved: string, expected: string[]) {
  load(session, saved)
  expect(links(session.view.state.doc), saved).toEqual(expected)
  expect(session.editor.snapshot().text).toBe(saved)
}

const web = (address: string, label = address, attributes = '') =>
  ({
    text: label,
    html: `<a href="${address}"${attributes}>${label}</a>`,
  }) as const

test('a link pasted after a bare address leaves that address bare', async () => {
  await withEditor(async (session) => {
    const saved = await pasteAfter(
      session,
      'Go http://old.com',
      web('http://example.com'),
    )
    expect(saved).toBe('Go http://old.com<http://example.com>')
    reopens(session, saved, ['http://old.com', 'http://example.com'])
  })
})

test('a www or email address pasted after a bare address saves in a form that reads back', async () => {
  await withEditor(async (session) => {
    for (const [label, href, written] of [
      [
        'www.example.com',
        'http://www.example.com',
        'Go <http://old.com>[www.example.com](http://www.example.com)',
      ],
      [
        'ada@example.com',
        'mailto:ada@example.com',
        'Go http://old.com<ada@example.com>',
      ],
    ] as const) {
      const saved = await pasteAfter(
        session,
        'Go http://old.com',
        web(href, label),
      )
      expect(saved).toBe(written)
      reopens(session, saved, ['http://old.com', href])
    }
  })
})

test('a link pasted with different words after a bare address is written in brackets', async () => {
  await withEditor(async (session) => {
    const saved = await pasteAfter(
      session,
      'Go http://old.com',
      web('http://example.com', 'Example'),
    )
    expect(saved).toBe('Go <http://old.com>[Example](http://example.com)')
    reopens(session, saved, ['http://old.com', 'http://example.com'])
  })
})

test('a link pasted with a title after a bare address is written in brackets', async () => {
  await withEditor(async (session) => {
    const saved = await pasteAfter(
      session,
      'Go http://old.com',
      web('http://example.com', 'http://example.com', ' title="t"'),
    )
    expect(saved).toBe(
      'Go <http://old.com>[http://example.com](http://example.com "t")',
    )
    reopens(session, saved, ['http://old.com', 'http://example.com'])
  })
})

test('a link pasted with an address that has no autolink form after a bare address is written in brackets', async () => {
  await withEditor(async (session) => {
    const saved = await pasteAfter(
      session,
      'Go http://old.com',
      web('tel:+441234'),
    )
    expect(saved).toBe('Go <http://old.com>[tel:+441234](tel:+441234)')
    reopens(session, saved, ['http://old.com', 'tel:+441234'])
  })
})

test('a link pasted with an address that cannot be an autolink after a bare address is written in brackets', async () => {
  await withEditor(async (session) => {
    for (const [address, written] of [
      ['foo@bar', '[foo@bar](foo@bar)'],
      ['http://a.com/b c', '[http://a.com/b c](<http://a.com/b c>)'],
    ] as const) {
      const saved = await pasteAfter(session, 'Go http://old.com', web(address))
      expect(saved).toBe(`Go <http://old.com>${written}`)
      reopens(session, saved, ['http://old.com', address])
    }
  })
})

test('a link pasted as code after a bare address is written in brackets', async () => {
  await withEditor(async (session) => {
    const saved = await pasteAfter(session, 'Go http://old.com', {
      text: 'http://example.com',
      html: '<a href="http://example.com"><code>http://example.com</code></a>',
    })
    expect(saved).toBe(
      'Go <http://old.com>[`http://example.com`](http://example.com)',
    )
    reopens(session, saved, ['http://old.com', 'http://example.com'])
  })
})

test('a link pasted with a pipe in a table cell after a bare address is written in brackets', async () => {
  await withEditor(async (session) => {
    const saved = await pasteAfter(
      session,
      '| a |\n| - |\n| Go http://old.com |',
      web('http://example.com/a|b'),
    )
    expect(saved).toBe(
      '| a |\n| - |\n| Go <http://old.com>[http://example.com/a\\|b](http://example.com/a\\|b) |',
    )
    reopens(session, saved, ['http://old.com', 'http://example.com/a|b'])
  })
})

test('a pasted address followed by text that would extend it is written in angle brackets', async () => {
  await withEditor(async (session) => {
    load(session, 'Go ok')
    const { view } = session
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)),
    )
    await session.editor.paste(web('http://example.com'))
    const saved = session.editor.snapshot().text
    expect(saved).toBe('Go <http://example.com>ok')
    reopens(session, saved, ['http://example.com'])
  })
})

test('a bare address stays bare when text is pasted after it', async () => {
  await withEditor(async (session) => {
    for (const [pasted, expected] of [
      [' now', 'Go http://old.com now'],
      ['.', 'Go http://old.com.'],
    ] as const) {
      const saved = await pasteAfter(session, 'Go http://old.com', {
        text: pasted,
        html: '',
      })
      expect(saved).toBe(expected)
    }
  })
})

test('a link pasted after text glued to a bare address saves both links', async () => {
  await withEditor(async (session) => {
    for (const [document, before, glued, href, after = ''] of [
      [
        'Go http://old.com/a)b(c)',
        'Go <http://old.com/a)b(c>',
        ')',
        'http://old.com/a)b(c',
      ],
      [
        'Go http://old.com/a.',
        'Go <http://old.com/a>',
        '.',
        'http://old.com/a',
      ],
      [
        'Go http://old.com/a/b.)',
        'Go <http://old.com/a/b>',
        '.)',
        'http://old.com/a/b',
      ],
      [
        'Go http://old.com/a*',
        'Go <http://old.com/a>',
        '\\*',
        'http://old.com/a',
      ],
      [
        '# Go http://old.com/a)b(c)',
        '# Go <http://old.com/a)b(c>',
        ')',
        'http://old.com/a)b(c',
      ],
      [
        '| a |\n| - |\n| Go http://old.com/a) |',
        '| a |\n| - |\n| Go <http://old.com/a>',
        ')',
        'http://old.com/a',
        ' |',
      ],
      [
        'Go http://old.com/a)b(c)\r\n',
        'Go <http://old.com/a)b(c>',
        ')',
        'http://old.com/a)b(c',
        '\r\n',
      ],
    ] as const) {
      for (const [paste, written] of [
        [web('http://example.com'), 'http://example.com'],
        [web('http://example.com', 'Example'), '[Example](http://example.com)'],
      ] as const) {
        const saved = await pasteAfter(session, document, paste)
        expect(saved).toBe(`${before}${glued}${written}${after}`)
        reopens(session, saved, [href, 'http://example.com'])
      }
    }
  })
})

test('a link pasted after an email address and a full stop saves both links', async () => {
  await withEditor(async (session) => {
    for (const [paste, expected] of [
      [web('http://example.com'), 'Go <ada@old.com>.http://example.com'],
      [
        web('http://example.com', 'Example'),
        'Go ada@old.com.[Example](http://example.com)',
      ],
    ] as const) {
      const saved = await pasteAfter(session, 'Go ada@old.com.', paste)
      expect(saved).toBe(expected)
      reopens(session, saved, ['mailto:ada@old.com', 'http://example.com'])
    }
  })
})

test('Markdown pasted after asterisks glued to a bare address saves the address in brackets', async () => {
  await withEditor(async (session) => {
    atEnd(session, 'Go http://old.com/a.**b**')
    await session.editor.paste({ text: '*zz*', markdown: '*zz*' })
    expect(session.errors).toEqual([])
    const saved = session.editor.snapshot().text
    expect(saved).toBe('Go <http://old.com/a.**b>\\*\\**zz*')
    reopens(session, saved, ['http://old.com/a.**b'])
  })
})

test('text pasted with a leading space after text glued to a bare address saves as before', async () => {
  await withEditor(async (session) => {
    const saved = await pasteAfter(session, 'Go http://old.com/a)b(c)', {
      text: ' more',
      html: '',
    })
    expect(saved).toBe('Go <http://old.com/a)b(c>) more')
  })
})

test('a bare address with text glued to it stays bare when the pasted address cannot continue it', async () => {
  await withEditor(async (session) => {
    for (const [document, paste, expected] of [
      [
        'Go ada@old.com.',
        web('mailto:b@c.com', 'b@c.com'),
        'Go ada@old.com.<b@c.com>',
      ],
      [
        'Go http://old.com/a.',
        { text: '<b@c.com>', html: '' },
        'Go http://old.com/a.<b@c.com>',
      ],
      [
        'Go http://old.com/a)b(c)',
        { text: '<http://e.com>', html: '' },
        'Go http://old.com/a)b(c)<http://e.com>',
      ],
      [
        'Go http://old.com/a)![i](x.png)',
        web('http://example.com'),
        'Go http://old.com/a)![i](x.png)<http://example.com>',
      ],
    ] as const) {
      const saved = await pasteAfter(session, document, paste)
      expect(saved).toBe(expected)
    }
  })
})

function typeKeys(session: Session, text: string) {
  const { view } = session
  for (const character of text) {
    const { from, to } = view.state.selection
    const handled = view.someProp('handleTextInput', (handler) =>
      handler(view, from, to, character, () =>
        view.state.tr.insertText(character, from, to),
      ),
    )
    if (handled) continue
    const tr = view.state.tr.insertText(character, from, to)
    view.dispatch(
      tr.setSelection(TextSelection.create(tr.doc, from + character.length)),
    )
  }
}

type Edit =
  | readonly ['typed' | 'plain' | 'markdown', string]
  | readonly ['link', string, string?]

async function editAtEnd(
  session: Session,
  document: string,
  [kind, text, label]: Edit,
) {
  atEnd(session, document)
  if (kind === 'typed') typeKeys(session, text)
  else if (kind === 'plain') await session.editor.paste({ text, html: '' })
  else if (kind === 'markdown')
    await session.editor.paste({ text, markdown: text })
  else await session.editor.paste(web(text, label))
  expect(session.errors, `${document} ${text}`).toEqual([])
  return session.editor.snapshot().text
}

test('an address that ends before the glued text keeps its source when the edit follows', async () => {
  await withEditor(async (session) => {
    for (const [document, edit, expected] of [
      ['Go ada@old.com.', ['typed', '1'], 'Go ada@old.com.1'],
      ['Go ada@old.com.', ['typed', '2026'], 'Go ada@old.com.2026'],
      ['Go ada@old.com.', ['plain', '1'], 'Go ada@old.com.1'],
      [
        'Go http://old.com/a)![i](x.png)',
        ['markdown', '*zz*'],
        'Go http://old.com/a)![i](x.png)*zz*',
      ],
      [
        'Go http://old.com/a)![i](x.png)',
        ['markdown', '`zz`'],
        'Go http://old.com/a)![i](x.png)`zz`',
      ],
      [
        'Go http://old.com/a)![i](x.png)',
        ['markdown', '[E](http://e.com)'],
        'Go http://old.com/a)![i](x.png)[E](http://e.com)',
      ],
      [
        'Go http://old.com/a][b',
        ['markdown', '*zz*'],
        'Go http://old.com/a][b*zz*',
      ],
      [
        'Go http://old.com/a]',
        ['markdown', '[E](http://e.com)'],
        'Go http://old.com/a][E](http://e.com)',
      ],
      [
        'Go "www.old.com.',
        ['markdown', '[E](http://e.com)'],
        'Go "www.old.com.[E](http://e.com)',
      ],
    ] as const satisfies ReadonlyArray<readonly [string, Edit, string]>)
      expect(await editAtEnd(session, document, edit)).toBe(expected)
  })
})

// Each expected text is what the first two attempts alone save.
test('the glued-address attempt changes no save an earlier attempt makes', async () => {
  await withEditor(async (session) => {
    for (const [document, edit, expected] of [
      ['Go http://old.com/a.', ['typed', '1'], 'Go http://old.com/a.1'],
      ['Go http://old.com/a.', ['typed', ' now'], 'Go http://old.com/a. now'],
      ['Go http://old.com/a.', ['plain', '.'], 'Go http://old.com/a..'],
      [
        'Go http://old.com/a.',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        'Go http://old.com/a.<b@c.com>',
      ],
      ['Go http://old.com/a,', ['typed', '1'], 'Go http://old.com/a,1'],
      ['Go http://old.com/a,', ['typed', ' now'], 'Go http://old.com/a, now'],
      ['Go http://old.com/a,', ['plain', '.'], 'Go http://old.com/a,.'],
      ['Go http://old.com/a!', ['typed', '1'], 'Go http://old.com/a!1'],
      ['Go http://old.com/a!', ['typed', ' now'], 'Go http://old.com/a! now'],
      ['Go http://old.com/a!', ['plain', '.'], 'Go http://old.com/a!.'],
      ['Go http://old.com/a?', ['typed', '1'], 'Go http://old.com/a?1'],
      ['Go http://old.com/a?', ['typed', ' now'], 'Go http://old.com/a? now'],
      ['Go http://old.com/a?', ['plain', '.'], 'Go http://old.com/a?.'],
      ['Go http://old.com/a:', ['typed', '1'], 'Go http://old.com/a:1'],
      ['Go http://old.com/a:', ['typed', ' now'], 'Go http://old.com/a: now'],
      ['Go http://old.com/a:', ['plain', '.'], 'Go http://old.com/a:.'],
      ['Go http://old.com/a)', ['typed', '1'], 'Go <http://old.com/a)1>'],
      ['Go http://old.com/a)', ['typed', ' now'], 'Go http://old.com/a) now'],
      ['Go http://old.com/a)', ['plain', '.'], 'Go http://old.com/a).'],
      ['Go http://old.com/a]', ['typed', '1'], 'Go <http://old.com/a>]1'],
      ['Go http://old.com/a]', ['typed', ' now'], 'Go http://old.com/a] now'],
      ['Go http://old.com/a]', ['plain', '.'], 'Go http://old.com/a].'],
      [
        'Go http://old.com/a]',
        ['link', 'http://example.com'],
        'Go http://old.com/a]<http://example.com>',
      ],
      [
        'Go http://old.com/a]',
        ['link', 'http://example.com', 'Example'],
        'Go http://old.com/a][Example](http://example.com)',
      ],
      [
        'Go http://old.com/a]',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        'Go http://old.com/a]<b@c.com>',
      ],
      [
        'Go http://old.com/a]',
        ['link', 'http://www.e.com', 'www.e.com'],
        'Go http://old.com/a][www.e.com](http://www.e.com)',
      ],
      [
        'Go http://old.com/a)b(c)',
        ['typed', '1'],
        'Go <http://old.com/a)b(c)1>',
      ],
      [
        'Go http://old.com/a)b(c)',
        ['typed', ' now'],
        'Go <http://old.com/a)b(c>) now',
      ],
      [
        'Go http://old.com/a)b(c)',
        ['plain', '.'],
        'Go <http://old.com/a)b(c>).',
      ],
      ['Go http://old.com/a/b.)', ['typed', '1'], 'Go <http://old.com/a/b.)1>'],
      [
        'Go http://old.com/a/b.)',
        ['typed', ' now'],
        'Go http://old.com/a/b.) now',
      ],
      ['Go http://old.com/a/b.)', ['plain', '.'], 'Go http://old.com/a/b.).'],
      ['Go http://old.com/a*', ['typed', '1'], 'Go http://old.com/a*1'],
      ['Go http://old.com/a*', ['typed', ' now'], 'Go <http://old.com/a>* now'],
      ['Go http://old.com/a*', ['plain', '.'], 'Go <http://old.com/a>*.'],
      ['Go http://old.com/a_', ['typed', '1'], 'Go http://old.com/a_1'],
      ['Go http://old.com/a_', ['typed', ' now'], 'Go <http://old.com/a>_ now'],
      ['Go http://old.com/a_', ['plain', '.'], 'Go <http://old.com/a>_.'],
      [
        'Go http://old.com/a_',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        'Go http://old.com/a_<b@c.com>',
      ],
      ['Go http://old.com/a][b', ['typed', '1'], 'Go <http://old.com/a>][b1'],
      [
        'Go http://old.com/a][b',
        ['typed', ' now'],
        'Go <http://old.com/a>][b now',
      ],
      ['Go http://old.com/a][b', ['plain', '.'], 'Go <http://old.com/a>][b.'],
      [
        'Go http://old.com/a][b',
        ['markdown', '`zz`'],
        'Go http://old.com/a][b`zz`',
      ],
      [
        'Go http://old.com/a][b',
        ['markdown', '[E](http://e.com)'],
        'Go http://old.com/a][b[E](http://e.com)',
      ],
      [
        'Go http://old.com/a][b',
        ['markdown', '**zz**'],
        'Go http://old.com/a][b**zz**',
      ],
      [
        'Go http://old.com/a][b',
        ['link', 'http://example.com'],
        'Go http://old.com/a][b<http://example.com>',
      ],
      [
        'Go http://old.com/a][b',
        ['link', 'http://example.com', 'Example'],
        'Go http://old.com/a][b[Example](http://example.com)',
      ],
      [
        'Go http://old.com/a][b',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        'Go http://old.com/a][b<b@c.com>',
      ],
      [
        'Go http://old.com/a][b',
        ['link', 'http://www.e.com', 'www.e.com'],
        'Go http://old.com/a][b[www.e.com](http://www.e.com)',
      ],
      [
        'Go http://old.com/a)![i](x.png)',
        ['typed', '1'],
        'Go <http://old.com/a)![i>](x.png)1',
      ],
      [
        'Go http://old.com/a)![i](x.png)',
        ['typed', ' now'],
        'Go <http://old.com/a)![i>](x.png) now',
      ],
      [
        'Go http://old.com/a)![i](x.png)',
        ['plain', '.'],
        'Go <http://old.com/a)![i>](x.png).',
      ],
      [
        'Go http://old.com/a)![i](x.png)',
        ['markdown', '**zz**'],
        'Go http://old.com/a)![i](x.png)**zz**',
      ],
      [
        'Go http://old.com/a)![i](x.png)',
        ['link', 'http://example.com'],
        'Go http://old.com/a)![i](x.png)<http://example.com>',
      ],
      [
        'Go http://old.com/a)![i](x.png)',
        ['link', 'http://example.com', 'Example'],
        'Go http://old.com/a)![i](x.png)[Example](http://example.com)',
      ],
      [
        'Go http://old.com/a)![i](x.png)',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        'Go http://old.com/a)![i](x.png)<b@c.com>',
      ],
      [
        'Go http://old.com/a)![i](x.png)',
        ['link', 'http://www.e.com', 'www.e.com'],
        'Go http://old.com/a)![i](x.png)[www.e.com](http://www.e.com)',
      ],
      [
        'Go http://old.com/a.**b**',
        ['typed', '1'],
        'Go http://old.com/a.**b**1',
      ],
      [
        'Go http://old.com/a.**b**',
        ['typed', ' now'],
        'Go <http://old.com/a.**b>** now',
      ],
      [
        'Go http://old.com/a.**b**',
        ['plain', '.'],
        'Go <http://old.com/a.**b>**.',
      ],
      ['Go ada@old.com.', ['typed', ' now'], 'Go ada@old.com. now'],
      ['Go ada@old.com.', ['plain', '.'], 'Go ada@old.com..'],
      ['Go ada@old.com.', ['markdown', '*zz*'], 'Go ada@old.com.*zz*'],
      [
        'Go ada@old.com.',
        ['markdown', '[E](http://e.com)'],
        'Go ada@old.com.[E](http://e.com)',
      ],
      [
        'Go ada@old.com.',
        ['link', 'http://example.com', 'Example'],
        'Go ada@old.com.[Example](http://example.com)',
      ],
      [
        'Go ada@old.com.',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        'Go ada@old.com.<b@c.com>',
      ],
      ['Go ada@old.com,', ['typed', '1'], 'Go <ada@old.com>,1'],
      ['Go ada@old.com,', ['typed', ' now'], 'Go ada@old.com, now'],
      ['Go ada@old.com,', ['plain', '.'], 'Go ada@old.com,.'],
      ['Go ada@old.com,', ['markdown', '*zz*'], 'Go ada@old.com,*zz*'],
      [
        'Go ada@old.com,',
        ['markdown', '[E](http://e.com)'],
        'Go ada@old.com,[E](http://e.com)',
      ],
      [
        'Go ada@old.com,',
        ['link', 'http://example.com'],
        'Go ada@old.com,http://example.com',
      ],
      [
        'Go ada@old.com,',
        ['link', 'http://example.com', 'Example'],
        'Go ada@old.com,[Example](http://example.com)',
      ],
      [
        'Go ada@old.com,',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        'Go ada@old.com,b@c.com',
      ],
      ['Go ada@old.com)', ['typed', '1'], 'Go <ada@old.com>)1'],
      ['Go ada@old.com)', ['typed', ' now'], 'Go ada@old.com) now'],
      ['Go ada@old.com)', ['plain', '.'], 'Go ada@old.com).'],
      ['Go ada@old.com)', ['markdown', '*zz*'], 'Go ada@old.com)*zz*'],
      [
        'Go ada@old.com)',
        ['markdown', '[E](http://e.com)'],
        'Go ada@old.com)[E](http://e.com)',
      ],
      [
        'Go ada@old.com)',
        ['link', 'http://example.com'],
        'Go ada@old.com)http://example.com',
      ],
      [
        'Go ada@old.com)',
        ['link', 'http://example.com', 'Example'],
        'Go ada@old.com)[Example](http://example.com)',
      ],
      [
        'Go ada@old.com)',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        'Go ada@old.com)b@c.com',
      ],
      ['Go www.old.com.', ['typed', '1'], 'Go www.old.com.1'],
      ['Go www.old.com.', ['typed', ' now'], 'Go www.old.com. now'],
      ['Go www.old.com.', ['plain', '.'], 'Go www.old.com..'],
      [
        'Go www.old.com.',
        ['markdown', '[E](http://e.com)'],
        'Go [www.old.com](http://www.old.com).[E](http://e.com)',
      ],
      [
        'Go www.old.com.',
        ['link', 'http://example.com'],
        'Go [www.old.com](http://www.old.com).http://example.com',
      ],
      [
        'Go www.old.com.',
        ['link', 'http://example.com', 'Example'],
        'Go [www.old.com](http://www.old.com).[Example](http://example.com)',
      ],
      [
        'Go www.old.com.',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        'Go www.old.com.<b@c.com>',
      ],
      [
        'Go www.old.com)',
        ['typed', '1'],
        'Go [www.old.com)1](http://www.old.com\\)1)',
      ],
      ['Go www.old.com)', ['typed', ' now'], 'Go www.old.com) now'],
      ['Go www.old.com)', ['plain', '.'], 'Go www.old.com).'],
      [
        'Go www.old.com)',
        ['markdown', '[E](http://e.com)'],
        'Go [www.old.com](http://www.old.com))[E](http://e.com)',
      ],
      [
        'Go www.old.com)',
        ['link', 'http://example.com'],
        'Go [www.old.com](http://www.old.com))http://example.com',
      ],
      [
        'Go www.old.com)',
        ['link', 'http://example.com', 'Example'],
        'Go [www.old.com](http://www.old.com))[Example](http://example.com)',
      ],
      [
        'Go www.old.com)',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        'Go [www.old.com](http://www.old.com))b@c.com',
      ],
      ['Go "www.old.com.', ['typed', '1'], 'Go "www.old.com.1'],
      ['Go "www.old.com.', ['typed', ' now'], 'Go "www.old.com. now'],
      ['Go "www.old.com.', ['plain', '.'], 'Go "www.old.com..'],
      ['Go "www.old.com.', ['markdown', '*zz*'], 'Go "www.old.com.*zz*'],
      ['Go "www.old.com.', ['markdown', '`zz`'], 'Go "www.old.com.`zz`'],
      ['Go "www.old.com.', ['markdown', '**zz**'], 'Go "www.old.com.**zz**'],
      [
        'Go "www.old.com.',
        ['link', 'http://example.com'],
        'Go "www.old.com.http://example.com',
      ],
      [
        'Go "www.old.com.',
        ['link', 'http://example.com', 'Example'],
        'Go "www.old.com.[Example](http://example.com)',
      ],
      [
        'Go "www.old.com.',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        'Go "www.old.com.<b@c.com>',
      ],
      ['Go *http://old.com/a.*', ['typed', '1'], 'Go *http://old.com/a.1*'],
      [
        'Go *http://old.com/a.*',
        ['typed', ' now'],
        'Go *http://old.com/a. now*',
      ],
      ['Go *http://old.com/a.*', ['plain', '.'], 'Go *<http://old.com/a>.*.'],
      [
        'Go *http://old.com/a.*',
        ['markdown', '*zz*'],
        'Go *http://old.com/a.zz*',
      ],
      [
        'Go *http://old.com/a.*',
        ['markdown', '[E](http://e.com)'],
        'Go *<http://old.com/a>.*[E](http://e.com)',
      ],
      [
        'Go *http://old.com/a.*',
        ['link', 'http://example.com'],
        'Go *<http://old.com/a>.*<http://example.com>',
      ],
      [
        'Go *http://old.com/a.*',
        ['link', 'http://example.com', 'Example'],
        'Go *<http://old.com/a>.*[Example](http://example.com)',
      ],
      [
        'Go *http://old.com/a.*',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        'Go *<http://old.com/a>.*<b@c.com>',
      ],
      [
        'Go **http://old.com/a**.',
        ['typed', '1'],
        'Go **<http://old.com/a>**.1',
      ],
      [
        'Go **http://old.com/a**.',
        ['typed', ' now'],
        'Go **http://old.com/a**. now',
      ],
      ['Go **http://old.com/a**.', ['plain', '.'], 'Go **http://old.com/a**..'],
      [
        'Go **http://old.com/a**.',
        ['markdown', '[E](http://e.com)'],
        'Go **<http://old.com/a>**.[E](http://e.com)',
      ],
      [
        'Go **http://old.com/a**.',
        ['link', 'http://example.com'],
        'Go **<http://old.com/a>**.http://example.com',
      ],
      [
        'Go **http://old.com/a**.',
        ['link', 'http://example.com', 'Example'],
        'Go **<http://old.com/a>**.[Example](http://example.com)',
      ],
      [
        'Go **http://old.com/a**.',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        'Go **http://old.com/a**.<b@c.com>',
      ],
      [
        '| a |\n| - |\n| Go http://old.com/a. |',
        ['typed', '1'],
        '| a |\n| - |\n| Go http://old.com/a.1 |',
      ],
      [
        '| a |\n| - |\n| Go http://old.com/a. |',
        ['typed', ' now'],
        '| a |\n| - |\n| Go http://old.com/a. now |',
      ],
      [
        '| a |\n| - |\n| Go http://old.com/a. |',
        ['plain', '.'],
        '| a |\n| - |\n| Go http://old.com/a.. |',
      ],
      [
        '| a |\n| - |\n| Go http://old.com/a. |',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        '| a |\n| - |\n| Go http://old.com/a.<b@c.com> |',
      ],
      [
        '| a |\n| - |\n| Go ada@old.com. |',
        ['typed', '1'],
        '| a |\n| - |\n| Go ada@old.com.1 |',
      ],
      [
        '| a |\n| - |\n| Go ada@old.com. |',
        ['typed', '2026'],
        '| a |\n| - |\n| Go ada@old.com.2026 |',
      ],
      [
        '| a |\n| - |\n| Go ada@old.com. |',
        ['typed', ' now'],
        '| a |\n| - |\n| Go ada@old.com. now |',
      ],
      [
        '| a |\n| - |\n| Go ada@old.com. |',
        ['plain', '1'],
        '| a |\n| - |\n| Go ada@old.com.1 |',
      ],
      [
        '| a |\n| - |\n| Go ada@old.com. |',
        ['plain', '.'],
        '| a |\n| - |\n| Go ada@old.com.. |',
      ],
      [
        '| a |\n| - |\n| Go ada@old.com. |',
        ['markdown', '*zz*'],
        '| a |\n| - |\n| Go ada@old.com.*zz* |',
      ],
      [
        '| a |\n| - |\n| Go ada@old.com. |',
        ['markdown', '[E](http://e.com)'],
        '| a |\n| - |\n| Go ada@old.com.[E](http://e.com) |',
      ],
      [
        '| a |\n| - |\n| Go ada@old.com. |',
        ['link', 'http://example.com', 'Example'],
        '| a |\n| - |\n| Go ada@old.com.[Example](http://example.com) |',
      ],
      [
        '| a |\n| - |\n| Go ada@old.com. |',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        '| a |\n| - |\n| Go ada@old.com.<b@c.com> |',
      ],
      ['# Go http://old.com/a.', ['typed', '1'], '# Go http://old.com/a.1'],
      [
        '# Go http://old.com/a.',
        ['typed', ' now'],
        '# Go http://old.com/a. now',
      ],
      ['# Go http://old.com/a.', ['plain', '.'], '# Go http://old.com/a..'],
      [
        '# Go http://old.com/a.',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        '# Go http://old.com/a.<b@c.com>',
      ],
      ['# Go ada@old.com.', ['typed', '1'], '# Go ada\\@old.com.1'],
      ['# Go ada@old.com.', ['typed', ' now'], '# Go ada@old.com. now'],
      ['# Go ada@old.com.', ['plain', '.'], '# Go ada@old.com..'],
      ['# Go ada@old.com.', ['markdown', '*zz*'], '# Go ada@old.com.*zz*'],
      [
        '# Go ada@old.com.',
        ['markdown', '[E](http://e.com)'],
        '# Go ada@old.com.[E](http://e.com)',
      ],
      [
        '# Go ada@old.com.',
        ['link', 'http://example.com', 'Example'],
        '# Go ada@old.com.[Example](http://example.com)',
      ],
      [
        '# Go ada@old.com.',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        '# Go ada@old.com.<b@c.com>',
      ],
      ['Go http://old.com/a.\r\n', ['typed', '1'], 'Go http://old.com/a.1\r\n'],
      [
        'Go http://old.com/a.\r\n',
        ['typed', ' now'],
        'Go http://old.com/a. now\r\n',
      ],
      ['Go http://old.com/a.\r\n', ['plain', '.'], 'Go http://old.com/a..\r\n'],
      [
        'Go http://old.com/a.\r\n',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        'Go http://old.com/a.<b@c.com>\r\n',
      ],
      ['Go ada@old.com.\r\n', ['typed', '1'], 'Go ada@old.com.1\r\n'],
      ['Go ada@old.com.\r\n', ['typed', '2026'], 'Go ada@old.com.2026\r\n'],
      ['Go ada@old.com.\r\n', ['typed', ' now'], 'Go ada@old.com. now\r\n'],
      ['Go ada@old.com.\r\n', ['plain', '1'], 'Go ada@old.com.1\r\n'],
      ['Go ada@old.com.\r\n', ['plain', '.'], 'Go ada@old.com..\r\n'],
      ['Go ada@old.com.\r\n', ['markdown', '*zz*'], 'Go ada@old.com.*zz*\r\n'],
      [
        'Go ada@old.com.\r\n',
        ['markdown', '[E](http://e.com)'],
        'Go ada@old.com.[E](http://e.com)\r\n',
      ],
      [
        'Go ada@old.com.\r\n',
        ['link', 'http://example.com', 'Example'],
        'Go ada@old.com.[Example](http://example.com)\r\n',
      ],
      [
        'Go ada@old.com.\r\n',
        ['link', 'mailto:b@c.com', 'b@c.com'],
        'Go ada@old.com.<b@c.com>\r\n',
      ],
      [
        'Go http://old.com/a)b(c)\r\n',
        ['typed', '1'],
        'Go <http://old.com/a)b(c)1>\r\n',
      ],
      [
        'Go http://old.com/a)b(c)\r\n',
        ['typed', ' now'],
        'Go <http://old.com/a)b(c>) now\r\n',
      ],
      [
        'Go http://old.com/a)b(c)\r\n',
        ['plain', '.'],
        'Go <http://old.com/a)b(c>).\r\n',
      ],
    ] as const satisfies ReadonlyArray<readonly [string, Edit, string]>)
      expect(await editAtEnd(session, document, edit)).toBe(expected)
  })
})
