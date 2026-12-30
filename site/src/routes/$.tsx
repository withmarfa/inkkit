import { createFileRoute, notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { DocsLayout } from 'fumadocs-ui/layouts/notebook'
import { DocsBody, DocsPage } from 'fumadocs-ui/layouts/notebook/page'
import { useFumadocsLoader } from 'fumadocs-core/source/client'
import { Suspense, use, type ComponentProps } from 'react'
import {
  PageFooter,
  PageHeader,
  fullTitles,
  pageHead,
  tocSlot,
} from '@withmarfa/docs-kit'
import { docsClient } from '@/lib/docs-collection'
import { slugsToMarkdownPath, source } from '@/lib/source'
import {
  DocsHeader,
  DocsHomeHeader,
  layoutOptions,
  sidebar,
} from '@/components/site'
import { SiteFooter } from '@/components/home'
import { useMDXComponents } from '@/components/mdx'
import { appName, gitConfig, githubUrl, site } from '@/lib/shared'

export const Route = createFileRoute('/$')({
  component: Page,
  loader: async ({ params }) => {
    const splat = params._splat ?? ''
    const data = await serverLoader({
      data: splat === '' ? [] : splat.split('/'),
    })
    await docsClient.getPage(data.path)?.preload()
    return data
  },
  head: ({ loaderData }) => pageHead(site, loaderData),
})

const serverLoader = createServerFn({ method: 'GET' })
  .validator((slugs: string[]) => slugs)
  .handler(async ({ data: slugs }) => {
    const page = source.getPage(slugs)
    if (!page) throw notFound()
    return {
      title: page.data.title,
      headTitle:
        page.url === '/'
          ? `${appName}: Markdown that stays as written`
          : undefined,
      description: page.data.description ?? '',
      url: page.url,
      path: page.path,
      markdownUrl: slugsToMarkdownPath(page.slugs).url,
      titles: fullTitles(source.getPages()),
      pageTree: await source.serializePageTree(source.getPageTree()),
    }
  })

function Footer(props: ComponentProps<typeof PageFooter>) {
  const { titles } = Route.useLoaderData()
  return <PageFooter {...props} className="mt-12" titles={titles} />
}

const pageSlots = { toc: tocSlot, footer: Footer }

type PageData = {
  title: string
  description: string
  path: string
  url: string
  markdownUrl: string
}

function contentOf(path: string) {
  const page = docsClient.getPage(path)
  if (!page) throw new Error(`No content is built for ${path}.`)
  return page
}

function DocsContent({ title, description, path, url, markdownUrl }: PageData) {
  const page = contentOf(path)
  const { toc } = use(page.load())
  const MDX = page.body
  return (
    <DocsPage
      toc={toc.length > 1 ? toc : []}
      tableOfContentPopover={{ enabled: toc.length > 1 }}
      slots={pageSlots}
    >
      <PageHeader
        title={title}
        description={description}
        markdownUrl={markdownUrl}
        githubUrl={`${githubUrl}/blob/${gitConfig.branch}/site/content/docs/${path}`}
      />
      {/* `data-page` lets app.css style one page's generated tables. */}
      <DocsBody data-page={url}>
        <MDX components={useMDXComponents()} />
      </DocsBody>
    </DocsPage>
  )
}

function HomeContent({ path }: { path: string }) {
  const MDX = contentOf(path).body
  return <MDX components={useMDXComponents()} />
}

function Page() {
  const data = useFumadocsLoader(Route.useLoaderData())
  const { pageTree, ...page } = data
  if (page.url === '/') {
    return (
      <>
        <DocsHomeHeader />
        <main className="flex-1 px-4 md:px-6">
          <Suspense>
            <HomeContent path={page.path} />
          </Suspense>
        </main>
        <SiteFooter />
      </>
    )
  }
  return (
    <DocsLayout
      {...layoutOptions()}
      nav={{ ...layoutOptions().nav, mode: 'top' }}
      slots={{ ...layoutOptions().slots, header: DocsHeader, sidebar }}
      tree={pageTree}
      tabs={false}
      sidebar={{ collapsible: false }}
    >
      <Suspense>
        <DocsContent {...page} />
      </Suspense>
    </DocsLayout>
  )
}
