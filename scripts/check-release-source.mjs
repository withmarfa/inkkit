import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const releaseVersion = /^\d+\.\d+\.\d+$/

// A maintenance release must not move latest back.
export function distTag(source) {
  return source === 'main' ? 'latest' : 'maintenance'
}

export function checkReleaseSource(ref, version, cwd = process.cwd()) {
  if (!ref) throw new Error('A release ref is required')
  if (!releaseVersion.test(version))
    throw new Error(
      `Version ${version} cannot be released: InkKit publishes only full versions (x.y.z), never a prerelease`,
    )
  const git = (...args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  const commit = git('rev-parse', '--verify', `${ref}^{commit}`)
  // The maintenance branch wins even when main already contains its tip.
  const maintenance = `refs/remotes/origin/release/${version}`
  try {
    if (git('rev-parse', '--verify', maintenance) === commit)
      return `release/${version}`
  } catch {
    // An absent maintenance branch is not release authorization.
  }
  try {
    git('merge-base', '--is-ancestor', commit, 'refs/remotes/origin/main')
    return 'main'
  } catch {
    // A maintenance release excludes newer features already on main.
  }
  throw new Error(
    `Tagged commit ${commit} is neither on main nor the tip of release/${version}`,
  )
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  try {
    const source = checkReleaseSource(process.env.GITHUB_REF, version)
    const tag = distTag(source)
    console.log(`Release source: ${source}; dist-tag: ${tag}`)
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `dist_tag=${tag}\n`)
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exitCode = 1
  }
}
