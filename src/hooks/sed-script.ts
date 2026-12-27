/**
 * Whether the script of a `sed` only reads: each of its commands is one that prints, drops or changes what the program holds, so that none runs a program (`e`, and the
 * flag `e` of `s`) and none writes a file (`w`). The list of commands is closed.
 */
/**
 * Square brackets in a pattern, with a `]` that stands first as one of their signs. Some seds read a mark inside them as such a sign, others end the pattern there, so a script is
 * read in both ways.
 */
const BRACKETS = String.raw`\[(?:\^\]|\]|\^(?!\])|(?![\^\]]))(?:\[:[a-z]+:\]|\[\.[^.\]\n]+\.\]|\[=[^=\]\n]+=\]|\[(?![.:=])|[^\[\]\n])*\]`

/** The commands of a script from its start to its end, with the brackets of a pattern taken as one piece, or as signs like any other. */
function commandsOf(isBracketOnePiece: boolean): RegExp {
  const piece = (end: string): string => (isBracketOnePiece ? String.raw`(?:\\.|${BRACKETS}|(?!${end})[^\\\n\[])*` : String.raw`(?:\\.|(?!${end})[^\\\n])*`)
  const address = String.raw`(?:\d+(?:~\d+)?|\$|\/${piece(String.raw`\/`)}\/[IM]*)`
  const range = String.raw`(?:${address}(?:\s*,\s*(?:${address}|[+~]\d+))?\s*!?\s*)?`
  const commands = [
    String.raw`[{}]`,
    String.raw`[=dDgGhHlnNpPxzF]`,
    String.raw`[qQ][ \t]*\d*`,
    // `s` and `y` take the mark behind them as the one that parts them. Brackets are a piece only in what `s` looks for.
    String.raw`s(?<mark>[^\\\nA-Za-z0-9\s])${piece(String.raw`\k<mark>`)}\k<mark>(?:\\[\s\S]|(?!\k<mark>)[^\\\n])*\k<mark>[gpiImM\d]*`,
    String.raw`y(?<sign>[^\\\nA-Za-z0-9\s])(?:\\.|(?!\k<sign>)[^\\\n])*\k<sign>(?:\\.|(?!\k<sign>)[^\\\n])*\k<sign>`,
    // What stands behind `a`, `i` and `c` is the text they put in, to the end of the line.
    String.raw`[aic](?![A-Za-z])[^\n]*`,
    String.raw`[:bt][ \t]*[\w.-]*`,
    String.raw`#[^\n]*`,
  ].join('|')
  return new RegExp(String.raw`[\s;]*${range}(?:${commands})[\s;]*`, 'y')
}

const WITH_BRACKETS = commandsOf(true)
const SIGN_BY_SIGN = commandsOf(false)

function isListed(script: string, commands: RegExp): boolean {
  const next = new RegExp(commands)
  while (next.lastIndex < script.length) {
    if (!next.test(script)) return false
  }
  return true
}

/**
 * Where the two readings part, the script passes only if it has no letter that could be a command or a flag that writes or runs. GNU sed does not end a pattern at the mark behind
 * `\c`, which neither reading follows, so a script that holds it does not pass.
 */
export const isReadingScript = (script: string): boolean => !script.includes('\\c') && isListed(script, WITH_BRACKETS) && (isListed(script, SIGN_BY_SIGN) || !/[wWe]/.test(script))
