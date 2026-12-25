/**
 * The paths of web requests in a file of pods: those of its probes and hooks (`httpGet`), and those of the rules that an ingress in the same file has (`paths`). Such a path is asked of a
 * server in a container and is no folder of this machine, whatever it is spelled like. What tells it from a path that a pod mounts is the key right above it, so it is taken out only
 * where that key can be told for certain: every line or entry between the two must be a plain one. In any other form it stays, and is judged as a path of this machine.
 */

/** A word, or some words with one blank between them, that no quote, sign or mark of YAML stands in. */
const WORDS = String.raw`[\w/][\w./-]*(?: [\w./-]+)*`
const VALUE = `(?:${WORDS}|"${WORDS}"|'${WORDS}')`
/** The path of a request, with what may follow it (`/live?full=1`). */
const REQUEST = String.raw`/[\w./?=&%~+-]*`
const REQUESTS = `(?:${REQUEST}|"${REQUEST}"|'${REQUEST}')`

/** The end of a line, and a comment in front of it. A comment with a quote may be the end of a quoted text, and one with another line break may hold a line of its own: neither is one of these. */
const END = String.raw`[ ]*(?:(?:^|[ ])#[^"'\r\u0085\u2028\u2029]*)?\r?$`
const NOTHING = new RegExp(`^${END}`)
const HEAD = new RegExp(`^([ ]*)(httpGet|paths):${END}`)
const ENTRY = new RegExp(`^([ ]*)(-[ ]+)?([A-Za-z][\\w.-]*):(?:[ ]+${VALUE})?${END}`)
const PATH_ENTRY = new RegExp(`^([ ]*(?:-[ ]+)?path:)[ ]+${REQUESTS}(${END})`)

/** The places of the lines that give the path of a request below the head of a block at `from`: they are entries of the map right below `httpGet`, or of an item of the list right below `paths`. */
function pathLinesBelow(lines: readonly string[], from: number): readonly number[] {
  const [, margin, key] = HEAD.exec(lines[from] as string) as unknown as [string, string, string]
  const found: number[] = []
  let column = -1
  let itemsAt = -1
  for (let at = from + 1; at < lines.length; at += 1) {
    const line = lines[at] as string
    if (NOTHING.test(line)) continue
    const entry = ENTRY.exec(line)
    if (entry === null) break
    const [, indent, dash, name] = entry as unknown as [string, string, string | undefined, string]
    // The items of a list may stand level with its key; anything else that is not deeper than the key is outside the block.
    if (indent.length < margin.length || (indent.length === margin.length && dash === undefined)) break
    const place = indent.length + (dash ?? '').length
    if (column === -1) {
      if ((key === 'paths') !== (dash !== undefined)) break
      column = place
      if (dash !== undefined) itemsAt = indent.length
    }
    // Each item of the list has a depth of its own.
    if (dash !== undefined && indent.length === itemsAt) column = place
    if (place === column && name === 'path' && PATH_ENTRY.test(line)) found.push(at)
  }
  return found
}

/** The text without the paths of requests that stand in blocks of lines. */
function withoutBlockPaths(text: string): string {
  const lines = text.split('\n')
  const taken = new Set(lines.flatMap((line, at) => (HEAD.test(line) ? pathLinesBelow(lines, at) : [])))
  return taken.size === 0 ? text : lines.map((line, at) => (taken.has(at) ? line.replace(PATH_ENTRY, '$1$2') : line)).join('\n')
}

const GAP = String.raw`[ \t\r\n]*`
const FLOW_ENTRY = `(?:[A-Za-z]\\w*|"[A-Za-z]\\w*"|'[A-Za-z]\\w*')${GAP}:${GAP}${VALUE}`
/** A map in braces that is the value of `httpGet` (json too), up to its path; or a hash mark with the rest of its line, which may be a comment, so that nothing in it is taken for such a map. */
const FLOW = new RegExp(`#[^\\n]*|((?<![\\w.-])(["']?)httpGet\\2${GAP}:${GAP}\\{${GAP}(?:${FLOW_ENTRY}${GAP},${GAP})*?(["']?)path\\3${GAP}:${GAP})${REQUESTS}`, 'g')

/** The text of a file of pods without the paths of the web requests in it. The text is that of the file, with nothing in it that a shell is still to replace. */
export const withoutWebPaths = (text: string): string => withoutBlockPaths(text).replace(FLOW, (whole, front: string | undefined) => front ?? whole)

/**
 * The same for a text that a program reads from its input. The shell may put another text in front of it there (zsh joins all that a command is given, and what a pipe brings), so that its first line is
 * the end of a line of that one: the first line stays as it is.
 */
export const withoutWebPathsOfInput = (text: string): string => text.replace(/\n[\s\S]*/, withoutWebPaths)
