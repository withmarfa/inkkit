import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { resolve, join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { platform, release, arch, cpus } from 'node:os'

const [archiveArg, bundleArg, outputArg, hostArg] = process.argv.slice(2)
if (!archiveArg || !bundleArg || !outputArg || !hostArg)
  throw Error(
    'Usage: verify-long-source.mjs ARCHIVE BUNDLE OUTPUT HOST (INKKIT_MEASURE_RUNS keys per run, INKKIT_MEASURE_ROUNDS rounds)',
  )
const [archive, bundle, output, host] = [
  archiveArg,
  bundleArg,
  outputArg,
  hostArg,
].map((path) => resolve(path))
const hash = (path) =>
  createHash('sha256').update(readFileSync(path)).digest('hex')
const consumer = JSON.parse(
  readFileSync(join(dirname(bundle), 'consumer-evidence.json'), 'utf8'),
)
if (
  consumer.tarballSha256 !== hash(archive) ||
  consumer.bundleSha256 !== hash(bundle)
)
  throw Error('Consumer evidence does not identify this archive and bundle')
mkdirSync(output, { recursive: true })
const source =
  Array.from(
    { length: 10_000 },
    (_, index) => `Paragraph ${index} café 😀 has ordinary text.`,
  ).join('\r\n\r\n') + '\r\n'
const pasted = Array.from(
  { length: 500 },
  (_, index) => `Pasted ${index} 雪.`,
).join('\n\n')
// Keep the insertion before the first CRLF so textarea and source offsets agree.
const position = 20
const samplesPerPhase = Number(process.env.INKKIT_MEASURE_RUNS ?? 5)
if (!Number.isInteger(samplesPerPhase) || samplesPerPhase < 3)
  throw Error('INKKIT_MEASURE_RUNS must be an integer of at least 3')
const rounds = Number(process.env.INKKIT_MEASURE_ROUNDS ?? 1)
if (!Number.isInteger(rounds) || rounds < 1)
  throw Error('INKKIT_MEASURE_ROUNDS must be a positive integer')
// A bare textarea with the editor's value and box, no listeners of ours, in the same host.
const controlBundle = join(output, 'control.html')
writeFileSync(
  controlBundle,
  `<!doctype html><title>Plain textarea control</title>
<style>html,body{margin:0;height:100%}textarea{box-sizing:border-box;width:100%;height:100%;border:0;resize:none;outline:none;padding:10px 16px 48px;background:transparent;font:16px/1.5 ui-monospace,monospace}</style>
<script>
window.ready = true;
const settle = () => new Promise(resolve => setTimeout(resolve, 100));
window.interop = { run: async input => {
  const area = document.createElement('textarea');
  area.value = input.source;
  document.body.append(area);
  await settle();
  area.focus();
  const select = () => area.setSelectionRange(input.position, input.position);
  select();
  if (input.phase !== 'entry') {
    if (input.phase !== 'paste') {
      document.execCommand('insertText', false, 'prepared');
      document.execCommand('undo');
    }
    if (input.phase === 'redo') document.execCommand('redo');
    if (input.phase === 'paste') area.setRangeText(input.pasted, input.position, input.position, 'end');
    area.setSelectionRange(input.position, input.position);
  }
  await settle();
  const before = area.value;
  const events = [], keyToFrame = [];
  for (const type of ['keydown', 'input'])
    area.addEventListener(type, event => events.push({type, trusted: event.isTrusted}), true);
  area.addEventListener('keydown', () => {
    const start = performance.now();
    requestAnimationFrame(() => setTimeout(() => keyToFrame.push(performance.now() - start)));
  }, true);
  const bridge = window.webkit.messageHandlers.nativeInput;
  let native;
  for (let sample = 0; sample < input.samples; sample++) {
    native = await bridge.postMessage({keyCode: 7, characters: 'x', measure: true});
    await settle();
  }
  return {passed: true, before, typed: area.value, keyToFrame, events, keyWindow: native.keyWindow, active: document.activeElement === area};
} };
</script>`,
)
const assert = (path, equals, name) => ({
  op: 'assert',
  path,
  equals,
  ...(name ? { name } : {}),
})
const evidence = {
  ...consumer,
  archive,
  bundle,
  host,
  hostSha256: hash(host),
  machine: {
    platform: platform(),
    release: release(),
    arch: arch(),
    cpu: cpus()[0]?.model,
  },
  document: {
    paragraphs: 10_000,
    bytes: Buffer.byteLength(source),
    lineEndings: 'CRLF',
    samplesPerPhase,
  },
  method:
    'Trusted AppKit keydown to the next frame and timer in WKWebView; each phase uses a fresh document, and every round runs the InkKit editor and a bare textarea control in the same host, alternating which goes first. The control assigns the same value, uses the editor box and carries no InkKit code or listeners besides the measurement. Paste is a facade operation, followed by measured trusted typing.',
  gate: 'Trusted native input and exact saved/reopened bytes. Timing is reported separately; a correctness pass does not satisfy the performance target.',
  performanceTargetMs: 35,
  cases: [],
}
const phases = ['entry', 'undo', 'redo', 'paste']
const median = (values) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? null
const measureControl = (phase, round) => {
  const input = join(output, `control-${phase}-${round}.input.json`)
  const resultPath = join(output, `control-${phase}-${round}.result.json`)
  writeFileSync(
    input,
    JSON.stringify({
      source,
      phase,
      pasted,
      position,
      samples: samplesPerPhase,
    }),
  )
  const run = spawnSync(host, [controlBundle, 'scenario', input, resultPath], {
    encoding: 'utf8',
    timeout: 90_000,
  })
  let result
  try {
    result = JSON.parse(readFileSync(resultPath, 'utf8'))
  } catch {}
  const samples = result?.keyToFrame ?? []
  const exact =
    typeof result?.before === 'string' &&
    result.typed ===
      result.before.slice(0, position) +
        'x'.repeat(samplesPerPhase) +
        result.before.slice(position)
  return {
    condition: 'control',
    phase,
    round,
    passed:
      run.status === 0 &&
      result?.passed === true &&
      samples.length === samplesPerPhase &&
      samples.every(Number.isFinite) &&
      exact &&
      result.keyWindow &&
      result.active &&
      result.events.filter((event) => event.type === 'input' && event.trusted)
        .length === samplesPerPhase,
    status: run.status,
    samples,
    median: median(samples),
    exact,
    errors: run.stderr,
  }
}
const measureInkKit = (phase, round) => {
  const operations = [
    { op: 'editingMode', mode: 'source' },
    { op: 'selectSourceRange', from: position },
  ]
  if (phase === 'undo' || phase === 'redo') {
    operations.push({ op: 'insertText', text: 'prepared' }, { op: 'undo' })
    if (phase === 'redo') operations.push({ op: 'redo' })
  }
  if (phase === 'paste')
    operations.push({ op: 'pasteAsPlainText', text: pasted })
  operations.push(
    { op: 'selectSourceRange', from: position },
    { op: 'snapshot', name: 'before' },
  )
  for (let sample = 0; sample < samplesPerPhase; sample++)
    operations.push({
      op: 'nativeInput',
      keyCode: 7,
      characters: 'x',
      measure: true,
    })
  operations.push(
    { op: 'snapshot', name: 'typed' },
    { op: 'save' },
    { op: 'reopen' },
    {
      op: 'assert',
      path: 'snapshot.text',
      equalsFrom: { name: 'typed', path: 'text' },
    },
    assert('error', null),
  )
  const input = join(output, `${phase}-${round}.input.json`)
  const resultPath = join(output, `${phase}-${round}.result.json`)
  writeFileSync(input, JSON.stringify({ source, operations }))
  const run = spawnSync(host, [bundle, 'scenario', input, resultPath], {
    encoding: 'utf8',
    timeout: 90_000,
  })
  let result
  try {
    result = JSON.parse(readFileSync(resultPath, 'utf8'))
  } catch {}
  const steps =
    result?.steps?.filter((step) => step.operation === 'nativeInput') ?? []
  const samples = steps.flatMap((step) => step.result?.keyToFrame ?? [])
  const snapshots =
    result?.steps?.filter((step) => step.operation === 'snapshot') ?? []
  const before = snapshots[0]?.result?.text
  const typed = snapshots[1]?.result?.text
  const exact =
    typeof before === 'string' &&
    typed ===
      before.slice(0, position) +
        'x'.repeat(samplesPerPhase) +
        before.slice(position)
  const passed =
    run.status === 0 &&
    result?.passed === true &&
    !result?.pageErrors?.length &&
    !run.stderr.includes('WKWebView page error:') &&
    samples.length === samplesPerPhase &&
    samples.every(Number.isFinite) &&
    exact &&
    steps.every(
      (step) =>
        step.result?.keyWindow &&
        step.result?.active &&
        step.result.events.some(
          (event) => event.type === 'input' && event.trusted,
        ),
    )
  return {
    condition: 'inkkit',
    phase,
    round,
    passed,
    status: run.status,
    samples,
    median: median(samples),
    exact,
    errors: run.stderr,
    failures: result?.steps?.filter((step) => !step.passed),
  }
}
// Alternate which condition runs first in each round.
for (let round = 0; round < rounds; round++)
  for (const phase of phases)
    for (const measure of round % 2
      ? [measureControl, measureInkKit]
      : [measureInkKit, measureControl])
      evidence.cases.push(measure(phase, round))
evidence.summary = Object.fromEntries(
  ['inkkit', 'control'].map((condition) => [
    condition,
    Object.fromEntries(
      phases.map((phase) => {
        const samples = evidence.cases
          .filter(
            (entry) => entry.condition === condition && entry.phase === phase,
          )
          .flatMap((entry) => entry.samples)
        return [
          phase,
          {
            count: samples.length,
            median: median(samples),
            min: Math.min(...samples),
            max: Math.max(...samples),
          },
        ]
      }),
    ),
  ]),
)
evidence.passed = evidence.cases.every((entry) => entry.passed)
evidence.performanceTargetMet = phases.every(
  (phase) => evidence.summary.inkkit[phase].median < 35,
)
writeFileSync(
  join(output, 'evidence.json'),
  JSON.stringify(evidence, null, 2) + '\n',
)
console.log(JSON.stringify(evidence, null, 2))
process.exitCode = evidence.passed ? 0 : 1
