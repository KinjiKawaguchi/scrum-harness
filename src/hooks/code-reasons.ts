import { onDisk } from './disk-names.ts'
import { isCodeWord } from './interpreter-code.ts'

/** The files of the guard, as the reasons below list them. */
const GUARDED = 'config.json, applied-settings.json, held-delegations.json) or the message store'

/** The reason for code that spells a file of the guard and that the guard cannot show only reads. */
export const CODE_REASON = `its code names a file of the guard (${GUARDED}, and the guard cannot tell that it only reads it. A file that is not the harness's own, such as a project's config.json, can be written with the Write or Edit tool instead`

/** The reason for code that spells none, in a line where a word may still stand for one. */
const CODE_MAY_NAME_REASON = `the guard cannot tell that its code only reads files, nor that no word of the line stands for a file of the guard (${GUARDED}. Read files with the Read tool instead`

/** Whether a word of an interpreter's code spells a file of the guard: one of the `spellings`, or what one of the `patterns` matches. `fold` is how the disk compares names. */
function spellsFileOfTheGuard(words: readonly string[], spellings: readonly string[], patterns: readonly RegExp[], fold: (name: string) => string): boolean {
  return words.slice(1).filter(isCodeWord).some((word) => spellings.some((spelling) => fold(word).includes(fold(spelling))) || patterns.some((pattern) => pattern.test(fold(word))))
}

/** The reason that tells a caller what was found in interpreter code that is refused for not being only a read. `fold`: how the disk of this machine compares names. */
export function reasonForCode(words: readonly string[], spellings: readonly string[], patterns: readonly RegExp[], fold: (name: string) => string = onDisk): string {
  return spellsFileOfTheGuard(words, spellings, patterns, fold) ? CODE_REASON : CODE_MAY_NAME_REASON
}
