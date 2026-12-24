import { dirname } from 'node:path'
import { checkTime } from './judging-time.ts'
import { textsPrinted } from './shell-escapes.ts'
import { bracesExpanded } from './spelled-names.ts'

/**
 * The command lines that GNU `parallel` makes. It joins its words with blanks, puts a value in the place of each mark (`{}`, `{.}`, `{/}`, `{2}`), or behind the words where there is no
 * mark, and gives the line to a shell. The values are the words behind `:::`, the lines of a file or the lines of its input. With no words of its own, each value is a line.
 */

/** The names it goes by: `sem` runs its words once, and the first word of `parset` names variables. */
export const PARALLELS: ReadonlySet<string> = new Set(['parallel', 'env_parallel', 'parset', 'sem'])
/** The value of an input that the line does not show. */
export const UNTOLD = '{}'
/** What a mark makes that is not worked out here: a variable that no line shows. */
const NOT_WORKED_OUT = '$PARALLEL_VALUE'

/** The options that take the next word as their value, by letter and by name, and the letters with a value that can only be stuck to them. */
const VALUED_LETTERS = 'BCDEHIJLNPSUWadjns'
const STUCK_LETTERS = 'eil'
const VALUED = new Set(('arg-file arg-file-sep arg-sep argfile argfilesep argsep basefile basenameextensionreplace basenamereplace bf bin block block-size block-timeout blocksize blocktimeout bner bnr bt col-sep colsep combine-exec combine-executable combineexec combineexecutable '
  + 'compress-program compressprogram ctag-string ctagstring debug decompress-program decompressprogram delay delimiter dirnamereplace dnr env er extensionreplace filter group-by groupby halt halt-on-error haltonerror header id jl joblog jobs limit linkinputsource load match max-args max-chars max-procs '
  + 'max-replace-args maxargs maxchars maxprocs maxreplaceargs memfree memsuspend milestone min-version minversion ms nice parens process-slot-var processslotvar profile recend recstart res result results retries return rpl rsync-opts rsyncopts semaphore-name semaphore-timeout semaphorename semaphoretimeout '
  + 'seqreplace shard slf slotreplace sql sql-and-worker sql-master sql-worker sqlandworker sqlmaster sqlworker ssh ssh-delay sshdelay sshlogin sshloginfile st tag-string tagstring tempdir template term-seq termseq tf timeout tmpdir tmpl total total-jobs totaljobs transfer-file transfer-files transferfile '
  + 'transferfiles trc trim usecompressprogram usedecompressprogram wd work-dir workdir xapplyinputsource').split(' '))
/** The options whose value is a command that it runs beside the lines. */
const RUNS_ITS_VALUE = ['limit', 'compress-program', 'compressprogram', 'usecompressprogram', 'decompress-program', 'decompressprogram', 'usedecompressprogram', 'ssh', 'filter']
/** The options that give a mark another sign. */
const RENAMED: ReadonlyMap<string, string> = new Map([['I', '{}'], ['i', '{}'], ['replace', '{}'], ['U', '{.}'], ['er', '{.}'], ['extensionreplace', '{.}'], ['bnr', '{/}'], ['basenamereplace', '{/}'], ['dnr', '{//}'], ['dirnamereplace', '{//}'], ['bner', '{/.}'], ['basenameextensionreplace', '{/.}'], ['seqreplace', '{#}'], ['slotreplace', '{%}']])

/** What `parallel` was told: its words up to the values, and what it takes the values from, in the order that their numbers have. */
type Source = { readonly values: readonly string[] } | { readonly file: string }
type Told = {
  readonly template: readonly string[]
  readonly sources: readonly Source[]
  readonly options: ReadonlyMap<string, string>
}

/** The options in front of the words, as letters and names with their values, and how many words they are. */
function optionsOf(words: readonly string[]): { readonly options: readonly (readonly [string, string])[]; readonly count: number } {
  const options: (readonly [string, string])[] = []
  let at = 0
  while (at < words.length && /^-./s.test(words[at] as string)) {
    const word = words[at] as string
    at += 1
    const next = (): string => words[at++] ?? ''
    if (word.startsWith('--')) {
      const [, name = '', value] = /^--([^=]*)(?:=([\s\S]*))?$/.exec(word) ?? []
      options.push([name, value ?? (VALUED.has(name) ? next() : '')])
      continue
    }
    for (let letter = 1; letter < word.length; letter += 1) {
      const name = word[letter] as string
      const isValued = VALUED_LETTERS.includes(name)
      const rest = word.slice(letter + 1)
      options.push([name, isValued && rest === '' ? next() : rest])
      if (isValued || STUCK_LETTERS.includes(name)) break
    }
  }
  return { options, count: at }
}

