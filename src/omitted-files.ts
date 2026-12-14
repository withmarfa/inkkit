import type { OmittedFiles, OmittedFilesReason } from './editor-host-input'
import type { CapturedImage } from './types'

/** What a paste leaves out of `files`: each non-image, and each image when `imageReason` says it stays out too. Read the files during the event, as the clipboard empties after it. */
export function omittedFiles(
  files: Iterable<File>,
  imageReason?: OmittedFilesReason,
): OmittedFiles[] {
  let notImages = 0
  let images = 0
  for (const file of files)
    if (file.type.startsWith('image/')) images++
    else notImages++
  const omitted: OmittedFiles[] = []
  if (notImages) omitted.push({ reason: 'not-an-image', count: notImages })
  if (images && imageReason)
    omitted.push({ reason: imageReason, count: images })
  return omitted
}

/** What a host paste leaves out of `images`. An image that carries a `source` is one the HTML refers to, not a file of its own. */
export function omittedImages(
  images: readonly CapturedImage[] | undefined,
  reason: OmittedFilesReason | undefined,
): OmittedFiles[] {
  const count = reason
    ? (images ?? []).filter((image) => !image.source).length
    : 0
  return reason && count ? [{ reason, count }] : []
}
