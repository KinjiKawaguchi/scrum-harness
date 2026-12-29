/**
 * The files that a patch of Codex's `apply_patch` names. Codex changes files with this tool, and its call carries the text of the patch in `tool_input.command`:
 * a line `*** Add File: `, `*** Update File: ` or `*** Delete File: ` for each file, and `*** Move to: ` below an update that moves the file.
 *
 * Every line that says one of these counts, wherever it stands in the patch: Codex takes a line for one of them by where it stands, and this reads more than that, never less.
 * An added or a removed line starts with `+` or `-`, so a patch that only writes about patches names no file by it.
 */
const FILE_LINES = ['*** Add File: ', '*** Update File: ', '*** Delete File: ', '*** Move to: ']

/** What Codex takes off both ends of such a line: the white space of Unicode, which has one character that JavaScript's does not (U+0085) and lacks one that it has (U+FEFF). */
const BLANK = /[\t-\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/

function withoutBlanks(line: string): string {
  let [from, to] = [0, line.length]
  while (from < to && BLANK.test(line[from] as string)) from += 1
  while (to > from && BLANK.test(line[to - 1] as string)) to -= 1
  return line.slice(from, to)
}

/** The paths as the patch writes them, in its order, each once. */
export function filesOfPatch(patch: string): readonly string[] {
  const named = patch.split('\n').flatMap((line) => {
    const text = withoutBlanks(line)
    const mark = FILE_LINES.find((one) => text.startsWith(one))
    return mark === undefined ? [] : [text.slice(mark.length)]
  })
  return [...new Set(named)]
}