/** What the words behind the name of `parallel` tell it. */
function toldBy(name: string, words: readonly string[]): Told {
  const { options, count } = optionsOf(words)
  const told = new Map(options)
  const ofValues = told.get('arg-sep') ?? told.get('argsep') ?? ':::'
  const ofFiles = told.get('arg-file-sep') ?? told.get('argfilesep') ?? '::::'
  const isSeparator = (word: string): boolean => [ofValues, `${ofValues}+`, ofFiles, `${ofFiles}+`].includes(word)
  const behind = words.slice(name === 'parset' ? count + 1 : count)
  const first = name === 'sem' ? -1 : behind.findIndex(isSeparator)
  const template = first === -1 ? behind : behind.slice(0, first)
  const groups: { readonly isOfFiles: boolean; readonly words: string[] }[] = []
  for (const word of first === -1 ? [] : behind.slice(first)) {
    if (isSeparator(word)) groups.push({ isOfFiles: word === ofFiles || word === `${ofFiles}+`, words: [] })
    else groups.at(-1)?.words.push(word)
  }
  const files = options.filter(([option]) => ['a', 'arg-file', 'argfile'].includes(option)).map(([, file]) => ({ file }))
  const sources: readonly Source[] = [...files, ...groups.flatMap((group): readonly Source[] => (group.isOfFiles ? group.words.map((file) => ({ file })) : [{ values: group.words.flatMap(bracesExpanded).flatMap((value) => value.split('\n')) }]))]
  return { template, sources: sources.length === 0 ? [{ file: '-' }] : sources, options: told }
}

const isInput = (file: string): boolean => /^\+?-$|^\/dev\/|\(\)/.test(file)

/** What `parallel` takes its values from: the words of its line, files, and its input (where no values stand in the line, or where one of the files is its input). */
export function readBy(name: string, words: readonly string[]): { readonly values: readonly string[]; readonly files: readonly string[]; readonly isInputRead: boolean } {
  const { sources } = toldBy(name, words)
  const files = sources.flatMap((source) => ('file' in source ? [source.file] : []))
  return { values: sources.flatMap((source) => ('values' in source ? source.values : [])), files, isInputRead: files.some(isInput) }
}

/** The words of `parallel` in front of its values, without its options. */
export const templateOf = (name: string, words: readonly string[]): readonly string[] => toldBy(name, words).template

