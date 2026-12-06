import { isHistoryTransaction } from '@milkdown/kit/prose/history'
import { sourceReplacement } from './comments'
import { editorLabels } from './labels'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { GapCursor } from '@milkdown/kit/prose/gapcursor'
import {
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
} from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import { InkKitError, type DiagramDisplay, type PortableImage } from './types'
import {
  captureDiagramTheme,
  themedDiagram,
  type DiagramTheme,
} from './diagram-theme'
import { diagramMenu } from './diagram-menu'
import type { SafeRect } from './menu-placement'

export function isMermaid(node: ProseNode): boolean {
  return node.type.name === 'code_block' && node.attrs.language === 'mermaid'
}

type DiagramRenderer = (source: string) => string | Promise<string>
let renderer: DiagramRenderer | undefined

// Only the main entry registers the renderer and its sanitiser.
export function registerDiagram(render: DiagramRenderer): void {
  renderer = render
}
export const diagramsAvailable = (): boolean => renderer !== undefined

export async function renderDiagram(source: string): Promise<string> {
  if (!renderer)
    throw new Error(
      'Diagram rendering is not included in this build. The source is retained.',
    )
  return renderer(source)
}

export class DiagramStore {
  private readonly entries = new Map<string, Promise<string>>()
  private generation = 0
  private destroyed = false

  get epoch(): number {
    return this.generation
  }

  render(source: string): Promise<string> {
    if (this.destroyed)
      return Promise.reject(new Error('The diagram document was destroyed.'))
    const key = source.replace(/\r\n?/g, '\n')
    const previous = this.entries.get(key)
    if (previous) return previous
    const generation = this.generation
    const pending = Promise.resolve()
      .then(() => {
        if (
          this.destroyed ||
          generation !== this.generation ||
          this.entries.get(key) !== pending
        )
          throw new Error('The diagram is no longer current.')
        return renderDiagram(key)
      })
      .then((svg) => {
        if (
          this.destroyed ||
          generation !== this.generation ||
          this.entries.get(key) !== pending
        )
          throw new Error('The diagram is no longer current.')
        return svg
      })
    this.entries.set(key, pending)
    void pending.catch(() => {
      if (this.entries.get(key) === pending) this.entries.delete(key)
    })
    return pending
  }

  reconcile(doc: ProseNode): void {
    const sources = new Set<string>()
    doc.descendants((node) => {
      if (isMermaid(node)) sources.add(node.textContent.replace(/\r\n?/g, '\n'))
    })
    for (const key of this.entries.keys())
      if (!sources.has(key)) this.entries.delete(key)
  }

  clear(): void {
    this.generation++
    this.entries.clear()
  }

  destroy(): void {
    this.destroyed = true
    this.clear()
  }
}

export async function diagramImage(
  source: string,
  store?: DiagramStore,
  root?: HTMLElement,
  theme?: DiagramTheme,
): Promise<PortableImage> {
  const svg = themedDiagram(
    await (store ? store.render(source) : renderDiagram(source)),
    root,
    true,
    theme,
  )
  const parsed = new DOMParser().parseFromString(
    svg,
    'image/svg+xml',
  ).documentElement
  const bounds = (parsed.getAttribute('viewBox') ?? '')
    .split(/[\s,]+/)
    .map(Number)
  const width =
    bounds[2] || Number.parseFloat(parsed.getAttribute('width') ?? '')
  const height =
    bounds[3] || Number.parseFloat(parsed.getAttribute('height') ?? '')
  if (!(width > 0 && height > 0 && Number.isFinite(width + height)))
    throw new Error('The rendered diagram has no usable dimensions.')
  const scale = Math.min(2, 4096 / width, 4096 / height)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.ceil(width * scale))
  canvas.height = Math.max(1, Math.ceil(height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Portable diagram output is unavailable.')
  parsed.setAttribute('width', String(width))
  parsed.setAttribute('height', String(height))
  const image = new Image()
  const url = URL.createObjectURL(
    new Blob([new XMLSerializer().serializeToString(parsed)], {
      type: 'image/svg+xml',
    }),
  )
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () =>
        reject(new Error('The diagram image could not be rendered.'))
      image.src = url
    })
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const data = canvas.toDataURL('image/png').split(',')[1]
    if (!data) throw new Error('The diagram image could not be exported.')
    return {
      bytes: Uint8Array.from(atob(data), (character) =>
        character.charCodeAt(0),
      ),
      mimeType: 'image/png',
      filename: 'diagram.png',
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}

