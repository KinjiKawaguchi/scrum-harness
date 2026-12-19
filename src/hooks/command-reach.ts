import { basename } from 'node:path'
import { simpleCommands, TOO_DEEP, type SimpleCommand } from './shell-words.ts'

/**
 * The commands a line of shell runs, as far as they can be told from the text: the ones it names, and the ones it hands on to (a shell's string, `eval`, `find -exec`,
 * `env -S`, `su -c`, `script -c`, `watch`, `parallel`). What is handed on in a way the text does not show (a shell that reads its commands from its input, a program that
 * takes its arguments from its input) is said so, as a command whose word is `TOO_DEEP`, so that what decides on the commands can refuse the line instead of clearing the part it saw.
 */

/** What may stand in front of a command and run it, with the options of each that take a value (which are not the command). */
export const WRAPPERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['sudo', new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T'])],
  ['env', new Set(['-u', '-C', '-S', '-P'])],
  ['xargs', new Set(['-I', '-n', '-P', '-L', '-s', '-d', '-E', '-a'])],
  ['nice', new Set(['-n'])],
  ['timeout', new Set(['-s', '-k'])],
  ['exec', new Set(['-a'])],
  ['nohup', new Set()],
  ['command', new Set()],
  ['builtin', new Set()],
  ['time', new Set()],
  ['stdbuf', new Set(['-i', '-o', '-e'])],
  ['setsid', new Set()],
  ['doas', new Set(['-u', '-C'])],
  ['flock', new Set(['-w', '--timeout', '--wait', '-E', '--conflict-exit-code'])],
  ['chrt', new Set()],
  ['taskset', new Set(['-c', '--cpu-list'])],
  ['ionice', new Set(['-c', '-n', '-t', '-p', '-P', '-u'])],
  ['unbuffer', new Set()],
  ['chroot', new Set(['--userspec', '--groups'])],
  ['nsenter', new Set(['-t', '--target', '-S', '--setuid', '-G', '--setgid', '-W', '--wd'])],
  ['unshare', new Set(['-R', '--root', '-w', '--wd', '-S', '--setuid', '-G', '--setgid', '--propagation', '--setgroups', '--map-user', '--map-group', '--map-users', '--map-groups'])],
  ['setpriv', new Set(['--reuid', '--regid', '--ruid', '--euid', '--rgid', '--egid', '--groups', '--inh-caps', '--bounding-set', '--ambient-caps', '--securebits', '--pdeathsig', '--selinux-label', '--apparmor-profile'])],
  ['setarch', new Set()],
  ['runcon', new Set(['-t', '--type', '-u', '--user', '-r', '--role', '-l', '--range'])],
  ['cpulimit', new Set(['-l', '--limit', '-p', '--pid', '-e', '--exe'])],
  ['chpst', new Set(['-u', '-U', '-b', '-e', '-/', '-C', '-n', '-l', '-L', '-m', '-d', '-o', '-p', '-f', '-c'])],
  ['eatmydata', new Set()],
  ['catchsegv', new Set()],
  ['proot', new Set(['-r', '-R', '-b', '-B', '-w', '-q', '-k', '-i', '-v'])],
  ['bwrap', new Set(['--tmpfs', '--proc', '--dev', '--dir', '--chdir', '--uid', '--gid', '--hostname', '--remount-ro', '--lock-file', '--sync-fd', '--userns', '--userns2', '--pidns', '--block-fd', '--info-fd', '--json-status-fd', '--seccomp', '--exec-label', '--file-label', '--cap-add', '--cap-drop', '--perms', '--argv0', '--unsetenv'])],
])
/** The options of a program put in front of a command that take two values (`bwrap --bind from to`), which are not the command either. */
const PAIR_OPTIONS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['bwrap', new Set(['--bind', '--bind-try', '--dev-bind', '--dev-bind-try', '--ro-bind', '--ro-bind-try', '--symlink', '--setenv', '--file', '--bind-data', '--ro-bind-data', '--chmod'])],
])
/** The words that come right after the options of a program that is put in front of a command and are its own: the lock file, the priority, the mask of processors. */
const OWN_WORDS: ReadonlyMap<string, number> = new Map([['flock', 1], ['chrt', 1], ['taskset', 1], ['chroot', 1], ['runcon', 1]])
/** Options that stand where the own word would (`taskset -c list command`, `runcon -t type command`): with one of them the program has no such word. */
const OWN_WORD_REPLACED_BY: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['taskset', new Set(['-c', '--cpu-list'])],
  ['runcon', new Set(['-t', '--type', '-u', '--user', '-r', '--role', '-l', '--range', '-c', '--compute'])],
])
export const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh'])
/** Commands that change every file they are given. */
export const WRITES_ANY = new Set(['mv', 'ln', 'tar', 'touch', 'chmod', 'chown', 'truncate', 'tee', 'rm', 'rmdir', 'unlink', 'shred', 'patch', 'gzip', 'gunzip', 'bzip2', 'bunzip2', 'xz', 'unxz', 'zstd', 'mkfifo'])
/** Commands that write their last argument (the destination); their sources are only read. */
export const WRITES_LAST = new Set(['cp', 'install', 'rsync', 'ditto', 'scp', 'split', 'csplit'])
/** Commands that only show their arguments or read what they are given, so that a protected program named among them is text and not run. */
export const TEXT_TOOLS = new Set(['echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'cat', 'head', 'tail', 'wc', 'ls', 'which', 'man', 'diff', 'sort'])
/** Programs a guard keeps an agent from, which a program that takes its arguments from its input can be made to run with the word that is refused. */
const GUARDED_PROGRAMS = new Set(['scrum', 'scrum.sh', 'agency', 'nc', 'ncat', 'socat'])
/** How many shells or evals may stand in one another before the line is no longer read. */
const MOST_SHELL_DEPTH = 3
const UNREAD: SimpleCommand = { words: [TOO_DEEP], redirects: [] }

const isAssignment = (word: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)
const nonOptions = (words: readonly string[]): readonly string[] => words.filter((word) => !word.startsWith('-'))

/** What a command is, once what runs it is taken off: the assignments in front of it, `sudo`, `env`, `nohup` and the like; and which of those stood in front. */
export function unwrap(words: readonly string[]): { readonly rest: readonly string[]; readonly wrappers: ReadonlySet<string> } {
  let rest = words
  const wrappers = new Set<string>()
  while (rest.length > 0) {
    const first = rest[0] as string
    if (isAssignment(first)) rest = rest.slice(1)
    else if (WRAPPERS.has(basename(first))) {
      wrappers.add(basename(first))
      const valued = WRAPPERS.get(basename(first)) as ReadonlySet<string>
      const arguments_ = rest.slice(1)
      let start = 0
      while (start < arguments_.length) {
        const word = arguments_[start] as string
        if (word.startsWith('-')) start += PAIR_OPTIONS.get(basename(first))?.has(word) === true ? 3 : valued.has(word) ? 2 : 1
        else if (isAssignment(word) || (basename(first) === 'timeout' && /^\d+[smhd]?$/.test(word))) start += 1
        else break
      }
      const replaced = OWN_WORD_REPLACED_BY.get(basename(first))
      const own = replaced !== undefined && arguments_.slice(0, start).some((word) => replaced.has(word)) ? 0 : (OWN_WORDS.get(basename(first)) ?? 0)
      rest = arguments_.slice(Math.min(start + own, arguments_.length))
    } else break
  }
  return { rest, wrappers }
}

export const effective = (words: readonly string[]): readonly string[] => unwrap(words).rest

/** The commands `find` runs: what follows `-exec`, `-execdir`, `-ok` or `-okdir`, up to its `;` or `+`. */
export function executedByFind(words: readonly string[]): readonly SimpleCommand[] {
  return words.flatMap((word, index): SimpleCommand[] => {
    if (!['-exec', '-execdir', '-ok', '-okdir'].includes(word)) return []
    const rest = words.slice(index + 1)
    const end = rest.findIndex((one) => one === ';' || one === '+')
    return [{ words: end === -1 ? rest : rest.slice(0, end), redirects: [] }]
  })
}

/** The value of an option that takes one, as `-c string`, `--command string` or `--command=string`; null when it is not there. */
function optionValue(words: readonly string[], names: readonly string[]): string | null {
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] as string
    if (names.includes(word)) return words[index + 1] ?? null
    const joined = names.find((name) => name.startsWith('--') && word.startsWith(`${name}=`))
    if (joined !== undefined) return word.slice(joined.length + 1)
    // A short option takes its value stuck to it too: `-Pless`.
    const stuck = names.find((name) => /^-[A-Za-z]$/.test(name) && word.startsWith(name) && word.length > name.length)
    if (stuck !== undefined) return word.slice(stuck.length)
  }
  return null
}

