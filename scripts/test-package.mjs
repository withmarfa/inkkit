import {
  mkdtemp,
  readdir,
  readFile,
  writeFile,
  mkdir,
  copyFile,
  rm,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { pathToFileURL } from 'node:url'
import { chromium, webkit } from '@playwright/test'

const run = (command, args, cwd) =>
  execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
export const sha256 = (bytes) =>
  createHash('sha256').update(bytes).digest('hex')

// These runtime strings survive host minification. Neither belongs in core.
const diagramMarkers = ['pele-lifelines', 'SAFE_FOR_TEMPLATES']

// Every current host embeds WebKit; Chromium covers the web. Pull requests set INKKIT_PACKAGE_ENGINES=chromium because WebKit's apt packages stall.
const available = { chromium, webkit }
const requested = (process.env.INKKIT_PACKAGE_ENGINES ?? 'chromium,webkit')
  .split(',')
  .map((name) => name.trim())
  .filter(Boolean)
const engines = Object.fromEntries(
  Object.entries(available).filter(([name]) => requested.includes(name)),
)

const roundTripText =
  'Consumer\n===\n\n+ one\n+ two\n\n| a | b |\n|---|:-:|\n| 1 | 2 |\n\nCafé ☕ *emph* __strong__ end'

export const runtimeChecks = Object.keys(engines).map(
  (engine) => `both pages mount, style, round-trip and undo in ${engine}`,
)

export async function checkConsumer(packageSpec, version) {
  const main = await buildConsumer(packageSpec, version, '')
  const core = await buildConsumer(packageSpec, version, '/core')
  for (const marker of diagramMarkers) {
    if (!main.html.includes(marker))
      throw new Error(`The main-entry consumer omits diagram code: ${marker}`)
    if (core.html.includes(marker))
      throw new Error(
        `The core-entry consumer includes diagram code: ${marker}`,
      )
  }
  return {
    offlineBundleSha256: sha256(main.html),
    offlineBundleBytes: Buffer.byteLength(main.html),
    coreOfflineBundleSha256: sha256(core.html),
    coreOfflineBundleBytes: Buffer.byteLength(core.html),
    bundledNoticesSha256: sha256(main.coreNotices),
    fullEntryNoticesSha256: sha256(main.fullNotices),
    hostNoticesSha256: sha256(main.hostNotices),
    coreHostNoticesSha256: sha256(core.hostNotices),
  }
}

// Node and webpack resolve relative imports only with their extension.
async function checkDeclarationImports(dist) {
  for (const entry of await readdir(dist, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || !/\.(?:js|d\.ts)$/.test(entry.name)) continue
    const file = join(entry.parentPath, entry.name)
    // Bundled libraries keep JSDoc such as `import("./type")` in comments.
    const text = (await readFile(file, 'utf8')).replace(
      /\/\*\*[\s\S]*?\*\//g,
      '',
    )
    for (const [, , specifier] of text.matchAll(
      /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"]*)\1/g,
    ))
      if (!specifier.endsWith('.js'))
        throw new Error(
          `${relative(dist, file)} imports ${specifier} without its extension`,
        )
    if (entry.name.endsWith('.d.ts'))
      for (const [, specifier] of text.matchAll(
        /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^./'"][^'"]*)['"]/g,
      ))
        throw new Error(
          `${relative(dist, file)} imports ${specifier}, which hosts do not install`,
        )
  }
}