const announceDelay = 600
let regionCount = 0
let blockCount = 0

// A parser diagnostic can end with lines of dashes and a caret that point at the fault; read aloud they are noise.
function readableDiagnostic(message: string): string {
  return message
    .split('\n')
    .filter((line) => !/^[\s\-^]+$/.test(line))
    .join('\n')
    .trim()
}

interface PreviewJob {
  element: HTMLElement
  source: string
  blockId: number | undefined
  visible: boolean
  active: boolean
  running: boolean
}

interface TrackedBlock {
  id: number
  pos: number
  fromLoad: boolean
  display: DiagramDisplay
}

interface DiagramState {
  blocks: TrackedBlock[]
  // Blocks that left the document, newest first, so a block that comes back with the same source keeps its id and choice.
  dropped: { block: TrackedBlock; source: string }[]
}

const droppedLimit = 16

function afterBlock(doc: ProseNode, end: number): Selection {
  const $end = doc.resolve(end)
  const next = Selection.findFrom($end, 1, true)
  if (next instanceof TextSelection) return next
  return new GapCursor($end)
}

export interface DiagramDisplayHost {
  initial: DiagramDisplay
  menu: boolean
  root: HTMLElement
  visibleRect: () => SafeRect
  copyText?: (text: string) => void
  copyImage?: (image: PortableImage) => void | Promise<void>
}

interface Outcome {
  state: 'pending' | 'ready' | 'error'
}

// One live region per diagram block; the diagnostic sits outside it so the region speaks only the short label.
interface BlockEntry {
  region: HTMLElement
  detail: HTMLElement
  source: string
  dirty: boolean
  announced: 'error' | 'rendered' | undefined
}

function mermaidPositions(doc: ProseNode): number[] {
  const positions: number[] = []
  doc.descendants((node, pos) => {
    if (!isMermaid(node)) return true
    positions.push(pos)
    return false
  })
  return positions
}

