import type { OmittedFiles, OmittedFilesReason } from './editor-host-input'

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