/** What a command that is not read by name may run among its words, for a program that puts another in front of a command and is not in the list of those: a shell, a guarded program, or a program that writes. */
const HIDDEN_BEHIND = new Set([...SHELLS, 'eval', 'trap', 'xargs', ...GUARDED_PROGRAMS, ...WRITES_ANY, ...WRITES_LAST, 'dd'])

/**
 * Whether the word at `index` is where a program is run and not an argument of the program before it: a bare name or an absolute path (a file or folder named like
 * a shell, `build/bash`, is not one), and nothing but options before it (`cp x sh` and `chmod +x sh` name a file).
 */
function isProgramPosition(words: readonly string[], index: number): boolean {
  const word = words[index] as string
  return (!word.includes('/') || word.startsWith('/')) && words.slice(1, index).every((before) => before.startsWith('-'))
}

/** Whether the word after `index` hands a string to the shell at `index` (`-c`, `-lc`, `-ec`), wherever the shell stands. */
const isShellString = (words: readonly string[], index: number): boolean => SHELLS.has(basename(words[index] as string)) && /^-[A-Za-z]*c[A-Za-z]*$/.test(words[index + 1] ?? '')

/** The command that follows, from the first word that can be one, in a line of a program that is not known: judged as if it were the command itself. */
function behindUnknown(command: SimpleCommand, words: readonly string[]): SimpleCommand | null {
  const name = basename(words[0] ?? '')
  // The words of a program that shows text, or that writes the files it is given, are names of files: it runs nothing among them.
  if (TEXT_TOOLS.has(name) || WRITES_ANY.has(name) || WRITES_LAST.has(name)) return null
  const at = words.findIndex((word, index) => index > 0 && HIDDEN_BEHIND.has(basename(word)) && (!SHELLS.has(basename(word)) || isProgramPosition(words, index) || isShellString(words, index)))
  return at === -1 ? null : { words: words.slice(at), redirects: command.redirects, ...(command.inputs === undefined ? {} : { inputs: command.inputs }) }
}

