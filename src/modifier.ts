// Mod matches ProseMirror's keymap test, so a link click and a shortcut agree on which key Mod is.
export const mac =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/.test(navigator.platform)

export const modHeld = (event: MouseEvent | KeyboardEvent): boolean =>
  mac ? event.metaKey : event.ctrlKey

export const modifierKeys: ReadonlySet<string> = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
])

/** With Mod held a click always opens a link; an editor with nothing to edit opens on a plain click unless text is being selected (a double click, or a drag that ended inside the link). */
export function opensLink(event: MouseEvent, editable: boolean): boolean {
  if (event.button !== 0) return false
  if (modHeld(event)) return true
  if (editable || event.detail > 1) return false
  const selection = (event.target as Node).ownerDocument?.getSelection()
  return !selection || selection.isCollapsed
}

/** Marks the root while Mod is held over it. Keys are read on the window, because focus may be in a host control. */
export function trackLinkModifier(root: HTMLElement): () => void {
  const view = root.ownerDocument.defaultView
  let over = false
  const mark = (held: boolean) =>
    root.classList.toggle('inkkit-link-modifier', over && held)
  const pointer = (event: PointerEvent) => {
    over = true
    mark(modHeld(event))
  }
  const leave = () => {
    over = false
    mark(false)
  }
  const key = (event: KeyboardEvent) => mark(modHeld(event))
  // A key released while the window is in the background never arrives.
  const blur = () => mark(false)
  root.addEventListener('pointerover', pointer)
  root.addEventListener('pointermove', pointer)
  root.addEventListener('pointerleave', leave)
  view?.addEventListener('keydown', key, true)
  view?.addEventListener('keyup', key, true)
  view?.addEventListener('blur', blur)
  return () => {
    root.removeEventListener('pointerover', pointer)
    root.removeEventListener('pointermove', pointer)
    root.removeEventListener('pointerleave', leave)
    view?.removeEventListener('keydown', key, true)
    view?.removeEventListener('keyup', key, true)
    view?.removeEventListener('blur', blur)
    root.classList.remove('inkkit-link-modifier')
  }
}