async function runConsumer(file, engineName, entry) {
  const browser = await engines[engineName].launch()
  try {
    const page = await browser.newPage()
    const pageUrl = pathToFileURL(file).href
    const problems = []
    page.on('pageerror', (error) =>
      problems.push(`page error: ${error.message}`),
    )
    page.on('request', (request) => {
      const url = request.url()
      if (url !== pageUrl && !/^(?:data|blob):/.test(url))
        problems.push(`network request: ${url}`)
    })
    const fail = (message) => {
      throw new Error(
        `${engineName}: ${[message, ...problems].filter(Boolean).join('; ')}`,
      )
    }
    await page.goto(pageUrl)
    await page
      .waitForFunction(() => window.snapshot !== undefined, null, {
        timeout: 15_000,
      })
      .catch(() => fail('the consumer page did not finish mounting'))
    if (problems.length) fail()

    const styled = await page.evaluate(() => {
      const root = document.querySelector('.inkkit-root')
      const editable = root?.querySelector('.ProseMirror')
      return Boolean(
        root &&
        editable &&
        getComputedStyle(root).getPropertyValue('--_inkkit-accent').trim() &&
        getComputedStyle(editable).whiteSpace === 'pre-wrap',
      )
    })
    if (!styled) fail('the stylesheet does not style the editor root')

    const loaded = await page.evaluate((text) => {
      window.editor.loadDocument({
        documentId: 'round-trip',
        generation: 2,
        format: 'md',
        text,
      })
      return window.editor.snapshot(2).text
    }, roundTripText)
    if (loaded !== roundTripText)
      fail(`snapshot after load returned ${JSON.stringify(loaded)}`)

    await page.evaluate(() => {
      const readable = window.editor.textSnapshot(2)
      const end = readable.text.length
      window.editor.selectTextRange(
        { snapshotId: readable.snapshotId, from: end, to: end },
        { focus: true, reveal: false },
      )
    })
    await page.keyboard.type('!')
    const edited = roundTripText + '!'
    const steps = await page.evaluate(() => {
      const text = () => window.editor.snapshot(2).text
      const afterEdit = text()
      const undone = window.editor.undo(2)
      const afterUndo = text()
      const redone = window.editor.redo(2)
      return { afterEdit, undone, afterUndo, redone, afterRedo: text() }
    })
    if (steps.afterEdit !== edited)
      fail(`typing saved ${JSON.stringify(steps.afterEdit)}`)
    if (!steps.undone || steps.afterUndo !== roundTripText)
      fail(`undo saved ${JSON.stringify(steps.afterUndo)}`)
    if (!steps.redone || steps.afterRedo !== edited)
      fail(`redo saved ${JSON.stringify(steps.afterRedo)}`)
    for (const theme of ['standard', 'calm', 'essential']) {
      const themed = await page.evaluate((theme) => {
        const root = document.getElementById('editor')
        const before = window.editor.snapshot(2)
        root.dataset.inkkitTheme = theme
        const style = getComputedStyle(root)
        return {
          before,
          after: window.editor.snapshot(2),
          size: style.fontSize,
          radius: style.getPropertyValue('--inkkit-code-radius').trim(),
          background: style.backgroundColor,
        }
      }, theme)
      if (
        JSON.stringify(themed.before) !== JSON.stringify(themed.after) ||
        themed.size !== '15px' ||
        themed.radius !== '10px' ||
        themed.background === 'rgba(0, 0, 0, 0)'
      )
        fail(
          `the ${theme} CSS preset did not style the offline consumer safely`,
        )
    }
    await page.evaluate(() => {
      delete document.getElementById('editor').dataset.inkkitTheme
    })
    const diagramSource =
      '```mermaid\r\nflowchart TD\r\nA[Café] --> B[Saved]\r\n```'
    await page.evaluate((text) => {
      window.editor.loadDocument({
        documentId: 'diagram',
        generation: 3,
        format: 'md',
        text,
      })
    }, diagramSource)
    if (entry === '') {
      await page.locator('svg.pele').waitFor({ state: 'visible' })
      const labels = await page.locator('svg.pele').textContent()
      if (!labels.includes('Café') || !labels.includes('Saved'))
        fail('the bundled Pele preview lost diagram labels')
    } else if (await page.locator('svg.pele').count()) {
      fail('the core entry rendered a diagram')
    }
    const diagram = await page.evaluate(async () => {
      const source = window.editor.snapshot(3).text
      const output = await window.editor.printableSnapshot(3)
      return { source, assets: output.assets.length, warnings: output.warnings }
    })
    if (diagram.source !== diagramSource)
      fail('diagram rendering changed saved source')
    if (entry === '' && (diagram.assets !== 1 || diagram.warnings.length))
      fail('the full entry did not export its diagram')
    if (
      entry !== '' &&
      !diagram.warnings.some(
        (warning) => warning.code === 'diagram-unavailable',
      )
    )
      fail('the core entry did not report its source fallback')
    // The YAML reader is its own chunk; the offline page must still reach it.
    const frontMatterSource =
      '---\ntitle: Offline page\ntags:\n  - one\n  - two\n---\n\nBody\n'
    await page.evaluate((text) => {
      window.editor.setDisplayPreferences({ frontMatter: 'properties' })
      window.editor.loadDocument({
        documentId: 'front-matter',
        generation: 4,
        format: 'md',
        text,
      })
    }, frontMatterSource)
    await page
      .locator('.inkkit-property > dt')
      .first()
      .waitFor({ state: 'visible', timeout: 15_000 })
      .catch(() => fail('front matter did not show as properties'))
    const properties = await page.evaluate(() => ({
      keys: [...document.querySelectorAll('.inkkit-property > dt')].map(
        (key) => key.textContent,
      ),
      chips: [...document.querySelectorAll('.inkkit-property-chip')].map(
        (chip) => chip.textContent,
      ),
      text: window.editor.snapshot(4).text,
    }))
    if (
      properties.keys.join() !== 'title,tags' ||
      properties.chips.join() !== 'one,two' ||
      properties.text !== frontMatterSource
    )
      fail(`front matter properties were ${JSON.stringify(properties)}`)
    if (problems.length) fail()
  } finally {
    await browser.close()
  }
}

