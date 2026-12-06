import type { ResolvedLabels } from './labels'
import { placeMenu, type SafeRect } from './menu-placement'
import type { DiagramDisplay } from './types'

export interface DiagramMenuOptions {
  labels: ResolvedLabels
  visibleRect: () => SafeRect
  current: () => DiagramDisplay
  choose: (display: DiagramDisplay) => void
  /** Whether the diagram has rendered, now. */
  rendered: () => boolean
  copyImage?: () => void
  copyCode?: () => void
}

const svgNamespace = 'http://www.w3.org/2000/svg'
const check = 'm3 7.5 3 3 5-6'

function icon(...paths: string[]): SVGElement {
  const svg = document.createElementNS(svgNamespace, 'svg')
  svg.setAttribute('viewBox', '0 0 14 14')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  for (const d of paths) {
    const path = document.createElementNS(svgNamespace, 'path')
    path.setAttribute('d', d)
    svg.append(path)
  }
  return svg
}

export function diagramMenu(
  options: DiagramMenuOptions,
): HTMLElement & { cleanup?: () => void } {
  const { labels } = options
  const wrapper: HTMLElement & { cleanup?: () => void } =
    document.createElement('span')
  wrapper.className = 'inkkit-diagram-controls'
  const button = document.createElement('button')
  button.type = 'button'
  button.tabIndex = 0
  button.className = 'inkkit-diagram-display'
  button.setAttribute('aria-label', labels.diagramMenu)
  button.setAttribute('aria-haspopup', 'menu')
  button.setAttribute('aria-expanded', 'false')
  const chevron = icon('m2 5 3 3 3-3')
  chevron.setAttribute('viewBox', '0 0 10 10')
  chevron.classList.add('inkkit-diagram-chevron')
  button.append(icon('M2 2h4v3H2zM8 9h4v3H8zM4 5v2.5h4V9'), chevron)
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
  button.addEventListener('mousedown', (event) => event.preventDefault())
  button.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    if (!popup) button.click()
  })
  button.addEventListener('click', (event) => {
    if (popup) {
      close()
      return
    }
    const menu = document.createElement('span')
    popup = menu
    menu.className = 'inkkit-code-language-menu inkkit-diagram-menu'
    menu.dataset.inkkitInputModality =
      event.detail === 0 ? 'keyboard' : 'pointer'
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', labels.diagramMenu)
    menu.contentEditable = 'false'
    const list = document.createElement('span')
    list.className = 'inkkit-code-language-list'
    list.setAttribute('role', 'none')
    const item = (
      role: 'menuitemradio' | 'menuitem',
      name: string,
      run: () => void,
      checked?: boolean,
      disabled = false,
    ) => {
      const element = document.createElement('button')
      element.type = 'button'
      element.setAttribute('role', role)
      element.disabled = disabled
      if (checked !== undefined)
        element.setAttribute('aria-checked', String(checked))
      const mark = icon(check)
      mark.classList.add('inkkit-diagram-check')
      element.append(mark, name)
      element.addEventListener('click', () => {
        close(true)
        run()
      })
      list.append(element)
    }
    const current = options.current()
    for (const [value, name] of [
      ['diagram', labels.diagramViewDiagram],
      ['both', labels.diagramViewBoth],
      ['code', labels.diagramViewCode],
    ] as const)
      item(
        'menuitemradio',
        name,
        () => options.choose(value),
        value === current,
      )
    if (options.copyImage || options.copyCode) {
      const separator = document.createElement('span')
      separator.setAttribute('role', 'separator')
      separator.className = 'inkkit-diagram-separator'
      list.append(separator)
    }
    if (options.copyImage)
      item(
        'menuitem',
        labels.diagramCopyImage,
        options.copyImage,
        undefined,
        !options.rendered(),
      )
    if (options.copyCode)
      item('menuitem', labels.diagramCopyCode, options.copyCode)
    menu.append(list)
    const items = () => [
      ...list.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
    ]
    menu.addEventListener('pointerdown', () => {
      menu.dataset.inkkitInputModality = 'pointer'
    })
    menu.addEventListener('keydown', (event) => {
      if (
        event.key === 'Tab' ||
        event.key.startsWith('Arrow') ||
        event.key === 'Home' ||
        event.key === 'End' ||
        event.key === 'Enter'
      )
        menu.dataset.inkkitInputModality = 'keyboard'
      const choices = items()
      const index = choices.indexOf(document.activeElement as HTMLButtonElement)
      let target: HTMLButtonElement | undefined
      if (event.key === 'ArrowDown')
        target = choices[(index + 1) % choices.length]
      else if (event.key === 'ArrowUp')
        target =
          choices[
            index < 0
              ? choices.length - 1
              : (index - 1 + choices.length) % choices.length
          ]
      else if (event.key === 'Home') target = choices[0]
      else if (event.key === 'End') target = choices.at(-1)
      else if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault()
        event.stopPropagation()
        close(true)
        return
      } else return
      event.preventDefault()
      target?.focus()
    })
    wrapper.append(menu)
    placeMenu(menu, button, options.visibleRect(), 160, 264)
    const bounds = button.getBoundingClientRect()
    const outside = (event: Event) => {
      if (!wrapper.contains(event.target as Node)) close()
    }
    const scroll = (event: Event) => {
      if (menu.contains(event.target as Node)) return
      // A scroll queued before opening can arrive afterwards.
      const now = button.getBoundingClientRect()
      if (
        now.top !== bounds.top ||
        now.left !== bounds.left ||
        now.bottom !== bounds.bottom ||
        now.right !== bounds.right
      )
        close()
    }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('scroll', scroll, true)
    restore = () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('scroll', scroll, true)
    }
    button.setAttribute('aria-expanded', 'true')
    ;(
      list.querySelector<HTMLButtonElement>('[aria-checked="true"]') ??
      items()[0]
    )?.focus({ preventScroll: true })
  })
  wrapper.cleanup = close
  return wrapper
}
