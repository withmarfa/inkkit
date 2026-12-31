import type { Node } from '@milkdown/kit/prose/model'
import { resolveFile, withFileSignal } from './files'
import { fileReference } from './linked-syntax'
import { fillLabel, type ResolvedLabels } from './labels'
import type {
  DocumentContext,
  FileAdapter,
  FilePresentation,
  FileReference,
  ImageAdapter,
  PortableImage,
} from './types'

interface PortableFile {
  reference: FileReference
  presentation: FilePresentation
  label: string
  description: string
}

export async function portableFile(
  node: Node,
  adapter: FileAdapter | undefined,
  context: DocumentContext,
  signal: AbortSignal,
  labels: ResolvedLabels,
): Promise<PortableFile | undefined> {
  if (!adapter) return undefined
  const reference = fileReference(node)
  let presentation: FilePresentation
  try {
    presentation = await resolveFile(adapter, reference, { ...context, signal })
  } catch (error) {
    signal.throwIfAborted()
    presentation = {
      kind: 'error',
      message:
        error instanceof Error ? error.message : 'The file is unavailable.',
    }
  }
  const label =
    presentation.label ||
    reference.label ||
    reference.reference ||
    labels.fileFallbackName
  const kind = presentation.kind
  const kindName = {
    image: labels.imageFallbackName,
    audio: labels.fileKindAudio,
    video: labels.fileKindVideo,
    pdf: labels.fileKindPDF,
    file: labels.fileKindFile,
  }
  const description = fillLabel(
    kind === 'missing'
      ? labels.fileDescriptionMissing
      : kind === 'error'
        ? labels.fileDescriptionError
        : labels.fileDescription,
    {
      label,
      kind: kind === 'missing' || kind === 'error' ? '' : kindName[kind],
    },
  )
  return { reference, presentation, label, description }
}

export async function portableFileImage(
  file: PortableFile,
  files: FileAdapter,
  legacy: Pick<ImageAdapter, 'exportImage'> | undefined,
  context: DocumentContext,
  signal: AbortSignal,
): Promise<PortableImage> {
  signal.throwIfAborted()
  const image = files.exportImage
    ? await withFileSignal(
        files.exportImage(file.reference, { ...context, signal }),
        signal,
      )
    : file.reference.kind === 'path' && legacy
      ? await withFileSignal(
          legacy.exportImage(file.reference.reference, { ...context }),
          signal,
        )
      : undefined
  signal.throwIfAborted()
  if (!image) throw new Error('The image has no portable export adapter.')
  return image
}
