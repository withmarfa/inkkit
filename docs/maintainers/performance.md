# Performance evidence

## Typing in a footnote, 2 January 2027

A Vitest test (jsdom, cross-check off) loaded a note of filler paragraphs with one footnote at its end, typed 12 letters in one place through `insertText('z', 1)`, each followed by `snapshot()`, and counted the characters that preservation parsed and wrote. Medians of the last nine letters, one run. Mac mini with an Apple M5 Pro, Node.js 26.15.1, Vitest 5.1.2. "Before" is this change's parent commit.

| Where the letters go, by note length                  |            Before |       After |
| ----------------------------------------------------- | ----------------: | ----------: |
| A footnote's paragraph, 5,062 characters              |   14.9 ms, 25,396 | 1.1 ms, 349 |
| A footnote's paragraph, 20,056 characters             |  52.0 ms, 100,366 | 0.9 ms, 349 |
| A footnote's paragraph, 50,044 characters             | 135.2 ms, 250,306 | 1.1 ms, 349 |
| A footnote's list item, 50,065 characters             | 127.9 ms, 250,432 | 1.4 ms, 475 |
| A paragraph, after a footnote edit, 50,041 characters | 121.2 ms, 250,451 | 1.2 ms, 807 |
| A paragraph, no footnote edit, 50,047 characters      |        0.8 ms, 58 |  0.7 ms, 58 |

Before, a changed footnote counted as a changed definition, so the whole note was written and read five times for each letter, and for each later letter anywhere in the note. After, a footnote that keeps its label is read with the blocks beside it, as a quote is. An edit still reads the whole note when it adds or removes a footnote, or when it changes a footnote's body while a changed list gains or loses blocks, such as a new item in the footnote's own list. Changes count from the loaded note, so every later letter in the note then reads the whole note too, until the host loads it again. Browser engines and `WKWebView` were not measured.

## Typing with find open, 11 December 2026

A Vitest test (jsdom, cross-check off) loaded one note with `loadDocument` and timed `insertText('x', 1)` seven times with no find session and seven times with one open on `tram`, then timed `find('tram')` and `find('t')`. The note repeats `The tram stops at the station by the river, and the tram driver waves to the crowd while it waits.` as paragraphs to at least 252,000 or 991,199 characters. Medians of the seven keystrokes; one run of each find. Mac mini with an Apple M4, Node.js 26.14.0, Vitest 5.0.3. "Before" is `main` at `7135fc9`.

| Note and measure                   |                     Before |                  After |
| ---------------------------------- | -------------------------: | ---------------------: |
| 252,000 characters, typing closed  |                     3.1 ms |                 3.5 ms |
| 252,000 characters, typing open    |                    75.5 ms |                 3.7 ms |
| 252,000 characters, `find('tram')` |                     304 ms |                 137 ms |
| 252,000 characters, `find('t')`    |                   1,510 ms | 187 ms, 10,000 counted |
| 991,199 characters, typing closed  |                     7.0 ms |                 6.5 ms |
| 991,199 characters, typing open    |                   925.1 ms |                 9.4 ms |
| 991,199 characters, `find('tram')` |   2,688 ms, 19,824 matches |                 410 ms |
| 991,199 characters, `find('t')`    | 25,616 ms, 138,767 matches | 359 ms, 10,000 counted |

Before, every edit with a session open searched the whole note, and `prosemirror-search` 1.1.1 `findNext` scans from the start of the document for each match. After, an edit reports a count kept by the highlights and searches once typing pauses; the search is one pass per textblock, and the session counts and highlights at most 10,000 matches. `find('tram')` in the larger note counts all 19,824 matches because the caret sits after the last one, so InkKit searches in full to wrap to the first one. With the cap, most of the remaining time in `find` is jsdom drawing the highlight decorations. Browser engines and `WKWebView` were not measured.

## YAML reader chunk, 29 November 2026

Reading front matter as properties needs the `yaml` package, which InkKit now loads as its own chunk the first time a document with YAML front matter is shown as properties. `pnpm build` on an Apple M4 running macOS 27.0 printed these sizes for `dist/chunks`, before (`d9426aa`) and after the change. The bundler also moved shared Milkdown and ProseMirror code into a `lib` chunk that `core` imports, so the comparison is of the chunks every host loads.

| Chunk                           |          Before, raw / gzip |           After, raw / gzip |
| ------------------------------- | --------------------------: | --------------------------: |
| `core`                          | 2,398,312 bytes / 588.45 kB | 1,347,109 bytes / 345.63 kB |
| `lib`                           |                           - |   862,390 bytes / 197.40 kB |
| `core` and `lib`, always loaded | 2,398,312 bytes / 588.45 kB | 2,209,499 bytes / 543.03 kB |
| `front-matter-yaml`             |                           - |    194,590 bytes / 47.67 kB |

Hosts that serve chunks as separate files no longer load or parse the 47.67 kB reader unless it is needed. The one-file offline page that `pnpm test:package` builds holds every chunk, so it does not shrink: its size went from 2,057,524 to 2,058,333 bytes, and from 1,322,072 to 1,322,948 bytes for the `core` entry. The page defers nothing it has already downloaded. The time saved by not evaluating the reader at start-up is not measured.

## Nested lists and callouts, 4 December 2026

`loadDocument` on one note of nested lists, or of nested callouts (`> [!note] Title` with a body line, each level inside the one before), at depths of 2, 5 and 10 levels, repeated to the number of items or callouts in the first column. A flat list, flat callouts and plain paragraphs of the same count are the baselines. Fastest of two loads of texts that differ in their last line, cross-check off, jsdom, MacBook Pro with an Apple M4 Pro, Node.js 26.13.1, Vitest 5.0.3, `main` at `950f275`. Every note saved as loaded.

| Items or callouts | List depth 2 | List depth 5 | List depth 10 | Flat list | Callouts depth 2 | Callouts depth 5 | Callouts depth 10 | Flat callouts | Paragraphs |
| ----------------- | ------------ | ------------ | ------------- | --------- | ---------------- | ---------------- | ----------------- | ------------- | ---------- |
| 100               | 16 ms        | 12 ms        | 12 ms         | 12 ms     | 23 ms            | 32 ms            | 24 ms             | 22 ms         | 2 ms       |
| 400               | 45 ms        | 41 ms        | 45 ms         | 38 ms     | 81 ms            | 87 ms            | 89 ms             | 85 ms         | 2 ms       |
| 1,600             | 171 ms       | 177 ms       | 177 ms        | 124 ms    | 469 ms           | 423 ms           | 443 ms            | 483 ms        | 7 ms       |
| 4,000             | 551 ms       | 512 ms       | 490 ms        | 310 ms    | 1,653 ms         | 1,632 ms         | 1,615 ms          | 1,845 ms      | 12 ms      |

Depth does not change the time: it follows the number of lists or callouts. **Nested lists load close to linearly**: ten times the items takes 11 to 12.5 times as long, against 8 times for a flat list, and a nested list costs about 1.6 times a flat one at 4,000 items. **Callouts did not**: ten times the callouts took about 20 times as long, depth or not, from two causes.

The first was InkKit's. Each callout counted the lines before its body with `source.slice(0, offset).split('\n')`, so its cost grew with the length of the note and the pass over the callouts took 58, 283 and 1,093 ms for 400, 1,600 and 4,000 flat callouts by CPU profile. `src/source-points.ts` now finds a line by bisecting a list of line starts made once, and the pass takes 168 ms at 1,600 and 413 ms at 4,000. Same measurement after the change:

| Callouts | Depth 2  | Depth 5  | Depth 10 | Flat     |
| -------- | -------- | -------- | -------- | -------- |
| 100      | 27 ms    | 24 ms    | 21 ms    | 18 ms    |
| 400      | 103 ms   | 93 ms    | 86 ms    | 78 ms    |
| 1,600    | 389 ms   | 436 ms   | 380 ms   | 373 ms   |
| 4,000    | 1,311 ms | 1,257 ms | 1,273 ms | 1,424 ms |

The second is micromark 4.0.3's, which parses many block quotes in more than linear time without InkKit: `micromark('> Body\n\n'.repeat(n))` takes 11, 63, 396 and 7,127 ms for 400, 1,600, 4,000 and 16,000 quotes, and 6, 23, 50 and 199 ms for the same number of list items (fastest of three, Node.js 26.13.1). A note of 4,000 plain block quotes loads in 1,168 ms in InkKit, so callouts now cost about 1.2 times a block quote. The next section records the patch that removed it. The measurements ran while other builds shared the machine, so figures within about 15% of each other do not differ.

## Many block quotes and callouts, 14 December 2026

micromark 4.0.3 parsed many block quotes in more than linear time, because `EditMap.consume` in micromark-util-edit-map 1.0.0 copied every event before the first edit each time a container closed. The pinned `micromark-util-edit-map@1.0.0` patch removes that copy; the same change is micromark/micromark#249, which is still open. Equivalence: before the change, `consume` truncated `events` to the first edit's position, copied that prefix, emptied the list and pushed the prefix back first; the patch leaves the prefix in place and appends the same slices in the same order.

