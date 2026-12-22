# InkKit

InkKit is an MIT TypeScript Markdown editor for the web and for apps that host a web view, published to npm as `@withmarfa/inkkit`. It is built on Milkdown and ProseMirror. Native apps bundle it into one offline page in a `WKWebView`; each app is a separate repository.

Commands, checks and CI lanes are in [development](docs/maintainers/development.md), and releases in [releasing](docs/maintainers/releasing.md). Read the first before you build or test. This file holds the rules those pages do not.

## What belongs in InkKit and what belongs in the host

InkKit owns what happens to the document inside the editor root:

- Markdown parsing, the supported dialect and source preservation ([load and save](site/content/docs/docs/load-and-save.mdx#what-an-edit-rewrites), [Markdown support](site/content/docs/reference/markdown.mdx)).
- Editing behavior in formatted, source and TXT modes: formatting, tables, footnotes, references, callouts, comments, image placement, find and replace, undo history, and the composition, generation and read-only guards.
- Paste and drop import and its safety: web HTML, spreadsheets, plain text and link schemes.
- What it draws: code highlighting, diagram validation and Pele previews, file and media cards, and their labels, focus and keyboard access.
- Portable output: clipboard text, HTML and Markdown, and printable HTML with embedded assets.
- The public facade in `src/core.ts`: exports, events, adapter interfaces, `InkKitError` codes, labels and `--inkkit-*` tokens. Their doc comments are the API reference, which the site generates.

The host owns everything outside the editor root, and anything that needs storage, the platform or a product decision:

- Files, saving, autosave policy, sync, and what to do when a snapshot fails.
- Image and file bytes, references, display URLs, permissions and cleanup, through `ImageAdapter`, `FileAdapter` and `WikiLinkAdapter`.
- Windows, toolbars, menus, the search field, headers, titles and metadata. InkKit takes shortcut choices through `keymap`, localized text through `labels` and appearance through tokens.
- Writing the native clipboard, Print and PDF dialogs, and opening links and files (`openLink`, `WikiLinkAdapter.open`, `FileAdapter.open`, `FileAdapter.contextMenu`).
- Anything specific to one app.

To place a new case: if two hosts would build it the same way and it needs no storage, platform or product knowledge, it belongs in InkKit. Otherwise InkKit offers an adapter, event, option or token and the host decides. A host workaround, such as matching an error message or styling `.ProseMirror`, points to a gap in the facade: fix the facade instead of documenting the workaround.

## Rules that follow from the boundary

- Keep native storage, app names and app UI out of the facade. Hosts import only the entries in `package.json` `exports`. Internal classes and markup are not a styling API.
- The package bundles every runtime dependency, so hosts run the tree InkKit tested. A dependency update is a lockfile change in a pull request ([dependencies](docs/maintainers/development.md#dependencies)).
- Keep image and file references opaque. Never infer a storage path, fetch from the network or export a private display URL.
- Everything runs offline from one bundled page. Prefer maintained libraries that bundle offline and do not rewrite source. Only the main entry (`src/index.ts`, through `src/pele.ts`) registers Pele and DOMPurify; the `core` entry must bundle without either.
- A failed operation changes nothing and reports an `InkKitError` with a documented code. A failed snapshot is never an unchanged document.
- Ordinary copy is readable text and semantic HTML. Markdown source is an explicit operation.

## Verification

Choose checks from the changed behavior with the table in [bounded verification](docs/maintainers/development.md#bounded-verification). Report omitted checks, and keep local, hosted CI, `WKWebView` and consumer-app evidence distinct, because one does not establish another. The [native runner](scripts/interop/README.md) documents its build and run recipe.

## Conventions

- Public-facing prose uses **InkKit**. Keep package names and API identifiers such as `InkKitEditor` and `InkKitError` unchanged. Use the [brand assets and palette](docs/images/brand/README.md).
- `site/` is the documentation site at inkkit.withmarfa.com. Before you change it, read [`site/AGENTS.md`](site/AGENTS.md). Maintainer guides live in `docs/maintainers/` and release notes in `docs/releases/`. Give each fact one page and link to it from others.
- Repository prose follows the Google developer documentation style guide, in American English. Code comments follow [Comments](#comments).
- No personal details in the repository: no absolute paths, account names, or a real person's address or machine as test data or an example.
- A behavior change needs a regression test that fails without it, through the public facade, including failure and untidy input: CRLF, unusual list markers, Unicode, composition, stale generations.
- A public API change updates its doc comments, and any site page that describes it, in the same pull request. `pnpm test:docs`, after `pnpm build`, finds a missing doc comment or error code and a sample that stops type-checking.
- A performance claim cites a measurement: command, machine, document and before and after medians. Record lasting results in `docs/maintainers/performance.md`.
- Use feature branches and scoped Conventional Commits, and preserve unrelated changes.
- `main` takes squash-merged pull requests with passing CI and resolved conversations. WithMarfa's merge rules for agents, not this repository, decide when the merging agent may merge without waiting for CI; the pull request says which rule applies.
- CI uses GitHub-hosted runners only, because the repository is public.
- Change the version or push a tag only in an authorized release. Releases use patch increments within the current minor version. A minor or major increment needs an explicit instruction naming the target version; general implementation or release approval does not authorize it.
- Adopting a release in a host is separate work in that host's repository, after publication. Temporary `file:` dependencies never reach a host's merged lockfile.
- Issues, labels and pull requests follow WithMarfa's GitHub rules. There is no project board, and a release milestone exists only while a release is called. Record a decision on its GitHub issue.

## Comments

The code is the source of truth. A comment says only what the code cannot, and when in doubt, it goes.

A comment stays for these reasons only, each in as few lines as it needs:

1. **A constraint from outside:** browser or WebKit behavior, ProseMirror, Milkdown or micromark, CommonMark or GFM, RTF or an Apple framework. Check the claim for the version in `pnpm-lock.yaml` or the SDK in use before you write it (the package source, the spec, the bug tracker or a quick test), and name the version or link the source. A claim that cannot be settled cheaply is not written, unless it guards working code. Then one line says what not to replace that code with, and the claim goes to an issue.
2. **A trap the code cannot carry:** an ordering, a race, a guard, a wait or a fallback that a competent agent reading only the code would "fix" and break. Try a name, a type, an assertion or a test first; for the dialect and preservation traps under Code Review Rules, prefer a test. In tests, this includes why a wait, a fixed clock or a skipped engine is needed, and the witness of a test that asserts absence.
3. **TSDoc on the public facade and DocC on the `InkKitRTF` package:** what a host needs, as a one-line summary, then a refusal, an error code or a non-obvious condition. Not how InkKit does it. Every export, and each member a host calls or implements, has one. Internal items get no doc comment; a trap there is a plain `//` line.
4. **A comment a tool requires,** such as a lint or `@ts-expect-error` reason, or a license header.

Everything else has a better home: a type, an assertion or a test for what must stay true; the facade's doc comments and the site for what a host can rely on; the issue for why it was built and what is left; the pull request for how a change was made and a reviewer's question; this file or `docs/maintainers/` for a convention or trap across the repository.

So never: narration or restating, history ("previously", "no longer", "used to"), our issue numbers, people, `TODO` or `FIXME` (file an issue), a paragraph where one line does, or text repeated between a type and its members. Never edit a generated file, such as `site/src/routeTree.gen.ts`, by hand.

The `check` job runs `scripts/check-comments.mjs`, which fails on some of these in added lines, such as an issue number or a doc paragraph of more than four lines. It cannot catch everything this section bans, so review holds the rest.

## Code Review Rules

Report problems that a host or a person would meet: changed source, unsafe import, a broken public contract or missing evidence. Leave formatting, lint and type errors to CI, and do not ask for refactors or naming changes.

### Source preservation

- Flag a change that can alter bytes of an unedited document, bytes outside the edited block, or unsupported syntax. The safe path parses the rebuilt source again; a mismatch rejects the edit with `preservation` and leaves the document, revision and history unchanged.
- Flag a new syntax or editing path without a test that saves, reopens and compares the bytes.
- Flag new syntax in `src/dialect.ts` that can span blocks or change how other blocks read, as link definitions, HTML and `%%` comments do, unless `localEdits` and `regions` in `src/preserve.ts` keep text holding it on the whole-document path. Those paths validate an edit by reading only the changed blocks and their neighbors.

### Import safety

- Flag HTML paste or drop that inserts content without `importableSlice` in `src/html-import.ts`. HTML import keeps only what reads back as the same structure in GitHub Flavored Markdown, strict CommonMark and CommonMark without raw HTML, with no refused link address. The safe path imports the simpler form. Markdown and plain-text paste keep their text as authored and are exempt.
- Flag a scheme added to `src/link-safety.ts`, a loosened diagram check in `src/diagram-validation.ts` or `src/pele.ts`, or any path that executes pasted or authored HTML.

### Boundary and public API

- Flag app names, storage paths, network access, `window.webkit` or a private display URL in `src/` or in exported output. Flag an import of `pele` or `dompurify` reachable from `src/core.ts`.
- Flag a change to the exports, options, adapter types, events, error codes, labels or tokens without matching doc comments and site pages, and a removal or rename without migration notes for current hosts.
- Flag a new failure reported to the host as a plain `Error` instead of an `InkKitError` code.

### Evidence

- Flag a behavior change without a regression test, and a performance claim without a measurement.
- Flag a claim that browser WebKit or a fixture host proves `WKWebView` or app behavior.

### Comments

- Flag a comment that [Comments](#comments) bans, and an explanation added to answer a review: the answer belongs in the pull request. Flag a cut comment that guarded a trap or an outside constraint, or a public doc that loses a refusal or condition a host needs.
