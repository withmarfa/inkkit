// A line ending reads as LF without the spaces and tabs before it or the quote markers and indentation after it; the offset before it is where those spaces start.
export function decodedOffsets(
  raw: string,
  lines = false,
): { decoded: string; offsets: number[] } | undefined {
  const offsets = [0]
  let decoded = ''
  for (let index = 0; index < raw.length;) {
    const rest = raw.slice(index)
    // A run of spaces and tabs only from its start can lead to a line ending, which keeps a long run linear.
    const line =
      /[ \t]/.test(raw[index - 1] ?? '') && /[ \t]/.test(raw[index]!)
        ? undefined
        : /^[ \t]*(?:\r\n?|\n)(?:[ \t]*>)*[ \t]*/.exec(rest)?.[0]
    let token =
      line ??
      /^\\[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]/.exec(rest)?.[0] ??
      /^&(?:#[xX][\da-fA-F]+|#\d+|[A-Za-z][A-Za-z\d]+);/.exec(rest)?.[0]
    let value = raw[index]!
    if (line) {
      if (!lines) return undefined
      value = '\n'
    } else if (token?.startsWith('\\')) value = token[1]!
    else if (token) {
      const element = document.createElement('textarea')
      element.innerHTML = token
      // A name that is no reference, such as `&am;`, is the characters it is spelled with.
      if (element.value === token) token = undefined
      else value = element.value
    }
    index += token?.length ?? 1
    decoded += value
    for (let part = 0; part < value.length; part++) offsets.push(index)
  }
  return { decoded, offsets }
}
