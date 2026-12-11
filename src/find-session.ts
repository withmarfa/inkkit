import { expectOneOf, expectString, isOmitted, optionalRecord } from './errors'
import { matchLimit } from './search'
import { InkKitError } from './types'
import type {
  DocumentVersion,
  FindSession,
  FindState,
  ReadableTextSnapshot,
  TextRange,
} from './types'

interface Search {
  snapshotId: string
  query: string
  mode: ReadableTextSnapshot['mode']
  text: string
  matches: readonly TextRange[]
  capped: boolean
}

export interface FindHost {
  textSnapshot(expectedGeneration?: number): ReadableTextSnapshot
  textId(): string
  matches(
    text: string,
    limit: number,
    expectedGeneration?: number,
  ): readonly TextRange[]
  live(
    query: string,
    previous: Search,
  ):
    | (DocumentVersion & { current: number; total: number; capped: boolean })
    | undefined
  find(text: string, expectedGeneration?: number): boolean
  replace(
    search: string,
    replacement: string,
    expectedGeneration?: number,
  ): boolean
  replaceAll(
    search: string,
    replacement: string,
    expectedGeneration?: number,
  ): number
  selectTextRange(
    range: TextRange,
    options?: { focus?: boolean; reveal?: boolean },
  ): void
}

// Longer than the gap between keys at 50 words a minute, so a search waits for a pause in typing.
const searchDelay = 250

const transient: readonly string[] = [
  'destroyed',
  'not-ready',
  'stale-document',
  'composition',
  'operation-pending',
]

export class EditorFindSession implements FindSession {
  private text = ''
  private reported = ''
  private closed = false
  private busy = false
  private cached?: Search
  private pending?: ReturnType<typeof setTimeout>

  constructor(
    private readonly host: FindHost,
    private readonly onChange: (state: FindState) => void,
    private readonly detach: (session: EditorFindSession) => void,
    private readonly settling: <T>(run: () => T) => T = (run) => run(),
  ) {}

  state(expectedGeneration?: number): FindState {
    this.assertOpen()
    return this.measure(expectedGeneration)
  }

  find(
    query: string,
    options?: { direction?: 'next' | 'previous' },
    expectedGeneration?: number,
  ): boolean {
    this.assertOpen()
    expectString(query, 'query')
    const direction = findDirection(options)
    return this.command(expectedGeneration, () =>
      this.select(query, direction, expectedGeneration),
    )
  }

  next(expectedGeneration?: number): boolean {
    this.assertOpen()
    return this.command(expectedGeneration, () =>
      this.select(this.text, 'next', expectedGeneration),
    )
  }

  previous(expectedGeneration?: number): boolean {
    this.assertOpen()
    return this.command(expectedGeneration, () =>
      this.select(this.text, 'previous', expectedGeneration),
    )
  }

  replace(
    query: string,
    replacement: string,
    expectedGeneration?: number,
  ): boolean {
    this.assertOpen()
    expectString(query, 'query')
    expectString(replacement, 'replacement')
    return this.command(expectedGeneration, () => {
      const changed = this.restoring(expectedGeneration, () => {
        this.select(query, undefined, expectedGeneration)
        return this.host.replace(query, replacement, expectedGeneration)
      })
      // Even a match that needed no change is passed over, so repeated replacing reaches the end.
      const snapshot = this.host.textSnapshot(expectedGeneration)
      const after = (matches: readonly TextRange[]) =>
        matches.find((range) => range.from >= snapshot.selection.to)
      const { matches, capped } = this.search(
        query,
        snapshot,
        expectedGeneration,
      )
      const following =
        after(matches) ??
        (capped
          ? after(this.searchAll(query, snapshot, expectedGeneration).matches)
          : undefined) ??
        matches[0]
      if (following) this.host.selectTextRange(following, { reveal: true })
      return changed
    })
  }

  replaceAll(
    query: string,
    replacement: string,
    expectedGeneration?: number,
  ): number {
    this.assertOpen()
    expectString(query, 'query')
    expectString(replacement, 'replacement')
    return this.command(expectedGeneration, () =>
      this.restoring(expectedGeneration, () => {
        this.select(query, undefined, expectedGeneration)
        return this.host.replaceAll(query, replacement, expectedGeneration)
      }),
    )
  }

  clear(expectedGeneration?: number): void {
    this.assertOpen()
    this.command(expectedGeneration, () => {
      this.text = ''
      this.host.find('', expectedGeneration)
    })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.cancelSearch()
    this.detach(this)
    if (!this.text) return
    try {
      this.host.find('')
    } catch (error) {
      if (!(error instanceof InkKitError) || !transient.includes(error.code))
        throw error
    }
  }

  refresh(): void {
    if (this.closed || this.busy) return
    this.cancelSearch()
    const cached = this.cached
    const live =
      this.text &&
      cached?.query === this.text &&
      cached.snapshotId !== this.host.textId()
        ? this.host.live(this.text, cached)
        : undefined
    if (!live) {
      this.settle()
      return
    }
    this.pending = setTimeout(() => {
      this.pending = undefined
      if (!this.busy) this.settle()
    }, searchDelay)
    this.report({ ...live, query: this.text })
  }

  reset(): void {
    this.text = ''
    this.cached = undefined
    this.cancelSearch()
  }

  reapply(): void {
    if (this.closed) return
    this.cached = undefined
    this.cancelSearch()
    if (!this.text) return
    this.busy = true
    try {
      const { selection } = this.host.textSnapshot()
      this.host.find(this.text)
      this.host.selectTextRange(selection)
    } catch (error) {
      if (!(error instanceof InkKitError) || !transient.includes(error.code))
        throw error
    } finally {
      this.busy = false
    }
  }

