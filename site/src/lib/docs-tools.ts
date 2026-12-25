import { createSearch } from '@withmarfa/docs-kit/server'
import { source } from './source'

const concepts = new Set(['docs/index.mdx', 'docs/load-and-save.mdx'])

export const { searchServer, warm } = createSearch(source, {
  kindOf: (page) =>
    page.path.startsWith('reference/') ? 'reference' : 'guide',
  kindWeights: { guide: 5, reference: 0 },
  isConcept: (page) => concepts.has(page.path),
})
