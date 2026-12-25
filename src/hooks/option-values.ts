/** The values of an option: in the next word, or stuck to the name (`-v/path`, `--volume=/path`, `-v=/path`). A short one may stand behind letters that take no value (`-itv /path`). */
export function valuesOf(words: readonly string[], name: string): readonly string[] {
  return words.flatMap((word, at) => {
    if (word === name) return words[at + 1] === undefined ? [] : [words[at + 1] as string]
    if (name.startsWith('--')) return word.startsWith(`${name}=`) ? [word.slice(name.length + 1)] : []
    const letters = word.startsWith(name) ? word : word.replace(/^-[ditPqR]+(?=[A-Za-z])/, '-')
    if (letters === name) return words[at + 1] === undefined ? [] : [words[at + 1] as string]
    return letters.startsWith(name) ? [letters.slice(name.length).replace(/^=/, '')] : []
  })
}
