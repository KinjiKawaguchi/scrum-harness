import { basename } from 'node:path'
import { asCopy, asFetched, isDecidedLater, quoted } from './handed-paths.ts'
import { checkTime } from './judging-time.ts'
import { toolOf } from './tool-names.ts'

/**
 * What a transfer program is told, in its words or on its input: the files that it sends or fetches, the folder of this machine that it goes to, and the lines that it hands to a shell here.
 * Each is given as a line of shell that does the same to this machine.
 */

/** The programs with commands of this kind, and the options that hold some of them. */
export const TRANSFER_PROGRAMS: ReadonlyMap<string, readonly string[]> = new Map([['sftp', []], ['ftp', []], ['tnftp', []], ['lftp', ['-c', '-e', '--execute']], ['smbclient', ['-c', '--command']], ['tftp', []]])
/** Whether a program takes commands of this kind on its input. */
export const isTransferProgram = (word: string): boolean => TRANSFER_PROGRAMS.has(toolOf(word))

/** The commands, also by the short names that some of the programs take. */
const SENDS = /^(?:pu|put|mp|mput|rep|reput|se|send|app|append)$/
const FETCHES = /^(?:ge?|get|mg|mget|reg|reget|rec|recv|newer|pget)$/
const GOES_TO = /^lcd?$/
/** The options of the commands of `lftp` whose value is the next word. The commands of the other programs have none: a `-P` of `sftp` stands alone. */
const VALUED = new Set(['-O', '-o', '-P', '-x', '-X', '-i', '-I', '-N', '--exclude', '--include', '--exclude-glob', '--include-glob', '--parallel', '--newer-than', '--older-than', '--size-range', '--target-directory'])
/** Those of them that name the place where the files go. */
const NAMES_THE_PLACE = new Set(['-O', '-o', '--target-directory'])

/** The words of each command in a line. A quote or a backslash holds a word together, and a `;` may end a command, as `&&` does to `lftp`. */
function commandsOf(program: string, text: string): readonly (readonly string[])[] {
  const commands: string[][] = [[]]
  for (const [found] of text.matchAll(/(?:\\[^\n]|"(?:\\[^\n]|[^"\\\n])*"?|'[^'\n]*'?|[^\s;"'\\])+|;/g)) {
    if (found === ';' || (found === '&&' && program === 'lftp')) commands.push([])
    else commands.at(-1)?.push(found.replace(/\\(.)|"((?:\\.|[^"\\])*)"?|'([^']*)'?/g, (_, one?: string, double?: string, single?: string) => one ?? double?.replace(/\\(.)/g, '$1') ?? single ?? ''))
  }
  return commands.filter((words) => words.length > 0)
}

