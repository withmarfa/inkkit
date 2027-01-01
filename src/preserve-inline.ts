import { matchingTextEdges } from './text-edges'
import { linkForm } from './link-form'
import { type SourceNode, type Gutters } from './preserve-types'
import {
  signature,
  formatting,
  inlineParents,
  inlineText,
  lf,
} from './preserve-shape'
import { regutter } from './preserve-list'
import { htmlMarkTypes } from './inline-html-marks'
import { decodedOffsets } from './decoded-offsets'

// GFM finds addresses after punctuation in a pass after parsing, leaving the address and the text around it no position.
export function locateChildren(node: SourceNode, text: string): void {
  const children = node.children
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  if (!children || start == null || end == null) return
  for (let index = 0; index < children.length;) {
    if (children[index]!.position?.start.offset != null) {
      index++
      continue
    }
    let last = index
    while (
      last < children.length &&
      children[last]!.position?.start.offset == null
    )
      last++
    const from = children[index - 1]?.position?.end.offset ?? start
    const to = children[last]?.position?.start.offset ?? end
    const run = children.slice(index, last)
    const values = run.map((child) => lf(inlineText(child)))
    const read = decodedOffsets(text.slice(from, to), true)
    const at = read?.decoded.indexOf(values.join(''))
    if (
      read &&
      at != null &&
      at >= 0 &&
      run.every((child) => child.type === 'text' || child.type === 'link')
    ) {
      let offset = at
      run.forEach((child, part) => {
        const childStart = from + read.offsets[offset]!
        offset += values[part]!.length
        const childEnd = from + read.offsets[offset]!
        child.position = {
          start: { offset: childStart },
          end: { offset: childEnd },
        } as SourceNode['position']
        child.children?.forEach((inner) => {
          inner.position = child.position
        })
      })
    }
    index = last
  }
}

// Other inline nodes take one opaque token, so a mark that splits a text node does not prevent retaining the text around it.
function runOffsets(
  nodes: readonly SourceNode[],
  text: string,
  from: number,
  to: number,
):
  | {
      decoded: string
      offsets: number[]
      links: Array<[number, number]>
      bare: Set<number>
      breaks: Set<number>
      tokens: Map<number, string>
    }
  | undefined {
  let decoded = ''
  const offsets = [from]
  const links: Array<[number, number]> = []
  const bare = new Set<number>()
  const breaks = new Set<number>()
  const tokens = new Map<number, string>()
  let at = from
  let afterBreak = false
  for (const node of nodes) {
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start == null || end == null) return undefined
    if (afterBreak && start >= at && /^[ \t>]*$/.test(text.slice(at, start))) {
      at = start
      offsets[offsets.length - 1] = start
    }
    if (start !== at) return undefined
    const raw = text.slice(start, end)
    const label = node.type === 'link' ? inlineText(node) : undefined
    const angle = label !== undefined && raw === `<${label}>`
    if (label !== undefined && (raw === label || angle)) {
      links.push([decoded.length, decoded.length + label.length])
      if (!angle) bare.add(decoded.length)
      decoded += label
      for (let index = 1; index <= label.length; index++)
        offsets.push(
          index === label.length ? end : start + index + Number(angle),
        )
    } else if (node.type === 'text') {
      const read = decodedOffsets(raw, true)
      if (!read || read.decoded !== lf(node.value ?? '')) return undefined
      decoded += read.decoded
      offsets.push(...read.offsets.slice(1).map((offset) => start + offset))
    } else if (node.type === 'break') {
      breaks.add(decoded.length)
      decoded += '\n'
      offsets.push(end)
    } else {
      tokens.set(decoded.length, signature(node))
      links.push([decoded.length, decoded.length + 1])
      decoded += '\uFFFC'
      offsets.push(end)
    }
    afterBreak = node.type === 'break'
    at = end
  }
  return at === to
    ? { decoded, offsets, links, bare, breaks, tokens }
    : undefined
}

let gluedAddresses = false

export function withGluedAddresses<T>(run: () => T): T {
  gluedAddresses = true
  try {
    return run()
  } finally {
    gluedAddresses = false
  }
}

