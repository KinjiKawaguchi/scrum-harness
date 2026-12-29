import { bakeTexts } from './compose-bake.ts'
import type { BakeHint } from './compose-bake-values.ts'
import { checkTime } from './judging-time.ts'

/**
 * The paths and the other files that a file of services names. The text is not read as yaml: every piece of it that looks like a path of this machine counts, wherever it stands, so that
 * the way a person writes a list, a map, a quote, an anchor or a line break does not decide what is judged.
 */

export type Scanned = {
  /** The pieces that may be paths of this machine, as the text gives them (a relative one is relative to the folder of the file). */
  readonly paths: readonly string[]
  /** The files that must be read: a piece that ends in `.yaml` or `.yml`. */
  readonly files: readonly string[]
  /** The files that are read when they can be, and let go when they are not there or cannot be read: the value of `file`, `path`, `include`. */
  readonly softFiles: readonly string[]
  /** Whether there are more paths than are judged. */
  readonly isTooMany: boolean
}

/** The most distinct paths that one file gives. */
export const MOST_PATHS = 4000
/** The keys whose value is a path even where it has no mark of a path in front of it: those of a file of services, and the attributes of a target of a file of builds. */
const PATH_KEYS = new Set(['source', 'src', 'file', 'context', 'device', 'path', 'env_file', 'build', 'dockerfile', 'label_file', 'ssh', 'cache_from', 'cache_to', 'additional_contexts', 'contexts', 'output', 'dest'])
/** The keys whose value is another file of services, or a file that may be one. */
const FILE_KEYS = new Set(['file', 'path', 'include'])
const SEPARATORS = new Set([' ', '\t', '\n', '\r', '\u0085', '\u2028', '\u2029', '"', "'", '`', ',', '[', ']', '{', '}', '=', '|', ';', '(', ')', '<', '>'])
const isYaml = (piece: string): boolean => /\.ya?ml$/i.test(piece)

const ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r', '0': '\u0000', '/': '/', '\\': '\\', '"': '"', "'": "'", ' ': ' ' }
/** The text with the escapes of a quoted string undone, and the line that ends in a backslash joined to the next, without the blanks in front of that one. */
export const decoded = (text: string): string =>
  text.replace(/\\(?:\r?\n[ \t]*|x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|([\s\S]))/g, (_all, hex: string | undefined, unicode: string | undefined, wide: string | undefined, other: string | undefined) => {
    if (hex !== undefined) return String.fromCharCode(parseInt(hex, 16))
    if (unicode !== undefined) return String.fromCharCode(parseInt(unicode, 16))
    if (wide !== undefined) return parseInt(wide, 16) > 0x10ffff ? '' : String.fromCodePoint(parseInt(wide, 16))
    return other === undefined ? '' : (ESCAPES[other] ?? other)
  })

/** How deep the defaults of variables may stand in one another before a variable is left as it is. */
const MOST_NESTING = 32
const NAME = /[A-Za-z_]\w*/y
const BRACED = /^([A-Za-z_]\w*)(?::?([-+?=])([\s\S]*))?$/

/** The place of the `}` that closes each `{`, found in one pass; a brace that is not closed is not in it. */
function closings(text: string): ReadonlyMap<number, number> {
  const closes = new Map<number, number>()
  const open: number[] = []
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === '{') open.push(at)
    else if (text[at] === '}' && open.length > 0) closes.set(open.pop() as number, at)
  }
  return closes
}

/** The text with each `${NAME}` and `$NAME` that the environment or a default gives a value replaced by it; one that has none is `$NAME`. Each part of the text is read once. */
export function interpolated(text: string, env: ReadonlyMap<string, string>, depth = 0): string {
  if (!text.includes('$')) return text
  const closes = closings(text)
  const out: string[] = []
  let at = 0
  while (at < text.length) {
    if (at % 4096 === 0) checkTime()
    const character = text[at] as string
    const close = character === '$' && text[at + 1] === '{' ? closes.get(at + 1) : undefined
    if (close !== undefined) {
      const parts = BRACED.exec(text.slice(at + 2, close))
      if (parts !== null) {
        const [, name, mode, rest] = parts as unknown as [string, string, string | undefined, string | undefined]
        const value = env.get(name)
        const isSet = value !== undefined && value !== ''
        const deeper = (): string => (rest !== undefined && depth < MOST_NESTING ? interpolated(rest, env, depth + 1) : '')
        out.push(mode === '+' ? (isSet ? deeper() : '') : isSet ? value : mode === '-' || mode === '=' ? deeper() : `$${name}`)
        at = close + 1
        continue
      }
    }
    if (character === '$') {
      NAME.lastIndex = at + 1
      const found = NAME.exec(text)
      if (found !== null) {
        out.push(env.get(found[0]) ?? `$${found[0]}`)
        at += 1 + found[0].length
        continue
      }
    }
    out.push(character)
    at += 1
  }
  return out.join('')
}

