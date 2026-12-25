import handler, { createServerEntry } from '@tanstack/react-start/server-entry'
import { env, waitUntil } from 'cloudflare:workers'
import {
  createWorkerHandler,
  searchWarmup,
  type Stage,
} from '@withmarfa/docs-kit/server'
import { warm } from '@/lib/docs-tools'
import { markdownResponse, pageForPath } from '@/lib/source'

// The NOTICE in published packages links the web-view guide's old address.
const moved: Stage = async (request, next) => {
  const url = new URL(request.url)
  if (url.pathname !== '/guides/web-view') return next(request)
  url.pathname = '/docs/web-view'
  return Response.redirect(url.toString(), 301)
}

export default createServerEntry({
  fetch(request, opts) {
    return createWorkerHandler({
      assets: env.ASSETS,
      app: async (forwarded) => handler.fetch(forwarded, opts),
      pages: { pageForPath, markdownResponse },
      before: [
        moved,
        searchWarmup({ paths: ['/api/search'], start: warm, waitUntil }),
      ],
    })(request)
  },
})
