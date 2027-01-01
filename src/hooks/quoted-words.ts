/**
 * The words that the reader of a line found to be one text in quotes and nothing else. They are kept by the very list of words it read, so that a list made from it later (braces
 * opened, another name in the program's place, a value shown, the words behind another program) has none, and by the line, so that one read out of a text of the line has none for it.
 */
type Read = { readonly line: string; readonly texts: ReadonlyMap<number, string> }

const READ = new WeakMap<readonly string[], Read>()

/** Keeps what the reader found: for each place in `words`, what the shell gives a program for the text in quotes there. */
export function keepQuoted(words: readonly string[], line: string, texts: ReadonlyMap<number, string>): void {
  if (texts.size > 0) READ.set(words, { line, texts: new Map(texts) })
}

/** What a program is given for the word at `place`, where that word is one text in quotes that stands in `line` itself; else null. */
export function quotedAt(words: readonly string[], line: string, place: number): string | null {
  const read = READ.get(words)
  return read?.line === line ? (read.texts.get(place) ?? null) : null
}

/** What a shell gives for what stands between two double quotes, where it puts nothing in: a backslash goes in front of a few signs and stays in front of any other. */
export const givenInDoubleQuotes = (body: string): string => body.replace(/\\([$`"\\\n])/g, (_, sign: string) => (sign === '\n' ? '' : sign))
