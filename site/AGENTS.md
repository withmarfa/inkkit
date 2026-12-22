# InkKit's documentation site

The site at inkkit.withmarfa.com: Fumadocs on TanStack Start, served by one Cloudflare Worker. The root `AGENTS.md` still applies.

Its layout, top bar, styles, search, Markdown copies, `llms.txt` and Worker stages come from `@withmarfa/docs-kit`, which docs.marfa.so also uses. A gap in the kit goes to the kit, not around it here.

## Pages

- Agents read the pages first, as the Markdown copies at `<page>.md` and `llms.txt`, so give the right context and nothing more.
- Pages are in `content/docs/`: guides and concepts in `docs/`, lookup pages in `reference/`, each ordered by its `meta.json`. The landing page is `index.mdx`, outside both sidebars. The playground at `/playground` is a route, not a page.
- A page that moves keeps its old address only through a redirect in `src/server.ts`, and only when something outside the site links to it, such as the NOTICE in a published package.
- Write to the [Marfa docs style guide](https://github.com/withmarfa/docs/blob/main/STYLE.md): one job per page, the everyday path first, American English. Frontmatter holds `title`, `description`, `job` and `kind` (`concept`, `how-to`, `tutorial` or `reference`).
- Never restate the API. `scripts/reference.mjs` writes the reference from the package's doc comments, `src/style.css` and `src/labels.ts`; change those sources, not a page. A new token, label or `InkKitEditor` member needs a group in that script.
- A new or rewritten page goes to a fresh reviewer who asks what can go, what is said twice and what an agent would miss, and the cuts repeat until a round finds nothing. The writer never reviews its own page.

## Checks

- `pnpm test:docs` at the root checks the reference and type-checks every TypeScript sample against the built package. Run `pnpm build` first.
- `pnpm --filter inkkit-site test` checks every page against `src/lib/page-limits.json`: a word limit by kind, a cap on terminal lines, and a limit and reason for each reference page. A page that grows past its limit needs a cut or a reasoned entry there.
- `pnpm --filter inkkit-site dev` serves the site on port 3100; `build` prerenders it. Judge the landing page and the playground by screenshots in light and dark, at desktop and phone width.
- A merge to `main` that touches the site or the package publishes it (`.github/workflows/site.yml`).