// micromark-extension-gfm-autolink-literal 2.1.0 ends an address at whitespace or `<`, so glued text holding either, or a non-text node (read as U+FFFC), has already ended it.
export function widensGlued(glued: string): boolean {
  return gluedAddresses && glued !== '' && !/[\s<\uFFFC]/.test(glued)
}

// The edit, widened to the inline syntax it touches, is written as the canonical writer writes it: kept escapes or delimiters could change how new neighbours read.
export function retainRun(
  before: readonly SourceNode[],
  after: readonly SourceNode[],
  source: string,
  canonical: string,
  [from, to]: [number, number],
  [newFrom, newTo]: [number, number],
): string | undefined {
  const old = runOffsets(before, source, from, to)
  const now = runOffsets(after, canonical, newFrom, newTo)
  if (!old || !now) return undefined
  const a = old.decoded
  const b = now.decoded
  let prefix = 0
  while (
    prefix < a.length &&
    prefix < b.length &&
    a[prefix] === b[prefix] &&
    old.tokens.get(prefix) === now.tokens.get(prefix) &&
    old.breaks.has(prefix) === now.breaks.has(prefix)
  )
    prefix++
  let suffix = 0
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix] &&
    old.tokens.get(a.length - 1 - suffix) ===
      now.tokens.get(b.length - 1 - suffix) &&
    old.breaks.has(a.length - 1 - suffix) ===
      now.breaks.has(b.length - 1 - suffix)
  )
    suffix++
  const reference = /^&(?:#[xX][\da-fA-F]+|#\d+|[A-Za-z][A-Za-z\d]+);$/
  const encodedBoundary = (oldIndex: number, newIndex: number) =>
    reference.test(
      canonical.slice(now.offsets[newIndex], now.offsets[newIndex + 1]),
    ) &&
    !reference.test(
      source.slice(old.offsets[oldIndex], old.offsets[oldIndex + 1]),
    )
  for (let widened = true; widened;) {
    widened = false
    // A neighbouring character reference can be required: `a==.==b` needs encoded letters so the punctuation stays highlighted.
    if (prefix > 0 && encodedBoundary(prefix - 1, prefix - 1)) {
      prefix--
      widened = true
    }
    if (suffix > 0 && encodedBoundary(a.length - suffix, b.length - suffix)) {
      suffix--
      widened = true
    }
    // A break written as trailing spaces would take in a space or tab before it, unless that space is encoded.
    if (
      suffix > 0 &&
      old.breaks.has(a.length - suffix) &&
      /[ \t]$/.test(
        source.slice(from, old.offsets[prefix]) +
          canonical.slice(now.offsets[prefix], now.offsets[b.length - suffix]),
      ) &&
      /^[ \t]/.test(
        source.slice(
          old.offsets[a.length - suffix],
          old.offsets[a.length - suffix + 1],
        ),
      )
    ) {
      suffix--
      widened = true
    }
    // One entity can read as several characters, so widen to the whole entity.
    for (const { offsets, decoded } of [old, now]) {
      while (prefix > 0 && offsets[prefix] === offsets[prefix + 1]) {
        prefix--
        widened = true
      }
      while (
        suffix > 0 &&
        offsets[decoded.length - suffix] ===
          offsets[decoded.length - suffix + 1]
      ) {
        suffix--
        widened = true
      }
    }
    for (const [start, end] of old.links)
      if (
        old.bare.has(start) &&
        end < prefix &&
        widensGlued(a.slice(end, prefix))
      ) {
        prefix = start
        widened = true
      }
    for (const [links, length] of [
      [old.links, a.length],
      [now.links, b.length],
    ] as const)
      for (const [start, end] of links)
        if (start <= length - suffix && end >= prefix) {
          if (start < prefix) {
            prefix = start
            widened = true
          }
          if (length - end < suffix) {
            suffix = length - end
            widened = true
          }
        }
  }
  return (
    source.slice(from, old.offsets[prefix]) +
    canonical.slice(now.offsets[prefix], now.offsets[b.length - suffix]) +
    (now.breaks.has(b.length - suffix - 1)
      ? retainBoundaryText(
          source.slice(old.offsets[a.length - suffix], to),
          canonical.slice(now.offsets[b.length - suffix], newTo),
          true,
        )
      : source.slice(old.offsets[a.length - suffix], to))
  )
}

