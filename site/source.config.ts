import { defineConfig } from 'fumadocs-mdx/config'
import {
  codePlugin,
  llmsCopy,
  rehypeTableLabels,
} from '@withmarfa/docs-kit/config'
import { codeThemes } from './src/lib/code-themes'

// `Reasons` only arranges its list, so the Markdown copy keeps the list; other visuals are left out.
const llms = llmsCopy({ wrappers: ['Reasons'] })

export default defineConfig({
  mdxOptions: {
    remarkPlugins: (plugins) => [...plugins, llms.plugin],
    rehypePlugins: (plugins) => [
      codePlugin({ themes: codeThemes }),
      ...plugins,
      rehypeTableLabels,
    ],
    rehypeCodeOptions: false,
  },
})
