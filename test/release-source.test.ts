import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
// @ts-expect-error The release CLI is a standalone Node script.
import * as releaseSource from '../scripts/check-release-source.mjs'
const { checkReleaseSource, distTag, releaseVersion } = releaseSource

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true })
})

function repository() {
  const cwd = mkdtempSync(join(tmpdir(), 'inkkit-release-source-'))
  folders.push(cwd)
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  git('init', '-b', 'main')
  git('config', 'user.name', 'Release test')
  git('config', 'user.email', 'release@example.invalid')
  git(
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--allow-empty',
    '-m',
    'Published base',
  )
  const base = git('rev-parse', 'HEAD')
  git(
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--allow-empty',
    '-m',
    'Unreleased feature',
  )
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  git('switch', '-c', 'maintenance', base)
  git(
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--allow-empty',
    '-m',
    'Maintenance fix',
  )
  git('tag', 'v0.1.1')
  return { cwd, git, base }
}

test('a release can name a commit already on main', () => {
  const { cwd, base } = repository()
  expect(checkReleaseSource(base, '0.1.0', cwd)).toBe('main')
})

test('a maintenance release must name the matching branch tip', () => {
  const { cwd, git } = repository()
  git('update-ref', 'refs/remotes/origin/release/0.1.1', 'HEAD')
  expect(checkReleaseSource('refs/tags/v0.1.1', '0.1.1', cwd)).toBe(
    'release/0.1.1',
  )
})

test('a maintenance branch tip that main already contains stays a maintenance release', () => {
  const { cwd, git, base } = repository()
  git('update-ref', 'refs/remotes/origin/release/0.1.0', base)
  const source = checkReleaseSource(base, '0.1.0', cwd)
  expect(source).toBe('release/0.1.0')
  expect(distTag(source)).toBe('maintenance')
})

test('an unmerged feature branch cannot release', () => {
  const { cwd } = repository()
  expect(() => checkReleaseSource('refs/tags/v0.1.1', '0.1.1', cwd)).toThrow(
    'neither on main',
  )
})

test('a maintenance branch for another version cannot authorize a release', () => {
  const { cwd, git } = repository()
  git('update-ref', 'refs/remotes/origin/release/0.1.2', 'HEAD')
  expect(() => checkReleaseSource('refs/tags/v0.1.1', '0.1.1', cwd)).toThrow(
    'neither on main',
  )
})

test('an obsolete maintenance candidate cannot release', () => {
  const { cwd, git } = repository()
  git(
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--allow-empty',
    '-m',
    'Reviewed correction',
  )
  git('update-ref', 'refs/remotes/origin/release/0.1.1', 'HEAD')
  expect(() => checkReleaseSource('refs/tags/v0.1.1', '0.1.1', cwd)).toThrow(
    'neither on main',
  )
})

test.each(['0.9.0-beta.1', '0.8.0-alpha.1', '1.0.0-rc.2'])(
  'the prerelease %s cannot release from main or from its own maintenance branch',
  (version) => {
    const { cwd, git, base } = repository()
    expect(() => checkReleaseSource(base, version, cwd)).toThrow(
      `Version ${version} cannot be released: InkKit publishes only full versions`,
    )
    git('update-ref', `refs/remotes/origin/release/${version}`, 'HEAD')
    expect(() => checkReleaseSource('HEAD', version, cwd)).toThrow(
      'never a prerelease',
    )
  },
)

test('a release version is a full x.y.z', () => {
  for (const version of ['0.8.0', '0.10.12', '1.0.0'])
    expect(releaseVersion.test(version)).toBe(true)
  for (const version of [
    '0.8',
    'v0.8.0',
    '0.8.0-alpha.1',
    '0.8.0-',
    '0.8.0+build.1',
    '0.8.0\n',
    '',
  ])
    expect(releaseVersion.test(version)).toBe(false)
})

test('only a release from main moves latest', () => {
  expect(distTag('main')).toBe('latest')
  expect(distTag('release/0.7.18')).toBe('maintenance')
})
