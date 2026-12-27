import { posix } from 'node:path'
import { optionsOfWords } from './curl-fields.ts'
import { ofBundle, settingsOf } from './curl-settings.ts'
import { asValue, expanded, NOTHING_SHOWN, TooMany, variablesOf, type ShownText } from './curl-variables.ts'
import { checkTime } from './judging-time.ts'

/*
 * The files that `curl` finds by an address. It reads groups of its own in an address and in the name of a file to upload (`tool_urlglob.c`): a list in braces, a range of letters or
 * numbers in brackets, and in newer versions a name in front of either. The name of an output may stand for what a group gave (`#1`, `#<name>`). Behind `file:` stands a path of this
 * machine (`urlapi.c`). An output may take its name from the address, and one folder may be put in front of every output (`tool_operate.c`). Each such file is given to the command as an option with a plain path, so the rules for a word judge it. An address of another kind names no file.
 */

/** The most readings that one word, and all words of a command together, have written out: past it their groups are written as patterns. */
const MOST_READINGS = 1024
/** The most readings of a word that hold a pattern: each pattern is looked up on the disk. */
const MOST_WITH_PATTERNS = 32
/** What stands for a group whose places are too many even as patterns. */
const ANY: readonly string[] = ['*']

/** A part of an address: the texts that it may stand for, and shorter patterns that cover them. A group has a place, and may have a name. */
type Part = { readonly texts: readonly string[]; readonly patterns: readonly string[]; readonly isGroup: boolean; readonly name?: string }

/** A part that no pattern stands for: its texts are all there is. */
const asWritten = (texts: readonly string[], isGroup: boolean, name?: string): Part => ({ texts, patterns: texts, isGroup, name })
const literal = (text: string): Part => asWritten([text], false)

/** The places of a range from one number to another, which may be the lower one. */
const places = (from: number, to: number, step: number): readonly number[] => Array.from({ length: Math.floor(Math.abs(to - from) / step) + 1 }, (_, at) => from + (from <= to ? at : -at) * step)

/** The numbers of a range, as wide as zeroes in front ask for: those of the first number, and in newer versions those of the last one. A long range is written as patterns of as many digits. */
function numbers(first: string, last: string, step: number): Pick<Part, 'texts' | 'patterns'> {
  const [from, to] = [Number(first), Number(last)]
  const widths = first.startsWith('0') ? [first.length] : last.startsWith('0') ? [0, last.length] : [0]
  const lengths = widths.flatMap((width) => places(...([Math.min(from, to), Math.max(from, to)].map((end) => Math.max(`${end}`.length, width)) as [number, number]), 1))
  const patterns = [...new Set(lengths)].map((length) => '[0-9]'.repeat(length))
  if (Math.abs(to - from) / step >= MOST_READINGS) return { texts: patterns, patterns }
  return { texts: widths.flatMap((width) => places(from, to, step).map((one) => `${one}`.padStart(width, '0'))), patterns }
}

function letters(first: string, last: string, step: number): Pick<Part, 'texts' | 'patterns'> {
  return { texts: places(first.charCodeAt(0), last.charCodeAt(0), step).map((code) => String.fromCharCode(code)), patterns: [`[${[first, last].sort().join('-')}]`] }
}

const VALUE = String.raw`\$\{[^{}]*\}`
/** The parts of an address in turn: a value that the line does not show, a sign behind a backslash, brackets that are no group (`[]`, an address of IPv6), a list, a range, and any other text. */
const PART = new RegExp([
  `(${VALUE})`, String.raw`\\([{}[\]])`, String.raw`(\[(?:[0-9A-Fa-f.]*:[0-9A-Fa-f.]*:[0-9A-Fa-f:.]*(?:%[^\]]*)?)?\])`,
  String.raw`(?:<([^>]{0,64})>)?(?:\{((?:${VALUE}|\\.|[^{}[\]\\])+)\}|\[(?:([A-Za-z])-([A-Za-z])|(\d+)-\s*(\d+))(?::(\d+))?\]|(\[[^\]$]*\$[^\]]*\]))`, String.raw`([^{}[\]\\$<]+|[^{}[\]])`,
].join('|'), 'gsy')

/** The parts of an address, or the whole of it as one text where a group is not as `curl` takes it: it then stops, or it was told to read no groups. */
function partsOf(address: string): readonly Part[] {
  const parts: Part[] = []
  let end = 0
  for (const found of address.matchAll(PART)) {
    checkTime()
    end = found.index + found[0].length
    const [, value, sign, brackets, name, list, letter, lastLetter, number, lastNumber, step = '1', unshown, other] = found
    const text = value ?? sign ?? brackets ?? other
    if (text !== undefined) parts.push(literal(text))
    else if (unshown !== undefined) parts.push(asWritten(['*'], true, name))
    else if (list !== undefined) parts.push(asWritten(list.split(/(?<!\\),/).map((one) => one.replace(/\\(.)/gs, '$1')), true, name))
    else if (Number(step) === 0) return [literal(address)]
    else parts.push({ ...(letter === undefined ? numbers(number as string, lastNumber as string, Number(step)) : letters(letter, lastLetter as string, Number(step))), isGroup: true, name })
  }
  return end === address.length ? parts : [literal(address)]
}

