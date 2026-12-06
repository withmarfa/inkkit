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
