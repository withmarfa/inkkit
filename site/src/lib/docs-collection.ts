import { pageSchema } from 'fumadocs-core/source/schema'
import { defineDocs } from 'fumadocs-mdx/macro'
import { z } from 'zod'

// The browser runs this module for `docsClient`, so it imports nothing a page does not need.
export const docs = defineDocs({
  dir: 'content/docs',
  docs: {
    schema: pageSchema.extend({
      job: z.string(),
      kind: z.enum(['concept', 'how-to', 'tutorial', 'reference']),
      sidebar_label: z.string().min(1).optional(),
    }),
    // What `llmsCopy().options` holds; `source.config.ts` adds the plugin that writes the copy.
    postprocess: { includeProcessedMarkdown: { output: 'string' } },
  },
})

export const docsClient = docs.client()