  private settle(expectedGeneration?: number): void {
    if (this.closed) return
    let state: FindState
    try {
      state = this.measure(expectedGeneration)
    } catch (error) {
      if (error instanceof InkKitError && transient.includes(error.code)) return
      throw error
    }
    this.report(state)
  }

  private report(state: FindState): void {
    const key = JSON.stringify([
      state.documentId,
      state.generation,
      state.query,
      state.current,
      state.total,
      state.capped,
    ])
    if (key === this.reported) return
    this.reported = key
    this.onChange(state)
  }

  private cancelSearch(): void {
    clearTimeout(this.pending)
    this.pending = undefined
  }

  private assertOpen(): void {
    if (this.closed)
      throw new InkKitError('destroyed', 'The find session was closed')
  }

  private command<T>(expectedGeneration: number | undefined, run: () => T): T {
    this.busy = true
    let failed = true
    try {
      const result = run()
      failed = false
      return result
    } finally {
      this.busy = false
      this.cancelSearch()
      if (!failed) this.settle(expectedGeneration)
      else
        try {
          this.settle(expectedGeneration)
        } catch {
          // The command's own failure is the one to report.
        }
    }
  }

  private select(
    query: string,
    direction: 'next' | 'previous' | undefined,
    expectedGeneration?: number,
  ): boolean {
    const snapshot = this.host.textSnapshot(expectedGeneration)
    const changedQuery = query !== this.text
    const counted = this.search(query, snapshot, expectedGeneration)
    let { matches } = counted
    let index = choose(
      matches,
      snapshot.selection,
      changedQuery,
      direction,
      counted.capped,
    )
    if (index === undefined) {
      matches = this.searchAll(query, snapshot, expectedGeneration).matches
      index =
        choose(matches, snapshot.selection, changedQuery, direction, false) ??
        -1
    }
    // A query change sets the selection to the next match; stepping only moves it.
    const match = matches[index]
    this.settling(() => {
      if (changedQuery || !query) this.host.find(query, expectedGeneration)
      this.text = query
      if (match) this.host.selectTextRange(match, { reveal: true })
    })
    return !!match
  }

  private restoring<T>(
    expectedGeneration: number | undefined,
    run: () => T,
  ): T {
    const before = this.host.textSnapshot(expectedGeneration)
    const previous = this.text
    try {
      return run()
    } catch (error) {
      this.text = previous
      this.host.find(previous, expectedGeneration)
      this.host.selectTextRange(before.selection)
      throw error
    }
  }

  private measure(expectedGeneration?: number): FindState {
    const snapshot = this.host.textSnapshot(expectedGeneration)
    const { matches, capped } = this.search(
      this.text,
      snapshot,
      expectedGeneration,
    )
    return {
      documentId: snapshot.documentId,
      generation: snapshot.generation,
      revision: snapshot.revision,
      query: this.text,
      current:
        matches.findIndex((range) => sameRange(range, snapshot.selection)) + 1,
      total: matches.length,
      capped,
    }
  }

  private search(
    query: string,
    snapshot: ReadableTextSnapshot,
    expectedGeneration?: number,
  ): Search {
    const { snapshotId, mode, text } = snapshot
    if (!query)
      return { snapshotId, query, mode, text, matches: [], capped: false }
    if (this.cached?.snapshotId !== snapshotId || this.cached.query !== query) {
      const matches = this.host.matches(
        query,
        matchLimit + 1,
        expectedGeneration,
      )
      const capped = matches.length > matchLimit
      this.cached = {
        snapshotId,
        query,
        mode,
        text,
        matches: capped ? matches.slice(0, matchLimit) : matches,
        capped,
      }
    }
    return this.cached
  }

  private searchAll(
    query: string,
    snapshot: ReadableTextSnapshot,
    expectedGeneration?: number,
  ): Search {
    this.cached = {
      snapshotId: snapshot.snapshotId,
      query,
      mode: snapshot.mode,
      text: snapshot.text,
      matches: this.host.matches(query, Infinity, expectedGeneration),
      capped: false,
    }
    return this.cached
  }
}

function choose(
  matches: readonly TextRange[],
  selection: TextRange,
  changedQuery: boolean,
  direction: 'next' | 'previous' | undefined,
  capped: boolean,
): number | undefined {
  const selected = changedQuery
    ? -1
    : matches.findIndex((range) => sameRange(range, selection))
  if (selected >= 0) {
    if (!direction) return selected
    const index = selected + (direction === 'next' ? 1 : -1)
    if (index >= 0 && index < matches.length) return index
    return capped ? undefined : (index + matches.length) % matches.length
  }
  if (direction === 'previous') {
    let index = -1
    for (let at = matches.length - 1; at >= 0; at -= 1)
      if (matches[at]!.to <= selection.from) {
        index = at
        break
      }
    if (capped && (index < 0 || index === matches.length - 1)) return undefined
    return index < 0 ? matches.length - 1 : index
  }
  const index = matches.findIndex((range) => range.from >= selection.from)
  if (index >= 0) return index
  return capped ? undefined : 0
}

/** A web view bridge sends `null` for a missing value; any other value would otherwise step as `next` silently. */
function findDirection(options: unknown): 'next' | 'previous' | undefined {
  const direction = optionalRecord(options, 'options')?.direction
  return isOmitted(direction)
    ? undefined
    : expectOneOf(direction, ['next', 'previous'], 'options.direction')
}

function sameRange(left: TextRange, right: TextRange): boolean {
  return (
    left.snapshotId === right.snapshotId &&
    left.from === right.from &&
    left.to === right.to
  )
}
