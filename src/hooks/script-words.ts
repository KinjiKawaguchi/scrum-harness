/** The words of `script`: the files it writes, and the command behind the name of its file (`script file command …`, as on macOS). */

/** The options whose value is a file that `script` writes, alone and with the file written on to a long one. */
const WRITES_ITS_VALUE = /^(?:-[A-Za-z]*[OBITF]|--log-(?:out|in|io|timing)|--timing)$/
const WRITES_JOINED = /^--(?:log-(?:out|in|io|timing)|timing)=(.+)$/s
/** The other options that take a value. */
const TAKES_A_VALUE = /^(?:-[A-Za-z]*[ctEom]|--command|--echo|--output-limit|--logging-format)$/

export function scriptWords(arguments_: readonly string[]): { readonly written: readonly string[]; readonly command: readonly string[] } {
  const written = arguments_.flatMap((word, at) => {
    if (WRITES_ITS_VALUE.test(word)) return arguments_.slice(at + 1, at + 2)
    const value = WRITES_JOINED.exec(word)?.[1]
    return value === undefined ? [] : [value]
  })
  let at = 0
  while (at < arguments_.length && /^-./s.test(arguments_[at] as string)) {
    const word = arguments_[at] as string
    if (word === '--') {
      at += 1
      break
    }
    at += WRITES_ITS_VALUE.test(word) || TAKES_A_VALUE.test(word) ? 2 : 1
  }
  const behind = arguments_.slice(at + 1)
  return { written: [...written, ...arguments_.slice(at, at + 1)], command: behind[0]?.startsWith('-') === false ? behind : [] }
}

/** The string that `-c` gives where it stands with other letters (`-qc string`), or null. */
export function commandWithLetters(arguments_: readonly string[]): string | null {
  const at = arguments_.findIndex((word) => /^-[A-Za-z]+c$/.test(word))
  return at === -1 ? null : (arguments_[at + 1] ?? null)
}