`loadDocument` on one note of `> [!note] Title` plus `> Body line` repeated, or of `> Body` repeated, each followed by a blank line. Fastest of two loads of texts that differ in their last line, cross-check off, jsdom, Apple M4 Mac mini, Node.js 26.14.0, Vitest 5.0.3, `main` at `91df314`; every load saved as loaded. "Before" is without the patch.

| Block quotes | Before   | After    | Callouts | Before    | After    |
| ------------ | -------- | -------- | -------- | --------- | -------- |
| 1,000        | 89 ms    | 78 ms    | 1,000    | 212 ms    | 175 ms   |
| 4,000        | 710 ms   | 312 ms   | 4,000    | 1,399 ms  | 684 ms   |
| 16,000       | 9,264 ms | 1,384 ms | 16,000   | 15,488 ms | 3,204 ms |

Four times the callouts now takes 3.9 times as long, and 16,000 load in 3.2 s. `micromark(text)` alone, fastest of three:

| Count  | Quotes before | Quotes after | Callouts before | Callouts after |
| ------ | ------------- | ------------ | --------------- | -------------- |
| 400    | 17 ms         | 9 ms         | 19 ms           | 14 ms          |
| 1,600  | 69 ms         | 26 ms        | 134 ms          | 45 ms          |
| 4,000  | 362 ms        | 71 ms        | 766 ms          | 104 ms         |
| 16,000 | 6,526 ms      | 265 ms       | 11,362 ms       | 423 ms         |

