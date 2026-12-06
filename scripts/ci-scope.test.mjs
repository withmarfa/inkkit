import assert from 'node:assert/strict'
import test from 'node:test'
import { onlyVersionChanged, scope } from './ci-scope.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const none = {
  editor: false,
  browser: false,
  site: false,
  swift: false,
  playground: false,
}

test('prose skips editor and website builds', () => {
  assert.deepEqual(
    scope(['docs/maintainers/development.md', 'README.md', 'AGENTS.md']),
    none,
  )
})
test('site pages and code build the site without editor tests', () => {
  assert.deepEqual(
    scope([
      'site/content/docs/docs/quickstart.mdx',
      'site/src/components/live-editor.tsx',
      'site/scripts/reference.mjs',
    ]),
    { ...none, site: true },
  )
})
test('mixed, unknown and workflow changes retain editor checks and build the site', () => {
  for (const path of [
    'src/core.ts',
    'pnpm-lock.yaml',
    '.github/workflows/ci.yml',
    'docs/example.ts',
  ]) {
    assert.deepEqual(scope(['site/content/docs/index.mdx', path]), {
      editor: true,
      browser: true,
      site: true,
      swift: path === '.github/workflows/ci.yml',
      playground: ['pnpm-lock.yaml', '.github/workflows/ci.yml'].includes(path),
    })
  }
})
test('CI routing changes run only their own tests', () => {
  assert.deepEqual(
    scope(['scripts/ci-scope.mjs', 'scripts/ci-scope.test.mjs']),
    { ...none, playground: true },
  )
})
test('the CodeQL workflow runs no editor, browser or site job', () => {
  assert.deepEqual(scope(['.github/workflows/codeql.yml']), none)
})
test('the Swift package, its fixtures and its job run the swift job', () => {
  for (const path of [
    'Package.swift',
    'apple/Sources/InkKitRTF/Reader.swift',
    'apple/Tests/InkKitRTFTests/ReaderTests.swift',
    'test/formats/rtf/fixtures/basic.json',
    '.github/workflows/ci.yml',
  ]) {
    assert.equal(scope([path]).swift, true, path)
    assert.equal(
      scope(['docs/maintainers/development.md', path]).swift,
      true,
      path,
    )
  }
})
test('a Swift-only change runs only the swift job', () => {
  assert.deepEqual(
    scope(['Package.swift', 'apple/Sources/InkKitRTF/RTFReader.swift']),
    { ...none, swift: true },
  )
})
test('the RTF limits file runs the editor unit tests and the swift job, without the browser or site lanes', () => {
  assert.deepEqual(scope(['apple/Sources/InkKitRTF/Validation.swift']), {
    ...none,
    editor: true,
    swift: true,
  })
})
test('editor, prose and website changes skip the swift job', () => {
  for (const path of [
    'src/core.ts',
    'docs/maintainers/development.md',
    'site/content/docs/index.mdx',
    'test/formats/rtf/other.json',
    'applesauce/file.ts',
    'Package.swift.md',
  ]) {
    assert.equal(scope([path]).swift, false, path)
  }
})
test('an engine change runs the editor and browser lanes without the playground lane', () => {
  assert.deepEqual(scope(['src/core.ts', 'test/format.test.ts']), {
    editor: true,
    browser: true,
    site: true,
    swift: false,
    playground: false,
  })
})
test('unit tests, release and build scripts skip the browser suites', () => {
  for (const path of [
    'test/format.test.ts',
    'test/formats/rtf/convert.test.ts',
    'test/formats/rtf/fixtures/basic.json',
    'scripts/verify-release.mjs',
    'scripts/finish-build.mjs',
    'scripts/test-package.mjs',
    'scripts/interop/WebKitHost.swift',
    '.github/workflows/release.yml',
    'vitest.config.ts',
    'vite.package.config.ts',
    'tsconfig.build.json',
    'NOTICE',
  ]) {
    const lanes = scope([path])
    assert.equal(lanes.editor, true, path)
    assert.equal(lanes.browser, false, path)
  }
})
test('anything the browser suites read, or an unknown path, runs them', () => {
  for (const path of [
    'src/core.ts',
    'src/formats/rich-text.ts',
    'test/browser/selection.spec.ts',
    'test/browser/fixtures.ts',
    'playground/main.ts',
    'patches/prosemirror-view@1.42.6.patch',
    'package.json',
    'pnpm-lock.yaml',
    'playwright.config.ts',
    'vite.browser.config.mjs',
    'tsconfig.json',
    '.node-version',
    'scripts/test-browser.mjs',
    'scripts/browser-fixture-routes.mjs',
    'scripts/interop/consumer/fixtures.ts',
    'test/angle-wrap-cases.ts',
    'test/harness.ts',
    'test/fixtures/notes/long.md',
    'scripts/install-browsers.mjs',
    '.github/workflows/ci.yml',
    'new-file.ts',
  ])
    assert.equal(scope([path]).browser, true, path)
})
test('a release pull request that changes only the version runs the quick checks', () => {
  assert.deepEqual(
    scope(['package.json', 'docs/releases/0.8.1.md'], { versionOnly: true }),
    none,
  )
  assert.equal(scope(['package.json']).browser, true)
  assert.equal(
    scope(['package.json', 'src/core.ts'], { versionOnly: true }).browser,
    true,
  )
})
test('only a version line counts as a version-only package change', () => {
  const diff = (...lines) =>
    ['--- a/package.json', '+++ b/package.json', '@@ -3 +3 @@', ...lines].join(
      '\n',
    )
  assert.equal(
    onlyVersionChanged(
      diff('-  "version": "0.8.0",', '+  "version": "0.8.1",'),
    ),
    true,
  )
  assert.equal(
    onlyVersionChanged(
      diff('-  "version": "0.8.0",', '+  "version": "0.8.1",', '+  "x": 1,'),
    ),
    false,
  )
  assert.equal(onlyVersionChanged(diff('+    "vite": "^9.0.0",')), false)
  assert.equal(onlyVersionChanged(diff('+  "version": "9.9.9",')), false)
  assert.equal(
    onlyVersionChanged(
      diff(
        '-  "version": "0.8.0",',
        '+  "version": "0.8.1",',
        '+  "version": "9.9.9",',
      ),
    ),
    false,
  )
  assert.equal(onlyVersionChanged(''), false)
})
test('playground and preset changes run the playground lane', () => {
  for (const path of [
    'playground/main.ts',
    'src/style.css',
    'src/themes/calm.css',
    'test/browser/playground-tools.spec.ts',
    'test/browser/fixtures.ts',
    'playwright.config.ts',
    'pnpm-lock.yaml',
  ])
    assert.equal(scope([path]).playground, true, path)
})
test('empty changes fail safe; moves out of docs retain editor checks', () => {
  for (const lane of Object.values(scope([]))) assert.equal(lane, true)
  assert.equal(scope(['docs/example.md', 'src/example.md']).editor, true)
})