/** The texts that some choices in turn make, as far as the front of each may still be one that is asked for, or `null` where they are more than `most`. */
function joined(choices: readonly (readonly string[])[], most: number, isAsked: (front: string) => boolean): readonly string[] | null {
  let fronts: readonly string[] = ['']
  for (const texts of choices) {
    checkTime()
    if (fronts.length * texts.length > most) return null
    fronts = [...new Set(fronts.flatMap((front) => texts.map((text) => `${front}${text}`)))].filter(isAsked)
  }
  return fronts
}

/**
 * Each text that the parts may stand for. Where they are too many, ranges are written as patterns from the end on, so the folders in front stay written out as long as they can, and then lists
 * and, last, those ranges as groups that may stand for anything. The work for a word is held by this, and not by the time that the machine takes.
 */
function readings(parts: readonly Part[], most: number, isAsked: (front: string) => boolean): readonly string[] {
  let form = parts.map(({ texts }) => texts)
  const written = joined(form, most, isAsked)
  if (written !== null) return written
  const ranges = parts.flatMap(({ texts, patterns }, at) => (texts === patterns ? [] : [[at, patterns] as const])).reverse()
  const lists = parts.flatMap(({ isGroup, texts, patterns }, at) => (isGroup && texts === patterns ? [[at, ANY] as const] : [])).reverse()
  for (const [at, patterns] of [...ranges, ...lists, ...ranges.map(([at]) => [at, ANY] as const)]) {
    form = form.with(at, patterns)
    const some = joined(form, MOST_WITH_PATTERNS, isAsked)
    if (some !== null) return some
  }
  // Not reached: with every group written as `ANY` one reading is left.
  throw new TooMany()
}

const SCHEME = 'file:'
/** Whether an address that starts so may be one of a file: a value that the line does not show may give the kind. */
const mayBeFile = (front: string): boolean => front.startsWith('$') || SCHEME.startsWith(front.slice(0, SCHEME.length).toLowerCase())

