/** The words of `script`: the files it writes, and the command behind the name of its file (`script file command …`, as on macOS). */

/** The options whose value is a file that `script` writes, alone and with the file written on to them; a long name may be cut short. `-t` takes a number on one system and a file, or nothing, on another: what stands behind it is read as a file. */
const WRITES_ITS_VALUE = /^(?:-[A-Za-z]*[OBITFt]|--(?:log-[iot][a-z]*|t[a-z]*))$/
const WRITES_JOINED = /^(?:-[adefkpqr]*[OBITt]|--(?:log-[iot][a-z]*|t[a-z]*)=)(.+)$/s
/** The other options that take a value. */
const TAKES_A_VALUE = /^(?:-[A-Za-z]*[cEom]|--command|--echo|--output-limit|--logging-format)$/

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

/** The option that gives the command as a string, with other letters in front of it or its long name cut short, alone and with the string written on to it. A letter that takes a value has the rest of its word for it, so only letters that take none stand in front of a string written on. */
const COMMAND = /^(?:-[A-Za-z]*c|--c[a-z]*)$/
const COMMAND_JOINED = /^(?:-[adefklmpqrFP]*c|--c[a-z]*=)(.+)$/s

/** Every string that such an option gives (`-qc string`, `-qcstring`, `--comm string`): the last one is what runs, and which one that is depends on the program. */
export const commandStrings = (arguments_: readonly string[]): readonly string[] =>
  arguments_.flatMap((word, at) => {
    const joined = COMMAND_JOINED.exec(word)?.[1]
    return joined !== undefined ? [joined] : COMMAND.test(word) ? arguments_.slice(at + 1, at + 2) : []
  })
