// The drawn caret under a loose line height; at a soft wrap, WebKit's own caret line is read back and compared.
const paragraph =
  'It recently came to my attention that a site of mine did not have the right stuff in place for agents. Can you look at my companies-house.uk website and ensure that it does have the right stuff in place? Also, can you make the other address redirect to it?'
const loose = {
  '--inkkit-line-height': '1.55',
  '--inkkit-reading-width': '360px',
}
const assert = (name, path, equals) => ({ op: 'assert', name, path, equals })
const key = (keyCode, characters, modifiers = {}) => ({
  op: 'nativeInput',
  keyCode,
  characters,
  ...modifiers,
})

export const scenarios = {
  'native-drawn-caret-wrapped-lines': {
    fixture: {
      source: `${paragraph}\n\nAfter.\n`,
      operations: [
        {
          op: 'selectTextRange',
          text: 'companies-house',
          offset: 3,
          length: 0,
          options: { focus: true },
        },
        { op: 'caretGeometry', style: loose, name: 'wrapped' },
        assert('wrapped', 'drawn', true),
        assert('wrapped', 'caretColor', 'rgba(0, 0, 0, 0)'),
        assert('wrapped', 'wrappedLine', true),
        assert('wrapped', 'onText', true),
        key(124, '', { metaKey: true }),
        { op: 'caretGeometry', engineLine: true, name: 'lineEnd' },
        assert('lineEnd', 'wrap', true),
        assert('lineEnd', 'onText', true),
        assert('lineEnd', 'onUpperLine', true),
        assert('lineEnd', 'engineOnUpperLine', true),
        {
          op: 'selectTextRange',
          text: 'companies-house',
          offset: 3,
          length: 0,
          options: { focus: true },
        },
        key(123, '', { metaKey: true }),
        key(125, ''),
        { op: 'caretGeometry', engineLine: true, name: 'down' },
        assert('down', 'wrap', true),
        assert('down', 'onText', true),
        assert('down', 'onUpperLine', false),
        assert('down', 'engineOnUpperLine', false),
        key(124, '', { shiftKey: true }),
        { op: 'caretGeometry', name: 'range' },
        assert('range', 'drawn', false),
        assert('range', 'shown', false),
        { op: 'assert', path: 'error', equals: null },
      ],
    },
  },
  'native-drawn-caret-empty-line': {
    fixture: {
      source: 'Before.\n\nAfter.\n',
      operations: [
        {
          op: 'selectTextRange',
          text: 'After.',
          offset: 6,
          length: 0,
          options: { focus: true },
        },
        { op: 'caretGeometry', style: loose, name: 'beside' },
        assert('beside', 'width', 2),
        key(36, '\r'),
        { op: 'caretGeometry', name: 'empty' },
        assert('empty', 'drawn', true),
        assert('empty', 'caretColor', 'rgba(0, 0, 0, 0)'),
        assert('empty', 'shown', true),
        assert('empty', 'width', 2),
        assert('empty', 'onEmptyLine', true),
        key(14, 'e'),
        { op: 'caretGeometry', name: 'typed' },
        assert('typed', 'drawn', true),
        assert('typed', 'onText', true),
        {
          op: 'assert',
          path: 'snapshot.text',
          equals: 'Before.\n\nAfter.\n\ne\n',
        },
        { op: 'assert', path: 'error', equals: null },
      ],
    },
  },
  'native-drawn-caret-selection-bars': {
    fixture: {
      source: `${paragraph}\n\nAfter.\n`,
      operations: [
        {
          op: 'selectTextRange',
          text: 'attention',
          offset: 0,
          length: 0,
          options: { focus: true },
        },
        { op: 'caretGeometry', style: loose, name: 'setup' },
        {
          op: 'selectTextRange',
          text: 'attention',
          offset: 0,
          length: 140,
          options: { focus: true },
        },
        { op: 'selectionBars', name: 'bars' },
        assert('bars', 'lines', true),
        assert('bars', 'centred', true),
        assert('bars', 'meet', true),
        assert('bars', 'highlighted', 0),
        { op: 'assert', path: 'error', equals: null },
      ],
    },
  },
}