/** The string a `trap` runs when its signal comes: its first word once `--` is taken off. None for a reset (a signal alone, or `-` for the action). */
function trapString(arguments_: readonly string[]): string | null {
  const words = arguments_.filter((word) => word !== '--')
  if (words.length < 2 || words[0] === '-') return null
  return words[0] as string
}

/** The callback of `mapfile -C` and `readarray -C` and the command of `complete -C`, which the shell runs: `-C text` or `-Ctext`. */
function callbackOf(arguments_: readonly string[]): string | null {
  const found = arguments_.findIndex((word) => word === '-C' || (/^-[A-Za-z]*C./.test(word) && !word.startsWith('--')))
  if (found === -1) return null
  const word = arguments_[found] as string
  if (word === '-C') return arguments_[found + 1] ?? null
  return word.slice(word.indexOf('C') + 1)
}

/** The string `env -S` splits into a command, wherever `env` stands in the words. */
function envString(words: readonly string[]): string | null {
  const at = words.findIndex((word) => basename(word) === 'env')
  if (at === -1) return null
  const rest = words.slice(at + 1)
  const found = rest.findIndex((word) => word === '-S' || word === '--split-string' || (word.startsWith('-S') && word.length > 2) || word.startsWith('--split-string='))
  if (found === -1) return null
  const word = rest[found] as string
  if (word === '-S' || word === '--split-string') return rest[found + 1] ?? null
  return word.startsWith('--split-string=') ? word.slice('--split-string='.length) : word.slice(2)
}

/** Whether a shell takes its commands from its input: no string, no script file (or `-s`), so what it runs is in a pipe, a here-document or a here-string. */
function readsItsInput(arguments_: readonly string[]): boolean {
  if (arguments_.some((word) => word === '--version' || word === '--help' || word === '-V')) return false
  if (arguments_.some((word) => /^-[a-zA-Z]*s[a-zA-Z]*$/.test(word))) return true
  return nonOptions(arguments_).every((word) => word === '-') || nonOptions(arguments_).length === 0
}