export function mermaidPreview(
  store: DiagramStore,
  onError: (error: InkKitError) => void,
  display: DiagramDisplayHost,
) {
  return $prose((ctx) => {
    const blocksKey = new PluginKey<DiagramState>('mermaidPreview')
    const jobs = new Set<PreviewJob>()
    const entries = new Map<number, BlockEntry>()
    const outcomes = new Map<number, Outcome>()
    let announceTimer: ReturnType<typeof setTimeout> | undefined
    let host: HTMLElement | null | undefined
    const announce = () => {
      announceTimer = undefined
      if (stopped) return
      const labels = editorLabels(ctx)
      for (const [id, entry] of entries) {
        const outcome = outcomes.get(id)
        if (!entry.dirty || !outcome || outcome.state === 'pending') continue
        entry.dirty = false
        let text: string | undefined
        if (outcome.state === 'error') {
          entry.announced = 'error'
          text = labels.diagramErrorAnnouncement
        } else if (entry.announced === 'error') {
          entry.announced = 'rendered'
          text = labels.diagramRendered
        }
        if (text !== undefined && entry.region.textContent !== text)
          entry.region.textContent = text
      }
    }
    // Previews are replaced on every edit, so announcements wait for a pause in activity.
    const settle = () => {
      if (stopped) return
      if (announceTimer !== undefined) clearTimeout(announceTimer)
      announceTimer = setTimeout(announce, announceDelay)
    }
    const sync = (view: EditorView) => {
      const blocks = blocksKey.getState(view.state)?.blocks ?? []
      const live = new Set<number>()
      for (const block of blocks) {
        live.add(block.id)
        const source = view.state.doc.nodeAt(block.pos)?.textContent ?? ''
        let entry = entries.get(block.id)
        if (!entry) {
          const region = document.createElement('div')
          region.className = 'inkkit-diagram-status'
          region.setAttribute('role', 'status')
          region.setAttribute('aria-live', 'polite')
          const detail = document.createElement('div')
          detail.className = 'inkkit-diagram-detail'
          detail.id = `inkkit-diagram-detail-${++regionCount}`
          entry = {
            region,
            detail,
            source,
            dirty: !block.fromLoad && view.editable,
            announced: undefined,
          }
          entries.set(block.id, entry)
        } else if (entry.source !== source) {
          entry.source = source
          if (view.editable) entry.dirty = true
        }
        if (host && !entry.region.isConnected)
          host.append(entry.region, entry.detail)
      }
      for (const [id, entry] of entries)
        if (!live.has(id)) {
          entry.region.remove()
          entry.detail.remove()
          entries.delete(id)
          outcomes.delete(id)
        }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const copyImage = async (source: string) => {
      let image: PortableImage
      try {
        image = await diagramImage(
          source,
          store,
          display.root,
          captureDiagramTheme(display.root),
        )
      } catch (error) {
        if (!stopped)
          onError(
            new InkKitError(
              'diagram-unavailable',
              error instanceof Error
                ? error.message
                : 'The diagram could not be exported.',
              { cause: error },
            ),
          )
        return
      }
      if (stopped) return
      try {
        await display.copyImage?.(image)
      } catch (error) {
        if (!stopped)
          onError(
            new InkKitError(
              'clipboard-unavailable',
              'The host could not write the diagram image to the clipboard',
              { cause: error },
            ),
          )
      }
    }
    let viewGeneration = 0
    const schedule = () => {
      if (!stopped && timer === undefined) timer = setTimeout(run, 0)
    }
    // One layout per task lets input run between diagrams, including on WebKit.
    const run = () => {
      timer = undefined
      if (stopped || document.visibilityState === 'hidden') return
      const job = [...jobs].find(
        (item) =>
          item.active &&
          item.visible &&
          !item.running &&
          item.element.isConnected,
      )
      if (!job) return
      job.running = true
      const entry = () =>
        job.blockId === undefined ? undefined : entries.get(job.blockId)
      const record = (state: Outcome['state']) => {
        if (job.blockId !== undefined) outcomes.set(job.blockId, { state })
      }
      void store
        .render(job.source)
        .then(
          (svg) => {
            if (!job.active || stopped) return
            job.element.innerHTML = themedDiagram(svg)
            job.element.dataset.state = 'ready'
            job.element.removeAttribute('aria-describedby')
            const current = entry()
            if (current) current.detail.textContent = ''
            record('ready')
            settle()
          },
          (error: unknown) => {
            if (!job.active || stopped) return
            const message =
              error instanceof Error
                ? error.message
                : 'The diagram could not be rendered.'
            job.element.textContent = `${editorLabels(ctx).diagramUnavailable} ${message}`
            job.element.dataset.state = 'error'
            const current = entry()
            if (current) {
              current.detail.textContent = readableDiagnostic(message)
              job.element.setAttribute('aria-describedby', current.detail.id)
            }
            record('error')
            settle()
            onError(
              new InkKitError('diagram-unavailable', message, { cause: error }),
            )
          },
        )
        .finally(() => {
          jobs.delete(job)
          observer?.unobserve(job.element)
          schedule()
        })
    }
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver((entries) => {
            for (const entry of entries) {
              const job = [...jobs].find(
                (item) => item.element === entry.target,
              )
              if (job) job.visible = entry.isIntersecting
            }
            schedule()
          })
    return new Plugin<DiagramState>({
      key: blocksKey,
      state: {
        // A state made for a loaded document starts with no changed blocks; a block that appears through a transaction is the user's.
        init: (_config, state) => ({
          blocks: mermaidPositions(state.doc).map((pos) => ({
            id: ++blockCount,
            pos,
            fromLoad: true,
            display: display.initial,
          })),
          dropped: [],
        }),
        apply(tr, tracked, previous, state) {
          const choice = tr.getMeta(blocksKey) as
            { id: number; display: DiagramDisplay } | undefined
          const blocks = choice
            ? tracked.blocks.map((block) =>
                block.id === choice.id
                  ? { ...block, display: choice.display }
                  : block,
              )
            : tracked.blocks
          if (!tr.docChanged) return choice ? { ...tracked, blocks } : tracked
          const kept: TrackedBlock[] = []
          const claimed = new Set<number>()
          const dropped: DiagramState['dropped'] = []
          for (const block of blocks) {
            const mapped = tr.mapping.mapResult(block.pos, 1)
            const node = mapped.deleted ? null : state.doc.nodeAt(mapped.pos)
            if (!node || !isMermaid(node) || claimed.has(mapped.pos)) {
              dropped.push({
                block,
                source: previous.doc.nodeAt(block.pos)?.textContent ?? '',
              })
              continue
            }
            claimed.add(mapped.pos)
            kept.push({ ...block, pos: mapped.pos })
          }
          // A source replacement is the host's or a source-mode edit, not an edit of the diagram in formatted mode.
          const fromLoad = tr.getMeta(sourceReplacement) === true
          const earlier = fromLoad ? [] : [...tracked.dropped]
          for (const pos of mermaidPositions(state.doc)) {
            if (claimed.has(pos)) continue
            // A block rebuilt with the same source keeps its id, because its preview widget, keyed by source, is reused.
            const source = state.doc.nodeAt(pos)?.textContent
            const taken =
              dropped.findIndex((item) => item.source === source) >= 0
                ? dropped
                : earlier
            const match = taken.findIndex((item) => item.source === source)
            const [same] = match < 0 ? [] : taken.splice(match, 1)
            kept.push(
              same
                ? { ...same.block, pos }
                : {
                    id: ++blockCount,
                    pos,
                    fromLoad,
                    display:
                      fromLoad || isHistoryTransaction(tr)
                        ? display.initial
                        : 'both',
                  },
            )
          }
          return {
            blocks: kept.sort((a, b) => a.pos - b.pos),
            dropped: [...dropped, ...earlier].slice(0, droppedLimit),
          }
        },
      },
      view: (view) => {
        const generation = ++viewGeneration
        stopped = false
        host = view.dom.parentElement
        document.addEventListener('visibilitychange', schedule)
        store.reconcile(view.state.doc)
        sync(view)
        schedule()
        return {
          update(view, previous) {
            if (view.state.doc !== previous.doc) {
              store.reconcile(view.state.doc)
              view.dom.parentElement
                ?.querySelectorAll<HTMLElement & { cleanup?: () => void }>(
                  '.inkkit-diagram-controls',
                )
                .forEach((element) => element.cleanup?.())
            }
            sync(view)
            schedule()
          },
          destroy() {
            stopped = true
            if (timer !== undefined) clearTimeout(timer)
            timer = undefined
            if (announceTimer !== undefined) clearTimeout(announceTimer)
            announceTimer = undefined
            document.removeEventListener('visibilitychange', schedule)
            // ProseMirror recreates plugin views after updating document widgets; keep those widgets' jobs when this plugin is immediately rebound.
            queueMicrotask(() => {
              if (generation !== viewGeneration || !stopped) return
              observer?.disconnect()
              for (const entry of entries.values()) {
                entry.region.remove()
                entry.detail.remove()
              }
              entries.clear()
              outcomes.clear()
              for (const job of jobs) job.active = false
              jobs.clear()
            })
          },
        }
      },
      props: {
        decorations(state) {
          const widgets: Decoration[] = []
          const blocks = blocksKey.getState(state)?.blocks ?? []
          const { from, to } = state.selection
          state.doc.descendants((node, pos) => {
            if (!isMermaid(node)) return true
            const source = node.textContent
            const tracked = blocks.find((block) => block.pos === pos)
            const blockId = tracked?.id
            if (tracked) {
              // Hidden code must not hold the caret, so it shows while the selection is inside it.
              const end = pos + node.nodeSize
              const shown =
                tracked.display === 'diagram' &&
                ((from > pos && from < end) || (to > pos && to < end))
                  ? 'both'
                  : tracked.display
              widgets.push(
                Decoration.node(pos, pos + node.nodeSize, {
                  class: `${display.menu ? 'inkkit-diagram-block ' : ''}inkkit-diagram-view-${shown}`,
                }),
              )
            }
            if (tracked && display.menu)
              widgets.push(
                Decoration.widget(
                  pos + 1,
                  (view, getPos) =>
                    diagramMenu({
                      labels: editorLabels(ctx),
                      visibleRect: display.visibleRect,
                      current: () =>
                        blocksKey
                          .getState(view.state)
                          ?.blocks.find((block) => block.id === tracked.id)
                          ?.display ?? display.initial,
                      choose: (choice) => {
                        if (view.composing) return
                        const tr = view.state.tr
                          .setMeta(blocksKey, {
                            id: tracked.id,
                            display: choice,
                          })
                          .setMeta('addToHistory', false)
                        const at = blocksKey
                          .getState(view.state)
                          ?.blocks.find((block) => block.id === tracked.id)?.pos
                        const block =
                          at === undefined ? null : view.state.doc.nodeAt(at)
                        if (choice === 'diagram' && at !== undefined && block) {
                          const end = at + block.nodeSize
                          const { from, to } = view.state.selection
                          // Hidden code cannot hold the selection, so it moves past the block.
                          if (
                            (from > at && from < end) ||
                            (to > at && to < end)
                          )
                            tr.setSelection(afterBlock(tr.doc, end))
                        }
                        view.dispatch(tr)
                      },
                      rendered: () =>
                        outcomes.get(tracked.id)?.state === 'ready',
                      copyImage: display.copyImage
                        ? () => {
                            const at = getPos()
                            const current =
                              at == null
                                ? undefined
                                : view.state.doc.nodeAt(at - 1)
                            if (current && isMermaid(current))
                              void copyImage(current.textContent)
                          }
                        : undefined,
                      copyCode: display.copyText
                        ? () => {
                            const at = getPos()
                            display.copyText?.(
                              at == null
                                ? ''
                                : (view.state.doc.nodeAt(at - 1)?.textContent ??
                                    ''),
                            )
                          }
                        : undefined,
                    }),
                  {
                    side: -1,
                    key: `mermaid-menu:${tracked.id}`,
                    ignoreSelection: true,
                    stopEvent: () => true,
                    destroy: (dom) =>
                      (
                        dom as HTMLElement & { cleanup?: () => void }
                      ).cleanup?.(),
                  },
                ),
              )
            widgets.push(
              Decoration.widget(
                pos + node.nodeSize,
                () => {
                  const preview = document.createElement('div')
                  preview.className = 'inkkit-mermaid-preview'
                  preview.contentEditable = 'false'
                  preview.textContent = editorLabels(ctx).diagramRendering
                  const job: PreviewJob = {
                    element: preview,
                    source,
                    blockId,
                    active: true,
                    visible: !observer,
                    running: false,
                  }
                  jobs.add(job)
                  if (blockId !== undefined)
                    outcomes.set(blockId, { state: 'pending' })
                  ;(preview as HTMLElement & { cancel?: () => void }).cancel =
                    () => {
                      job.active = false
                      settle()
                      jobs.delete(job)
                      observer?.unobserve(preview)
                    }
                  observer?.observe(preview)
                  settle()
                  schedule()
                  return preview
                },
                {
                  key: `mermaid:${store.epoch}:${source}`,
                  side: -1,
                  ignoreSelection: true,
                  destroy: (node) =>
                    (node as HTMLElement & { cancel?: () => void }).cancel?.(),
                },
              ),
            )
            return false
          })
          return DecorationSet.create(state.doc, widgets)
        },
      },
    })
  })
}
