import type { Ctx } from '@milkdown/kit/ctx'
import { $ctx } from '@milkdown/kit/utils'
import { invalidArgument } from './errors'
import { trimAsciiSpace } from './link-address'

// Each opens a mail, phone or web destination and runs no code.
const linkSchemes = new Set(['http', 'https', 'mailto', 'tel'])

const refusedSchemes = new Set(['javascript', 'data', 'vbscript', 'file'])

const noSchemes: ReadonlySet<string> = new Set()

/** Relative paths, queries and fragments pass; scheme case and surrounding whitespace are ignored, as in a browser. Any other control character makes the address unsafe, as a browser may skip it while reading the scheme, which is the text before the first `:` ahead of any `/`, `?`, `#` or `\`, so an unknown or malformed scheme is refused. `extra` holds the lower-case schemes one editor's host added. */
export function isSafeLinkTarget(
  value: string,
  extra: ReadonlySet<string> = noSchemes,
): boolean {
  const target = trimAsciiSpace(value)
  if (/[\u0000-\u001f\u007f]/.test(target)) return false
  const head = target.slice(0, target.search(/[/?#\\]|$/))
  const colon = head.indexOf(':')
  if (colon < 0) return true
  const scheme = head.slice(0, colon).toLowerCase()
  return linkSchemes.has(scheme) || extra.has(scheme)
}

/** `javascript`, `data`, `vbscript` and `file` are never accepted. */
export function extraLinkSchemes(value: unknown, name: string): string[] {
  if (!Array.isArray(value)) throw invalidArgument(`${name} must be a list`)
  return value.map((entry, index) => {
    if (typeof entry !== 'string' || !/^[a-z][a-z0-9+.-]*$/i.test(entry))
      throw invalidArgument(
        `${name}[${index}] must be a scheme name of letters, digits, +, - and ., starting with a letter`,
      )
    const scheme = entry.toLowerCase()
    if (refusedSchemes.has(scheme))
      throw invalidArgument(`${name}[${index}] cannot be ${scheme}`)
    return scheme
  })
}

export const linkSchemesCtx = $ctx<ReadonlySet<string>, 'inkkitLinkSchemes'>(
  noSchemes,
  'inkkitLinkSchemes',
)

export function editorLinkSchemes(ctx: Ctx): ReadonlySet<string> {
  return ctx.isInjected(linkSchemesCtx.key)
    ? ctx.get(linkSchemesCtx.key)
    : noSchemes
}

/** Image sources are opaque host references, so only these schemes are refused. Spaces and control characters are ignored anywhere, which refuses at least what a browser would run. */
export function isScriptAddress(value: string): boolean {
  return /^(?:javascript|vbscript):/i.test(
    value.replace(/[\u0000-\u0020\u007f]/g, ''),
  )
}