async function buildConsumer(packageSpec, version, entry) {
  const temp = await mkdtemp(join(tmpdir(), 'inkkit-consumer-'))
  try {
    await writeFile(
      join(temp, 'package.json'),
      JSON.stringify({
        private: true,
        type: 'module',
        dependencies: { '@withmarfa/inkkit': packageSpec },
        devDependencies: {
          typescript: '7.0.2',
          vite: '8.3.3',
          'vite-plugin-singlefile': '2.3.3',
        },
      }),
    )
    run(
      'npm',
      [
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--no-package-lock',
        '--registry=https://registry.npmjs.org/',
        '--cache',
        join(temp, 'npm-cache'),
      ],
      temp,
    )
    const installed = JSON.parse(
      await readFile(
        join(temp, 'node_modules/@withmarfa/inkkit/package.json'),
        'utf8',
      ),
    )
    if (installed.name !== '@withmarfa/inkkit' || installed.version !== version)
      throw new Error('Clean consumer installed an unexpected package version')
    if (Object.keys(installed.dependencies ?? {}).length)
      throw new Error(
        'InkKit unexpectedly requires host-installed runtime dependencies',
      )
    const packageDist = join(temp, 'node_modules/@withmarfa/inkkit/dist')
    const coreNotices = await readFile(
      join(packageDist, 'THIRD-PARTY-NOTICES.txt'),
      'utf8',
    )
    const fullNotices = await readFile(
      join(packageDist, 'THIRD-PARTY-NOTICES-FULL.txt'),
      'utf8',
    )
    if (
      !coreNotices.includes('highlight.js@') ||
      !/^pele@1\.13\.0 \(MIT\)/m.test(coreNotices) ||
      !coreNotices.includes('Lucide Icons and Contributors') ||
      !coreNotices.includes('under the ISC License') ||
      /^mermaid@/m.test(coreNotices)
    )
      throw new Error('Bundled notices omit dependencies or retain Mermaid')
    if (fullNotices !== coreNotices)
      throw new Error(
        'The compatible full-entry notice filename has stale contents',
      )
    await checkDeclarationImports(
      join(temp, 'node_modules/@withmarfa/inkkit/dist'),
    )
    await writeFile(
      join(temp, 'index.html'),
      '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="editor"></div><script type="module" src="/main.ts"></script></body></html>',
    )
    await writeFile(
      join(temp, 'main.ts'),
      `import {InkKitEditor, InkKitError, type DocumentSnapshot, type DocumentVersion, type ClipboardOutput, type ClipboardScope, type ImageAdapter, type PrintableDocument, type PrintableWarning, type TableCommand, type TableOptions, type EditingMode, type Heading, type EditorOptions, type TextInputPreferences, type CommandState, type EditorLabels, type TextRange, type ReadableTextSnapshot, type TextRect, type ViewportOptions, type ViewportSnapshot, type ViewportInsets, type FileAdapter, type FileReference, type FileContext, type FilePresentation, type PortableImage, type WikiLinkAdapter, type WikiLinkReference, type WikiLinkPresentation, type DocumentContext, type ClientPoint} from '@withmarfa/inkkit${entry}';\nimport '@withmarfa/inkkit/style.css';\nimport '@withmarfa/inkkit/themes/standard.css';\nimport '@withmarfa/inkkit/themes/calm.css';\nimport '@withmarfa/inkkit/themes/essential.css';\nconst fileReference: FileReference = {raw:'![[opaque/photo#page=2|320]]',reference:'opaque/photo#page=2',kind:'wiki',target:'opaque/photo',fragment:'page=2',label:'Photo',width:320};
const presentations: readonly FilePresentation[] = [{kind:'image',url:'blob:fixture',mimeType:'image/png'}, {kind:'audio',url:'blob:fixture',label:'Voice'}, {kind:'video',url:'blob:fixture'}, {kind:'pdf',url:'blob:fixture',mimeType:'application/pdf'}, {kind:'file',label:'Archive'}, {kind:'missing',label:'Unavailable'}, {kind:'error',message:'Unavailable bytes'}, {kind:'file',label:'Photo',appearance:'placeholder',symbol:'file',action:'Load'}];
const files: FileAdapter = {
  async resolve(reference:FileReference, context:FileContext):Promise<FilePresentation> {const signal:AbortSignal=context.signal; void context.documentId; void context.generation; void context.operationId; void reference.kind; void reference.fragment; void reference.label; void reference.width; if(signal.aborted) throw new DOMException('Aborted','AbortError'); return presentations[4]!},
  async exportImage(reference:FileReference, context:FileContext):Promise<PortableImage> {void reference.reference; void context.signal; return {bytes:new Uint8Array(),mimeType:'image/png',filename:'photo.png'}},
  open(reference:FileReference, context:DocumentContext) {void reference.reference; void context.operationId},
  contextMenu(reference:FileReference, point:ClientPoint, context:DocumentContext) {void reference.reference; void reference.target; void point.clientX; void point.clientY; void context.generation}
};
const wikiReference: WikiLinkReference = {raw:'[[Notes/Travel#Heading|Travel plan]]',target:'Notes/Travel',fragment:'Heading',label:'Travel plan'};
const wikiLinks: WikiLinkAdapter = {resolve(reference:WikiLinkReference, context:DocumentContext) {void reference.target; void reference.fragment; void reference.label; void context.documentId; const presentation: WikiLinkPresentation = {icon:'data:image/svg+xml,%3Csvg%2F%3E', iconColor:'rebeccapurple', tint:'var(--tint)'}; return {missing:false, ...presentation}}, open(reference:WikiLinkReference, context:DocumentContext) {void reference.target; void context.operationId}};
import type {FormatCommand, FormatOptions, ImageInsertion, KeyInput, Keymap, ShortcutName} from '@withmarfa/inkkit${entry}';
const headingCommand: FormatCommand = 'heading6'; const formatOptions: FormatOptions = {destination:'https://example.com'}; const keyInput: KeyInput = {key:'z',metaKey:true}; const insertions: readonly ImageInsertion[] = [{reference:'opaque/photo.png',alt:'Photo'}]; const shortcut: ShortcutName = 'tableSortRows'; const keymap: Keymap = {[shortcut]:['Mod-Alt-s']}; void headingCommand; void formatOptions; void keyInput; void insertions; void keymap;
const minimalFiles: FileAdapter = {resolve:files.resolve}; const minimalWikiLinks: WikiLinkAdapter = {open:wikiLinks.open}; void minimalFiles; void minimalWikiLinks; void fileReference; void wikiReference;
const preferences: TextInputPreferences = {spellcheck:false,autocorrect:false,autocapitalize:'none'}; const labels: Partial<EditorLabels> = {formattedEditor:'Document'}; const options: EditorOptions = {rendering:{codeHighlighting:false,diagramPreview:true},files,wikiLinks,editable:true,textInput:preferences,labels,keymap:{heading6:['Mod-6'],undo:[],tableExit:[],indent:['Mod-]'],outdent:[]}}; const editor = await InkKitEditor.mount(document.querySelector<HTMLElement>('#editor')!, {changed(changed:DocumentSnapshot){void changed.revision},commandStateChanged(state:CommandState){void state.commands.undo; void state.caret.marks},copy(){},openLink(){},clipboard(output:ClipboardOutput){void output.generation}}, options);\neditor.loadDocument({documentId:'consumer',generation:1,format:'md',text:'# Consumer\\n'});\nconst mode: EditingMode = 'source'; editor.setEditingMode(mode,1); editor.replaceSource('# Consumer source\\nBody\\n',1); editor.replaceAll('Body','Literal $&',1); editor.undo(1); editor.redo(1); editor.setEditingMode('formatted',1); const headings: readonly Heading[] = editor.headings(1); if(headings[0]) editor.navigateHeading(headings[0]); editor.find('Body',1); editor.replace('Body','Content',1); const snapshot: DocumentSnapshot = editor.snapshot(1); const version: DocumentVersion = snapshot; void version; const scope: ClipboardScope = 'selection'; const copied: ClipboardOutput = await editor.clipboardSnapshot(scope,1); void copied.revision; const pasted: boolean = editor.pasteAsPlainText('',1); void pasted; editor.focus(1); editor.blur(1); editor.refreshReferences(['Plan'],1); editor.refreshReferences();\nconst printable: PrintableDocument = await editor.printableSnapshot(1);\nconst styles: string = printable.styles; const warnings: readonly PrintableWarning[] = printable.warnings; void styles; void warnings;\nconst tableCommand: TableCommand = 'sortRows'; const tableOptions: TableOptions = {column:0,comparison:'number',order:'ascending'}; editor.table(tableCommand,tableOptions);\nconst state: CommandState = editor.commandState(1); void state.commands.table.sortRows; editor.setEditable(false); const editable: boolean = editor.editable; void editable; editor.setTextInputPreferences({}); editor.setDisplayPreferences({foldHeadings:true,codeLineNumbers:false}); editor.setEditable(true);\nconst readable: ReadableTextSnapshot = editor.textSnapshot(1); const range: TextRange = readable.selection; editor.selectTextRange(range, {focus:false,reveal:false}); const rectangles: readonly TextRect[] = editor.textRangesRects([range])[0] ?? []; const batches: readonly (readonly TextRect[])[] = editor.textRangesRects([range]); void batches; const visible: readonly TextRange[] = editor.visibleTextRanges(readable.snapshotId); const insets: Partial<ViewportInsets> = {top:32,bottom:8}; const viewportOptions: ViewportOptions = {insets}; editor.setViewport(viewportOptions); const viewport: ViewportSnapshot = editor.viewport(); void rectangles; void visible; void viewport; editor.revealTextRange(readable.selection); editor.replaceTextRange(readable.selection, '');\nwindow.editor = editor; window.snapshot = snapshot; void InkKitError;\ndeclare global {interface Window {editor:typeof editor;snapshot:DocumentSnapshot}}\n`,
    )
    await writeFile(
      join(temp, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          strict: true,
          noEmit: true,
          skipLibCheck: false,
          types: ['vite/client'],
          lib: ['ES2022', 'DOM'],
        },
        include: ['main.ts'],
      }),
    )
    await writeFile(
      join(temp, 'vite.config.mjs'),
      "import {defineConfig} from 'vite'; import {viteSingleFile} from 'vite-plugin-singlefile'; export default defineConfig({plugins:[viteSingleFile({deleteInlinedFiles:false})],build:{target:'safari18',modulePreload:false,cssCodeSplit:false,license:{fileName:'HOST-THIRD-PARTY-NOTICES.md'}}})",
    )
    run(join(temp, 'node_modules/.bin/tsc'), ['--noEmit'], temp)
    run(join(temp, 'node_modules/.bin/vite'), ['build'], temp)
    const hostNotices = await readFile(
      join(temp, 'dist/HOST-THIRD-PARTY-NOTICES.md'),
      'utf8',
    )
    if (!hostNotices.includes('@withmarfa/inkkit'))
      throw new Error('The documented host recipe omits InkKit notices')
    if (/^#+ mermaid(?:@|\s)/m.test(hostNotices))
      throw new Error('Host notices unexpectedly include a Mermaid dependency')
    const html = await readFile(join(temp, 'dist/index.html'), 'utf8')
    if (/<script[^>]+\bsrc=|<link[^>]+\bhref=/i.test(html))
      throw new Error('The web-view consumer is not bundled offline')
    for (const engine of Object.keys(engines))
      await runConsumer(join(temp, 'dist/index.html'), engine, entry)
    return { html, coreNotices, fullNotices, hostNotices }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

async function testPackage() {
  const root = process.cwd()
  const temp = await mkdtemp(join(tmpdir(), 'inkkit-pack-'))
  try {
    const [packed] = JSON.parse(
      run('npm', ['pack', '--json', '--pack-destination', temp], root),
    )
    if (
      packed.files.some(
        (file) =>
          !/^(dist\/|LICENSE$|NOTICE$|README\.md$|package\.json$)/.test(
            file.path,
          ),
      )
    )
      throw new Error('Unexpected published files')
    const tarball = join(temp, packed.filename)
    const consumer = await checkConsumer(`file:${tarball}`, packed.version)
    const archive = await readFile(tarball)
    const destination = resolve('_local/release', packed.version)
    await mkdir(destination, { recursive: true })
    await copyFile(tarball, join(destination, packed.filename))
    const evidence = {
      commit: run('git', ['rev-parse', 'HEAD'], root).trim(),
      workingTreeDirty:
        run('git', ['status', '--porcelain'], root).trim() !== '',
      version: packed.version,
      filename: packed.filename,
      sha256: sha256(archive),
      integrity: packed.integrity,
      decompressedTarSha256: sha256(gunzipSync(archive)),
      ...consumer,
      checks: [
        'allowlist',
        'fresh npm install',
        'public declarations',
        'CSS export',
        'three opt-in theme CSS exports in both offline consumers',
        'bundled license notices',
        'host notice generation for both entries',
        'offline Vite bundle',
        'core entry without Pele or DOMPurify',
        'full entry renders and exports a diagram without host dependencies',
        'front matter shows as properties in both offline pages, from the lazily loaded reader',
        ...runtimeChecks,
      ],
    }
    await writeFile(
      join(destination, 'package-evidence.json'),
      JSON.stringify(evidence, null, 2) + '\n',
    )
    console.log(JSON.stringify(evidence, null, 2))
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    await testPackage()
  } catch (error) {
    if (error.stdout) console.error(error.stdout.toString())
    if (error.stderr) console.error(error.stderr.toString())
    throw error
  }
}
