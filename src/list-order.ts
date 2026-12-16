import {
  bulletListSchema,
  listItemSchema,
  orderedListSchema,
} from '@milkdown/kit/preset/commonmark'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { $prose } from '@milkdown/kit/utils'

// Replaces preset-commonmark 7.22.3's `syncListOrderPlugin`, which walks the whole document on every transaction. Its numbering and bullet-to-ordered conversion are kept; the walk runs only after a document change, and after one the preset skips (a history transaction, or one with its own meta), at the next transaction that it would not skip.
export const listOrder = $prose((ctx) => {
  let stale = false
  return new Plugin({
    key: new PluginKey('MILKDOWN_KEEP_LIST_ORDER'),
    appendTransaction(transactions, _previous, state) {
      const changed = transactions.some((tr) => tr.docChanged)
      if (
        transactions.some(
          (tr) => tr.getMeta('addToHistory') === false || !tr.isGeneric,
        )
      ) {
        stale ||= changed
        return null
      }
      if (!changed && !stale) return null
      stale = false
      const orderedListType = orderedListSchema.type(ctx)
      const bulletListType = bulletListSchema.type(ctx)
      const listItemType = listItemSchema.type(ctx)
      let tr = state.tr
      let needDispatch = false
      state.doc.descendants((node, pos, parent, index) => {
        if (node.type === bulletListType) {
          const base = node.maybeChild(0)
          if (
            base?.type === listItemType &&
            base.attrs.listType === 'ordered'
          ) {
            needDispatch = true
            tr.setNodeMarkup(pos, orderedListType, { spread: true })
            node.descendants((child, offset, _parent, index) => {
              if (child.type === listItemType) {
                const attrs = { ...child.attrs }
                if (relabel(attrs, index))
                  tr = tr.setNodeMarkup(pos + 1 + offset, undefined, attrs)
              }
              return false
            })
          }
        } else if (
          node.type === listItemType &&
          parent?.type === orderedListType
        ) {
          const attrs = { ...node.attrs }
          let updated = false
          if (attrs.listType !== 'ordered') {
            attrs.listType = 'ordered'
            updated = true
          }
          if (parent.maybeChild(0))
            updated = relabel(attrs, index, parent.attrs.order ?? 1)
          if (updated) {
            tr = tr.setNodeMarkup(pos, undefined, attrs)
            needDispatch = true
          }
        }
      })
      return needDispatch ? tr.setMeta('addToHistory', false) : null
    },
  })
})

function relabel(attrs: Record<string, unknown>, index: number, order = 1) {
  const label = `${index + order}.`
  if (attrs.label === label) return false
  attrs.label = label
  return true
}