/** The path of an address of a file, up to a `?` or a `#`: with its `..` taken out as `curl` does, and as the disk reads it where `curl` is told to leave them. Behind a kind that the line does not show, the address stays as it is. */
function pathsOf(address: string): readonly string[] {
  if (address.startsWith('$')) return [address]
  const path = /^file:(?:\/\/[^/$?#]*|(?!\/\/))([/$](?:\$\{[^{}]*\}|[^?#])*)/is.exec(address)?.[1]
  return path === undefined ? [] : [...new Set([posix.normalize(path), path])].map((one) => one.replace(/%([0-9a-f]{2})/gi, (_, code: string) => String.fromCharCode(Number.parseInt(code, 16))))
}

/** An output with what the groups of an address gave put in where it asks for them. */
function outputParts(output: string, parts: readonly Part[]): readonly Part[] {
  const groups = parts.filter(({ isGroup }) => isGroup)
  return output.split(/(#\d+|#<[^>]*>)/).map((text) => {
    const [, place, name] = /^#(?:(\d+)|<(.*)>)$/s.exec(text) ?? []
    return (place === undefined ? groups.find((group) => name !== undefined && group.name === name) : groups[Number(place) - 1]) ?? literal(text)
  })
}

/** The name that an output takes from an address (`-O`): the last part of its path, which stays as it is written, or `$` where the line does not show it. */
function namesOf(address: string): readonly string[] {
  const plain = address.replace(/\$\{[^{}]*\}/g, '$')
  const path = /^(?:[a-z][a-z0-9+.-]*:\/\/|(?![a-z][a-z0-9+.-]*:\/\/))[^/?#]*(\/[^?#]*)/i.exec(plain)?.[1]
  if (path === undefined) return plain.includes('$') ? ['$'] : []
  return [posix.normalize(path), path].map((one) => one.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) as string).filter((name) => !['', '.', '..'].includes(name))
}

/** Whether an option without a value is among the words: by its long name, or by its letter, alone or among other letters. */
const hasFlag = (words: readonly string[], letter: string, name: RegExp): boolean =>
  words.some((word) => name.test(word) || (/^-[^-]/.test(word) && word.slice(1, word.length - (ofBundle(word)?.stuck.length ?? 0)).includes(letter)))

/** The options that a text of settings names, with their dashes. */
const flagsOf = (text: string): readonly string[] => text.split(/\n|\\n/).map((line) => (line.trim().split(/[\s=:"]/)[0] as string).replace(/^(?=[a-z])/, '--'))

/** The options of the line that give an address, a file to upload, an output, the folder of the outputs, or the kind of an address without one. A word that is no option is an address, or the value of an option, which names no file by itself. */
const ADDRESS = 'address'
const WANTED = new Set([ADDRESS, 'url', 'upload-file', 'output', 'output-dir', 'proto-default'])
type Asked = { readonly name: string; readonly isExpanded: boolean; readonly value: string }

const askedInWords = (words: readonly string[]): readonly Asked[] =>
  words.flatMap((word, at) => {
    const next = words[at + 1] ?? ''
    if (!word.startsWith('-')) return [{ name: ADDRESS, isExpanded: false, value: word }]
    if (word.startsWith('--')) return [{ name: word.replace(/^--(?:expand-)?/, ''), isExpanded: word.startsWith('--expand-'), value: next }]
    const short = ofBundle(word)
    return short === null ? [] : [{ name: short.name, isExpanded: false, value: short.stuck === '' ? next : short.stuck }]
  })

type Outputs = { readonly named: readonly string[]; readonly folders: readonly string[]; readonly addresses: readonly (readonly Part[])[]; readonly uploads: readonly (readonly Part[])[] }

/** The outputs that are named, with what groups gave put in, and those that take the name of their address, each in the folder of the outputs. */
function outputsOf({ named, folders, addresses, uploads }: Outputs, names: readonly string[], most: number): readonly string[] {
  const read = named.flatMap((output) => [...addresses, ...uploads].flatMap((parts) => readings(outputParts(output, parts), most, () => true)))
  const files = [...read, ...names.map((name) => `./${name}`)]
  return folders.length === 0 ? files.filter((file) => !named.includes(file)) : folders.flatMap((folder) => [...named, ...files].map((file) => `${folder}/${file}`))
}

/** The files that the addresses, uploads and outputs of `curl` name by its own signs, as options of the command. */
export function addressOptionsOf(words: readonly string[], texts: readonly string[], shown: ShownText = NOTHING_SHOWN): readonly string[] {
  const options = optionsWith(MOST_READINGS, words, texts, shown)
  // Each file is an option and its value.
  return options.length > 2 * MOST_READINGS ? optionsWith(MOST_WITH_PATTERNS, words, texts, shown) : options
}

function optionsWith(most: number, words: readonly string[], texts: readonly string[], shown: ShownText): readonly string[] {
  const settings = texts.flatMap(settingsOf)
  const variables = variablesOf([...optionsOfWords(words), ...settings], shown)
  const asked = [...askedInWords(words), ...settings].filter(({ name }) => WANTED.has(name))
  const valuesOf = (option: string): readonly string[] => [...new Set(asked.filter(({ name }) => name === option).flatMap(({ isExpanded, value }) => (isExpanded ? expanded(value, variables).map(asValue) : [value])))]
  // An address without a kind is one of a file where the line says so, or where it does not show what it says.
  const isFileByDefault = valuesOf('proto-default').some((value) => /^file$|\$/i.test(value))
  const urls = [...new Set([...valuesOf('url'), ...valuesOf(ADDRESS)])]
  // `--url @file` of newer versions reads the addresses from a file, and names each output by its address.
  const lists = valuesOf('url').flatMap((url) => (/^@./.test(url) && url !== '@-' ? [url.slice(1)] : []))
  const addresses = [...urls, ...(isFileByDefault ? urls.filter((url) => !/^[a-z][a-z0-9+.-]*:/i.test(url)).map((url) => `file://${url}`) : [])].map(partsOf)
  const uploads = valuesOf('upload-file').map(partsOf)
  const files = addresses.flatMap((parts) => readings(parts, most, mayBeFile)).flatMap(pathsOf).filter((file) => !urls.includes(file))
  const sent = uploads.filter((parts) => parts.some(({ isGroup }) => isGroup)).flatMap((parts) => readings(parts, most, () => true))
  const flags = [...words, ...texts.flatMap(flagsOf)]
  const isNamed = hasFlag(flags, 'O', /^--remote-name(?:-all)?$/)
  const names = isNamed ? [...new Set(addresses.flatMap((parts) => readings(parts, most, () => true)).flatMap(namesOf))] : []
  // A bracket in a name is written as it is, or stands for a long range: as a name that is judged, it would be a pattern.
  const shownNames = names.filter((name) => !/[$*[\]]/.test(name))
  const folders = valuesOf('output-dir')
  // A name that the line does not show, or that the server says (`-J`), may be the one of any file in the folder: then the folder is judged. One that the line names is judged as it is.
  const isAnyName = valuesOf('url').some((url) => url.startsWith('@')) || (isNamed && (shownNames.length < names.length || names.length === 0 || hasFlag(flags, 'J', /^--remote-header-name$/)))
  const here = isAnyName && folders.length === 0 ? ['.'] : []
  const outputs = outputsOf({ named: valuesOf('output').filter((output) => output !== '' && output !== '-'), folders, addresses, uploads }, shownNames, most)
  // An upload to an address of a file writes that file.
  const written = uploads.length === 0 ? outputs : [...outputs, ...files]
  return ([['--url', [...files, ...lists]], ['--upload-file', sent], ['--output', written], ['--output-dir', here]] as const).flatMap(([option, all]) => [...new Set(all)].flatMap((file) => [option, file]))
}
