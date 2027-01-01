/**
 * The variables that make an interpreter or a runtime load code of the line's choosing before it runs what it was asked to (`NODE_OPTIONS=--require file`). Some name a
 * file to run whatever their value; others carry options, and only an option that loads code counts, since the same variable is set for ordinary work (`--max-old-space-size`).
 */

/** The words of a value, split where a shell would split an option string. */
const wordsOf = (value: string): readonly string[] => value.split(/[\s'"]+/).filter((word) => word !== '')

/** Whether any word of the value starts with one of the prefixes. */
const hasWordStartingWith = (value: string, prefixes: readonly string[]): boolean => wordsOf(value).some((word) => prefixes.some((prefix) => word.startsWith(prefix)))

/** Whether the value has a short option that takes a library (`-r`, `-rfile`) but not a long option that only begins with the same letter. */
const hasShortOption = (value: string, letters: string): boolean => wordsOf(value).some((word) => new RegExp(`^-[${letters}]`).test(word))

/** The variables whose value names a file or a program that is run whatever it says. */
const ALWAYS_LOADS = new Set(['PYTHONSTARTUP', 'LUA_INIT', 'LUA_INIT_5_1', 'LUA_INIT_5_2', 'LUA_INIT_5_3', 'LUA_INIT_5_4'])

/** The variables that carry options, and what in their value loads code. */
const LOADS_BY_OPTION: ReadonlyMap<string, (value: string) => boolean> = new Map([
  ['NODE_OPTIONS', (value) => hasShortOption(value, 'r') || hasWordStartingWith(value, ['--require', '--import', '--loader', '--experimental-loader'])],
  ['RUBYOPT', (value) => hasShortOption(value, 'r') || hasWordStartingWith(value, ['--require'])],
  ['PERL5OPT', (value) => hasShortOption(value, 'Mm')],
  ['JAVA_TOOL_OPTIONS', (value) => hasWordStartingWith(value, ['-javaagent', '-agentlib', '-agentpath', '-Xbootclasspath'])],
  ['_JAVA_OPTIONS', (value) => hasWordStartingWith(value, ['-javaagent', '-agentlib', '-agentpath', '-Xbootclasspath'])],
  ['JDK_JAVA_OPTIONS', (value) => hasWordStartingWith(value, ['-javaagent', '-agentlib', '-agentpath', '-Xbootclasspath'])],
  ['GOFLAGS', (value) => hasWordStartingWith(value, ['-toolexec', '--toolexec'])],
])

/** The names of those variables. */
export const LOADER_NAMES: ReadonlySet<string> = new Set([...ALWAYS_LOADS, ...LOADS_BY_OPTION.keys()])

/** Whether a word of a command sets (`NAME=value`, or adds to with `NAME+=value`) a variable to a value that makes a program load code. */
export function setsCodeLoading(word: string): boolean {
  const found = /^([A-Za-z_][A-Za-z0-9_]*)\+?=(.*)$/s.exec(word)
  if (found === null) return false
  const [, name = '', value = ''] = found
  if (ALWAYS_LOADS.has(name)) return true
  return LOADS_BY_OPTION.get(name)?.(value) ?? false
}
