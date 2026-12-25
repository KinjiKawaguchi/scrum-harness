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
/** The keys whose value is a path even where it has no mark of a path in front of it. */
const PATH_KEYS = new Set(['source', 'src', 'file', 'context', 'device', 'path', 'env_file', 'build', 'dockerfile', 'label_file', 'ssh', 'cache_from', 'cache_to', 'additional_contexts'])
/** The keys whose value is another file of services, or a file that may be one. */
const FILE_KEYS = new Set(['file', 'path', 'include'])
const SEPARATORS = new Set([' ', '\t', '\n', '\r', '\u0085', '\u2028', '\u2029', '"', "'", '`', ',', '[', ']', '{', '}', '=', '|', ';', '(', ')', '<', '>'])
const isYaml = (piece: string): boolean => /\.ya?ml$/i.test(piece)

const ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r', '0': '\u0000', '/': '/', '\\': '\\', '"': '"', "'": "'", ' ': ' ' }
/** The text with the escapes of a quoted string undone, and the line that ends in a backslash joined to the next. */
const decoded = (text: string): string =>
  text.replace(/\\(?:\r?\n|x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|([\s\S]))/g, (_all, hex: string | undefined, unicode: string | undefined, wide: string | undefined, other: string | undefined) => {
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

/** The pieces of the text; with `hasComments`, a comment (from a `#` that follows a space or a line break, to the end of its line) has none. */
function tokensOf(text: string, hasComments: boolean): readonly string[] {
  const tokens: string[] = []
  let start = -1
  for (let at = 0; at <= text.length; at += 1) {
    if (at === text.length || SEPARATORS.has(text[at] as string)) {
      if (start !== -1) tokens.push(text.slice(start, at))
      start = -1
    } else if (start === -1) {
      if (hasComments && text[at] === '#' && (at === 0 || /\s/.test(text[at - 1] as string))) {
        const end = text.slice(at).search(/[\r\n\u0085\u2028\u2029]/)
        at = end === -1 ? text.length : at + end
      } else start = at
    }
  }
  return tokens
}

/** The keys that end a map of paths (`additional_contexts`): the names of the other keys of a service and of a build. */
const COMPOSE_KEYS = new Set(['image', 'volumes', 'ports', 'environment', 'command', 'entrypoint', 'depends_on', 'networks', 'secrets', 'configs', 'services', 'build', 'context', 'dockerfile', 'args', 'target', 'labels', 'restart', 'profiles', 'container_name', 'env_file', 'healthcheck', 'deploy', 'platforms', 'tags', 'cache_from', 'cache_to', 'extra_hosts', 'working_dir', 'user', 'privileged', 'ulimits', 'network', 'pull_policy', 'ssh', 'hostname', 'expose', 'links', 'logging', 'tmpfs', 'devices'])
/** The keys whose value is a map of names to paths. */
const MAP_KEYS = new Set(['additional_contexts'])

const startsAPath = (piece: string): boolean => /^[/~.$]/.test(piece) && piece !== '$' && !/^\.{3,}$/.test(piece)

type Found = { readonly paths: Set<string>; readonly files: Set<string>; readonly softFiles: Set<string> }
type Next = 'path' | 'soft-file' | 'hard-file' | null

function scanTokens(tokens: readonly string[], found: Found, isPlain: boolean): void {
  let next: Next = null
  let scope: Next = null
  let isMap = false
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
    const isKey = token.endsWith(':') || (!isPlain && tokens[at + 1] === ':')
    const name = (token.endsWith(':') ? token.slice(0, -1) : token).toLowerCase()
    const isNamed = PATH_KEYS.has(name) || FILE_KEYS.has(name) || name === 'extends' || name === 'project_directory'
    if (isKey && isMap && !isNamed && !COMPOSE_KEYS.has(name)) return
    if (isKey || (isNamed && !token.includes(':'))) {
      // A key says that the next piece is a path or a file; a key that no such piece belongs to ends the block of `include` or `extends` that it stands in.
      if (!['path', 'file', 'project_directory', 'env_file', 'service', 'required'].includes(name)) {
        isInInclude = name === 'include'
        isInExtends = name === 'extends'
      }
      next = name === 'include' || (name === 'file' && isInExtends) || (name === 'path' && isInInclude) ? 'hard-file' : name === 'file' || name === 'path' ? 'soft-file' : PATH_KEYS.has(name) || name === 'project_directory' ? 'path' : null
      // The pieces after a key of a path are paths up to the next key, as are those of a map of paths (`additional_contexts`) up to a key of a service.
      scope = !isPlain && next === 'path' ? 'path' : null
      isMap = scope === 'path' && MAP_KEYS.has(name)
      return
    }
    const pieces = token.split(':')
    const host = pieces[0] as string
    const kind: Next = next ?? scope ?? (isInInclude ? 'hard-file' : null)
    if (host !== '' && kind !== null) {
      found.paths.add(host)
      if (kind === 'hard-file') found.files.add(host)
      else if (kind === 'soft-file') found.softFiles.add(host)
    }
    next = null
    addPieces(pieces)
  })
}

/** Reads the text twice: first with every word taken as it stands, as a hash mark in a quoted text starts no comment, then without its comments, which stand between a key and its value without being it, so that the words after them are told. */
function scanText(text: string, found: Found): void {
  scanTokens(tokensOf(text, false), found, true)
  scanTokens(tokensOf(text, true), found, false)
}

/** The paths and the files that a file of services names, with the variables that are known replaced. */
export function scanCompose(text: string, env: ReadonlyMap<string, string> = new Map()): Scanned {
  const found: Found = { paths: new Set(), files: new Set(), softFiles: new Set() }
  scanText(interpolated(text, env), found)
  if (text.includes('\\')) scanText(interpolated(decoded(text), env), found)
  return { paths: [...found.paths], files: [...found.files], softFiles: [...found.softFiles], isTooMany: found.paths.size > MOST_PATHS }
}
