import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { closeHistory } from '@milkdown/kit/prose/history'
import {
  Decoration,
  DecorationSet,
  type EditorView,
} from '@milkdown/kit/prose/view'
import { $ctx, $prose } from '@milkdown/kit/utils'
import { editorLabels } from './labels'
import { codeLanguages } from './code-languages'
import { languageFence } from './code-fences'
import { placeMenu } from './menu-placement'

const codeControlKey = new PluginKey<DecorationSet>('codeControls')

// Rebuilt only when the document or the wrap marks change, not on a selection change.
const controlCache = new WeakMap<
  ProseNode,
  { wrapped: DecorationSet; set: DecorationSet }
>()

export const codeControlCtx = $ctx<
  (operation: () => boolean) => boolean,
  'inkkitCodeControl'
>((operation) => operation(), 'inkkitCodeControl')

export function codeControlsPlugin(
  visibleRect: () => {
    top: number
    left: number
    right: number
    bottom: number
  },
) {
  return $prose(
    (ctx) =>
      new Plugin({
        key: codeControlKey,
        state: {
          init: () => DecorationSet.empty,
          apply(transaction, wrapped) {
            // setNodeMarkup replaces the boundary tokens when the language changes but retains the code content.
            let next = transaction.docChanged
              ? DecorationSet.create(
                  transaction.doc,
                  wrapped.find().flatMap((decoration) => {
                    const mapped = transaction.mapping.mapResult(
                      decoration.from + 1,
                      -1,
                    )
                    if (mapped.deletedAcross) return []
                    const inside = mapped.pos
                    const node =
                      inside > 0 ? transaction.doc.nodeAt(inside - 1) : null
                    return node?.type.name === 'code_block'
                      ? [
                          Decoration.node(
                            inside - 1,
                            inside - 1 + node.nodeSize,
                            { class: 'inkkit-code-wrapped' },
                            { wrapped: true },
                          ),
                        ]
                      : []
                  }),
                )
              : wrapped
            const toggle = transaction.getMeta(codeControlKey) as
              { position: number; wrapped: boolean } | undefined
            if (toggle) {
              const node = transaction.doc.nodeAt(toggle.position)
              if (node?.type.name === 'code_block') {
                next = next.remove(
                  next
                    .find(toggle.position, toggle.position + node.nodeSize)
                    .filter(
                      (decoration) => decoration.from === toggle.position,
                    ),
                )
                if (toggle.wrapped)
                  next = next.add(transaction.doc, [
                    Decoration.node(
                      toggle.position,
                      toggle.position + node.nodeSize,
                      { class: 'inkkit-code-wrapped' },
                      { wrapped: true },
                    ),
                  ])
              }
            }
            return next
          },
        },
        props: {
          decorations(state) {
            const wrapped =
              codeControlKey.getState(state) ?? DecorationSet.empty
            const cached = controlCache.get(state.doc)
            if (cached?.wrapped === wrapped) return cached.set
            const widgets: Decoration[] = [...wrapped.find()]
            state.doc.descendants((node, pos) => {
              if (node.type.name !== 'code_block') return true
              const language = String(node.attrs.language ?? '')
              widgets.push(
                Decoration.widget(
                  pos + 1,
                  (view, getPos) => {
                    const labels = editorLabels(ctx)
                    const wrapper = document.createElement('span')
                    wrapper.className = 'inkkit-code-controls'
                    const button = document.createElement('button')
                    button.type = 'button'
                    button.tabIndex = 0
                    button.className = 'inkkit-code-language'
                    button.textContent =
                      language === 'text' || language === 'plaintext'
                        ? labels.codePlainText
                        : (codeLanguages.find(
                            ([value]) => value === language,
                          )?.[1] ??
                          (language || labels.codeAuto))
                    button.setAttribute('aria-label', labels.codeLanguage)
                    button.setAttribute('aria-haspopup', 'dialog')
                    button.setAttribute('aria-expanded', 'false')
                    const chevron = document.createElementNS(
                      'http://www.w3.org/2000/svg',
                      'svg',
                    )
                    chevron.setAttribute('viewBox', '0 0 10 10')
                    chevron.setAttribute('aria-hidden', 'true')
                    chevron.setAttribute('focusable', 'false')
                    const path = document.createElementNS(
                      'http://www.w3.org/2000/svg',
                      'path',
                    )
                    path.setAttribute('d', 'm2 3.5 3 3 3-3')
                    chevron.append(path)
                    button.append(chevron)
                    wrapper.append(button)
                    let popup: HTMLElement | undefined
                    let restore: (() => void) | undefined
                    const close = (focus = false) => {
                      popup?.remove()
                      popup = undefined
                      restore?.()
                      restore = undefined
                      button.setAttribute('aria-expanded', 'false')
                      if (focus) button.focus()
                    }
                    button.addEventListener('mousedown', (event) =>
                      event.preventDefault(),
                    )
                    button.addEventListener('click', (event) => {
                      if (popup) {
                        close()
                        return
                      }
                      const captured = view.state.doc
                      popup = document.createElement('span')
                      popup.className = 'inkkit-code-language-menu'
                      // Text inputs match :focus-visible even after a pointer opens them; keep navigation focus local to this popup.
                      popup.dataset.inkkitInputModality =
                        event.detail === 0 ? 'keyboard' : 'pointer'
                      popup.setAttribute('role', 'dialog')
                      popup.setAttribute('aria-label', labels.codeLanguage)
                      popup.contentEditable = 'false'
                      const search = document.createElement('input')
                      search.type = 'search'
                      search.placeholder = labels.codeLanguageSearch
                      search.setAttribute(
                        'aria-label',
                        labels.codeLanguageSearch,
                      )
                      const list = document.createElement('span')
                      list.className = 'inkkit-code-language-list'
                      const searchRow = document.createElement('span')
                      searchRow.className = 'inkkit-code-language-search'
                      const wrap = document.createElement('button')
                      wrap.type = 'button'
                      wrap.tabIndex = 0
                      wrap.className = 'inkkit-code-wrap'
                      wrap.setAttribute('aria-label', labels.codeWrap)
                      wrap.title = labels.codeWrap
                      wrap.innerHTML =
                        '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 6h18M3 12h15a3 3 0 0 1 0 6h-4m2-2-2 2 2 2M3 18h4"/></svg>'
                      const isWrapped = () => {
                        const at = getPos()
                        return (
                          at != null &&
                          Boolean(
                            codeControlKey
                              .getState(view.state)
                              ?.find(at - 1, at)
                              .some((decoration) => decoration.from === at - 1),
                          )
                        )
                      }
                      wrap.setAttribute('aria-pressed', String(isWrapped()))
                      wrap.addEventListener('click', () => {
                        if (view.composing || view.state.doc !== captured)
                          return
                        const at = getPos()
                        if (at == null) return
                        view.dispatch(
                          view.state.tr
                            .setMeta(codeControlKey, {
                              position: at - 1,
                              wrapped: !isWrapped(),
                            })
                            .setMeta('addToHistory', false),
                        )
                        wrap.setAttribute('aria-pressed', String(isWrapped()))
                      })
                      searchRow.append(search, wrap)
                      popup.append(searchRow, list)
                      const choices: [string, string][] = [
                        ['', labels.codeAuto],
                        ['text', labels.codePlainText],
                        ...codeLanguages,
                      ]
                      if (
                        language &&
                        !choices.some(([value]) => value === language)
                      )
                        choices.push([language, language])
                      const render = () => {
                        list.replaceChildren()
                        for (const [value, name] of choices) {
                          if (
                            !`${value} ${name}`
                              .toLowerCase()
                              .includes(search.value.trim().toLowerCase())
                          )
                            continue
                          const option = document.createElement('button')
                          option.type = 'button'
                          option.textContent = name
                          option.setAttribute(
                            'aria-pressed',
                            String(value === language),
                          )
                          option.addEventListener('click', () => {
                            close()
                            if (view.state.doc !== captured) return
                            ctx.get(codeControlCtx.key)(() => {
                              const at = getPos()
                              if (at == null) return false
                              const position = at - 1
                              const current = view.state.doc.nodeAt(position)
                              if (current?.type.name !== 'code_block')
                                return false
                              if (value === language) {
                                view.focus()
                                return false
                              }
                              const transaction = view.state.tr.setNodeMarkup(
                                position,
                                undefined,
                                {
                                  ...current.attrs,
                                  language: value,
                                  authoredFence: languageFence(
                                    current.attrs.authoredFence,
                                    value,
                                  ),
                                },
                              )
                              view.dispatch(closeHistory(transaction))
                              view.dispatch(
                                closeHistory(view.state.tr).setMeta(
                                  'addToHistory',
                                  false,
                                ),
                              )
                              view.focus()
                              return true
                            })
                          })
                          list.append(option)
                        }
                      }
                      search.addEventListener('input', render)
                      popup.addEventListener('pointerdown', () => {
                        if (popup) popup.dataset.inkkitInputModality = 'pointer'
                      })
                      popup.addEventListener('keydown', (event) => {
                        if (
                          popup &&
                          (event.key === 'Tab' ||
                            event.key.startsWith('Arrow') ||
                            event.key === 'Home' ||
                            event.key === 'End' ||
                            event.key === 'Enter')
                        )
                          popup.dataset.inkkitInputModality = 'keyboard'
                        if (event.key === 'Escape') {
                          event.preventDefault()
                          event.stopPropagation()
                          close(true)
                        }
                        if (event.key === 'ArrowDown') {
                          event.preventDefault()
                          const options = [...list.querySelectorAll('button')]
                          const index = options.indexOf(
                            document.activeElement as HTMLButtonElement,
                          )
                          options[(index + 1) % options.length]?.focus()
                        }
                        if (event.key === 'ArrowUp') {
                          event.preventDefault()
                          const options = [...list.querySelectorAll('button')]
                          const index = options.indexOf(
                            document.activeElement as HTMLButtonElement,
                          )
                          options[
                            index < 0
                              ? options.length - 1
                              : (index - 1 + options.length) % options.length
                          ]?.focus()
                        }
                        if (event.key === 'Enter' && event.target === search) {
                          event.preventDefault()
                          list.querySelector('button')?.click()
                        }
                      })
                      wrapper.append(popup)
                      render()
                      placeMenu(popup, button, visibleRect(), 200, 264)
                      const bounds = button.getBoundingClientRect()
                      const outside = (event: Event) => {
                        if (!wrapper.contains(event.target as Node)) close()
                      }
                      const scroll = (event: Event) => {
                        if (popup?.contains(event.target as Node)) return
                        // A scroll queued before opening can arrive afterwards.
                        const current = button.getBoundingClientRect()
                        if (
                          current.top !== bounds.top ||
                          current.left !== bounds.left ||
                          current.bottom !== bounds.bottom ||
                          current.right !== bounds.right
                        )
                          close()
                      }
                      document.addEventListener('pointerdown', outside, true)
                      window.addEventListener('scroll', scroll, true)
                      restore = () => {
                        document.removeEventListener(
                          'pointerdown',
                          outside,
                          true,
                        )
                        window.removeEventListener('scroll', scroll, true)
                      }
                      button.setAttribute('aria-expanded', 'true')
                      render()
                      search.focus({ preventScroll: true })
                    })
                    ;(
                      wrapper as HTMLElement & { cleanup?: () => void }
                    ).cleanup = close
                    return wrapper
                  },
                  {
                    side: -1,
                    key: `language:${language}`,
                    ignoreSelection: true,
                    stopEvent: () => true,
                    destroy: (dom) =>
                      (
                        dom as HTMLElement & { cleanup?: () => void }
                      ).cleanup?.(),
                  },
                ),
              )
              return false
            })
            const set = DecorationSet.create(state.doc, widgets)
            controlCache.set(state.doc, { wrapped, set })
            return set
          },
        },
        view: (view: EditorView) => ({
          update(next, previous) {
            if (next.state.doc !== previous.doc || !next.editable)
              view.dom
                .querySelectorAll<HTMLElement & { cleanup?: () => void }>(
                  '.inkkit-code-controls',
                )
                .forEach((element) => element.cleanup?.())
          },
        }),
      }),
  )
}
