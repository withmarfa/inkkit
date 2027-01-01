// Writes the API reference from the built type definitions; with `--check` it fails on an undocumented export or member, a missing code, or an ungrouped token or label.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { API, SymbolFlags } from 'typescript/sync'
import { SyntaxKind } from 'typescript/ast'

const site = resolve(import.meta.dirname, '..')
const root = resolve(site, '..')
const out = resolve(site, 'generated/reference')

const fullyDocumented = new Set([
  'InkKitEditor',
  'EditorOptions',
  'EditorEvents',
  'ImageAdapter',
  'FileAdapter',
  'WikiLinkAdapter',
  'FindSession',
])

const isPrivate = (member) =>
  member.kind === SyntaxKind.Constructor ||
  member.modifiers?.some((m) =>
    [SyntaxKind.PrivateKeyword, SyntaxKind.ProtectedKeyword].includes(m.kind),
  ) ||
  member.name?.kind === SyntaxKind.PrivateIdentifier

function docOf(node) {
  const match = node.getFullText().match(/^\s*\/\*\*([\s\S]*?)\*\//)
  if (!match) return undefined
  return match[1]
    .split('\n')
    .map((line) => line.replace(/^\s*\* ?/, '').trimEnd())
    .join('\n')
    .trim()
    .replace(/\n(?!\n)/g, ' ')
}

function codeOf(node) {
  return node
    .getText()
    .replace(/^export (declare )?/, '')
    .replace(/^declare /, '')
}

function dedent(text) {
  const lines = text.split('\n')
  const indents = lines
    .slice(1)
    .filter((line) => line.trim())
    .map((line) => line.match(/^ */)[0].length)
  const cut = indents.length ? Math.min(...indents) : 0
  return [lines[0], ...lines.slice(1).map((line) => line.slice(cut))].join('\n')
}

function declarationText(node) {
  if (!node.members) return codeOf(node)
  const full = node.getSourceFile().text
  let text = ''
  let cursor = node.getStart()
  for (const member of node.members) {
    if (!isPrivate(member)) continue
    text += full.slice(cursor, member.pos)
    cursor = member.end
  }
  text += full.slice(cursor, node.end)
  return text.replace(/^export (declare )?/, '').replace(/\n\s*\n/g, '\n')
}

function load() {
  const api = new API({ cwd: root })
  const config = resolve(site, 'scripts/api-tsconfig.json')
  const snapshot = api.createSnapshot({ openProjects: [config] })
  try {
    const project = snapshot.getConfiguredProject(config)
    const source = project.program.getSourceFile(
      resolve(root, 'dist/index.d.ts'),
    )
    if (!source)
      throw new Error('Run `pnpm build` first: dist/index.d.ts is missing.')
    const exports = project.checker.getExportsOfModule(
      project.checker.getSymbolAtLocation(source),
    )
    return exports.map((symbol) => {
      const target =
        symbol.flags & SymbolFlags.Alias
          ? project.checker.getAliasedSymbol(symbol)
          : symbol
      const node = target.declarations[0].resolve(project)
      const members = []
      for (const member of node.members ?? []) {
        if (isPrivate(member)) continue
        const name = member.name.getText()
        const code = dedent(member.getText())
        const seen = members.find((m) => m.name === name)
        if (seen) {
          seen.code += `\n${code}`
          seen.doc ??= docOf(member)
        } else members.push({ name, doc: docOf(member), code })
      }
      return {
        name: symbol.name,
        file: node.getSourceFile().fileName.split('/').pop(),
        kind: SyntaxKind[node.kind],
        doc: docOf(node),
        code: dedent(declarationText(node)),
        members,
      }
    })
  } finally {
    snapshot.dispose()
    api.close()
  }
}

function problems(entries) {
  const found = []
  for (const entry of entries) {
    if (!entry.doc) found.push(`${entry.name} has no doc comment`)
    if (fullyDocumented.has(entry.name))
      for (const member of entry.members)
        if (!member.doc)
          found.push(`${entry.name}.${member.name} has no doc comment`)
  }
  const closedLists = [
    ['editorErrorCodes', 'content/docs/reference/errors.mdx'],
    ['formatLossCodes', 'content/docs/reference/markdown.mdx'],
  ]
  const types = readFileSync(resolve(root, 'src/types.ts'), 'utf8')
  for (const [list, page] of closedLists) {
    const body = types.match(new RegExp(`${list} = \\[([\\s\\S]*?)\\]`))?.[1]
    if (!body) throw new Error(`src/types.ts has no ${list}`)
    const text = readFileSync(resolve(site, page), 'utf8')
    for (const [, code] of body.matchAll(/'([^']+)'/g))
      if (!text.includes(`\`${code}\``))
        found.push(`${page} leaves out \`${code}\``)
  }
  return found
}

const fence = (code) => `\`\`\`ts\n${code}\n\`\`\``

const editorGroups = [
  {
    title: 'Lifecycle',
    about: 'Create the editor, move focus in and out, and release it.',
    members: [
      'mount',
      'destroy',
      'focus',
      'blur',
      'setHostActive',
      'editable',
      'setEditable',
    ],
  },
  {
    title: 'Loading and saving',
    about:
      'Put a document in, read it back, and turn it into other formats or print.',
    members: [
      'loadDocument',
      'reloadDocument',
      'snapshot',
      'formats',
      'convertDocument',
      'portableSnapshot',
      'printableSnapshot',
    ],
  },
  {
    title: 'Editing',
    about:
      'Switch between formatted and source editing, pass on native typing, and undo.',
    members: [
      'editingMode',
      'setEditingMode',
      'replaceSource',
      'insertText',
      'keyDown',
      'undo',
      'redo',
      'discardUndone',
      'moveBlock',
    ],
  },
  {
    title: 'Commands',
    about: 'What your toolbar, menus and shortcuts read and run.',
    members: [
      'commandState',
      'format',
      'table',
      'setKeymap',
      'setSlashMenuEnabled',
    ],
  },
  {
    title: 'Clipboard, drops and images',
    about:
      'Copy and paste through the native clipboard, and insert files and images.',
    members: [
      'clipboardSnapshot',
      'paste',
      'pasteAsPlainText',
      'cancelPendingImports',
      'insertPaths',
      'insertImages',
      'appendImages',
    ],
  },
  {
    title: 'Footnotes and references',
    about: 'Footnotes, link definitions, and wiki links and file embeds.',
    members: [
      'insertFootnote',
      'navigateFootnote',
      'editReferenceDefinition',
      'refreshReferences',
    ],
  },
  {
    title: 'Find and outline',
    about: 'Search the document, replace matches, and move between headings.',
    members: [
      'find',
      'replace',
      'replaceAll',
      'searchMatches',
      'findSession',
      'headings',
      'navigateHeading',
    ],
  },
  {
    title: 'Text ranges and the viewport',
    about:
      'Read and change the readable text by range, and measure where it is on screen.',
    members: [
      'textSnapshot',
      'selectTextRange',
      'replaceTextRange',
      'textRangesRects',
      'visibleTextRanges',
      'revealTextRange',
      'setViewport',
      'viewport',
    ],
  },
  {
    title: 'Display and input',
    about: 'How the formatted surface looks and how typing behaves.',
    members: [
      'setDisplayPreferences',
      'setTextInputPreferences',
      'setCommentsVisible',
    ],
  },
  {
    title: 'Diagnostics',
    about: 'Local tracing that holds no document content.',
    members: ['setDiagnosticsEnabled', 'diagnosticReport'],
  },
]

function signature(code) {
  const declarations = code
    .split(/\n(?=(?:static |get |set )?[A-Za-z_$][\w$]*[<(])/)
    .map((part) =>
      part
        .replace(/;\s*$/, '')
        .replace(/\s+/g, ' ')
        .replace(/; \}/g, ' }')
        .trim(),
    )
  return fence(declarations.map(wrapParameters).join('\n'))
}

function wrapParameters(declaration) {
  if (declaration.length <= 72) return declaration
  let depth = 0
  let open = -1
  const breaks = []
  for (let i = 0; i < declaration.length; i++) {
    const char = declaration[i]
    if ('(<{['.includes(char)) {
      if (char === '(' && depth === 0 && open < 0) open = i
      depth++
    } else if (')>}]'.includes(char) && declaration[i - 1] !== '=') {
      depth--
      if (char === ')' && depth === 0 && open >= 0) {
        breaks.push(i)
        break
      }
    } else if (char === ',' && depth === 1 && open >= 0) breaks.push(i)
  }
  if (open < 0 || breaks.length === 0) return declaration
  const close = breaks.pop()
  const parameters = []
  let start = open + 1
  for (const at of [...breaks, close]) {
    parameters.push(declaration.slice(start, at).trim())
    start = at + 1
  }
  return `${declaration.slice(0, open + 1)}\n${parameters.map((p) => `  ${p},`).join('\n')}\n${declaration.slice(close)}`
}

function editorPage(entries) {
  const editor = entries.find((entry) => entry.name === 'InkKitEditor')
  const byName = new Map(editor.members.map((member) => [member.name, member]))
  const placed = new Set()
  const parts = []
  for (const group of editorGroups) {
    parts.push(`## ${group.title}\n\n${group.about}`)
    for (const name of group.members) {
      const member = byName.get(name)
      if (!member) {
        found.push(
          `The editor group "${group.title}" in site/scripts/reference.mjs names ${name}, which InkKitEditor doesn't have`,
        )
        continue
      }
      placed.add(name)
      parts.push(
        `### \`${name}\`\n\n${signature(member.code)}\n\n${member.doc ?? ''}`.trim(),
      )
    }
  }
  for (const member of editor.members)
    if (!placed.has(member.name))
      found.push(
        `InkKitEditor.${member.name} is in no group in site/scripts/reference.mjs`,
      )
  for (const name of ['EditorOptions', 'EditorEvents']) {
    const entry = entries.find((e) => e.name === name)
    parts.push(`## ${name}\n\n${entry.doc}\n\n${fence(entry.code)}`)
  }
  return parts.join('\n\n') + '\n'
}

function typesPage(entries) {
  const skip = new Set(['InkKitEditor', 'EditorOptions', 'EditorEvents'])
  const parts = []
  for (const entry of entries) {
    if (skip.has(entry.name)) continue
    parts.push(`## ${entry.name}\n\n${entry.doc ?? ''}\n\n${fence(entry.code)}`)
  }
  return parts.join('\n\n') + '\n'
}
const tokenGroups = [
  {
    title: 'Colors',
    about:
      'The text, background and accent, which most other colors follow, and the background of highlighted text.',
    match:
      /^--inkkit-(accent-color|text-color|muted-color|background-color|rule-color|color-scheme|highlight-background)$/,
  },
  {
    title: 'Text and fonts',
    about: 'Typefaces, sizes and the spacing of lines and paragraphs.',
    match:
      /^--inkkit-(font-|line-height|monospace-font|paragraph-spacing|script-size|subscript-|superscript-|underline-)/,
  },
  {
    title: 'Spacing and layout',
    about: 'The width of the writing column and the space around it.',
    match: /^--inkkit-(padding-|reading-width|column-inset|min-height)/,
  },
  {
    title: 'Quotes and tasks',
    about: "A quote's rule and a task's checkbox.",
    match: /^--inkkit-(quote-|checkbox-)/,
  },
  {
    title: 'Code',
    about:
      'Code blocks and inline code, with the colors of highlighted syntax.',
    match: /^--inkkit-code-/,
  },
  {
    title: 'Tables',
    about:
      "The table block, its header row, and the grips that open a row's or column's controls.",
    match: /^--inkkit-table-/,
  },
  {
    title: 'Diagrams',
    about: 'Mermaid previews, which only the full entry draws.',
    match: /^--inkkit-diagram-/,
  },
  {
    title: 'Links',
    about:
      'Links, how they look when they can open, and the hint that says how to open one.',
    match: /^--inkkit-link-/,
  },
  {
    title: 'Wiki links',
    about:
      'Wiki links, found and missing, and their icon. They follow the accent color, not the link tokens.',
    match: /^--inkkit-wiki-link-/,
  },
  {
    title: 'File placeholders',
    about:
      "A file your `FileAdapter` presents with `appearance: 'placeholder'`: one quiet line, with a button when it has an `action`.",
    match: /^--inkkit-file-placeholder-/,
  },
  {
    title: 'Menus',
    about:
      'The suggestion list that the slash menu and wiki links share. The link hint takes its colors too.',
    match: /^--inkkit-menu-/,
  },
  {
    title: 'Focus and selection',
    about:
      'Focus rings, the selection, and the line that shows where a dragged block lands.',
    match:
      /^--inkkit-(focus-|surface-focus-|selection-background|inactive-selection-background|drop-indicator-color)/,
  },
]

const labelGroups = [
  {
    title: 'Editing surfaces',
    about:
      'The accessible name of each surface, and the text an empty document shows.',
    match:
      /^(formattedEditor|richTextEditor|plainTextEditor|sourceEditor|placeholder)$/,
  },
  {
    title: 'Slash menu and suggestions',
    about:
      'The list that opens after `/` or `[[`, and the blocks the slash menu offers.',
    match: /^(suggestions|slash)/,
  },
  {
    title: 'Code blocks',
    about: "A code block's controls and its language picker.",
    match: /^(code|copyCode$)/,
  },
  {
    title: 'Tables',
    about: "The table's row and column controls.",
    match: /^table/,
  },
  {
    title: 'Callouts and headings',
    about: 'The buttons that fold a callout or a section.',
    match: /^(expandCallout|collapseCallout|foldHeading|unfoldHeading)$/,
  },
  {
    title: 'Files and images',
    about:
      'File cards, image resizing, and the text copies and prints write for files and images.',
    match: /^(file|image)/,
  },
  {
    title: 'Links',
    about: 'A missing wiki link, and the hint under a link that opens.',
    match: /^(wiki|link)/,
  },
  {
    title: 'Other blocks',
    about:
      'Tasks, diagrams, footnotes, comments, kept Markdown and front matter.',
    match:
      /^(taskCheckbox|diagram|printedDiagram|footnote|comment|preservedMarkdown|frontMatter|editFrontMatter)/,
  },
]

const cell = (text) => text.replace(/\|/g, '\\|')

const tableRow = (cells) => `| ${cells.join(' | ')} |`

// A row lands in the first group whose pattern matches its name, so the order of groups matters.
function groupedPage(kind, groups, rows, header) {
  const sorted = groups.map((group) => ({ ...group, rows: [] }))
  const other = { title: 'Other', about: '', rows: [] }
  for (const row of rows) {
    const group = sorted.find((g) => g.match.test(row.name)) ?? other
    group.rows.push(row)
  }
  for (const row of other.rows)
    found.push(
      `${kind} ${row.name} is in no group in site/scripts/reference.mjs`,
    )
  for (const group of sorted)
    if (!group.rows.length)
      found.push(
        `The ${kind} group "${group.title}" in site/scripts/reference.mjs holds nothing`,
      )
  return (
    [...sorted, other]
      .filter((group) => group.rows.length)
      .map((group) => {
        const kept = header
          .map((_, i) => i)
          .filter((i) => i < 2 || group.rows.some((row) => row.cells[i]))
        const pick = (cells) => kept.map((i) => cells[i])
        return [
          `## ${group.title}`,
          ...(group.about ? ['', group.about] : []),
          '',
          tableRow(pick(header)),
          tableRow(kept.map(() => '---')),
          ...group.rows.map((row) => tableRow(pick(row.cells))),
        ].join('\n')
      })
      .join('\n\n') + '\n'
  )
}

function labelsPage(entries) {
  const docs = new Map(
    entries
      .find((entry) => entry.name === 'EditorLabels')
      .members.map((member) => [member.name, member.doc]),
  )
  const source = readFileSync(resolve(root, 'src/labels.ts'), 'utf8')
  const body = source.match(/defaultLabels[^{]*\{([\s\S]*?)\n\}/)[1]
  const rows = [...body.matchAll(/^\s+(\w+):\s*([\s\S]*?),?$/gm)].map(
    ([, name, value]) => {
      const literal = value.match(/^'([^']*)'$/)?.[1]
      const shown =
        literal === undefined
          ? `\`${cell(value)}\``
          : cell(literal.replace(/[\\`*_[\]<]/g, '\\$&'))
      return {
        name,
        cells: [
          `\`${name}\``,
          shown,
          cell((docs.get(name) ?? '').replace(/\s+/g, ' ')),
        ],
      }
    },
  )
  return groupedPage('Label', labelGroups, rows, ['Label', 'Default', 'Notes'])
}

function shortenTokenRefs(value) {
  let out = ''
  let i = 0
  while (i < value.length) {
    const match = /^var\(\s*(--inkkit-[a-z0-9-]+)\s*,/.exec(value.slice(i))
    if (!match) {
      out += value[i++]
      continue
    }
    let depth = 1
    let j = i + match[0].length
    for (; j < value.length && depth; j++)
      if (value[j] === '(') depth++
      else if (value[j] === ')') depth--
    out += `var(${match[1]})`
    i = j
  }
  return out.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')')
}

function stylingPage() {
  const css = readFileSync(resolve(root, 'src/style.css'), 'utf8')
  const tokens = new Map()
  for (const match of css.matchAll(/var\(\s*(--inkkit-[a-z0-9-]+)\s*(,)?/g)) {
    const [, name, comma] = match
    if (tokens.has(name)) continue
    let fallback = ''
    if (comma) {
      let depth = 1
      let i = match.index + match[0].length
      const start = i
      for (; i < css.length && depth; i++)
        if (css[i] === '(') depth++
        else if (css[i] === ')') depth--
      fallback = css
        .slice(start, i - 1)
        .replace(/\s+/g, ' ')
        .trim()
    }
    tokens.set(name, fallback)
  }
  const privateValue = (name) =>
    css
      .match(new RegExp(`${name}:\\s*([^;]+);`))?.[1]
      .replace(/\s+/g, ' ')
      .trim()
  const resolvePrivate = (value, depth = 0) =>
    depth > 3
      ? value
      : value.replace(/var\((--_inkkit-[a-z0-9-]+)\)/g, (whole, name) => {
          const found = privateValue(name)
          return found ? resolvePrivate(found, depth + 1) : whole
        })
  const rows = [...tokens]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, raw]) => {
      const fallback = shortenTokenRefs(resolvePrivate(raw))
      const value = fallback ? `\`${cell(fallback)}\`` : 'None'
      return { name, cells: [`\`${name}\``, value] }
    })
  return groupedPage('Token', tokenGroups, rows, ['Token', 'Default'])
}

const entries = load()
const found = problems(entries)
const styling = stylingPage()
const labels = labelsPage(entries)
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
writeFileSync(resolve(out, 'editor.md'), editorPage(entries))
writeFileSync(resolve(out, 'types.md'), typesPage(entries))
writeFileSync(resolve(out, 'styling.md'), styling)
writeFileSync(resolve(out, 'labels.md'), labels)
if (found.length) {
  console.error(found.join('\n'))
  if (process.argv.includes('--check')) process.exitCode = 1
}
