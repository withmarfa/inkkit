import { bindings, defineConfig, defineWorker } from 'cf/config'

const site = defineWorker({
  name: 'inkkit-docs',
  entrypoint: 'src/server.ts',
  compatibilityDate: '2026-12-17',
  // The Worker runs ahead of the static files for every address but the
  // build's own hashed files and the icon, so it can read `Accept` on a
  // prerendered page and serve its Markdown copy. It hands every other request
  // to the files itself (`createWorkerHandler`).
  //
  // Prerender writes each page as `<path>/index.html`, which
  // `drop-trailing-slash` answers at `<path>`; the Worker turns the slash form
  // into a permanent redirect before the files see it.
  assets: {
    htmlHandling: 'drop-trailing-slash',
    runWorkerFirst: ['/*', '!/assets/*', '!/favicon.*'],
  },
  env: { ASSETS: bindings.assets() },
  observability: { enabled: true },
  domains: ['inkkit.withmarfa.com'],
})

export default defineConfig({
  // WithMarfa's account, so a deploy cannot land in another one.
  accountId: 'fb81b3c1ad68ef6dbd689897e8897b10',
  worker: site,
})