test('real branches exclude unrelated main changes and preserve release gates', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'inkkit-ci-scope-'))
  const git = (...args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  const commit = (path, text) => {
    writeFileSync(join(cwd, path), text)
    git('add', '.')
    git(
      '-c',
      'user.name=CI test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-qm',
      'fixture',
    )
    return git('rev-parse', 'HEAD')
  }
  const output = join(cwd, 'outputs')
  const run = (event, ref, base, head) => {
    writeFileSync(output, '')
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./ci-scope.mjs', import.meta.url))],
      {
        cwd,
        env: {
          ...process.env,
          EVENT: event,
          REF: ref,
          BASE: base,
          HEAD: head,
          GITHUB_OUTPUT: output,
        },
        encoding: 'utf8',
      },
    )
    return { status: result.status, output: readFileSync(output, 'utf8') }
  }
  try {
    git('init', '-q', '-b', 'main')
    const start = commit('README.md', 'Original\n')
    git('switch', '-qc', 'docs')
    const head = commit('README.md', 'Revised\n')
    git('switch', '-q', 'main')
    const base = commit('editor.js', 'export const changed = true\n')
    assert.deepEqual(run('pull_request', 'refs/pull/1/merge', base, head), {
      status: 0,
      output:
        'editor=false\nbrowser=false\nsite=false\nswift=false\nplayground=false\n',
    })
    git('switch', '-qc', 'release', base)
    commit('package.json', '{\n  "name": "x",\n  "version": "0.1.0"\n}\n')
    const versioned = git('rev-parse', 'HEAD')
    const bump = commit(
      'package.json',
      '{\n  "name": "x",\n  "version": "0.1.1"\n}\n',
    )
    assert.deepEqual(
      run('pull_request', 'refs/pull/2/merge', versioned, bump),
      {
        status: 0,
        output:
          'editor=false\nbrowser=false\nsite=false\nswift=false\nplayground=false\n',
      },
    )
    const dependency = commit(
      'package.json',
      '{\n  "name": "y",\n  "version": "0.1.2"\n}\n',
    )
    assert.match(
      run('pull_request', 'refs/pull/2/merge', bump, dependency).output,
      /^editor=true\nbrowser=true\n/,
    )
    assert.deepEqual(run('push', 'refs/tags/v1', start, head), {
      status: 0,
      output:
        'editor=true\nbrowser=true\nsite=true\nswift=true\nplayground=true\n',
    })
    assert.deepEqual(run('workflow_dispatch', 'refs/heads/main', start, head), {
      status: 0,
      output:
        'editor=true\nbrowser=true\nsite=true\nswift=true\nplayground=true\n',
    })
    assert.notEqual(
      run('pull_request', 'refs/pull/1/merge', 'missing-ref', head).status,
      0,
    )
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