const blankToken = '(?:[ \\t]|&#(?:[xX]0*(?:20|9)|0*(?:32|9));|&Tab;)'

export function retainText(
  raw: string,
  before: string,
  after: string,
  inTable = false,
  written?: string,
  beside: readonly [boolean, boolean] = [false, false],
  // Read only when a line is added, since finding it scans the line.
  readGutters?: () => Gutters,
  // Read only when a tilde is added, since finding them scans the parent.
  readStriking?: () => ReadonlySet<number>,
): string {
  let found: Gutters | undefined
  const gutters = () => (found ??= readGutters?.())
  const guttered = (text: string) =>
    text.includes('\n') ? regutter(text, gutters()) : text
  before = lf(before)
  after = lf(after)
  let { prefix, suffix } = matchingTextEdges(before, after)
  const read = decodedOffsets(raw, true)
  if (read?.decoded !== before) return after
  const { offsets } = read
  // Markdown leaves out blanks before a line ending, so edited text ending in one would read differently or make a hard break; blanks holding a tab read as a soft break here but two final spaces are a hard break elsewhere, so those stay.
  const rest = raw.slice(offsets[before.length - suffix])
  const blanks =
    after[after.length - suffix] === '\n' &&
    /[ \t]$/.test(after.slice(0, after.length - suffix))
      ? /^[ \t]*/.exec(rest)![0]
      : ''
  const close = (text: string) => {
    if (!blanks.endsWith('  ')) return text + rest.slice(blanks.length)
    const trailing = new RegExp(`${blankToken}+$`)
    const end = trailing.exec(text)?.[0] ?? ''
    const canonical =
      written === undefined ? undefined : decodedOffsets(written, true)
    const writtenEnd =
      canonical?.decoded === after
        ? trailing.exec(
            written!.slice(0, canonical.offsets[after.length - suffix]),
          )?.[0]
        : undefined
    return (
      text.slice(0, text.length - end.length) +
      (writtenEnd?.endsWith(';') &&
      decodedOffsets(writtenEnd)?.decoded === decodedOffsets(end)?.decoded
        ? writtenEnd
        : end.replace(/[ \t]/g, (blank) =>
            blank === '\t' ? '&#x9;' : '&#x20;',
          )) +
      rest
    )
  }
  // A marker becomes structural only when the following space arrives, so its escape can fall in the unchanged prefix.
  const lineStart = after.lastIndexOf('\n', prefix - 1) + 1
  if (lineStart > 0 && written !== undefined) {
    const canonical = decodedOffsets(written, true)
    if (canonical?.decoded === after) {
      const opening = written.slice(canonical.offsets[lineStart])
      const marker = /^(?:(?:\d+)?\\[#+.\->)]|(?:\\~){3})/.exec(opening)?.[0]
      if (
        marker &&
        prefix - lineStart <= decodedOffsets(marker)!.decoded.length
      ) {
        prefix = lineStart
        return close(
          raw.slice(0, offsets[prefix]) +
            guttered(
              written.slice(
                canonical.offsets[prefix],
                canonical.offsets[after.length - suffix],
              ),
            ),
        )
      }
    }
  }
  if (
    written !== undefined &&
    ((beside[0] && prefix === 0) || (beside[1] && suffix === 0))
  ) {
    const writtenOffsets = decodedOffsets(written)
    if (writtenOffsets && writtenOffsets.decoded === after)
      return close(
        raw.slice(0, offsets[prefix]) +
          guttered(
            written.slice(
              writtenOffsets.offsets[prefix],
              writtenOffsets.offsets[after.length - suffix],
            ),
          ),
      )
  }
  const added = after.slice(prefix, after.length - suffix)
  const striking = added.includes('~') ? readStriking?.() : undefined
  const inserted = added
    .split('')
    .map((character, index) => {
      const at = prefix + index
      const delimiter =
        (character === '%' || character === '=') &&
        (after[at - 1] === character || after[at + 1] === character)
      return delimiter ||
        striking?.has(at) ||
        /[\\`*_[\]<>]/.test(character) ||
        (inTable && character === '|')
        ? `\\${character}`
        : character === '\n'
          ? character + (gutters()?.[0] ?? '')
          : character
    })
    .join('')
  return blanks.endsWith('  ')
    ? close(escapeReferences(raw.slice(0, offsets[prefix]), inserted, ''))
    : escapeReferences(
        raw.slice(0, offsets[prefix]),
        inserted,
        rest.slice(blanks.length),
      )
}

// GFM reads two runs of one or two tildes as a strikethrough, even inside a word or with other nodes between them.
export function strikingTildes(
  own: SourceNode,
  siblings: readonly SourceNode[],
): Set<number> {
  const found = new Set<number>()
  let text = '',
    start = 0
  for (const node of siblings) {
    if (node === own) start = text.length
    text += node.type === 'text' ? lf(node.value!) : '\ufffc'
  }
  for (const run of ['~', '~~']) {
    const at = (pattern: string) =>
      [...text.matchAll(new RegExp(pattern, 'g'))].map(({ index }) => index)
    const opening = at(`(?<!~)${run}(?=[^\\s~])`)
    const closing = at(`(?<=[^\\s~])${run}(?!~)`)
    for (const index of [
      ...opening.filter((index) => index < closing.at(-1)!),
      ...closing.filter((index) => index > opening[0]!),
    ])
      for (let offset = 0; offset < run.length; offset++)
        found.add(index + offset - start)
  }
  return found
}

const characterReference = /&(?:#[xX][\da-fA-F]+|#\d+|[A-Za-z][A-Za-z\d]*);/g

// Typed text can complete a character reference such as `&amp` and `;`; the semicolon is escaped so the text stays as typed.
function escapeReferences(
  head: string,
  inserted: string,
  tail: string,
): string {
  const text = head + inserted + tail
  const from = head.length
  const to = from + inserted.length
  let output = '',
    at = 0
  for (const match of text.matchAll(characterReference)) {
    const start = match.index
    const end = start + match[0].length
    if (
      start >= to ||
      end <= from ||
      (/\\*$/.exec(text.slice(0, start))![0].length & 1) === 1
    )
      continue
    output += text.slice(at, end - 1) + '\\'
    at = end - 1
  }
  return output + text.slice(at)
}

export function retainBoundaryText(
  raw: string,
  canonical: string,
  afterBreak = false,
  beforeLineEnding = false,
): string {
  // A new line, or an edit beside it, can turn unchanged punctuation into a block opener.
  if (afterBreak) {
    const opening = /^(?:\d+)?(?:\\.)+/.exec(canonical)?.[0]
    const written = opening ? decodedOffsets(opening) : undefined
    const original = written ? decodedOffsets(raw, true) : undefined
    if (written && original?.decoded.startsWith(written.decoded))
      raw = opening + raw.slice(original.offsets[written.decoded.length])
  }
  const decoded = (value: string): string =>
    (value.match(new RegExp(blankToken, 'g')) ?? [])
      .map((value) =>
        value === '\t' || /(?:9;|Tab;)$/.test(value) ? '\t' : ' ',
      )
      .join('')
  const encode = (value: string): string =>
    value.replace(/[ \t]/g, (value) => (value === '\t' ? '&#x9;' : '&#x20;'))
  // A callout header and its first body line share a text node, so check each line after its quote markers.
  if (raw.includes('\n')) {
    const lines = raw.split(/(\r?\n)/)
    const written = canonical.split(/\r?\n/)
    if (lines.length === written.length * 2 - 1)
      return lines
        .map((line, index) => {
          if (index % 2) return line
          const canonicalLine = written[index / 2]!
          const gutter = (value: string) =>
            /^(?:[ \t]*>)*/.exec(value)?.[0] ?? ''
          const prefix = gutter(line)
          const canonicalPrefix = gutter(canonicalLine)
          const marked =
            prefix.replace(/[ \t]/g, '') ===
            canonicalPrefix.replace(/[ \t]/g, '')
          // Text that starts on the line after a task's box can open with a literal `>`.
          if (!marked && index > 0) return line
          const from = marked ? prefix.length : 0
          return (
            line.slice(0, from) +
            retainBoundaryText(
              line.slice(from),
              canonicalLine.slice(marked ? canonicalPrefix.length : 0),
              false,
              index < lines.length - 1,
            )
          )
        })
        .join('')
  }
  const run = new RegExp(`^${blankToken}+`).exec(raw)?.[0]
  const rawStart =
    beforeLineEnding && run === raw ? run.replace(/[ \t]+$/, '') : run
  const encodedStart = new RegExp(`^${blankToken}+`).exec(canonical)?.[0]
  if (rawStart && encodedStart?.includes('&')) {
    // The whitespace before it can be container indentation, whose width differs between authored and canonical forms.
    const content = decoded(encodedStart.slice(encodedStart.indexOf('&')))
    const parts = rawStart.match(new RegExp(blankToken, 'g'))!
    const from = parts.length - content.length
    if (from >= 0 && decoded(parts.slice(from).join('')) === content)
      raw =
        parts
          .map((part, index) => (index < from ? part : encode(part)))
          .join('') + raw.slice(rawStart.length)
  }
  const end = /[ \t]+$/.exec(raw)?.[0]
  const rawEnd = new RegExp(`${blankToken}+$`).exec(raw)?.[0]
  const encodedEnd = new RegExp(`${blankToken}+$`).exec(canonical)?.[0]
  if (
    end &&
    rawEnd &&
    encodedEnd?.includes('&') &&
    decoded(rawEnd) === decoded(encodedEnd)
  ) {
    // A space left plain before the reference keeps a bare address before it from running into it.
    const count = Math.min(
      end.length,
      decoded(encodedEnd.slice(encodedEnd.indexOf('&'))).length,
    )
    raw = raw.slice(0, raw.length - count) + encode(end.slice(-count))
  }
  return raw
}

// Spaces after a task's box are text, and read the same plain or encoded, so the ones already in the source stay plain.
export function retainBoxSpaces(text: string, raw: string): string {
  const kept = /^[ \t]*/.exec(raw)![0]
  const written = new RegExp(`^${blankToken}+(?=[^ \\t\\r\\n])`).exec(text)
  const read = written && decodedOffsets(written[0])
  return read?.decoded.startsWith(kept)
    ? kept + text.slice(read.offsets[kept.length])
    : text
}

const space = (code: number | undefined) =>
  code !== undefined && /\s/.test(String.fromCharCode(code))

// The text of a run of inline nodes with the places where a read stops, found once, so that the text beside any node is read in constant time.
class InlineRead {
  readonly text: string
  readonly starts: number[] = [0]
  // `nextSpace[at]`: the first whitespace at or after `at`; `nextText[at]`: the first other character.
  readonly nextSpace: Int32Array
  readonly nextText: Int32Array
  // `startOfRun[end]`: where the non-whitespace run ending at `end` starts; `lastText[end]`: the last other character before `end`, or -1.
  readonly startOfRun: Int32Array
  readonly lastText: Int32Array
  // `pairAfter[at]`: the first whitespace followed by another character from `at`; `pairBefore[end]`: the last place before `end` where another character is followed by whitespace.
  readonly pairAfter: Int32Array
  readonly pairBefore: Int32Array
  readonly matches = new WeakMap<InlineRead, Map<number, Int32Array>>()

  constructor(nodes: readonly SourceNode[]) {
    let text = ''
    for (const node of nodes) {
      text += inlineText(node)
      this.starts.push(text.length)
    }
    this.text = text
    const length = text.length
    const blank = Array.from({ length }, (_, at) => space(text.charCodeAt(at)))
    this.nextSpace = new Int32Array(length + 1).fill(length)
    this.nextText = new Int32Array(length + 1).fill(length)
    this.pairAfter = new Int32Array(length + 1).fill(-1)
    for (let at = length - 1; at >= 0; at--) {
      this.nextSpace[at] = blank[at] ? at : this.nextSpace[at + 1]!
      this.nextText[at] = blank[at] ? this.nextText[at + 1]! : at
      this.pairAfter[at] =
        blank[at] && at + 1 < length && !blank[at + 1]
          ? at
          : this.pairAfter[at + 1]!
    }
    this.startOfRun = new Int32Array(length + 1)
    this.lastText = new Int32Array(length + 1).fill(-1)
    this.pairBefore = new Int32Array(length + 1).fill(-1)
    for (let end = 1; end <= length; end++) {
      this.startOfRun[end] = blank[end - 1] ? end : this.startOfRun[end - 1]!
      this.lastText[end] = blank[end - 1] ? this.lastText[end - 1]! : end - 1
      this.pairBefore[end] =
        end >= 2 && blank[end - 1] && !blank[end - 2]
          ? end - 2
          : this.pairBefore[end - 1]!
    }
  }

  get count(): number {
    return this.starts.length - 1
  }

  // The node holding the character at `at`.
  nodeAt(at: number): number {
    let low = 0
    let high = this.count - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (this.starts[middle]! <= at) low = middle
      else high = middle - 1
    }
    return low
  }

  // Whole nodes from `index`, forward or backward, up to the one that completes a whitespace followed by other text.
  window(index: number, step: 1 | -1): [number, number] {
    const { starts, text } = this
    if (index < 0 || index >= this.count) return [0, 0]
    if (step > 0) {
      const from = starts[index]!
      const pair = from < text.length ? this.pairAfter[from]! : -1
      return [from, pair < 0 ? text.length : starts[this.nodeAt(pair + 1) + 1]!]
    }
    const to = starts[index + 1]!
    const pair = this.pairBefore[to]!
    return [pair < 0 ? 0 : starts[this.nodeAt(pair)]!, to]
  }
}

const reads = new WeakMap<
  readonly SourceNode[],
  { count: number; read: InlineRead }
>()

function readOf(nodes: readonly SourceNode[]): InlineRead {
  const known = reads.get(nodes)
  if (known?.count === nodes.length) return known.read
  const read = new InlineRead(nodes)
  reads.set(nodes, { count: nodes.length, read })
  return read
}

// How many characters are equal from `at` in `old` and `now`, forward or backward, with the offset of one against the other the same everywhere along a diagonal found once.
function common(
  old: InlineRead,
  now: InlineRead,
  oldAt: number,
  nowAt: number,
  step: 1 | -1,
): number {
  const key = oldAt - nowAt
  let known = old.matches.get(now)
  if (!known) old.matches.set(now, (known = new Map()))
  const forward = step > 0
  const slot = forward ? 2 * key : 2 * key + 1
  let counts = known.get(slot)
  if (!counts) {
    if (known.size >= 8) {
      let count = 0
      while (
        forward
          ? oldAt + count < old.text.length &&
            nowAt + count < now.text.length &&
            old.text[oldAt + count] === now.text[nowAt + count]
          : oldAt - count > 0 &&
            nowAt - count > 0 &&
            old.text[oldAt - count - 1] === now.text[nowAt - count - 1]
      )
        count++
      return count
    }
    counts = new Int32Array(now.text.length + 1)
    if (forward) {
      for (let at = now.text.length - 1; at >= 0; at--)
        counts[at] =
          at + key >= 0 &&
          at + key < old.text.length &&
          old.text[at + key] === now.text[at]
            ? counts[at + 1]! + 1
            : 0
    } else {
      for (let at = 1; at <= now.text.length; at++)
        counts[at] =
          at + key > 0 &&
          at + key <= old.text.length &&
          old.text[at + key - 1] === now.text[at - 1]
            ? counts[at - 1]! + 1
            : 0
    }
    known.set(slot, counts)
  }
  return counts[nowAt] ?? 0
}

interface Beside {
  read: InlineRead
  from: number
  to: number
  step: 1 | -1
}

// The first character of the text beside a node.
function firstBeside({ read, from, to, step }: Beside): string {
  if (from === to) return ''
  if (step > 0) return String.fromCodePoint(read.text.codePointAt(from)!)
  const low = read.text.charCodeAt(to - 1)
  return to - 2 >= from && low >= 0xdc00 && low <= 0xdfff
    ? read.text.slice(to - 2, to)
    : read.text[to - 1]!
}

// The word beside a node, up to the first whitespace, and what follows it.
function edgeBeside({ read, from, to, step }: Beside) {
  const { text } = read
  if (step > 0) {
    const stop = Math.min(read.nextSpace[from]!, to)
    const next = stop === to ? '' : text[stop]!
    return {
      length: stop - from,
      rest:
        stop === to
          ? 'end'
          : read.nextText[stop]! >= to
            ? 'space'
            : /[ \t]/.test(next) &&
                /[\r\n]/.test(text[stop + 1] ?? '') &&
                stop + 1 < to
              ? 'line'
              : next,
    }
  }
  const start = Math.max(read.startOfRun[to]!, from)
  const next = start === from ? '' : text[start - 1]!
  return {
    length: to - start,
    rest:
      start === from
        ? 'end'
        : read.lastText[start]! < from
          ? 'space'
          : /[ \t]/.test(next) &&
              /[\r\n]/.test(text[start - 2] ?? '') &&
              start - 2 >= from
            ? 'line'
            : next,
  }
}

function sameEdge(old: Beside, now: Beside): boolean {
  const before = edgeBeside(old)
  const after = edgeBeside(now)
  if (before.length !== after.length || before.rest !== after.rest) return false
  return (
    common(
      old.read,
      now.read,
      old.step > 0 ? old.from : old.to,
      now.step > 0 ? now.from : now.to,
      old.step,
    ) >= before.length
  )
}

// A bare address reads differently beside other text, and formatting delimiters open or close by their neighbours, so an edit that reaches either takes the form the edited document writes.
export function rewrittenAddress(
  parent: string,
  before: readonly SourceNode[],
  beforeIndex: number,
  after: readonly SourceNode[],
  afterIndex: number,
  source: string,
  canonical: string,
): boolean {
  const old = before[beforeIndex]
  const now = after[afterIndex]
  if (!old || !now || !inlineParents.has(parent)) return false
  const links = (node: SourceNode, found: SourceNode[] = []) => {
    if (node.type === 'link') found.push(node)
    node.children?.forEach((child) => links(child, found))
    return found
  }
  const oldLinks = links(old)
  const address = oldLinks.some((link) => linkForm(link, source) !== null)
  if (!address && !formatting.has(old.type)) return false
  if (now.position?.start.offset == null) return false
  if (old.type !== 'link' && signature(old) !== signature(now)) return false
  const oldRead = readOf(before)
  const nowRead = readOf(after)
  const beside = (read: InlineRead, index: number, step: 1 | -1): Beside => {
    const [from, to] = read.window(index, step)
    return { read, from, to, step }
  }
  const following = [
    beside(oldRead, beforeIndex + 1, 1),
    beside(nowRead, afterIndex + 1, 1),
  ] as const
  const preceding = [
    beside(oldRead, beforeIndex - 1, -1),
    beside(nowRead, afterIndex - 1, -1),
  ] as const
  const slice = (node: SourceNode, from: string) => {
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    return start == null || end == null ? undefined : from.slice(start, end)
  }
  // Delimiters open and close the same beside a space or punctuation, but not always beside other text; HTML tags open and close the same beside anything.
  const kind = (text: string) => text === '' || /^[\s\p{P}\p{S}]/u.test(text)
  if (
    formatting.has(old.type) &&
    !htmlMarkTypes.has(old.type) &&
    (kind(firstBeside(following[0])) !== kind(firstBeside(following[1])) ||
      kind(firstBeside(preceding[0])) !== kind(firstBeside(preceding[1]))) &&
    slice(old, source) !== slice(now, canonical)
  )
    return true
  if (
    !address ||
    (signature(old) === signature(now) &&
      sameEdge(following[0], following[1]) &&
      sameEdge(preceding[0], preceding[1]))
  )
    return false
  const nowLinks = links(now)
  if (oldLinks.length !== nowLinks.length) return true
  return oldLinks.some((link, index) => {
    if (linkForm(link, source) === null) return false
    const written = slice(link, source)
    return (
      written === undefined || written !== slice(nowLinks[index]!, canonical)
    )
  })
}
