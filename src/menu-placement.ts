export interface SafeRect {
  top: number
  left: number
  right: number
  bottom: number
}

/** Places a fixed menu under the button, or above it when there is more room, inside the visible part of the editor. */
export function placeMenu(
  popup: HTMLElement,
  button: HTMLElement,
  safe: SafeRect,
  width: number,
  maxHeight: number,
): void {
  const bounds = button.getBoundingClientRect()
  const left = Math.max(8, safe.left + 4)
  const right = Math.min(window.innerWidth - 8, safe.right - 4)
  const top = Math.max(8, safe.top + 4)
  const bottom = Math.min(window.innerHeight - 8, safe.bottom - 4)
  const below = Math.max(0, bottom - bounds.bottom - 4)
  const above = Math.max(0, bounds.top - top - 4)
  const height = Math.min(maxHeight, Math.max(below, above))
  popup.style.width = `${Math.max(0, Math.min(width, right - left))}px`
  popup.style.maxHeight = `${height}px`
  popup.style.left = `${Math.max(left, Math.min(bounds.right - width, right - width))}px`
  const menuHeight = Math.min(height, popup.getBoundingClientRect().height)
  popup.style.top = `${Math.max(top, Math.min(below >= menuHeight ? bounds.bottom + 4 : bounds.top - menuHeight - 4, bottom - menuHeight))}px`
}
