// Type-checks every TypeScript sample in the pages against the built package.
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, relative, resolve } from 'node:path'

const site = resolve(import.meta.dirname, '..')
const root = resolve(site, '..')
const work = resolve(site, 'generated/samples')

const prelude = `
import type { InkKitEditor, PortableImage } from '@withmarfa/inkkit'
declare global {
  const editor: InkKitEditor
  const generation: number
  const root: HTMLElement
  const text: string
  const html: string
  const images: { bytes: Uint8Array; mimeType: string }[]
  const boldButton: HTMLButtonElement
  const undoButton: HTMLButtonElement
  function scheduleSave(): void
  function storeImage(bytes: Uint8Array, mimeType: string, filename: string | undefined, signal: AbortSignal): Promise<{ reference: string; url: string }>
  function readImage(reference: string): Promise<PortableImage>
  function readSmallImage(reference: string): Promise<PortableImage>
  function openNote(target: string, fragment?: string): void
  function noteExists(target: string): boolean
  function searchNotes(query: string, signal: AbortSignal): Promise<string[]>
}
`

function pages(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? pages(join(dir, entry.name))
      : entry.name.endsWith('.mdx')
        ? [join(dir, entry.name)]
        : [],
  )
}

rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
writeFileSync(join(work, 'prelude.d.ts'), prelude)
const files = []
for (const page of pages(resolve(site, 'content/docs'))) {
  const source = readFileSync(page, 'utf8')
  let index = 0
  for (const [, info, code] of source.matchAll(
    /^```ts\b([^\n]*)\n([\s\S]*?)^```$/gm,
  )) {
    if (info.includes('vite.config')) continue // needs the host's own Vite plugins
    const name = `${relative(site, page).replace(/[/.]/g, '_')}_${index++}.ts`
    writeFileSync(join(work, name), `${code}\nexport {}\n`)
    files.push(name)
  }
}
writeFileSync(
  join(work, 'tsconfig.json'),
  JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
      lib: ['ES2022', 'DOM', 'DOM.Iterable'],
      types: [],
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      noUnusedLocals: false,
      paths: {
        '@withmarfa/inkkit': [join(root, 'dist/index.d.ts')],
        '@withmarfa/inkkit/*.css': [join(work, 'css.d.ts')],
      },
    },
    files: ['prelude.d.ts', ...files],
  }),
)
writeFileSync(join(work, 'css.d.ts'), 'export {}\n')
try {
  execFileSync(join(root, 'node_modules/.bin/tsc'), ['-p', work], {
    stdio: 'inherit',
  })
  console.log(`${files.length} samples type-check.`)
} catch {
  process.exitCode = 1
}
