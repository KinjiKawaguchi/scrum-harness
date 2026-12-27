/** An option of a container program as the program reads it, with the value that stands in the same word (null where the next word would be the value). */
export type OptionWord = { readonly name: string; readonly value: string | null }

/** The letters of the switches that may stand in one word in front of an option with a value: `-D` of every program, `-d` and `-q` of a stack, `-r` of `podman`. */
const SWITCH_LETTERS = 'Ddqr'

/**
 * The option of a word. Short options may stand in one word (`-dc file`, `-dcfile`): the first of them that takes a value, one of `valued`, is the option that is told, and has the rest of the word as its value.
 * Behind a letter that is no known switch, the rest of the word may be the value of that one (`-ntool`), so the word is told as it stands.
 */
export function optionOf(word: string, valued: string): OptionWord {
  const [, name, value] = /^(--[\w-]+)=(.*)$/s.exec(word) ?? new RegExp(`^-[${SWITCH_LETTERS}]*([${valued}])(.*)$`, 's').exec(word) ?? []
  if (name === undefined || value === undefined) return { name: word, value: null }
  return name.startsWith('--') ? { name, value } : { name: `-${name}`, value: value === '' ? null : value.replace(/^=/, '') }
}