/** A value with a backslash in front of each sign that a shell would read as its own. What the shell of the line expands (a pattern, a variable, a substitution) stays as it is. */
const quoted = (value: string): string => value.replace(/[\s;|&<>()'"`\\#!]/g, '\\$&')

/** The words of `parallel` as one line. A substitution of a process stands in its word as `()`. */
const joined = (words: readonly string[]): string => words.map((word) => (/^[^\s$]*\(\)$/.test(word) ? word.replace('()', '/dev/fd/63') : word)).join(' ')

/** What is done to a value by the signs of its mark: `//` leaves its folder, `/` its name, and each dot takes one ending off. */
function changed(value: string, how: string): string {
  if (value === UNTOLD || how === '') return value
  if (how === '//') return dirname(value)
  const isName = how.startsWith('/')
  return Array.from({ length: how.length - (isName ? 1 : 0) }).reduce<string>((all) => all.replace(/\.[^/.]*$/, ''), isName ? value.replace(/^.*\//s, '') : value)
}

/** How the marks are found among the words: by their own signs, and by those that options give them. */
type Marks = { readonly pattern: RegExp; readonly renamed: ReadonlyMap<string, string>; readonly names: readonly string[]; readonly hasMore: boolean }

function marksOf(options: ReadonlyMap<string, string>, names: readonly string[]): Marks {
  const literal = (text: string): string => text.replace(/[^\w\s]/g, '\\$&')
  const renamed = new Map([...options].flatMap(([option, sign]) => (RENAMED.has(option) && sign !== '' ? [[sign, RENAMED.get(option) as string] as const] : [])))
  const parens = options.get('parens') ?? '{==}'
  const half = parens.length / 2
  const code = `${literal(parens.slice(0, half))}[\\s\\S]*?${literal(parens.slice(half))}`
  const own = (options.get('rpl') ?? '').split(/\s/)[0] ?? ''
  return { pattern: new RegExp([...[...renamed.keys(), ...(own === '' ? [] : [own])].map(literal), code, '\\{[^{}]*\\}'].join('|'), 'g'), renamed, names, hasMore: options.has('plus') || own !== '' }
}

/** The line that `parallel` makes of its words with the values of one run. */
function lineWith(template: string, { pattern, renamed, names, hasMore }: Marks, values: readonly string[], number: number): string {
  const all = values.map(quoted).join(' ')
  let isMarked = false
  const marked = (made: string): string => {
    isMarked = true
    return made
  }
  const line = template.replace(pattern, (written) => {
    const mark = renamed.get(written) ?? written
    // The mark whose sign another has taken is a text like any other.
    if (mark === written && [...renamed.values()].includes(mark)) return written
    if (mark === '{#}') return marked(String(number))
    if (mark === '{%}') return marked('1')
    const [, which, how = ''] = /^\{([^./{}]*)(\/\/|\/?\.{0,3})\}$/.exec(hasMore || !mark.includes('..') ? mark : '') ?? []
    if (which === '') return marked(how === '' ? all : values.map((value) => quoted(changed(value, how))).join(' '))
    const at = which === undefined ? 0 : /^-?\d+$/.test(which) ? Number(which) : names.indexOf(which) + 1
    if (at !== 0) return marked(quoted(changed(values.at(at > 0 ? at - 1 : at) ?? '', how)))
    // Code of Perl, or a mark of `--plus` or `--rpl`. It may be no mark as well, so the values stand behind the words too.
    return /^\{[^{}]*\}$/.test(mark) && !mark.startsWith('{=') && !hasMore ? written : NOT_WORKED_OUT
  })
  return isMarked ? line : `${line} ${all}`
}

/** The columns of a value, by the sign or the simple pattern that stands between them. */
function columnsOf(value: string, separator: string | undefined): readonly string[] {
  if (separator === undefined) return [value]
  return value.split(/^(?:\\?.|\[[^\]\\]*\])[+*]?$/s.test(separator) ? new RegExp(/^[+*?()[\\]$/.test(separator) ? `\\${separator}` : separator) : /[\s,;:|]+/)
}

/** More runs than this, or more text in all of their lines, and the line is not read. */
const MOST_RUNS = 10_000
const MOST_TEXT = 1_000_000

/** One value of each source, in every way they go together. */
function* together(sources: readonly (readonly string[])[]): Generator<readonly string[]> {
  const [first, ...others] = sources
  if (first === undefined) return yield []
  for (const value of first) for (const rest of together(others)) {
    checkTime()
    yield [value, ...rest]
  }
}

/** The values that `parallel` makes of a text it reads: its lines, or what stands between the signs that an option names. */
function valuesRead(text: string, options: ReadonlyMap<string, string>): readonly string[] {
  const sign = options.get('d') ?? options.get('delimiter')
  const between = sign === undefined ? [] : textsPrinted(sign).filter((one) => one !== '').flatMap((one) => text.split(one))
  return [...text.split(/[\n\0]|\\0+|\\x00/), ...between]
}

/** The lines that `parallel` runs as it reads its options. */
function linesMade(name: string, words: readonly string[], texts: readonly string[]): readonly string[] | null {
  const { template, sources, options } = toldBy(name, words)
  const has = (...names: readonly string[]): boolean => names.some((one) => options.has(one))
  const beside = RUNS_ITS_VALUE.flatMap((option) => options.get(option) ?? [])
  const folder = options.get('wd') ?? options.get('workdir') ?? options.get('work-dir') ?? '...'
  // `...` is a new folder of its own.
  const start = folder === '...' ? '' : `cd ${folder}; `
  const line = has('q', 'quote') ? template.map(quoted).join(' ') : joined(template)
  // With `--pipe` its input goes to the command, which the line shows.
  if (name === 'sem' || has('pipe', 'spreadstdin', 'pipepart', 'pipe-part')) return [...beside, `${start}${line}`]
  const read = [...new Set(texts.flatMap((text) => valuesRead(text, options)))]
  const given = sources.map((source) => ('values' in source ? source.values : read)).map((values) => (has('trim') ? [...values, ...values.map((value) => value.trim())] : values)).filter((values) => values.length > 0)
  if (given.length === 0) return beside
  if (given.reduce((runs, values) => runs * values.length, 1) > MOST_RUNS) return null
  if (line.trim() === '') return [...beside, ...[...together(given)].map((values) => `${start}${values.join(' ')}`)]
  const column = options.get('C') ?? options.get('colsep') ?? options.get('col-sep') ?? (has('csv') ? ',' : has('tsv') ? '\t' : undefined)
  const names = has('header') ? given.flatMap((values) => columnsOf(values[0] as string, column)) : []
  const runs = [...together(given)].map((values) => values.flatMap((value) => columnsOf(value, column)))
  const count = Math.max(...['n', 'N', 'L', 'l', 'max-args', 'maxargs', 'max-replace-args', 'maxreplaceargs', 'max-lines', 'maxlines'].map((option) => Number(options.get(option)) || 1))
  const several = count === 1 ? [] : runs.flatMap((_, at) => (at % count === 0 ? [runs.slice(at, at + count).flat()] : []))
  const marks = marksOf(options, names)
  const lines = new Set<string>()
  let length = 0
  for (const [at, values] of [...runs, ...several, ...(has('m', 'X', 'xargs') ? [runs.flat()] : [])].entries()) {
    checkTime()
    const made = `${start}${lineWith(line, marks, values, at + 1)}`
    length += made.length
    if (length > MOST_TEXT) return null
    lines.add(made)
  }
  return [...beside, ...lines]
}

/** The lines that `parallel` runs with the values of its arguments and those of the texts that it reads, or null where they are more than are read. */
export function linesOfParallel(name: string, words: readonly string[], texts: readonly string[]): readonly string[] | null {
  const own = linesMade(name, words, texts)
  // GNU `parallel` takes the word behind a bare `-i` for the sign of the mark, and another program of that name does not.
  const bare = words.slice(0, optionsOf(words).count).findIndex((word) => word === '-i' || word === '--replace')
  const other = bare === -1 ? [] : linesMade(name, words.map((word, at) => (at === bare ? '-I' : word)), texts)
  return own === null || other === null ? null : [...own, ...other]
}
