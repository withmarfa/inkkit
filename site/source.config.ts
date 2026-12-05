import { defineConfig, defineDocs } from 'fumadocs-mdx/config'
import { pageSchema } from 'fumadocs-core/source/schema'
import {
  codeOptions,
  llmsCopy,
  rehypeTableLabels,
} from '@withmarfa/docs-kit/config'
import { z } from 'zod'
import { codeThemes } from './src/lib/code-themes'

// `Reasons` only arranges its list, so the Markdown copy keeps the list; other visuals are left out.
const llms = llmsCopy({ wrappers: ['Reasons'] })

export const docs = defineDocs({
  dir: 'content/docs',
  docs: {
    schema: pageSchema.extend({
      job: z.string(),
      kind: z.enum(['concept', 'how-to', 'tutorial', 'reference']),
      sidebar_label: z.string().min(1).optional(),
    }),
    postprocess: { includeProcessedMarkdown: llms.options },
  },
})

export default defineConfig({
  mdxOptions: {
    remarkPlugins: (plugins) => [...plugins, llms.plugin],
    rehypePlugins: (plugins) => [...plugins, rehypeTableLabels],
    rehypeCodeOptions: { ...codeOptions(), themes: codeThemes },
  },
})
