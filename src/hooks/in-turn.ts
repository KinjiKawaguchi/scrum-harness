import { nameOf } from './disk-names.ts'
import { simpleCommands, type SimpleCommand } from './shell-words.ts'

/** What may run a part of a line although an earlier part failed, or in another shell, wherever it stands: also in quotes, where it does not. */
const MAY_GO_ON = /[;\n\r()`]|\|\||(?<![&>])&(?![&>])/
/** A folder that the shell remembers, in a word of any command: it may be the one the line starts in. In `HEAD~1` it is none. */
const REMEMBERED = /OLDPWD|(?<![\w@^])~[-+\d]/
const GOES_TO = /^(?:cd|pushd)[ \t]+(?:--[ \t]+)?(["']?)(?![-+])[\w./~@+-]+\1$/
const MOVERS = new Set(['cd', 'pushd', 'popd', 'chdir'])

/** The line without the text of the one here-document that ends it. */
function withoutText(source: string, commands: readonly SimpleCommand[]): string {
  const [body] = commands.flatMap(({ heredocs }) => heredocs ?? [])
  const end = source.indexOf('\n')
  if (body === undefined || !source.startsWith(body, end + 1)) return source
  return /^\n?[\w-]+\s*$/.test(source.slice(end + 1 + body.length)) ? source.slice(0, end) : source
}

/**
 * Whether each part of a line runs only when all in front of it went well, in the same shell: parts between `&&` alone, with every `cd` a part of its own that names its folder plainly.
 * What stands behind a `cd` then runs in the folder it names and nowhere else.
 */
export function runsInTurn(source: string, commands: readonly SimpleCommand[]): boolean {
  // A line that ends in a backslash goes on in the next.
  const line = withoutText(source, commands).trim().replace(/\\\n/g, ' ')
  if (MAY_GO_ON.test(line) || REMEMBERED.test(line)) return false
  // A `&&` in quotes or in a note joins nothing: the line then has fewer commands than parts.
  if (simpleCommands(line).length !== line.split(/&&|\|/).length) return false
  // What a command runs inside another one (`bash -c`, `find -exec`) is read behind the whole line, and so not where it runs.
  if (simpleCommands(source).length !== commands.length) return false
  return line.split('&&').filter((part) => GOES_TO.test(part.trim())).length === commands.filter(({ words }) => words.some((word) => MOVERS.has(nameOf(word)))).length
}