/** The place of a file that is fetched without a name: its own name, in the folder that the program is in. What a pattern fetches is named by the other machine; `tftp` has no patterns, and takes the host in front of the path. */
const ownPlace = (program: string, path: string): string => (program === 'tftp' ? basename(path.replace(/^(?:\[[^\]]*\]|[^:/]*):/, '')) : /[*?[{]/.test(basename(path)) ? '.' : basename(path))

/** The settings of `lftp` that name a program or commands to run: the program to connect with, the one that checks a transfer, and what is run at an event. */
const RUN_BY_SETTING = ['connect-program', 'verify-command', 'at-exit', 'at-exit-bg', 'at-exit-fg', 'at-background', 'at-terminate', 'at-finish', 'at-queue-finish'].map((name) => name.split('-'))

/** Whether a name stands for one of them: the part in front of a `:` may be left out, each word of the name may be cut short with `_` for `-`, and a host may stand behind a `/`. */
const isRunBySetting = (written: string): boolean => {
  const words = (written.replace(/\/.*$/s, '').split(':').at(-1) ?? '').split(/[-_]/)
  return RUN_BY_SETTING.some((name) => words.length <= name.length && words.every((word, at) => word !== '' && (name[at] as string).startsWith(word)))
}

/** The lines that a command hands to a shell beside a `!`: behind a `|`, behind `shell` and `source -e`, in such a setting, and behind `--on-change` of `mirror`. */
function handedOver(words: readonly string[]): readonly string[] {
  const [verb = '', first = '', ...more] = words
  const pipe = words.findIndex((word, at) => at > 0 && word.startsWith('|'))
  const behindPipe = pipe === -1 ? [] : [[(words[pipe] as string).slice(1), ...words.slice(pipe + 1)].join(' ')]
  const shell = verb === 'shell' ? [words.slice(1).join(' ')] : verb === 'source' && first === '-e' ? [more.join(' ')] : []
  const set = verb === 'set' && isRunBySetting(first) ? [more.join(' ')] : []
  const changed = verb === 'mirror' ? words.flatMap((word, at) => (word === '--on-change' ? [words[at + 1] ?? ''] : word.startsWith('--on-change=') ? [word.slice('--on-change='.length)] : [])) : []
  return [...behindPipe, ...shell, ...set, ...changed].map((line) => line.replace(/^\s*!/, '')).filter((line) => line.trim() !== '')
}

/** What one command does to this machine. */
function linesOfCommand(program: string, words: readonly string[]): readonly string[] {
  const [verb = '', ...behind] = words
  const command = verb.toLowerCase()
  const isBehind = (at: number, options: ReadonlySet<string>): boolean => program === 'lftp' && options.has(behind[at - 1] ?? '')
  const files = behind.filter((word, at) => !word.startsWith('-') && !isBehind(at, VALUED))
  // Also read as if no option had a value, as the value of some may be left out.
  const plain = behind.filter((word) => !word.startsWith('-'))
  const places = behind.filter((_, at) => isBehind(at, NAMES_THE_PLACE))
  // To `sftp` the names with an `m` are the same commands; the other programs take each of the words.
  const takesMany = (command.startsWith('m') && program !== 'sftp') || (program === 'tftp' && files.length > 2)
  const written = (paths: readonly string[]): readonly string[] => paths.filter((path) => !isDecidedLater(path)).map(asFetched)
  // `mirror -R` sends the first folder to the second, and `mirror` fetches it.
  if (command === 'mirror') return behind.some((word) => /^-[A-Za-z]*R|^--reverse$/.test(word)) ? [files[0] ?? '.', ...plain.slice(0, 1)].map(asCopy) : written([files[1] ?? '.', ...places, ...plain.slice(1, 2)])
  // The second word of `put` is a name on the other side, but for a program that sends each of them.
  if (SENDS.test(command)) return (takesMany || program === 'lftp' ? plain : plain.slice(0, 1)).map(asCopy)
  if (!FETCHES.test(command)) return []
  // What is fetched without a name goes by its own.
  return written([...(takesMany || files.length < 2 ? files.map((path) => ownPlace(program, path)) : files.slice(1, 2)), ...places, ...(program === 'tftp' ? [] : plain.slice(1, 2))])
}

/** A line for the shell of this machine: all that stands behind a `!` at the start of a command. In a batch a `-` or a `@` may stand in front. */
const FOR_THE_SHELL = /(?:^|;)[\s@-]*!(.*)$/

/** The lines of shell that do what a text tells the program. Where it goes to a folder, they are one text in its order, as each command starts from the folder that the last one went to. */
function linesOfText(program: string, text: string): readonly string[] {
  let goes = false
  const does = text.split(/\r?\n/).flatMap((line) => {
    checkTime()
    const shell = FOR_THE_SHELL.exec(line)
    const told = commandsOf(program, shell === null ? line : line.slice(0, shell.index)).flatMap(([first = '', ...rest]) => {
      const verb = first.replace(/^[-@]+/, '')
      const handed = handedOver([verb, ...rest]).map((line) => ({ shell: line }))
      if (!GOES_TO.test(verb.toLowerCase()) || rest[0] === undefined) return [...linesOfCommand(program, [verb, ...rest]), ...handed]
      goes = true
      return [`cd ${quoted(rest[0])}`]
    })
    return shell === null ? told : [...told, { shell: shell[1] as string }]
  })
  if (!goes) return does.map((one) => (typeof one === 'string' ? one : one.shell))
  // A line for the shell does not move the program to another folder. Where the program cannot go to one, it stays, so each command is read from where the line stands too.
  return [...does.filter((one) => typeof one !== 'string' || !one.startsWith('cd ')).map((one) => (typeof one === 'string' ? one : one.shell)), does.map((one) => (typeof one === 'string' ? one : `bash -c ${quoted(one.shell)}`)).join('\n')]
}

/** The commands in the words of a transfer program (`lftp -c 'put a'`). */
export function transferTexts(name: string, words: readonly string[]): readonly string[] {
  // To `tftp` all the words behind `-c` are one command.
  const told = toolOf(name) === 'tftp' ? words.findIndex((word) => /^-[46lvV]*c$/.test(word)) : -1
  if (told !== -1) return [words.slice(told + 1).map(quoted).join(' ')]
  const program = toolOf(name)
  const options = TRANSFER_PROGRAMS.get(program) ?? []
  // `lftp` takes a long name that is cut short.
  const isName = (written: string, option: string): boolean => written === option || (program === 'lftp' && option.startsWith('--') && written.length > 3 && option.startsWith(written))
  return words.flatMap((word, at) => {
    if (options.some((option) => isName(words[at - 1] ?? '', option))) return [word]
    const [, long = '', joined] = /^(--[^=]+)=(.*)$/s.exec(word) ?? []
    // The value of a letter may be joined to it (`-e'…'`).
    return options.flatMap((option) => (option.startsWith('--') ? (joined !== undefined && isName(long, option) ? [joined] : []) : word.length > 2 && word.startsWith(option) ? [word.slice(2)] : []))
  })
}

/** What a transfer program is told: `put local [remote]` sends a path of this machine, `get remote [local]` writes one, `lcd` goes to a folder, and `!line` runs a line of shell here. */
export function transferLines(name: string, texts: readonly string[]): readonly string[] {
  return isTransferProgram(name) ? [...new Set(texts.flatMap((text) => linesOfText(toolOf(name), text)))] : []
}