/** The command `watch` runs: what is left after its options, one string that its own shell reads. */
function watchString(arguments_: readonly string[]): string | null {
  let index = 0
  while (index < arguments_.length && (arguments_[index] as string).startsWith('-')) index += ['-n', '--interval'].includes(arguments_[index] as string) ? 2 : 1
  return index < arguments_.length ? arguments_.slice(index).join(' ') : null
}

/** What `parallel` runs: the command it is given with each item (stands as one command with the items as its arguments), or each item as a command when none is given. */
function parallelCommands(arguments_: readonly string[]): { readonly items: readonly string[]; readonly template: readonly string[]; readonly hasItems: boolean } {
  const valued = new Set(['-j', '--jobs', '-n', '-N', '-a', '--arg-file', '-S', '--sshlogin', '-I', '--results'])
  const separator = arguments_.findIndex((word) => /^:::[:+]?$/.test(word))
  const before = separator === -1 ? arguments_ : arguments_.slice(0, separator)
  const template: string[] = []
  for (let index = 0; index < before.length; index += 1) {
    const word = before[index] as string
    if (word.startsWith('-')) index += valued.has(word) ? 1 : 0
    else template.push(word)
  }
  return { items: separator === -1 ? [] : arguments_.slice(separator + 1).filter((word) => !/^:::[:+]?$/.test(word)), template, hasItems: separator !== -1 }
}

/** What one command hands on, read from its words (`depth` counts the shells and evals it stands in). */
function handedOn(command: SimpleCommand, depth: number): readonly SimpleCommand[] {
  const { rest: words, wrappers } = unwrap(command.words)
  const name = basename(words[0] ?? '')
  const arguments_ = words.slice(1)
  const isTooDeep = depth >= MOST_SHELL_DEPTH
  const inner = (text: string): readonly SimpleCommand[] => (isTooDeep ? [UNREAD] : allCommands(text, depth + 1))
  const again = (found: readonly SimpleCommand[]): readonly SimpleCommand[] => found.flatMap((one) => (isTooDeep ? [UNREAD] : [one, ...handedOn(one, depth + 1)]))
  const string = envString(command.words)
  // `flock lockfile -c command` runs its string in a shell.
  const flockAt = command.words.findIndex((word) => basename(word) === 'flock')
  const flockString = wrappers.has('flock') && flockAt !== -1 ? optionValue(command.words.slice(flockAt + 1), ['-c', '--command']) : null
  const viaEnv = [...(string === null ? [] : inner(string)), ...(flockString === null ? [] : inner(flockString))]
  if (SHELLS.has(name)) {
    const flag = words.findIndex((word) => /^-[a-z]*c$/.test(word))
    if (flag !== -1) return [...viaEnv, ...(words[flag + 1] === undefined ? [] : inner(words[flag + 1] as string))]
    return [...viaEnv, ...(readsItsInput(arguments_) || command.inputs !== undefined ? [UNREAD] : [])]
  }
  if (name === 'find') return [...viaEnv, ...again(executedByFind(words))]
  if (name === 'eval') return [...viaEnv, ...inner(arguments_.join(' '))]
  if (name === 'trap') {
    const text = trapString(arguments_)
    return [...viaEnv, ...(text === null ? [] : inner(text))]
  }
  if (name === 'mapfile' || name === 'readarray' || name === 'complete') {
    const text = callbackOf(arguments_)
    return [...viaEnv, ...(text === null ? [] : inner(text))]
  }
  if (name === 'script' || name === 'su' || name === 'runuser') {
    const text = optionValue(arguments_, ['-c', '--command'])
    return [...viaEnv, ...(text === null ? [] : inner(text))]
  }
  if (name === 'man') {
    const text = optionValue(arguments_, ['-P', '--pager'])
    return [...viaEnv, ...(text === null ? [] : inner(text))]
  }
  if (name === 'git') return [...viaEnv, ...gitConfigCommands(arguments_).flatMap(inner)]
  const programOptions = PROGRAM_OPTIONS.get(name)
  if (programOptions !== undefined) {
    const program = optionValue(arguments_, programOptions)
    const first = basename((program ?? '').trim().split(/\s+/)[0] ?? '')
    return [...viaEnv, ...(GUARDED_PROGRAMS.has(first) || SHELLS.has(first) ? [UNREAD] : [])]
  }
  if (name === 'watch') {
    const text = watchString(arguments_)
    return [...viaEnv, ...(text === null ? [] : inner(text))]
  }
  if (name === 'parallel') return [...viaEnv, ...parallelRuns(arguments_, again, inner)]
  if (wrappers.has('xargs') && GUARDED_PROGRAMS.has(name) && nonOptions(arguments_).length === 0) return [...viaEnv, UNREAD]
  // A shell that takes its commands from a process substitution leaves `source` and `.` with nothing to read.
  if ((name === 'source' || name === '.') && nonOptions(arguments_).length === 0) return [...viaEnv, UNREAD]
  const behind = behindUnknown(command, words)
  return [...viaEnv, ...(behind === null ? [] : again([behind]))]
}