"Before" is micromark at its 4.0.3 release commit with its `development` entry; "after" is the patched production entry InkKit bundles. Drop the patch when micromark ships the fix (micromark/micromark#246).

## Unclosed HTML comment openers, 4 December 2026

micromark 4.0.3 reads an unclosed `<!--` to the end of its text, and does so again for every opener, so a paragraph with many of them takes time that grows with the square of their number. The cost is in micromark itself: this script, which uses no InkKit code, times `micromark(text)`.

```js
import { micromark } from 'micromark'

const text = 'a <!-- b\n'.repeat(16_000)
console.time('parse')
micromark(text)
console.timeEnd('parse')
```

`src/html-text-comments.ts` makes the main parse remember the first opener in a text that failed and skips the later ones, because the search for `-->` they would make has the same answer. The trees are the same, with positions: a test compares them with and without it over 14 inputs, and a randomized comparison of 40,000 inputs, 23,656 of them holding an opener, found no difference.

Loading one note with `loadDocument` (jsdom, cross-check off), with the same text at three sizes, fastest of three loads of texts that differ in their last line, because loading the same text again is served from a cache. MacBook Pro with an Apple M4 Pro, Node.js 26.13.1, Vitest 5.0.3. "Before" is `main` at `950f275`. "micromark" is `micromark(text)` alone, fastest of three.

| Note                                  | Openers | micromark | Before    | After    |
| ------------------------------------- | ------- | --------- | --------- | -------- |
| `a <!-- b` on 1,000 lines             | 1,000   | 102 ms    | 400 ms    | 56 ms    |
| `a <!-- b` on 4,000 lines             | 4,000   | 1,743 ms  | 5,832 ms  | 318 ms   |
| `a <!-- b` on 16,000 lines            | 16,000  | 29,632 ms | 93,802 ms | 2,728 ms |
| `a <!-- b ` repeated on one line      | 1,000   | 50 ms     | 256 ms    | 9 ms     |
| `a <!-- b ` repeated on one line      | 4,000   | 782 ms    | 3,832 ms  | 33 ms    |
| `a <!-- b ` repeated on one line      | 16,000  | 13,759 ms | 66,522 ms | 146 ms   |
| `a <!-- b` paragraphs split by blanks | 16,000  | 409 ms    | 1,812 ms  | 1,948 ms |
| `<!-- x` on 16,000 lines (one block)  | 16,000  |           |           | 99 ms    |

An opener at the start of a line is an HTML block that runs to the end of the note, so it reads the note once; separate paragraphs each read only their own text. Both were already linear and are unchanged. A paragraph of 16,000 plain lines loads in 4,648 ms on the same build, so the remaining time of the first rows is the cost of a long paragraph, not of the openers. A note with unclosed openers loads, shows and saves its bytes as loaded, with LF and with CRLF, and an edit elsewhere saves; `test/html-comment-openers.test.ts` checks that, and bounds the time at 8,000 openers against 1,000 at twice the growth in size, which the previous reading exceeded by a ratio of 61 against the limit of 16.

## Typing beside many inline nodes, 29 November 2026

One edit typed at the end of one paragraph made of `unit` repeated `count` times with no space between the nodes, through `InkKitEditor.insertText` with the whole-document check off. Each figure is the fastest of three edits. MacBook Pro with an Apple M4 Pro, Node.js 26.13.1, jsdom, Vitest 5.0.3. "Before" is the code at `ea1126b`; "after" adds the change to `rewrittenAddress` in `src/preserve-inline.ts`, which tests only the junction each node adds instead of all the text read so far.

Reproduce a row with a temporary test that times `fastestEdit` from `test/preservation-inline-cost.test.ts` and writes the result to a file:

```sh
COST_LOG=<file> UNIT='<unit>' COUNT=<count> HEAVY_RUN_BYPASS=1 \
  npx vitest run <temporary test>
```

| Unit   | Nodes | Before    | After    |
| ------ | ----- | --------- | -------- |
| `*a*,` | 1,000 | 577 ms    | 313 ms   |
| `*a*,` | 2,000 | 2,863 ms  | 1,113 ms |
| `a@b.` | 4,000 | 7,775 ms  | 1,564 ms |
| `a@b.` | 8,000 | 52,293 ms | 5,967 ms |

### Reading the text beside each node once

`rewrittenAddress` decides, for each node, whether an edit changed how the text beside it reads. It used to build the text to the next whitespace on each side of every node, with a copy of the whole rest of the block when no whitespace ends it, and compare the pair as strings. `src/preserve-inline.ts` now builds the block's text and its whitespace positions once per block, and compares the words beside a node through the length of the common stretch of characters, which it fills in once for each offset between the old and the new text. `test/preservation-address-edge.test.ts` keeps the previous function as a reference and compares the decisions of the two over 1,500 seeded random pairs of node lists, asking every pair of nodes twice on the same lists, with canonical text that differs from the source, astral characters and Unicode whitespace. `test/preservation-address-edge-editor.test.ts` types beside addresses in LF and CRLF documents. Both fail when either of two earlier faults is put back: a shared slot for forward and backward counts, and a whitespace table shorter than the text.

Same measurement, MacBook Pro with an Apple M4 Pro, Node.js 26.13.1, jsdom, Vitest 5.0.3, fastest of three edits. "Before" is `main` at `950f275`, "after" is this change.

| Unit   | Nodes | Before   | After  |
| ------ | ----- | -------- | ------ |
| `*a*,` | 500   | 96 ms    | 39 ms  |
| `*a*,` | 1,000 | 334 ms   | 75 ms  |
| `*a*,` | 2,000 | 1,261 ms | 160 ms |
| `*a*,` | 4,000 | 5,057 ms | 458 ms |
| `a@b.` | 1,000 | 161 ms   | 92 ms  |
| `a@b.` | 2,000 | 448 ms   | 181 ms |
| `a@b.` | 4,000 | 1,504 ms | 391 ms |
| `a@b.` | 8,000 | 5,918 ms | 965 ms |

The time that `rewrittenAddress` and the retaining code around it take is now linear: for `*a*,` they took 7, 20, 24 and 51 ms over three edits at 1,000, 2,000, 4,000 and 8,000 nodes, by CPU profile. What is left of the edit grows a little faster than linearly, and it is not InkKit's comparison: the CPU profile puts it in Milkdown 7.22.3's serializer, which rebuilds the child list once for each child when it merges marks, and in micromark's `splice` while the edit parses the block again. Growing the block 8 times (500 to 4,000 emphasis nodes, 1,000 to 8,000 addresses) now makes the edit 11.7 and 10.5 times slower, where it made it 52 and 37 times slower. `test/preservation-inline-cost.test.ts` fails above 20 times.

## Visible text ranges in one long block, 29 November 2026

`visibleTextRanges` used to ask the browser for the rects of every code point in a block that was partly on screen, so its cost grew with the block's length. It now bisects for the first and last visible code point and tests code points only between them. Apple M4 Pro, macOS 27.0, Chromium through Playwright, development fixture, `test/browser/visible-ranges.spec.ts` as it was on that date, which scrolled to the middle of a document of about 150,000 characters (1,800 lines of mixed Latin, emoji, a combining mark and CJK text) and logged the call's time. One run for each side, not medians, so read the figures as orders of magnitude. The same spec checks on a 24,000-character document that the ranges equal what a test of every code point returns.

| Document and surface                 | Before     | After  |
| ------------------------------------ | ---------- | ------ |
| Code block of 1,800 lines, formatted | 2,357 ms   | 38 ms  |
| One code line of 150,000 characters  | 239,684 ms | 358 ms |
| Code block of 1,800 lines, TXT       | 65 ms      | 62 ms  |
| One TXT line of 150,000 characters   | 1,887 ms   | 137 ms |

WebKit through Playwright, same machine, document and spec, median of three runs, after the change only (the walk before it was not run in WebKit). The Chromium column is the median of three runs of the same spec on the same day.

| Document and surface                     | WebKit, after | Chromium, after |
| ---------------------------------------- | ------------- | --------------- |
| Code block of 1,800 lines, formatted     | 95 ms         | 35 ms           |
| One code line of 150,000 characters      | 5,678 ms      | 345 ms          |
| Code block of 1,800 lines, TXT           | 227 ms        | 60 ms           |
| One paragraph of 150,000 characters, TXT | 90 ms         | 129 ms          |

On the one long code line, WebKit made 185 `getClientRects` calls, which took 5,244 ms in all, about 28 ms each, against 322 ms for 187 calls in Chromium. A WebKit call cost the same for a range of 10 characters at the start, the middle or the end of the line, so the cost follows the length of the line, not the range. About 35 calls are the two bisections and about 150 test the visible code points one by one, so the time follows the number of visible code points. The spec now judges the number of calls and the growth of the time instead of the time itself (see [checks and limits](#checks-and-limits)). The identity check on that layout uses 40 lines (about 3,000 characters) instead of 300, because it makes one call per code point.

## Code line numbers, 21 November 2026

Display option `codeLineNumbers` on one code block of 30,000 unhighlighted lines (`const valueN = N // line`) in a 620 px wide page. Chromium (Playwright 1.64.0, development fixture) on an Apple silicon Mac with 10 cores. The time runs from `loadDocument` until two frames have painted, for the median of three fresh pages. Wrapping is the block's own Wrap code toggle, and its time includes the toggle.

**The heap column is `usedSize`** from the DevTools protocol's `Runtime.getHeapUsage`, read after two forced garbage collections (`HeapProfiler.collectGarbage`). It is the JavaScript heap only. The same call's `embedderHeapUsedSize` counts the browser's own memory for DOM and layout objects, which a line-number mirror grows far more, so the two fields give different figures for the same page. Quote the field with every figure.

Reproduce with `INKKIT_MEASURE_RUNS=5 pnpm exec playwright test --config playwright.measure.config.ts line-numbers --project=chromium`, which runs `scripts/measure-browser/line-numbers.spec.ts` and writes `_local/measure/line-numbers-chromium.json` with both heap fields. A run on 21 November 2026 (Apple M4, five runs, medians) at the head of the display options branch:

| State                    | Time   | `usedSize` | `embedderHeapUsedSize` |
| ------------------------ | ------ | ---------- | ---------------------- |
| Numbers off              | 223 ms | 23.5 MiB   | 29.2 MiB               |
| Numbers on, wrapping off | 274 ms | 23.5 MiB   | 46.2 MiB               |
| Numbers on, wrapping on  | 843 ms | 45.5 MiB   | 312.9 MiB              |

A review measured the wrapped case with the same direction of speed-up but other heap figures: `usedSize` of 24.6 to 28.3 MiB and `embedderHeapUsedSize` of 270 to 294 MiB. Heap figures depend on which field is read and on the machine and run, so only compare figures of the same field. Only the times and the `usedSize` before and after below were taken on one machine and one day:

| State                    | Before, time | Before, `usedSize` | After, time | After, `usedSize` |
| ------------------------ | ------------ | ------------------ | ----------- | ----------------- |
| Numbers off              | 231 ms       | 23.5 MiB           | 229 ms      | 22.6 MiB          |
| Numbers on, wrapping off | 686 ms       | 42.2 MiB           | 276 ms      | 23.5 MiB          |
| Numbers on, wrapping on  | 1,130 ms     | 42.2 MiB           | 892 ms      | 45.5 MiB          |

Without wrapping every line is one line tall, so one gutter element draws all the numbers from a single attribute and no node exists for each line. A wrapped block still builds one entry and one mirror for each line, which is why its cost stays close to the earlier one: a wrapped line can be any number of lines tall, so only the browser's own layout of a mirror knows where the next number goes.

## Many folded sections, 20 November 2026

Display option `foldHeadings` with every section folded but the one edited, in a 1,000-block and a 4,000-block note with a heading every five blocks. Apple M4 (10 cores), macOS 27.0, Playwright 1.64.0, development fixture, `test/browser/long-note-scaling.spec.ts` ("every section folded"). Medians of three fresh pages, in milliseconds, for `insertText` in the open section, typing with an active find query, and whole-text selection. The test machine was shared, so treat differences under about 20% as noise.

| Engine and action | Before, 1,000 | Before, 4,000 | After, 1,000 | After, 4,000 |
| ----------------- | ------------- | ------------- | ------------ | ------------ |
| Chromium typing   | 12.1          | 126.7         | 6.5          | 47.9         |
| Chromium find     | 12.4          | 142.3         | 7.4          | 54.0         |
| Chromium select   | 12.7          | 137.4         | 10.4         | 81.5         |
| WebKit typing     | 20            | 304           | 14           | 145          |
| WebKit find       | 23            | 292           | 15           | 151          |
| WebKit select     | 18            | 203           | 13           | 120          |

The note with the same headings and no folds types in 4.3 and 16.2 ms in Chromium. The fold plugin used to read the document once for each folded section on every transaction, including every selection change, and rebuilt every decoration after every edit. It now finds all section ends in one pass, maps folded sections by position when an edit stays inside one block, and rebuilds only when blocks, headings or folds change.

What remained was ProseMirror's own cost. `DecorationSet.forChild` scanned every top-level decoration for each top-level block on each view update, although it only uses the inline ones, so with every block hidden the cost grew with the square of the note. A profile of 30 typed characters in Chromium put 22 ms per character there, and 11 ms in `DecorationSet.map`.

### Folded sections after the scan fix, 3 December 2026

The `prosemirror-view` patch in `patches/` now has `forChild` read only the inline decorations, which it filters once for each set. Node decorations never matched there, so nothing else changes. Folding is still one class on each hidden block, so the document, the guards and the `inkkit-folded-content` rule are as before.

Measured with `scripts/measure-browser/folded-typing.spec.ts` on an Apple M4 Pro, macOS 27.0, Playwright 1.64.0, development fixture, a heading every five blocks, every section folded but the one edited, five fresh pages per cell, medians in milliseconds. `insertText` is the facade call; `key` is a trusted `x` through the next frame. The machine was shared (load average 8 to 14), so treat differences under about 20% as noise. "Open" is the same note with no section folded.

```sh
INKKIT_MEASURE=_local/measure/run INKKIT_MEASURE_RUNS=5 node scripts/test-browser.mjs \
  --project=chromium --project=webkit --config playwright.measure.config.ts \
  scripts/measure-browser/folded-typing.spec.ts
```

| Engine, blocks, action | Folded before | Folded after | Open before | Open after |
| ---------------------- | ------------: | -----------: | ----------: | ---------: |
| Chromium 1,000 insert  |           6.8 |          5.4 |         4.9 |        4.4 |
| Chromium 4,000 insert  |          49.8 |         27.3 |        16.9 |       12.2 |
| Chromium 4,000 key     |          48.2 |         26.5 |        19.3 |       14.5 |
| WebKit 1,000 insert    |            14 |           13 |          12 |         12 |
| WebKit 4,000 insert    |           136 |          110 |          97 |         94 |
| WebKit 4,000 key       |            61 |           39 |          29 |         24 |

Four times the blocks now costs about 5 times as much in Chromium (6.8 to 49.8 before, 5.4 to 27.3 after), and the folded note is within about 15 ms of the open one at 4,000 blocks in Chromium. What is left is linear: mapping and comparing the 3,196 hidden-block decorations on each edit. Hiding blocks from a generated style rule would remove it, but a rule by position cannot follow the widgets that sit between top-level blocks, and the fold tests read the class. The scaling test's all-folded run fails when `forChild` reads every decoration again (see [checks and limits](#checks-and-limits)).

## List and source input, 29 October 2026

Compared released 0.3.5 (`b4f5822`) with the 0.3.6 runtime candidate (`8ddeb8c`) on Apple M4 (10 cores, 16 GB), macOS 27.0, Node.js 26.11.0, pnpm 11.0.9, Playwright 1.64.0, Chromium 156.0.8078.4 and WebKit 27.2. System WKWebView uses the same machine and its 60 Hz display. The candidate includes the independently merged format-list option and inline marks in #429 and #431. These are interaction measurements, separate from package or test-suite elapsed times.

Five paired browser rounds used baseline/candidate order, then candidate/baseline, alternating the order each round. Each action has five fresh-page samples per engine and condition. Two paired native rounds reversed their order, with five trusted AppKit keys per phase, giving ten samples per phase and condition. Every phase uses a fresh document. A process monitor recorded **178 samples with no competing test or build job**. Background services remained active and an existing development server stayed idle. All measured correctness checks passed.

Use the same harness from the candidate in both checkouts, with each checkout's own frozen dependencies. Set `INKKIT_MEASURE_RUNS=1` for each browser round and a separate output directory for every run. The browser fixture builds before timing; setup, document load, selection and saving are outside the measured keydown-to-next-frame interval.

```sh
INKKIT_BROWSER_FIXTURE=built INKKIT_PLAYGROUND_PORT=4193 \
  INKKIT_MEASURE=_local/performance/round INKKIT_MEASURE_RUNS=1 \
  node scripts/test-browser.mjs --project=chromium --project=webkit \
  --config playwright.measure.config.ts scripts/measure-browser/editing-input.spec.ts
INKKIT_MEASURE_RUNS=5 node scripts/interop/verify-long-source.mjs \
  ARCHIVE BUNDLE OUTPUT HOST
```

The browser probe mounts the public core facade in the shared fixture, without playground observation or control refresh in the timed path. Native consumers use each condition's actual package archive. All timings include the complete input work through the next frame and timer. No reset or deferred work is excluded from an input measurement.

### Long task list

The fixture has 5,000 single-line `+ [ ]` items, Unicode and CRLF endings. At item 2,500, a trusted Enter splits the list item, the next trusted key types `x`, and a trusted Backspace at the new item's start joins the items while retaining two paragraphs. A matched 5,000-paragraph document supplies the control. All before/after saved-output hashes agree in both engines; unchanged neighbours and exact save/reopen bytes are asserted.

Values are **median (minimum–maximum), in milliseconds**.

| Action    |   Chromium baseline | Chromium candidate | WebKit baseline | WebKit candidate |
| --------- | ------------------: | -----------------: | --------------: | ---------------: |
| enter     |   758.1 (756–759.9) |   45.9 (45.2–46.4) |   911 (805–929) |       68 (65–70) |
| typing    | 715.3 (713.1–721.1) |   19.9 (19.8–20.5) |   942 (788–952) |       37 (36–39) |
| backspace |   730 (718.2–743.7) |   18.5 (18.1–29.8) |   908 (767–927) |       51 (49–52) |

Candidate paragraph-control medians were **14.2 / 12.1 / 9.5 ms** in Chromium and **21 / 16 / 14 ms** in WebKit, for Enter / typing / Backspace. List actions still cost more than paragraph controls, but now complete in tens of milliseconds rather than approximately 0.7–0.9 seconds on this fixture. These five-sample results do not establish tail latency or equal rendering cost.

The correction has three parts: validate affected item runs with their neighbours instead of reparsing the whole list; refresh task-checkbox labels only where items changed; and use binary search over ProseMirror's sorted decoration-child offsets. A read-only transition still updates all task controls. Deterministic facade regressions fail on the baseline: a structural edit reads/writes over a million preservation characters instead of fewer than 10,000; one edit rewrites 500 checkbox labels instead of fewer than ten; a decoration lookup reads 1,026 offsets instead of fewer than 32. Each regression also checks exact saving, history and reopening. Four hundred independent list seeds compare accepted edits with the complete preservation path.

Ordered-list renumbering, carried moves, repeated item openings with ambiguous authored spelling, unsafe HTML/comment contexts and empty introductions to multi-block items retain complete validation. Simple, uniquely named items with canonical gaps can delimit independent distant runs; more complex lists use one checked span or the whole document. These fallbacks retain existing saved bytes and can retain the older cost.

### Source typing and the remaining limit

The source fixture has 10,000 Unicode paragraphs, 478,888 UTF-8 bytes and CRLF endings. Keys are inserted at offset 20 after entering source mode, undo, redo or a 500-paragraph plain paste. The textarea, focus, selection and exact saved/reopened bytes pass. Source input runtime code is unchanged by this patch.

| Phase | Chromium baseline | Chromium candidate | WebKit baseline | WebKit candidate | WKWebView baseline | WKWebView candidate |
| ----- | ----------------: | -----------------: | --------------: | ---------------: | -----------------: | ------------------: |
| entry |  14.8 (14.3–17.1) |     16.8 (14.5–17) |      44 (41–45) |       42 (41–43) |         65 (41–68) |          64 (43–67) |
| undo  |  10.9 (10.5–24.6) |   10.8 (10.3–10.9) |      37 (37–39) |       38 (38–39) |         60 (35–62) |          59 (36–64) |
| redo  |  11.5 (11.1–24.5) |     11.2 (11–24.2) |      38 (37–41) |       38 (37–40) |       60.5 (38–62) |        60.5 (37–63) |
| paste |  12.4 (12.1–26.4) |   12.5 (12.3–12.6) |      38 (38–40) |       41 (37–42) |         63 (40–64) |        62.5 (38–64) |

**The under-35 ms criterion in [#206](https://github.com/withmarfa/inkkit/issues/206) remains unmet in WebKit and native WKWebView on this fixture.** Native ranges overlap, and this work demonstrates no source-typing improvement. Correctness passes do not satisfy the latency criterion.

A separate listener-free textarea diagnostic reproduced the native delay. Intercepting insertion with `setRangeText()`, disabling wrapping, layout containment and disabling spelling/correction did not meet the target. Resetting the textarea during input was slower when its full cost was included. A five-second `sample PID 5 1 -file OUTPUT` capture during repeated trusted input placed most sampled insertion work in WebCore's insertion/layout stack. These diagnostics support further engine-level investigation; none is shipped as a workaround.

## Browser fixture comparison, 28 October 2026

The opt-in built fixture reduced the wall time of a fixed browser-test workload on candidate `91802f4`. The source, lockfile, tests and browser versions were identical between modes. These are browser-test timings; package consumers and WKWebView have separate checks.

The workload contains 88 cases in nine files. Each engine ran three observations per mode, ordered development/built, built/development, development/built. Every observation started a fresh supervised server and used the ordinary Playwright context lifecycle. Elapsed time includes the fixture build, server startup, all cases and process shutdown; listing and evidence collection are outside that interval. Existing dependency and operating-system caches were not cleared. The fixture rebuilds its output on every built-mode invocation.

```sh
INKKIT_BROWSER_FIXTURE=dev node scripts/test-browser.mjs --project=chromium \
  test/browser/mode-selection.spec.ts test/browser/open-link-keyboard.spec.ts \
  test/browser/preservation-long.spec.ts test/browser/source-typing.spec.ts \
  test/browser/paste-html.spec.ts test/browser/linked-files.spec.ts \
  test/browser/selection-presentation.spec.ts test/browser/consolidation.spec.ts \
  test/browser/playground-tools.spec.ts
```

Repeat with `INKKIT_BROWSER_FIXTURE=built` and `--project=webkit` in the stated order. The development mode in this comparison uses the dedicated fixture configuration; commands without the variable still use the ordinary development playground.

| Engine   | Development median (range) |     Built median (range) | Median reduction |
| -------- | -------------------------: | -----------------------: | ---------------: |
| Chromium |   52.094 s (52.075–52.236) | 30.935 s (30.774–31.391) |            40.6% |
| WebKit   |   54.031 s (53.838–54.729) | 42.496 s (42.316–42.502) |            21.3% |

Measured on Apple M4 (10 cores, 16 GB), macOS 27.0, Node.js 26.11.0, pnpm 11.0.9, Vite 8.3.3 and Playwright 1.64.0. No competing test or build job was observed in 39 process samples across the two series. Background services remained active; an existing development server stayed idle. The measurements are from one machine and one candidate.

The listings were identical between modes. Every measured run passed all 88 cases without skips, failures or retries. Built-output hashes were identical across repetitions. Before measuring, both modes in both engines passed five fresh-context module-identity probes and the 17 preservation, mode-selection and keyboard-link cases. The probes also patched the imported editor prototype and verified that playground observation invoked it. The existing preservation-refusal test injected a failure through the imported preservation prototype and checked visible DOM, saved bytes and usable history. An initial redirect-based alias failed class identity; module re-exports fixed it before the measured candidate was frozen.

A separate five-context loading probe per mode and engine recorded 202 navigation/resource entries in development mode and nine in built mode. Median navigation-to-observable-document time was 133.0/76.7 ms in Chromium and 176.4/96.7 ms in WebKit (development/built). This probe ran separately from suite timing, and measured before its additional identity imports. It is supplementary loading evidence, not an editor interaction measurement.

The separate long-note scaling case passed in both modes and both engines. Built mode also passed the nine changed accessibility/style cases in each engine. The intentional-failure configuration exited non-zero in both engines with the expected assertion, fixture observations, screenshot and trace. These expected failures are kept separate from passing evidence.

The ranges do not overlap within either engine, supporting the built fixture for this workload. Three observations per mode do not establish tail latency or complete-suite savings. CI adopts the built fixture while keeping check names, sharding, engine rules and retries unchanged. [The audit pull request](https://github.com/withmarfa/inkkit/pull/423) records a separate same-workload hosted comparison; these local results do not establish a hosted improvement. The final complete browser suites and native checks remain release-candidate gates.

## Long-note work, 27 October 2026

These measurements compare `main` at `2837dbf` with the implementation in `ad43fd0`. They ran on an Apple M4 Pro MacBook Pro, Darwin 27.0.0, Node.js 26.12.1 and Playwright 1.64.0, with headless Chromium 156.0.8078.4 and WebKit 27.2. Other work shared the machine. Values are medians, not latency guarantees or evidence about WKWebView.

Run the same harness in each checkout, installing its own frozen dependencies. When measuring an older checkout, copy the named specs, `playwright.measure.config.ts` and `test/browser/key-timing.ts` from the candidate first. Each command records its samples in the named folder; the long-note report also records the machine, browser and checkout commit.

```sh
INKKIT_PLAYGROUND_PORT=4191 INKKIT_MEASURE=_local/performance INKKIT_MEASURE_RUNS=3 INKKIT_MEASURE_SIZE=5000 pnpm measure:browser --project=chromium --project=webkit scripts/measure-browser/long-note.spec.ts
INKKIT_PLAYGROUND_PORT=4191 INKKIT_MEASURE=_local/performance INKKIT_MEASURE_RUNS=5 pnpm measure:browser --project=chromium --project=webkit scripts/measure-browser/footnote.spec.ts
INKKIT_PLAYGROUND_PORT=4191 INKKIT_MEASURE=_local/performance INKKIT_MEASURE_RUNS=3 pnpm measure:browser --project=chromium --project=webkit scripts/measure-browser/source-latency.spec.ts
```

The long-note fixture contains 5,000 blocks: a heading every 100 blocks and ordinary paragraphs elsewhere, with `alpha` in every paragraph. It uses the development playground's minimal configuration with observation disabled. Facade timings include the playground's control refresh; its outline refresh is cached after the change. Source setup dispatches textarea input before measuring the first outline read, then another edit before leaving source mode, so those measurements include reading the changed text. Enter uses a trusted browser key and runs through the following frame. Paste inserts 500 Markdown paragraphs. Other timings cover the synchronous facade operation and its control refresh.

| Action at 5,000 blocks                             | Chromium before / after (ms) | WebKit before / after (ms) |
| -------------------------------------------------- | ---------------------------: | -------------------------: |
| Ordinary typing                                    |                    9.1 / 9.1 |                    16 / 20 |
| Enter, through next frame                          |                  13.4 / 14.3 |                    21 / 21 |
| Paste 500 paragraphs                               |                  81.5 / 81.5 |                    94 / 92 |
| Type with active search                            |                 137.2 / 11.2 |                   227 / 22 |
| Repeat unchanged source outline                    |                   717.7 / <1 |                 1,075 / <1 |
| First outline read after a source edit             |                 731.5 / 21.2 |                 1,032 / 19 |
| Return to formatted mode after another source edit |                  758 / 116.3 |                 4,658 / 95 |

Ordinary typing, Enter and paste did not materially improve; their existing bounded paths remain. The source-mode improvement includes avoiding a full DOM rebuild when source-history metadata changes. It is not simply a reduction in parser calls.

Footnote typing was already below the issue's 30 ms target at the current baseline. A separate fixture with 4,500 paragraphs and 500 footnote definitions measured **11 / 19 ms** in Chromium / WebKit before, and **12.5 / 30 ms** with the candidate plus selection commit `65da320`. These are five-sample medians; an earlier three-sample candidate run measured 10 / 18 ms, so the wall-clock threshold is sensitive to shared machine load. The later region-preservation path had already addressed the original report. This delivery adds a bounded work regression without expanding which inline atoms use local validation.

### Source textarea input

The source fixture has 10,000 Unicode paragraphs. Three fresh-page runs measure a real keydown through the following frame after entering source mode, undoing, redoing and pasting. These are browser keyboard timings; the native runner must establish WKWebView behaviour separately.

| Source input at 10,000 paragraphs | Chromium before / after (ms) | WebKit before / after (ms) |
| --------------------------------- | ---------------------------: | -------------------------: |
| After entering source mode        |                  17.5 / 19.7 |                   113 / 31 |
| After undo                        |                  16.4 / 14.7 |                   110 / 28 |
| After redo                        |                  18.2 / 20.6 |                   109 / 27 |
| After paste                       |                  15.3 / 16.3 |                   115 / 27 |

Assigning a large value while the textarea is detached avoids WebKit's slower subsequent input path. The same replacement helper is used after undo, redo, paste and loads, and retains the element, focus, selection and scroll. Composition keeps its existing guards. The former claim that WebKit's source latency was an unavoidable browser cost was incorrect: setup of the same textarea changes that cost.

### Native source input

On 27 October 2026, the native probe compared the published 0.3.1 archive with candidate commit `3d1ec35` on an Apple M4 running macOS 27.0, using its 60 Hz display and system WKWebView. The command was `node scripts/interop/verify-long-source.mjs ARCHIVE BUNDLE OUTPUT HOST`, with both consumers built from the same fixture. The document has 10,000 Unicode paragraphs, 478,888 UTF-8 bytes and CRLF endings. Each phase uses a fresh document and three trusted AppKit keystrokes at offset 20; the reported figures are medians from keydown through the following frame and timer.

| Native source input | 0.3.1 / candidate (ms) |
| ------------------- | ---------------------: |
| Enter source mode   |                48 / 47 |
| After undo          |                67 / 55 |
| After redo          |                68 / 57 |
| After paste         |                68 / 55 |

Trusted input, focus, exact changed bytes and save/reopen all passed. **The native 35 ms target in #206 remains unmet.** These timings are not the browser results above and do not close that criterion.

A bounded diagnostic comparison found most native cost between `beforeinput` and the capture-phase `input` event, before InkKit's input handler; that handler added about 1–5 ms. A listener-free textarea with the same value and styling still had a 52 ms median. Disabling spelling and correction did not remove the cost, and LF and CRLF behaved similarly. Resetting the same textarea value off-tree between keystrokes produced subsequent samples of 32–33 ms, but those samples exclude the reset's own cost. Including that reset inside input raised the median to 90 ms, so it is not a viable production fix. Any further improvement must include its complete input cost and retain focus, selection, history and composition.

### Whole-text selection

The selection implementation in `65da320` was measured separately with `node scripts/measure-selection.mjs CHECKOUT`, on the same machine and browser versions. It uses `selectTextRange` over the complete text with `focus: false`, a cached text snapshot, one warm-up and five samples through the next animation frame. It includes no parsing or source-mode transition.

| Paragraphs | Chromium before / after (ms) | WebKit before / after (ms) |
| ---------- | ---------------------------: | -------------------------: |
| 5,000      |                  54.2 / 17.2 |                   215 / 81 |
| 10,000     |                   226 / 21.3 |                  715 / 181 |

The first linear implementation still missed the 100 ms WebKit target at 10,000 paragraphs. A follow-up coalesces adjacent plain paragraph and heading text into one highlight range. Decorated blocks, controls, code and list boundaries keep separate ranges. Pixel checks in both engines confirm that the selection still excludes margins and gaps between blocks.

The same command and fixture on an Apple M4 running macOS 27, Node.js 26.11.0, Chromium 156.0.8078.4 and WebKit 27.2 measured the first linear implementation at `a4bedf7` against the coalesced ranges. Each median uses five samples after one warm-up:

| Paragraphs | Chromium before / after (ms) | WebKit before / after (ms) |
| ---------- | ---------------------------: | -------------------------: |
| 5,000      |                  12.3 / 16.6 |                    69 / 16 |
| 10,000     |                  18.9 / 17.3 |                   150 / 21 |

Both engines now meet the 100 ms target on this fixture, and doubling the document does not double the median. These timings measure text selection through the next frame, not document loading or native host activation.

## Checks and limits

Both timing specs compare two sizes of document in the same run, so a slow runner slows both sides. Each measured action runs four times on the small document for each time on one four times as large. Linear work then takes both equally long, a growth of 1, and quadratic work takes the large one four times as long, a growth of 4. The two sizes take turns, and the lowest round of each counts, because a pause on the runner only ever lengthens a round. No limit is in milliseconds.

`test/browser/long-note-scaling.spec.ts` runs three times, at 1,000 and 4,000 blocks: once as described here; once with `display.foldHeadings` and `display.codeLineNumbers` on and a code block every 500 paragraphs; and once with a heading every ten blocks and every section folded but the few the run edits (see [many folded sections](#many-folded-sections-20-november-2026)). It measures typing and its undo, the same with an active query, whole-text selection, a trusted Enter, outline reads in source mode and leaving source mode after an edit. The limit on growth is 1.25 for an edit, and 2 for an outline read and for leaving source mode, because parsing the whole note grows by about 1.3 with nothing wrong. It runs with the existing browser checks; there is no extra CI job. Focused command:

```sh
pnpm exec playwright test --project=chromium test/browser/long-note-scaling.spec.ts
```

The folded run leaves out three of the actions. Entering source mode opens every fold, so the outline and the return from source mode would measure an unfolded note. Enter in a folded note is quadratic: a new block rebuilds the fold decorations, and `DecorationSet.create` in `prosemirror-view` reads all of them for each block. In a Chromium profile on the Mac described below, `takeSpansForNode` took 1.2 ms of each Enter at 1,000 blocks and 18 ms at 4,000, with a heading every ten blocks. Folding a section rebuilds them too.

`test/browser/visible-ranges.spec.ts` counts the `getClientRects` calls that one `visibleTextRanges` call makes, and stops at 3,000. The viewport decides that number: 180 to 1,500 in the four layouts, whatever the document's length. A test of every code point makes 9,000 in the small document, of 125 lines, and 37,000 in the large one, of 500 lines. The spec also limits the growth of the time to 2, for a slowdown outside those calls.

Deterministic regressions also bound parser work and search calls, verify unchanged DOM survives source-history changes, and compare incremental parsing against a full structural parse. Byte-preserving save, undo and reopen checks include CRLF, lone CR, Unicode, syntax-boundary changes and parser-failure fallback. The full preservation comparison remains the correctness check for formatted edits. Search selection changes update only active match decoration; changed text is searched again within the affected top-level blocks.

The source parser reuses a checked syntax tree and unchanged blocks only for safe paragraph/heading documents. References, HTML, comments and other block structures retain the complete parse path. Root document metadata no longer forces ProseMirror to destroy unchanged child views: the root keeps the host DOM, updates outer decorations and still rebuilds for a different node type. The patch is covered by explicit attribute and node-type tests. See [Markdown support](../../site/content/docs/reference/markdown.mdx#what-saving-keeps) for the preservation contract.

Long single lists and diagram-heavy documents have separate costs and are outside this optimisation. These development-page results do not replace packed-package checks, native input evidence or host-app verification. Historical measurements, including earlier structural-edit and package-size evidence, remain in [the dated archive](performance-history.md); they describe the versions measured there.

### Growth on 1 January 2027

Mac mini with an Apple M5 Pro, macOS 27.3, Playwright 1.66.0, built fixture. Medians of three runs, each the lowest round, in milliseconds. "Small" is four times on the small document and "large" is once on the large one.

```sh
INKKIT_BROWSER_FIXTURE=built INKKIT_SCALING_REPORT=1 node scripts/test-browser.mjs \
  --project=chromium --project=webkit --repeat-each=3 \
  test/browser/long-note-scaling.spec.ts test/browser/visible-ranges.spec.ts
```

| Run and action               | Chromium small | Chromium large | Growth | WebKit small | WebKit large | Growth |
| ---------------------------- | -------------: | -------------: | -----: | -----------: | -----------: | -----: |
| Plain, typing and undo       |            8.1 |            6.0 |   0.72 |           16 |           11 |   0.73 |
| Plain, typing with a query   |           31.9 |           29.7 |   0.93 |           39 |           34 |   0.89 |
| Plain, select all            |           14.9 |           13.1 |   0.88 |           18 |           15 |   0.83 |
| Plain, Enter                 |            8.6 |            4.9 |   0.56 |           15 |            9 |   0.60 |
| Plain, outline               |            8.4 |           11.1 |   1.29 |            7 |           10 |   1.43 |
| Plain, leave source mode     |           54.8 |           54.2 |   0.99 |           45 |           43 |   0.96 |
| Display, typing and undo     |            8.9 |            6.7 |   0.75 |           17 |           13 |   0.76 |
| Display, typing with a query |           33.8 |           31.9 |   0.93 |           42 |           38 |   0.90 |
| Display, select all          |           16.2 |           14.5 |   0.91 |           20 |           16 |   0.80 |
| Display, Enter               |            9.1 |            5.3 |   0.59 |           15 |           10 |   0.67 |
| Display, outline             |            138 |            170 |   1.23 |          118 |          155 |   1.31 |
| Display, leave source mode   |            190 |            229 |   1.21 |          168 |          205 |   1.21 |
| Folded, typing and undo      |           11.4 |            8.1 |   0.71 |           16 |           13 |   0.81 |
| Folded, typing with a query  |           21.8 |           17.9 |   0.81 |           31 |           27 |   0.87 |
| Folded, select all           |           17.8 |           13.3 |   0.75 |           22 |           16 |   0.73 |
| Ranges, wrapped code block   |           13.0 |            9.0 |   0.69 |           65 |           27 |   0.42 |
| Ranges, one long code line   |           55.6 |           54.2 |   0.99 |         1220 |         1248 |   1.02 |
| Ranges, wrapped code in TXT  |           12.7 |           10.3 |   0.79 |           80 |           37 |   0.46 |
| Ranges, paragraph in TXT     |           18.1 |           14.7 |   0.81 |          156 |           43 |   0.27 |

On GitHub-hosted runners on the same day, ten repeats of each test passed in WebKit on `macos-latest` and in Chromium on `ubuntu-latest`. In WebKit, whose runner changed speed by more than two times during one job, the growth stayed between 0.47 and 1.07 for the edits, 0.69 and 1.65 for the two parsing actions, and 0.24 and 1.16 for the ranges. The long code line took 2.6 to 4.7 s for each round and size there, against 1.2 s on the Mac mini.

The limits were checked by putting quadratic work back. With `forChild` reading every decoration again, folded typing grew by 1.90 to 2.21 in Chromium and 1.66 to 1.78 in WebKit. With the fold plugin reading the document once for each folded section, which adds only a few milliseconds here, it grew by 1.22 to 1.52, and nine runs of ten failed. With `visibleTextRanges` testing every code point, all four layouts stopped at 3,000 rects.

## Pele diagram rendering

On 28 October 2026, `scripts/measure-diagrams.mjs` compared released 0.3.4 (`ce0e648`) with the clean 0.3.5 candidate (`bfbbd01`) on an Apple M4 running macOS 27.0, Node.js 26.11.0, Chromium 156.0.8078.4 and WebKit 27.2. No other test or build job ran during measurement. Each result is the median of three fresh-page samples using the built offline playground and 100 distinct two-node flowcharts.

Build the playground in both checkouts, then run from the candidate:

```sh
MEASURE_BROWSER=chromium node scripts/measure-diagrams.mjs BASELINE_CHECKOUT OUTPUT_JSON
MEASURE_BROWSER=webkit node scripts/measure-diagrams.mjs BASELINE_CHECKOUT OUTPUT_JSON
```

| Measure                                      |              Mermaid / Pele |
| -------------------------------------------- | --------------------------: |
| Offline playground HTML                      | 6,231,536 / 1,834,713 bytes |
| Same page, gzip level 9                      |   1,757,231 / 605,214 bytes |
| Reveal and settle 100 previews, Chromium     |          1,001.7 / 854.1 ms |
| Reveal and settle 100 previews, WebKit       |              1,950 / 861 ms |
| Clipboard export of 100 diagrams, Chromium   |          1,316.9 / 170.4 ms |
| Clipboard export of 100 diagrams, WebKit     |              6,747 / 366 ms |
| Printable snapshot of 100 diagrams, Chromium |          1,350.9 / 177.9 ms |
| Printable snapshot of 100 diagrams, WebKit   |              6,747 / 296 ms |

The offline page is 70.6% smaller before compression and 65.6% smaller after compression. Preview timing includes document replacement and sequentially scrolling every card into view. It includes browser frames and scrolling, not just layout computation. Clipboard follows settled previews; print follows clipboard. All samples exported all 100 diagrams and preserved the exact source. Printable snapshot timing measures preparation of portable output, not a native print dialog or printer.

The candidate's separate trusted-keyboard samples reached the next frame in a median 8.2 ms in Chromium and 7 ms in WebKit, with 98 previews still pending. Mermaid had finished its previews before those keystrokes were delivered, so its keyboard samples do not establish responsiveness during rendering. The input clock begins at `beforeinput` and excludes delivery time before that event.

The browser regressions separately count layout calls when printing 100 settled previews, and exercise input after revealing a hidden editor and after scrolling to its middle. They require zero additional layout calls, every input sample below 100 ms, pending previews at each keystroke, exact saved bytes, and a WebKit printable snapshot below two seconds:

```sh
INKKIT_BROWSER_FIXTURE=built pnpm exec playwright test test/browser/diagrams.spec.ts --project=chromium --project=webkit --grep 'printing 100|keyboard input reaches'
```

The final six-case regression run passed: printing added zero layout calls in each engine and took 190.6 ms in Chromium and 358 ms in WebKit. All twelve trusted input samples passed, with a maximum of 9.5 ms in Chromium and 15 ms in WebKit while 97–99 previews remained pending.

These browser results do not establish native input latency or consumer-app adoption. Selected WKWebView core, diagram and print scenarios are verified separately against the actual package archive.

## Drawn selection after Select All, 3 December 2026

The drawn selection used to build one range per selected block and measure every one on each scroll frame and each selection change. It now builds one range from the selection start to its end and measures only the blocks within one screen height of the visible area, found by bisection over the top-level blocks. Text outside that margin is not drawn until a scroll brings it near.

The touch path, where the engine highlight is used instead of drawn bars, still builds one range per selected block, because WebKit needs that for its highlight. It is unchanged.

Reproduce with:

```sh
INKKIT_MEASURE=out.json INKKIT_MEASURE_RUNS=3 node scripts/test-browser.mjs --config=playwright.measure.config.ts --project=chromium --project=webkit scripts/measure-browser/drawn-selection.spec.ts
```

Machine: MacBook Pro (Apple M4 Pro) shared with other builds, load average 9 to 18 during both runs, Playwright Chromium and Playwright WebKit. Document: paragraphs of one short sentence, Select All, then 3 samples per figure, median in milliseconds. "Scroll callbacks" is the animation-frame callback time per scroll step, which is where the selection repaint runs. "One character" extends the selection by one character through the editor facade. Shift+Arrow is a trusted key to the next frame and is measured in Chromium only, because this WebKit build raises no selection change for key presses.

| Blocks | Engine   | Scroll frame, before / after | Scroll callbacks, before / after | One character, before / after | Shift+Arrow, before / after |
| -----: | -------- | ---------------------------: | -------------------------------: | ----------------------------: | --------------------------: |
|  1,000 | Chromium |                  16.7 / 16.6 |                        2.6 / 0.9 |                   26.7 / 19.5 |                 53.1 / 40.7 |
|  5,000 | Chromium |                  25.7 / 16.3 |                       11.9 / 1.0 |                     332 / 304 |                   533 / 483 |
| 20,000 | Chromium |                   108.5 / 58 |                       49.8 / 1.3 |                 5,235 / 5,268 |               1,983 / 1,888 |
|  1,000 | WebKit   |                      16 / 17 |                            4 / 1 |                       55 / 49 |                         n/a |
|  5,000 | WebKit   |                      55 / 38 |                           18 / 1 |                     693 / 648 |                         n/a |
| 20,000 | WebKit   |                    220 / 141 |                           79 / 2 |               10,891 / 10,255 |                         n/a |

**What this shows.** The work a scroll adds to the frame is now flat: the repaint callback stays near 1 to 2 ms from 1,000 to 20,000 blocks, where it grew with the document before. A browser regression selects all in a 3,000-paragraph note and counts layout measurements across a scroll; it must stay below a quarter of the block count.

**What it did not fix.** Extending a selection by one character after Select All stayed linear in that change. The next section covers it.

## Extending a selection after Select All, 4 December 2026

A CPU profile of Shift+Arrow at 20,000 blocks put 2.2 s of 3.8 s in the command-state refresh, which ran twice per key (once for the `commandStateChanged` event and once in the host's handler). All of it was the `code` entry: a non-empty selection asks the inline-code toggle whether it applies, and that command answers by rewriting every mark across the selection in a throwaway transaction, then always says yes. `code` is now `true` for a non-empty selection without running the command. The marks `caretState` reports for a selection now come from one walk that stops when every mark is found, instead of one walk per mark. A test compares `commandState` with the toggle command and with `rangeHasMark` for empty, text, node and select-all selections.

Revealing the selection (`handleScrollToSelection`, and `revealTextRange`) measured the rectangles of every selected block even though a range taller than the viewport scrolls by its first rectangle alone. It now stops measuring once the rectangles span more than the viewport height. A range that fits is measured whole, as before. Only the horizontal fit of a range taller than the viewport reads the measured part rather than all of it. A browser regression reveals a 3,000-paragraph Select All and counts `Range.getClientRects` calls (3,000 before, under 750 required).

Reproduce with the command above, with `INKKIT_MEASURE_RUNS=3`. Machine: MacBook Pro (Apple M4 Pro), macOS 27.0, Playwright Chromium and WebKit, load average 6 to 9 from other sessions. The figures are medians in milliseconds, with the range of all samples. One character: 18 samples per cell (3 fresh pages, 6 extensions each). Shift+Arrow: 9 samples, Chromium only.

| Blocks | Engine   |    One character, before | One character, after |    Shift+Arrow, before | Shift+Arrow, after |
| -----: | -------- | -----------------------: | -------------------: | ---------------------: | -----------------: |
|  1,000 | Chromium |            19 (17 to 23) |         16 (6 to 19) |          39 (35 to 44) |      25 (23 to 42) |
|  5,000 | Chromium |         314 (290 to 341) |        18 (17 to 25) |       491 (469 to 515) |      66 (62 to 77) |
| 20,000 | Chromium |   5,140 (5,029 to 5,316) |        88 (69 to 92) | 1,975 (1,737 to 1,993) |   234 (208 to 316) |
|  1,000 | WebKit   |            51 (47 to 57) |        23 (21 to 48) |                    n/a |                n/a |
|  5,000 | WebKit   |         730 (673 to 808) |       93 (88 to 100) |                    n/a |                n/a |
| 20,000 | WebKit   | 10,041 (9,438 to 11,147) |     458 (385 to 482) |                    n/a |                n/a |

**What this shows.** One-character extension at 20,000 blocks fell from 5.1 s to 88 ms in Chromium and from 10.0 s to 458 ms in WebKit, and Shift+Arrow in Chromium from 2.0 s to 234 ms.

**What is still linear.** The cost is not flat: it still grows by about 5 ms per 1,000 blocks in Chromium and 24 ms in WebKit. A profile of the remaining 88 ms puts the larger share in the browser's own selection update and in the drawn selection's text-piece walk (`textPieces` in `src/drawn-selection.ts`, about 27 ms), with the mark scan in `caretState` behind them. Making those independent of the selection size needs the painter to track only the changed end, which is a larger change, so #542 stays open for it.

## One-character selection, measured again, 7 December 2026

The same harness as the section above, with `INKKIT_MEASURE_RUNS=2` and `INKKIT_MEASURE_SIZES=1000,5000,20000`. MacBook Pro (Apple M4 Pro), macOS 27.0, Playwright Chromium and WebKit, while other work shared the machine. "Before" is `main` at `2cb3911`. "After" reuses mark counts and block-type availability across selection changes, caches code controls and reference definitions, and reuses drawn bars when the visible blocks stay covered. The table gives medians in milliseconds.

| Blocks | Engine   | One character, before / after | Shift+Arrow, before / after |
| -----: | -------- | ----------------------------: | --------------------------: |
|  1,000 | Chromium |                       17 / 16 |                     41 / 38 |
|  5,000 | Chromium |                       20 / 17 |                     70 / 68 |
| 20,000 | Chromium |                       85 / 79 |                   227 / 244 |
|  1,000 | WebKit   |                       25 / 23 |                         n/a |
|  5,000 | WebKit   |                      104 / 99 |                         n/a |
| 20,000 | WebKit   |                     473 / 411 |                         n/a |

Scroll callbacks stayed at 1 to 2 ms in both engines, at every size, before and after.

At 20,000 blocks, the one-character operation took 79 ms in Chromium and 411 ms in WebKit. Chromium's Shift+Arrow median rose from 227 to 244 ms. In a separate measurement on a plain contenteditable with the same paragraphs, collapsing and extending the DOM selection through the next frame took about 16 ms in Chromium at every size and 16, 37 and 157 ms in WebKit at 1,000, 5,000 and 20,000 blocks. These measurements do not isolate the cost of the DOM selection update inside InkKit. `Selection.modify` moved the end by one character in Chromium and left it in place in this WebKit. #542 stays open because selection latency still grows with document size.

## Extending a selection, split between InkKit and the browser, 14 December 2026

A CPU profile of Shift+Arrow after Select All at 20,000 blocks in Chromium put 21 of 28 ms per key in the drawn selection's text-piece walk. `textPieces` asked `Range.intersectsNode` about every text node it passed, and Chromium finds a child's index among its siblings for each range comparison, so each call cost as many steps as the root has blocks, even though only the blocks near the screen are walked. The walk now compares nodes by identity, finds the last text node once, and compares positions once. Per key, the painter's work fell from 21 to 2.5 ms and the whole dispatch from 28 to 6 ms. The reuse of an earlier paint (`reuse`, `hold` and the coverage record in `SelectionLayer`) is removed: it did not apply when the screen showed the end that moved or the selection began inside the first block, and drawing the blocks near the screen now costs about 2 ms, so it saved nothing measurable.

Commands, from the repository root, with `INKKIT_MEASURE_RUNS=3` and `INKKIT_MEASURE_SIZES=1000,5000,20000`:

```sh
INKKIT_MEASURE=out node scripts/test-browser.mjs --config=playwright.measure.config.ts --project=chromium --project=webkit scripts/measure-browser/drawn-selection.spec.ts scripts/measure-browser/selection-baseline.spec.ts
```

Machine: Apple M4 Mac mini, macOS 27.0, Playwright Chromium and WebKit, load average about 3. Document: paragraphs of one short sentence with a heading every 50 blocks, Select All. "Before" is `main` at `91df314`. Medians in milliseconds: one character is 18 samples per cell, Shift+Arrow 9 samples (Chromium only). "InkKit call" is the time for `selectTextRange` to return, before the next frame. "Bare" is a contenteditable with the same paragraphs and none of InkKit (`selection-baseline.spec.ts`), moved with `setBaseAndExtent` or a trusted Shift+Arrow.

| Blocks | Engine   | One character, before / after | InkKit call, before / after | Bare one character | Shift+Arrow, before / after | Bare Shift+Arrow |
| -----: | -------- | ----------------------------: | --------------------------: | -----------------: | --------------------------: | ---------------: |
|  1,000 | Chromium |                   16.5 / 16.5 |                   1.2 / 1.9 |               16.6 |                 26.3 / 25.4 |             26.1 |
|  5,000 | Chromium |                   16.5 / 16.5 |                   4.2 / 4.7 |               15.8 |                 60.1 / 48.1 |             30.4 |
| 20,000 | Chromium |                   56.6 / 56.7 |                 16.1 / 16.7 |               28.6 |               197.3 / 171.9 |            127.1 |
|  1,000 | WebKit   |                       19 / 20 |                       2 / 2 |                 17 |                         n/a |              n/a |
|  5,000 | WebKit   |                       82 / 83 |                       4 / 5 |                 63 |                         n/a |              n/a |
| 20,000 | WebKit   |                     338 / 344 |                     16 / 16 |                319 |                         n/a |              n/a |

**What this shows.** The browser's own selection update dominates. In WebKit, a bare contenteditable takes 319 of the 344 ms at 20,000 blocks, so InkKit adds about 25 ms, of which the call to `selectTextRange` is 16 ms and most of that is the browser setting its selection (`Selection.extend`, 12 of 22 ms in a Chromium profile). The one-character figures did not move, because that path already reached the painter with the screen inside the selection. Shift+Arrow in Chromium at 20,000 blocks fell by 25 ms (197 to 172), against 127 ms for the bare browser.

**What is still linear in InkKit.** About 1 ms each at 20,000 blocks, in every transaction and not only a selection change: Milkdown's list order labels (`syncOrderLabel`) and the decoration pass (`src/decorations.ts`) each walk the document. They are independent of the selection and unchanged here, so #542 stays open for them; the selection-specific walk is gone.

## Transactions that do not change the document, 16 December 2026

Three walks over the whole document still ran when only the selection changed: Milkdown's list order labels (`syncOrderLabel`), the copy buttons on code blocks (`src/decorations.ts`) and the diagram previews (`src/mermaid.ts`), the last two from the `decorations` prop that ProseMirror calls on every view update. They are now gone from a selection change:

- `codeCopyPlugin` keeps its decoration set in plugin state and rebuilds it when a transaction changes the document, not on every view update. Rebuilding on any document change keeps the rule simple and costs about 1 ms at 20,000 blocks per edit.
- The diagram previews read the block list the plugin already tracks, which a document change reconciles, instead of searching the document.
- `listOrder` (`src/list-order.ts`) replaces the preset's `syncListOrderPlugin` and keeps its numbering and its bullet-to-ordered conversion. The preset skips a transaction that carries meta or has `addToHistory: false`, as an editing key's or an undo's does, and repairs the numbers at the next plain transaction. `listOrder` does the same, so the first plain transaction after such an edit still walks once and later ones do not. The conversion also had its inner positions relative to the list, so a bullet list converted to an ordered one with items to renumber threw; they are now document positions.

`test/transaction-walks.test.ts` counts the walks that start at the document and cover all of it, through a feature-rich note (front matter, callout, wiki link, file embed, footnote, comment, tables, code, diagram, ordered and bullet lists), and shows none for a run of selection, scroll and metadata-only transactions, with the counter rising on an edit.

Commands, from the repository root, with `INKKIT_MEASURE_RUNS=5` (drawn selection: 3) and `INKKIT_MEASURE_SIZES=1000,5000,20000`:

```sh
INKKIT_MEASURE=out node scripts/test-browser.mjs --config=playwright.measure.config.ts --project=chromium --project=webkit scripts/measure-browser/selection-transaction.spec.ts
INKKIT_MEASURE=out node scripts/test-browser.mjs --config=playwright.measure.config.ts --project=chromium --project=webkit scripts/measure-browser/drawn-selection.spec.ts
```

Machine: Apple M4 Mac mini, macOS 27.0, Playwright Chromium and WebKit, shared with other sessions: load average 6.6 to 9.0 over both runs. "Before" is `main` at `3579a67`. Document for the first table: paragraphs of one short sentence, a heading every 50 blocks, a code block every 25 and a three-item ordered list every 10. A caret is placed in another paragraph with the DOM selection, and the time is from the first `selectionchange` handler (window capture) to the last (document), which covers ProseMirror's dispatch, its plugins and the view update; 100 samples per cell, median in milliseconds. WebKit's timer resolves 1 ms.

| Blocks | Engine   | Selection change, before / after |
| -----: | -------- | -------------------------------: |
|  1,000 | Chromium |                        0.8 / 0.5 |
|  5,000 | Chromium |                        2.3 / 0.8 |
| 20,000 | Chromium |                       13.5 / 1.8 |
|  1,000 | WebKit   |                            1 / 1 |
|  5,000 | WebKit   |                            5 / 2 |
| 20,000 | WebKit   |                           33 / 4 |

Select All, then extending by one character, on the paragraph-and-heading document of the 14 December section (3 samples; Shift+Arrow in Chromium only):

| Blocks | Engine   | One character | InkKit call | Shift+Arrow | Scroll callbacks |
| -----: | -------- | ------------: | ----------: | ----------: | ---------------: |
| 20,000 | Chromium |     71 / 68.5 |   23.9 / 21 |   194 / 196 |        1.1 / 1.1 |
| 20,000 | WebKit   |     394 / 340 |     33 / 11 |         n/a |            1 / 1 |

**What this shows.** The per-transaction cost no longer grows with the document by 0.7 ms per 1,000 blocks in Chromium and 1.7 ms in WebKit; it grows by about 0.07 and 0.16 ms. At 20,000 blocks a selection change costs 1.8 ms in Chromium (13.5 before) and 4 ms in WebKit (33 before). The Select All figures are dominated by the browser's own selection update, as the 14 December section found, and moved within noise except the WebKit call into InkKit.

**What remains.** No InkKit or plugin code walks the whole document on a selection change: `test/transaction-walks.test.ts` counts calls to `descendants`, `nodesBetween` and `textBetween` that cover the whole document node, and sees none during selection transactions. It does not count `forEach`, which visits only the top-level blocks. The first plain transaction after any document change still walks once, to check list numbers, and later ones do not. The small growth left is ProseMirror's own view update and the browser's selection update, which this section does not separate.

## Source input re-measured, 4 December 2026

Command: `INKKIT_MEASURE=out INKKIT_MEASURE_RUNS=5 pnpm exec playwright test --config playwright.measure.config.ts scripts/measure-browser/source-latency.spec.ts`. Machine: MacBook Pro (Apple M4 Pro), macOS 27.0, Playwright Chromium 156 and WebKit 27.2, load average 6 to 11 from other sessions. Document: 10,000 Unicode paragraphs, a key pressed at offset 20 after each action. 5 fresh-page samples per cell; the table gives the median and the range, in milliseconds from keydown through the next frame and timer. Runtime code is unchanged.

| Action |            Chromium | Playwright WebKit | Recorded Playwright WebKit (0.3.6 candidate) | Recorded native WKWebView |
| ------ | ------------------: | ----------------: | -------------------------------------------: | ------------------------: |
| Entry  | 18.6 (17.9 to 20.5) |     33 (29 to 35) |                                           42 |                        64 |
| Undo   | 29.7 (13.5 to 30.4) |     29 (28 to 29) |                                           38 |                        59 |
| Redo   | 14.5 (14.1 to 30.1) |     29 (28 to 31) |                                           38 |                      60.5 |
| Paste  | 18.2 (14.9 to 32.6) |     29 (29 to 29) |                                           41 |                      62.5 |

**What this can and cannot show.** Playwright WebKit here is a WebKit build driven by Playwright on macOS; CI runs the Linux build. Neither is the system WKWebView that an app embeds, which has its own process model, display link and AppKit key delivery, and which measured about twice as slow on the same document in the recorded native runs. These figures show that the source textarea path has not regressed and that the browser-side cost of a keystroke is under 35 ms. They cannot show the native figure; [the native measurement below](#native-source-input-against-a-plain-textarea-14-december-2026) does.

The recorded and new Playwright WebKit figures differ by about 10 ms on different days and machine loads, so the gap is not a runtime change. No runtime change was made: the earlier experiments listed above are not repeated, and nothing measured here points to a cost left to remove in the textarea path.

## Native source input against a plain textarea, 14 December 2026

Command: `INKKIT_MEASURE_RUNS=5 INKKIT_MEASURE_ROUNDS=6 node scripts/interop/verify-long-source.mjs ARCHIVE BUNDLE OUTPUT HOST`, with the archive packed from `main` at `5ef45bf` (0.8.9) and a consumer and host built as in the [native runner guide](../../scripts/interop/README.md). Machine: Apple M4 Mac mini, macOS 27.0, system WKWebView, load average 3 to 5 from other sessions. Document: 10,000 Unicode paragraphs with CRLF endings, a trusted AppKit key at offset 20. Each round runs every phase for the editor and for a bare textarea control in the same host, and alternates which goes first. The control is a page with one textarea of the same value and box, and none of InkKit's code or listeners. For undo and redo it uses the browser's own undo, and for paste it inserts the same 500 paragraphs with `setRangeText()`. Six rounds of five keys give 30 samples per cell. The table gives medians and ranges in milliseconds from keydown through the next frame and timer.

| Phase |        InkKit | Plain textarea |
| ----- | ------------: | -------------: |
| Entry | 63 (42 to 71) |  56 (40 to 61) |
| Undo  | 57 (47 to 65) |  54 (37 to 60) |
| Redo  | 58 (40 to 64) |  53 (30 to 60) |
| Paste | 56 (34 to 67) |  61 (44 to 69) |

Exact typed bytes, trusted input and focus passed in every run. A bare textarea in the system WKWebView misses 35 ms by 20 ms or more on this document, and InkKit is within 0 to 7 ms of it, which is the 1 to 5 ms that its input handler costs plus run-to-run noise. The remaining cost is WebKit's own insertion and layout work for a large textarea, so no source mode built on a textarea can reach 35 ms in a native WKWebView. Playwright WebKit meets the target (see above), and the criterion in #206 is met there. Runtime code is unchanged.
