/*
 * The files of settings of `aria2c` and `yt-dlp`, by the documentation of each: what they say becomes options of the command, so the rules for a word judge it.
 */

/** The values of an option in the words: behind a `=`, stuck to its letter, or in the next word. */
const valuesOf = (words: readonly string[], long: string, letter?: string): readonly string[] => words.flatMap((word, at) => {
  if (word === long || word === `-${letter}`) return [words[at + 1] ?? '']
  return word.startsWith(`${long}=`) ? [word.slice(long.length + 1)] : letter !== undefined && word.startsWith(`-${letter}`) ? [word.slice(2)] : []
})

/** A text as it is written, and with the letters that `printf` and `echo -e` take for the end of a line, or for the sign of a field. */
const readings = (text: string): readonly string[] => [...new Set([text, text.replace(/\\n/g, '\n')].flatMap((one) => [one, one.replaceAll('%%(', '%(')]))]

/** Options with which less is written. They may stand in a text that the tool does not read, or for one address of many, so they do not count. */
const LESS = /^(?:--(?:dry-run|show-files)=(?!false$).*|--follow-(?:torrent|metalink)=false|-[sjJF]|--simulate|--dump-json|--dump-single-json|--list-formats)$/s

/** `aria2c` has a line `name=value` for each option, both in its settings and, with blanks in front, below an address in a list. */
export const ARIA2C = {
  files: (words: readonly string[]): readonly string[] => [...valuesOf(words, '--conf-path'), ...valuesOf(words, '--input-file', 'i')],
  own: ['aria2.conf'],
  options: (_words: readonly string[], texts: readonly string[]): readonly (readonly string[])[] => [texts.flatMap(readings).flatMap((text) => [...text.matchAll(/^[^\S\n]*([a-z][a-z0-9-]+)=(.*)$/gm)].map(([, name = '', value = '']) => `--${name}=${value.trim()}`)).filter((option) => !LESS.test(option))],
}

/** The words of a line of options: a quote holds a word together. */
const wordsOf = (line: string): readonly string[] => [...line.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g)].map(([word]) => word.replace(/"([^"]*)"|'([^']*)'/g, (_, double?: string, single?: string) => double ?? single ?? ''))

/** `yt-dlp` has options as they stand in a line of shell, a value on the next line too. */
export const YT_DLP = {
  files: (words: readonly string[]): readonly string[] => ['--config-locations', '--config-location'].flatMap((name) => valuesOf(words, name)),
  own: ['yt-dlp.conf', 'config', 'config.txt', 'yt-dlp.conf.txt'],
  options: (_words: readonly string[], texts: readonly string[]): readonly (readonly string[])[] => [texts.flatMap(readings).filter((text) => /^\s*-/m.test(text)).flatMap((text) => text.split('\n')).filter((line) => !/^\s*#/.test(line)).flatMap(wordsOf).filter((word) => !LESS.test(word))],
}