/** Where a piece stands: the indentation of its line (the column of the first character that is not a blank), whether the line is an item of a list, and how many brackets and braces of a flow collection are open at it. */
type Place = { /** Where the line starts in the text */ readonly line: number; readonly indent: number; readonly depth: number; /** Whether the line is an item of a list (it starts with a dash and a blank) */ readonly isItem: boolean }
type Pieces = { readonly tokens: readonly string[]; readonly places: readonly Place[] }

const LINE_BREAKS = new Set(['\n', '\r', '\u0085', '\u2028', '\u2029'])

/**
 * Whether a value can start at the place: first on its line, or after `[`, `{`, `,`, `:`, `-` or `?` with only blanks, a tag or an anchor between. A quote elsewhere is a letter of a plain text.
 */
function startsValue(text: string, at: number): boolean {
  // A quote right behind another letter is a letter of the same word.
  if (at > 0 && !/[\s[{,:]/.test(text[at - 1] as string)) return false
  let back = at
  for (;;) {
    while (back > 0 && (text[back - 1] === ' ' || text[back - 1] === '\t')) back -= 1
    if (back === 0 || LINE_BREAKS.has(text[back - 1] as string) || '[{,:-?'.includes(text[back - 1] as string)) return true
    let word = back
    while (word > 0 && !/\s/.test(text[word - 1] as string)) word -= 1
    if (word === back || !/^[!&]/.test(text.slice(word, back))) return false
    back = word
  }
}

/**
 * Which characters of the text stand inside a quoted string (the quote that opens it is not one of them, the one that closes it is). A quote opens a string only where a value can
 * start, and one that stands in a comment opens none; a double quoted string ends at the first quote that no backslash escapes, a single quoted one at the first
 * quote that is not doubled.
 */
function quotedAt(text: string): Uint8Array {
  const inside = new Uint8Array(text.length)
  let quote = ''
  for (let at = 0; at < text.length; at += 1) {
    const character = text[at] as string
    if (quote === '') {
      if (character === '#' && (at === 0 || /\s/.test(text[at - 1] as string))) {
        // A quote in a comment opens nothing.
        while (at + 1 < text.length && !LINE_BREAKS.has(text[at + 1] as string)) at += 1
        continue
      }
      if ((character === '"' || character === "'") && startsValue(text, at)) quote = character
      continue
    }
    inside[at] = 1
    if (quote === '"' && character === '\\') {
      inside[at + 1] = 1
      at += 1
    } else if (character === quote) {
      if (quote === "'" && text[at + 1] === "'") {
        inside[at + 1] = 1
        at += 1
      } else quote = ''
    }
  }
  return inside
}

/**
 * The pieces of the text, each with its place; with `hasComments`, a comment (from a `#` that follows a space or a line break, to the end of its line) has none. Brackets and braces that stand inside a quoted string, and its line breaks, are not counted; a place is compared with another only by how much deeper it is.
 */
function tokensOf(text: string, hasComments: boolean, knowsQuotes = true): Pieces {
  const tokens: string[] = []
  const places: Place[] = []
  const quoted = knowsQuotes ? quotedAt(text) : new Uint8Array(text.length)
  let start = -1
  let lineStart = 0
  let indent = -1
  let depth = 0
  let isItem = false
  let startPlace: Place = { line: 0, indent: 0, depth: 0, isItem: false }
  for (let at = 0; at <= text.length; at += 1) {
    const character = text[at]
    const isQuoted = quoted[at] === 1
    if (!isQuoted && character !== undefined && LINE_BREAKS.has(character)) {
      lineStart = at + 1
      indent = -1
    } else if (character !== undefined && character !== ' ' && character !== '\t' && indent === -1) {
      indent = at - lineStart
      isItem = character === '-' && /\s/.test(text[at + 1] as string)
    }
    if (!isQuoted && (character === '{' || character === '[')) depth += 1
    else if (!isQuoted && (character === '}' || character === ']')) depth -= 1
    if (at === text.length || SEPARATORS.has(character as string)) {
      if (start !== -1) {
        tokens.push(text.slice(start, at))
        places.push(startPlace)
      }
      start = -1
    } else if (start === -1) {
      if (hasComments && !isQuoted && character === '#' && (at === 0 || /\s/.test(text[at - 1] as string))) {
        const end = text.slice(at).search(/[\r\n\u0085\u2028\u2029]/)
        at = end === -1 ? text.length : at + end
        if (end !== -1) {
          lineStart = at + 1
          indent = -1
        }
      } else {
        start = at
        startPlace = { line: lineStart, indent, depth, isItem }
      }
    }
  }
  return { tokens, places }
}

/** The keys whose value is a map of names to paths. */
const MAP_KEYS = new Set(['additional_contexts', 'contexts'])

const startsAPath = (piece: string): boolean => /^[/~.$]/.test(piece) && piece !== '$' && !/^\.{3,}$/.test(piece)

/** A piece that may stand between a key and its value without being it: what follows the sign of a block of text (`>+`, `|2-`), and the signs of a value of hcl that is worked out (`"${"a"}"`, `"${~ "a" ~}"`). */
const MARK = /^(?:[+-]?\d?[+-]?|[$~])$/
/** An anchor or a tag of YAML in front of a value (`&a`, `!!str`, `!<tag:yaml.org,2002:str>`). Its name may hold characters that the pieces are cut at; that of an anchor ends at a comma, a bracket and a brace, that of a tag only at a brace. */
const PROPERTY = /(?<=[\s:])(?:&[^\s,[\]{}]*|![^\s{}]*)/g

type Found = { readonly paths: Set<string>; readonly files: Set<string>; readonly softFiles: Set<string> }
type Next = 'path' | 'soft-file' | 'hard-file' | null

function scanTokens({ tokens, places }: Pieces, found: Found, isPlain: boolean): void {
  let next: Next = null
  let scope: Next = null
  let isMap = false
  let mapPlace: Place = { line: 0, indent: 0, depth: 0, isItem: false }
  /** Whether the piece stands inside the value of the map: on a line indented deeper than the line of its key, on an item of a list level with it, or inside brackets or braces that the key's value opened. */
  const isInMap = (place: Place): boolean => place.indent > mapPlace.indent || place.depth > mapPlace.depth || (place.isItem && place.indent === mapPlace.indent)
  let isInInclude = false
  let isInExtends = false
  const addPieces = (pieces: readonly string[]): void =>
    pieces.forEach((piece, place) => {
      if (startsAPath(piece) && (piece !== '/' || (place === 0 && pieces.length > 1))) found.paths.add(piece)
      if (isYaml(piece) && !found.files.has(piece)) found.softFiles.add(piece)
    })
  tokens.forEach((token, at) => {
    if (at % 2048 === 0) checkTime()
    if (token === ':' || token === '-' || token.includes('://')) return
    // A piece outside the map ends it, but not on the line of its key: a mark or a call may stand there in front of the value.
    if (isMap && (places[at] as Place).line !== mapPlace.line && !isInMap(places[at] as Place)) isMap = false
    const isKey = token.endsWith(':') || (!isPlain && tokens[at + 1] === ':')
    const name = (token.endsWith(':') ? token.slice(0, -1) : token).toLowerCase()
    const isNamed = PATH_KEYS.has(name) || FILE_KEYS.has(name) || name === 'extends' || name === 'project_directory'
    // A key inside the map of paths is the name of an entry, whatever it is spelled like and whatever key of a service it shares its spelling with; the first key outside it ends the map.
    if (isKey && isMap) {
      if (isInMap(places[at] as Place)) return
    }
    // A word inside the map that is spelled like a key of a path (an item `extends=holder` of the list form) is a piece of an entry, not a key.
    if (isKey || (isNamed && !token.includes(':') && !(isMap && isInMap(places[at] as Place)))) {
      // A key says that the next piece is a path or a file; a key that no such piece belongs to ends the block of `include` or `extends` that it stands in.
      if (!['path', 'file', 'project_directory', 'env_file', 'service', 'required'].includes(name)) {
        isInInclude = name === 'include'
        isInExtends = name === 'extends'
      }
      next = name === 'include' || (name === 'file' && isInExtends) || (name === 'path' && isInInclude) ? 'hard-file' : name === 'file' || name === 'path' ? 'soft-file' : PATH_KEYS.has(name) || name === 'project_directory' ? 'path' : null
      // The pieces after a key of a path are paths up to the next key, as are those of a map of paths (`additional_contexts`) up to a key of a service.
      scope = !isPlain && next === 'path' ? 'path' : null
      isMap = scope === 'path' && MAP_KEYS.has(name)
      if (isMap) mapPlace = places[at] as Place
      return
    }
    const pieces = token.split(':')
    const host = pieces[0] as string
    const kind: Next = next ?? scope ?? (isInInclude ? 'hard-file' : null)
    // The root folder counts right behind its key and in a map of paths: further on, a slash alone is a word of another key, or what a call joins or splits by.
    if (host !== '' && kind !== null && (host !== '/' || next !== null || (isMap && isInMap(places[at] as Place)))) {
      found.paths.add(host)
      if (kind === 'hard-file') found.files.add(host)
      else if (kind === 'soft-file') found.softFiles.add(host)
    }
    if (!MARK.test(token)) next = null
    addPieces(pieces)
  })
}

/** Reads the text twice: first with every word taken as it stands, as a hash mark in a quoted text starts no comment, then without its comments, which stand between a key and its value without being it, so that the words after them are told. */
function scanText(text: string, found: Found): void {
  scanTokens(tokensOf(text, false), found, true)
  scanTokens(tokensOf(text, true), found, false)
  // Once more with no quote known: one that stands alone in a plain text or in a block of text would make the rest of the file a quoted string.
  scanTokens(tokensOf(text, true, false), found, false)
  // The same two without the anchors and the tags, so that a value stands right behind its key.
  const bare = text.replace(PROPERTY, '')
  if (bare === text) return
  scanTokens(tokensOf(bare, true), found, false)
  scanTokens(tokensOf(bare, true, false), found, false)
  // In a quoted text the sign may be no mark but a part of the text (`"now!"`, `"a !"`): the quote that ends the text stays.
  const quoted = quotedAt(text)
  scanTokens(tokensOf(text.replace(PROPERTY, (mark, at: number) => (quoted[at] === 1 ? mark.replace(/^[^'"]+/, '') : '')), true), found, false)
}

/** An address that names a place on this machine, by a scheme, then the path, then a tag or a digest (`cwd://../x`, `oci-layout://./x:tag`, `oci-layout://./x@sha256:abc`). */
const LOCAL_ADDRESS = /(?:cwd|oci-layout|file):\/\/([^\s"'`,[\]{}=|;()<>]*)/gi

/** The text with the scheme of each such address taken off, and a digest too (the path is given with and without it, as a path may hold an `@`). */
const withoutSchemes = (text: string): string =>
  text.replace(LOCAL_ADDRESS, (_address, path: string) => (path.includes('@') ? `${path} ${path.slice(0, path.indexOf('@'))}` : path))

/** A blank in the value of a variable is put in as this letter while the text is read, so that the value stays one piece, as it is one word of the file; it is turned back in what is found. */
const BLANK = '\u0001'
const withBlanks = (text: string): string => text.replace(/\u0001/g, ' ')

/** The paths and the files that a file of services names, with the variables that are known replaced and the schemes of local addresses taken off. */
export function scanCompose(text: string, env: ReadonlyMap<string, string> = new Map(), hint: BakeHint = 'none'): Scanned {
  const found: Found = { paths: new Set(), files: new Set(), softFiles: new Set() }
  const made = bakeTexts(text, env, hint)
  const held = new Map([...env].map(([name, value]) => [name, value.replace(/[ \t]/g, BLANK)] as const))
  // Once with the value as one piece, as the program takes it, and once with its words apart, where the value holds words that stand for several paths.
  const variants = held.size === 0 || [...env].every(([, value]) => !/[ \t]/.test(value)) ? [env] : [held, env]
  for (const read of [text, ...made.texts]) {
    for (const variables of variants) {
      scanText(withoutSchemes(interpolated(read, variables)), found)
      if (read.includes('\\')) scanText(withoutSchemes(interpolated(decoded(read), variables)), found)
    }
  }
  return { paths: [...found.paths].map(withBlanks), files: [...found.files].map(withBlanks), softFiles: [...found.softFiles].map(withBlanks), isTooMany: found.paths.size > MOST_PATHS || made.isTooMany }
}
