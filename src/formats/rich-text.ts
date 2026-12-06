import { editorViewCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import { Slice } from '@milkdown/kit/prose/model'
import { clipboardContent, clipboardText } from '../clipboard'
import { printableMarkdown } from '../print'
import { editorLabels } from '../labels'
import { richTextFromText, richTextText, tableFits } from './rich-text-model'
import { richTextPaste } from './rich-text-import'
import {
  inLink,
  linkedUnderlines,
  proseToRichText,
  richTextAllows,
  richTextToProse,
} from './rich-text-prose'
import type { FormatHandler, FormatSource } from './types'

function source(ctx: Ctx, text: string): FormatSource {
  const { schema } = ctx.get(editorViewCtx).state
  const document = richTextFromText(text)
  // A document of one empty paragraph and an empty one look the same in the editor; each saves as it loaded.
  const emptyAsNone = document.blocks.length === 0
  return {
    baseline: richTextToProse(schema, document),
    serialize: (doc) => richTextText(proseToRichText(doc, emptyAsNone)),
  }
}

/** The editor holds the canonical JSON as the document's text. `test/formats/boundary.test.ts` checks that it imports no Markdown parsing or preservation. */
export const richTextFormat: FormatHandler = {
  format: 'rtf',
  promise: 'structure',
  literalOnly: false,
  sourceMode: false,
  formattedLabel: 'richTextEditor',
  literalLabel: 'sourceEditor',
  headings: false,
  nativeCopy: false,
  keepsInsertedLineEndings: false,
  markdownInput: false,
  load: source,
  parse: source,
  pendingExport: () => undefined,
  literalPaste: (input) => input.text,
  richText: {
    allows: richTextAllows,
    tableFits,
    linkedUnderlines,
    inLink,
    paste: richTextPaste,
    copy(state, linkSchemes, labels) {
      const content = state.selection.content().content
      return clipboardContent(content, state.schema, linkSchemes, labels)
    },
  },
  async print({ doc, signal, output }) {
    return printableMarkdown(
      doc.content,
      output.ctx().get(editorViewCtx).state.schema,
      undefined,
      output.context(),
      undefined,
      signal,
      undefined,
      undefined,
      editorLabels(output.ctx()),
    )
  },
  async clipboard({ all, version, output, assertCurrent }) {
    const { state } = output.ctx().get(editorViewCtx)
    const slice = all
      ? new Slice(state.doc.content, 0, 0)
      : state.selection.content()
    const content = slice.content
    const markdown = output.richTextMarkdown(slice)
    const { html } = clipboardContent(
      content,
      state.schema,
      output.linkSchemes(),
      editorLabels(output.ctx()),
    )
    const text = clipboardText(
      content,
      undefined,
      undefined,
      editorLabels(output.ctx()),
    )
    assertCurrent()
    return { ...version, text, html, markdown, images: [], diagrams: [] }
  },
}
