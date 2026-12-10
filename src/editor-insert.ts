import type { EditorView } from '@milkdown/kit/prose/view'
import { closeHistory } from '@milkdown/kit/prose/history'
import {
  Fragment,
  Slice,
  type Node as ProseNode,
  type ResolvedPos,
  type Schema,
} from '@milkdown/kit/prose/model'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { ImageInsertion } from './editor-host-input'
import type { ClientPoint } from './types'
import { literalTextNodes } from './literal-text'
import { hiddenCommentExit, insertAfterHiddenComment } from './hidden-comments'
import { replacementMarks } from './text-input'
import { htmlBreakAt } from './hard-break'
import { imagePlacement } from './image-blocks'
import { blockDropRange } from './drop-placement'

const containers = ['list_item', 'bullet_list', 'ordered_list', 'blockquote']

function lastInDocument($pos: ResolvedPos): boolean {
  for (let depth = 0; depth < $pos.depth; depth++) {
    const node = $pos.node(depth)
    if (
      (depth > 0 && !containers.includes(node.type.name)) ||
      $pos.indexAfter(depth) !== node.childCount
    )
      return false
  }
  return true
}

export function insertPlainText(
  view: EditorView,
  text: string,
  pasted = false,
): void {
  const inHiddenComment = hiddenCommentExit(view.state) !== undefined
  if (view.state.selection.$from.parent.type.spec.code && !inHiddenComment) {
    view.dispatch(
      view.state.tr.insertText(text.replace(/\r\n?/g, '\n')).scrollIntoView(),
    )
  } else {
    const { schema } = view.state
    const { from, to } = view.state.selection
    const marks = replacementMarks(view.state, from, to)
    const isHTML = !inHiddenComment && htmlBreakAt(view.state.selection.$from)
    const lines = text.replace(/\r\n?/g, '\n').split('\n')
    const children = literalTextNodes(schema, text, marks, isHTML)
    if (!children.length) {
      view.dispatch(view.state.tr.deleteSelection())
      return
    }
    const { $to } = view.state.selection
    const endsParagraph =
      pasted &&
      !inHiddenComment &&
      !isHTML &&
      lines.length > 1 &&
      lines[lines.length - 1] === '' &&
      $to.parent.type === schema.nodes.paragraph &&
      $to.parentOffset === $to.parent.content.size &&
      lastInDocument($to)
    // A line break that ends a paragraph does not survive saving, so at the end of the document the final one starts an empty paragraph.
    const paragraph = schema.nodes.paragraph!.create(
      null,
      endsParagraph ? children.slice(0, -1) : children,
    )
    const content = endsParagraph
      ? Fragment.from([paragraph, schema.nodes.paragraph!.create()])
      : Fragment.from(paragraph)
    const transaction = inHiddenComment
      ? insertAfterHiddenComment(view.state, content)
      : view.state.tr
          .replaceSelection(new Slice(content, 1, 1))
          .scrollIntoView()
    if (!transaction) return
    const isolated = lines.length > 1
    view.dispatch(isolated ? closeHistory(transaction) : transaction)
    if (isolated)
      view.dispatch(closeHistory(view.state.tr).setMeta('addToHistory', false))
  }
}

export function insertNativeText(view: EditorView, text: string): boolean {
  if (view.composing) return false
  const { from, to } = view.state.selection
  const transaction = () => view.state.tr.insertText(text, from, to)
  if (
    !view.someProp('handleTextInput', (handler) =>
      handler(view, from, to, text, transaction),
    )
  ) {
    view.dispatch(transaction().scrollIntoView())
  }
  return true
}

export function insertPaths(
  view: EditorView,
  paths: string[],
  point: ClientPoint,
): void {
  const { schema } = view.state
  insertBlocks(
    view,
    paths.map((path) =>
      schema.nodes.paragraph!.create(null, schema.text(path)),
    ),
    point,
  )
}

export function insertImages(
  view: EditorView,
  images: ImageInsertion[],
  point: ClientPoint | undefined,
  focus: () => void,
): boolean {
  const placement = point ? undefined : imagePlacement(view.state)
  if (placement?.kind === 'inline') {
    insertInlineImages(view, images)
    return true
  }
  const blocks = imageBlocks(view.state.schema, images)
  if (point) {
    insertBlocks(view, blocks, point)
    focus()
    return true
  }
  const tr =
    placement?.kind === 'after'
      ? view.state.tr.insert(placement.pos, blocks)
      : view.state.tr.replaceSelection(
          new Slice(Fragment.fromArray(blocks), 0, 0),
        )
  const last = blocks.at(-1)!.firstChild
  let after: number | undefined
  tr.doc.descendants((node, pos) => {
    if (node === last) after = pos + node.nodeSize
    return after == null
  })
  if (after != null) tr.setSelection(TextSelection.create(tr.doc, after))
  view.dispatch(tr.scrollIntoView())
  return true
}

export function appendImages(
  view: EditorView,
  images: ImageInsertion[],
  currentText: () => string,
): boolean {
  const { doc, tr } = view.state
  const blocks = imageBlocks(view.state.schema, images)
  // An empty document is one empty paragraph, which would save as `<br />` ahead of the images.
  const empty =
    doc.childCount === 1 &&
    doc.firstChild!.type.name === 'paragraph' &&
    doc.firstChild!.content.size === 0 &&
    currentText().trim() === ''
  if (empty) tr.replaceWith(0, doc.content.size, blocks)
  else tr.insert(doc.content.size, blocks)
  // A step of its own, so neither earlier nor later typing joins it.
  view.dispatch(closeHistory(tr))
  view.dispatch(closeHistory(view.state.tr).setMeta('addToHistory', false))
  return true
}

function imageBlocks(schema: Schema, images: ImageInsertion[]): ProseNode[] {
  return images.map((image) =>
    schema.nodes.paragraph!.create(
      null,
      schema.nodes.image!.create({
        src: image.reference,
        alt: image.alt,
        title: image.title ?? '',
      }),
    ),
  )
}

// A space beside an image in a table cell is saved as `&#x20;`, so the images sit together.
function insertInlineImages(view: EditorView, images: ImageInsertion[]): void {
  const { state } = view
  const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, ' ')
  const nodes = images.map((image) =>
    state.schema.nodes.image!.create({
      src: image.reference,
      alt: oneLine(image.alt),
      title: oneLine(image.title ?? ''),
    }),
  )
  const { from, to } = state.selection
  const tr = state.tr.replaceWith(from, to, nodes)
  tr.setSelection(TextSelection.create(tr.doc, from + nodes.length))
  view.dispatch(tr.scrollIntoView())
}

function insertBlocks(
  view: EditorView,
  blocks: ProseNode[],
  point: ClientPoint,
): void {
  const { from: at, to } = blockDropRange(view, point.clientX, point.clientY)
  const tr = view.state.tr.replaceWith(at, to, blocks)
  const end = at + blocks.reduce((size, node) => size + node.nodeSize, 0) - 1
  view.dispatch(
    tr.setSelection(TextSelection.create(tr.doc, end)).scrollIntoView(),
  )
}
