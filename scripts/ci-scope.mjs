import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function scope(paths, { versionOnly = false } = {}) {
  const prose = (path) =>
    /^(README|AGENTS|CLAUDE)\.md$/.test(path) || /^docs\/.*\.md$/.test(path)
  const site = (path) => path.startsWith('site/')
  // The CodeQL workflow runs on its own and nothing in CI reads it.
  const routing = (path) =>
    [
      'scripts/ci-scope.mjs',
      'scripts/ci-scope.test.mjs',
      '.github/workflows/codeql.yml',
    ].includes(path)
  const version = (path) => versionOnly && path === 'package.json'
  // The Swift package reads the shared RTF fixtures, and so does the workflow that defines its job.
  const swift = (path) =>
    path === 'Package.swift' ||
    path === '.github/workflows/ci.yml' ||
    path.startsWith('apple/') ||
    path.startsWith('test/formats/rtf/fixtures/')
  // The editor's unit tests read these limits to check they match the editor's own, so a change to the file runs them.
  const sharedLimits = (path) =>
    path === 'apple/Sources/InkKitRTF/Validation.swift'
  const swiftOnly = (path) =>
    !sharedLimits(path) &&
    (path === 'Package.swift' || path.startsWith('apple/'))
  // The browser suites read the playground and src through vite.browser.config.mjs, so any other path runs them.
  const notBrowser = (path) =>
    prose(path) ||
    site(path) ||
    routing(path) ||
    version(path) ||
    swiftOnly(path) ||
    sharedLimits(path) ||
    // Shared case lists and helpers elsewhere in test/ are also read by browser specs.
    /^test\/[^/]+\.test\.ts$/.test(path) ||
    path.startsWith('test/formats/') ||
    (path.startsWith('scripts/') &&
      !path.startsWith('scripts/interop/consumer/') &&
      !/^scripts\/(browser-fixture.*|test-browser|install-browsers)\.mjs$/.test(
        path,
      )) ||
    [
      '.github/workflows/release.yml',
      'vitest.config.ts',
      'vite.package.config.ts',
      'tsconfig.build.json',
      'playwright.built.config.ts',
      'playwright.playground.config.ts',
      'playwright.diagnostics.config.ts',
      'playwright.measure.config.ts',
      'NOTICE',
      'LICENSE',
    ].includes(path)
  const playground = (path) =>
    path.startsWith('playground/') ||
    path === 'src/style.css' ||
    path.startsWith('src/themes/') ||
    path.startsWith('scripts/interop/consumer/') ||
    /^test\/browser\/(playground-.*|fixtures)\.(spec\.)?ts$/.test(path) ||
    /^(playwright.*\.ts|vite.*\.(ts|mjs)|pnpm-lock\.yaml)$/.test(path) ||
    (path === 'package.json' && !versionOnly) ||
    /^scripts\/(browser-fixture.*|test-browser|ci-scope)\.mjs$/.test(path) ||
    path === '.github/workflows/ci.yml'
  const editor = (path) =>
    !prose(path) &&
    !site(path) &&
    !routing(path) &&
    !version(path) &&
    !swiftOnly(path)
  return {
    editor: paths.length === 0 || paths.some(editor),
    browser: paths.length === 0 || paths.some((path) => !notBrowser(path)),
    // The site builds from the package and its declarations, so an editor change builds it too.
    site:
      paths.length === 0 ||
      paths.some((path) => site(path) || (editor(path) && !sharedLimits(path))),
    swift: paths.length === 0 || paths.some(swift),
    playground: paths.length === 0 || paths.some(playground),
  }
}

export function onlyVersionChanged(diff) {
  const changed = diff
    .split('\n')
    .filter((line) => /^[-+]/.test(line) && !/^(---|\+\+\+) /.test(line))
  return (
    changed.length === 2 &&
    changed[0].startsWith('-') &&
    changed[1].startsWith('+') &&
    changed.every((line) => /^[-+]\s*"version": "[^"]+",?$/.test(line))
  )
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { EVENT, BASE, HEAD, GITHUB_OUTPUT } = process.env
  let result = {
    editor: true,
    browser: true,
    site: true,
    swift: true,
    playground: true,
  }
  // Tags, manual and reusable release runs, and missing history keep every lane.
  if (EVENT === 'pull_request' && BASE && !/^0+$/.test(BASE) && HEAD) {
    const git = (...args) => execFileSync('git', args, { encoding: 'utf8' })
    const paths = git(
      'diff',
      '--name-only',
      '--no-renames',
      '-z',
      `${BASE}...${HEAD}`,
    )
      .split('\0')
      .filter(Boolean)
    const versionOnly =
      paths.includes('package.json') &&
      onlyVersionChanged(
        git('diff', '--unified=0', `${BASE}...${HEAD}`, '--', 'package.json'),
      )
    result = scope(paths, { versionOnly })
  }
  appendFileSync(
    GITHUB_OUTPUT,
    Object.entries(result)
      .map(([lane, on]) => `${lane}=${on}\n`)
      .join(''),
  )
}
