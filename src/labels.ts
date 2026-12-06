import type { Ctx } from '@milkdown/kit/ctx'
import { $ctx } from '@milkdown/kit/utils'
import { mac } from './modifier'
import type { EditorLabels } from './types'

/** Labels with every optional key filled in by InkKit's English. */
export type ResolvedLabels = Readonly<Required<EditorLabels>>

/** Fills `{name}` placeholders in a label. */
export function fillLabel(
  template: string,
  values: Readonly<Record<string, string>>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(values, name) ? values[name]! : match,
  )
}

export const defaultLabels: ResolvedLabels = {
  suggestions: 'Suggestions',
  suggestionsEmpty: 'No matches',
  suggestionsLoading: 'Loading…',
  slashHeading1: 'Heading 1',
  slashHeading2: 'Heading 2',
  slashHeading3: 'Heading 3',
  slashBulletList: 'Bulleted List',
  slashOrderedList: 'Numbered List',
  slashTaskList: 'Checklist',
  taskCheckbox: 'Task',
  slashQuote: 'Quote',
  slashCodeBlock: 'Code Block',
  slashTable: 'Table',
  slashCallout: 'Callout',
  slashDivider: 'Divider',
  slashDiagram: 'Diagram',
  slashNote: 'Note',
  slashTip: 'Tip',
  slashImportant: 'Important',
  slashWarning: 'Warning',
  slashCaution: 'Caution',

  formattedEditor: 'Formatted Markdown editor',
  richTextEditor: 'Rich text editor',
  plainTextEditor: 'Plain text editor',
  sourceEditor: 'Markdown source editor',
  placeholder: 'Start typing…',
  copyCode: 'Copy',
  codeLanguage: 'Code language',
  codeLanguageSearch: 'Search languages',
  codeWrap: 'Wrap code',
  codeAuto: 'Auto',
  codePlainText: 'Plain text',
  expandCallout: 'Expand',
  collapseCallout: 'Collapse',
  foldHeading: 'Fold section',
  unfoldHeading: 'Unfold section',
  diagramRendering: 'Rendering diagram…',
  diagramUnavailable: 'Diagram unavailable:',
  footnote: 'Footnote',
  tableAddRow: 'Add row',
  tableAddColumn: 'Add column',
  tableDeleteRow: 'Delete row',
  tableDeleteColumn: 'Delete column',
  tableAlignLeft: 'Align left',
  tableAlignCenter: 'Align center',
  tableAlignRight: 'Align right',
  tableMoveColumn: 'Move column',
  tableMoveRow: 'Move row',
  fileLoading: 'Loading file…',
  fileMissing: 'File unavailable',
  fileError: 'File could not be loaded',
  fileRetry: 'Retry',
  fileOpen: 'Open',
  filePreviewUnavailable: 'Preview unavailable',
  filePDFPreview: 'Open to view this PDF',
  imageResize: 'Resize image',
  wikiMissing: 'Link unavailable',
  linkOpenHint: mac ? '⌘-click to open' : 'Ctrl-click to open',
  comment: 'Author comment',
  preservedMarkdown: 'Preserved Markdown',
  frontMatter: 'Properties',
  editFrontMatter: 'Edit Properties',
  diagramErrorAnnouncement: 'Diagram unavailable',
  diagramRendered: 'Diagram rendered',
  diagramMenu: 'Diagram display',
  diagramViewDiagram: 'Diagram',
  diagramViewBoth: 'Both',
  diagramViewCode: 'Code',
  diagramCopyImage: 'Copy Image',
  diagramCopyCode: 'Copy Code',
  imageFallbackName: 'Image',
  imageUnavailable: '[{alt}: image unavailable]',
  diagramImageAlt: 'Mermaid diagram: {source}',
  printedDiagramAlt: 'Mermaid diagram',
  diagramNotRendered: 'This diagram could not be rendered.',
  diagramSourcePrinted: 'The source is printed below.',
  fileFallbackName: 'File',
  fileDescriptionMissing: '[File: {label} (unavailable)]',
  fileDescriptionError: '[File: {label} (error)]',
  fileDescription: '[{kind}: {label}]',
  fileKindAudio: 'Audio',
  fileKindVideo: 'Video',
  fileKindPDF: 'PDF',
  fileKindFile: 'File',
}

export const labelsCtx = $ctx<ResolvedLabels, 'inkkitLabels'>(
  defaultLabels,
  'inkkitLabels',
)

export function editorLabels(ctx: Ctx): ResolvedLabels {
  return ctx.isInjected(labelsCtx.key) ? ctx.get(labelsCtx.key) : defaultLabels
}
