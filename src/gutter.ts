const opening = String.raw`(?:[-*+]|\d{1,9}[.)])(?=[ \t])`
const label = String.raw`\[\^(?:\\.|[^\\\]])+\]:[ \t]*`
const leading = new RegExp(`^(?:[ \\t>]|${opening}|${label})*`)
const marks = new RegExp(`${label}|${opening}`, 'g')

// micromark-extension-gfm-footnote 2.1.0 takes four columns off each later line of a footnote, whatever its label's width.
export function gutterAt(text: string, offset: number): string {
  const line = text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset)
  return leading
    .exec(line)![0]
    .replace(marks, (mark) => ' '.repeat(mark[0] === '[' ? 4 : mark.length))
}