/** The configuration keys of git whose value is a command line that git runs (an alias counts when it starts with `!`). */
const GIT_COMMAND_KEYS = /^(core\.(pager|editor|sshcommand|fsmonitor|askpass|gitproxy)|diff\.external|sequence\.editor|gpg\.(.+\.)?program|pager\..+|(difftool|mergetool)\..+\.cmd|diff\..+\.(textconv|command)|filter\..+\.(clean|smudge|process)|merge\..+\.driver|trailer\..+\.command|interactive\.difffilter|uploadpack\.packobjectshook)$/i

/** The command lines that `git -c key=value` makes git run: the values of the keys above, and an alias or a credential helper that starts with `!`. */
function gitConfigCommands(arguments_: readonly string[]): readonly string[] {
  const found: string[] = []
  for (let index = 0; index < arguments_.length; index += 1) {
    const word = arguments_[index] as string
    if (!word.startsWith('-')) break
    if (word === '-C' || word === '--git-dir' || word === '--work-tree' || word === '--namespace') index += 1
    else if (word === '-c') {
      const setting = arguments_[index + 1] ?? ''
      index += 1
      const at = setting.indexOf('=')
      const key = at === -1 ? setting : setting.slice(0, at)
      const value = at === -1 ? '' : setting.slice(at + 1)
      if (GIT_COMMAND_KEYS.test(key) || (/^(alias\..+|credential\..*helper)$/i.test(key) && value.startsWith('!'))) found.push(value.startsWith('!') ? value.slice(1) : value)
    }
  }
  return found
}

/** The program a tool is told to run in an option's value (`rg --pre`, `sort --compress-program`), when it is a guarded program or a shell: its arguments cannot be told. */
const PROGRAM_OPTIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ['rg', ['--pre']],
  ['sort', ['--compress-program']],
])

/** What `parallel` runs, with what it cannot be told marked as unread: items it takes from its input where the command it runs is one a guard keeps, or no command at all. */
function parallelRuns(
  arguments_: readonly string[],
  again: (found: readonly SimpleCommand[]) => readonly SimpleCommand[],
  inner: (text: string) => readonly SimpleCommand[],
): readonly SimpleCommand[] {
  const { items, template, hasItems } = parallelCommands(arguments_)
  if (template.length === 0) return hasItems ? items.flatMap(inner) : [UNREAD]
  const program = basename(template[0] as string)
  if (!hasItems) return GUARDED_PROGRAMS.has(program) || SHELLS.has(program) ? (template.length === 1 ? [UNREAD] : again([{ words: template, redirects: [] }])) : []
  return again([{ words: [...template, ...items], redirects: [] }])
}

/** The commands a line runs, with the ones it hands on to read too. */
export function allCommands(source: string, depth = 0): readonly SimpleCommand[] {
  const commands = simpleCommands(source)
  return [...commands, ...commands.flatMap((command) => handedOn(command, depth))]
}

/** Whether a command line holds something the guards cannot read: a line nested too deeply for the reader of words, or a shell or eval in one another too many times, or a hand-on that the text does not show. */
export function isUnreadable(source: string): boolean {
  return allCommands(source).some((command) => command.words.includes(TOO_DEEP))
}
