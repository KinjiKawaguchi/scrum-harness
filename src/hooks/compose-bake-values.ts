/**
 * The texts that a file of builds gives to names that can be named in it: the default of a variable, an attribute written at the top of the file, a key of a matrix, an element of a list.
 * The file is read as hcl by its blocks and its assignments, or as json; a text that is neither gives none.
 */

export type BakeKind = 'hcl' | 'json'
/** What the program that reads a file knows of its kind: from its name (`hcl`, `json`), not at all (`none`: it is no file of builds), or only by what it holds (`sniff`). */
export type BakeHint = BakeKind | 'none' | 'sniff'
export type BakeValues = {
  readonly kind: BakeKind
  readonly text: string
  readonly values: ReadonlyMap<string, readonly string[]>
  /** Whether there is more than is read: too many names, values or letters. */
  readonly isTooMany: boolean
}

const MOST_NAMES = 1000
const MOST_VALUES = 64
const MOST_VALUE_LENGTH = 1000
/** The most letters of expressions that are looked through for the ends of expressions. */
const MOST_SCANNED = 4 * 1024 * 1024
const MOST_MATRICES = 64
const MOST_NESTING = 16
const MASK = '\u0001'
const BLOCK_KEYS = ['target', 'variable', 'group', 'function']
const HCL_FILE = /^[ \t]*(?:(?:variable|target|group|function)\b[^\n{]*\{|[A-Za-z_][\w-]*[ \t]*=[ \t]*\S)/m
const VARIABLE_BLOCK = /\bvariable[ \t]*(?:"[^"\n]*"|[A-Za-z_][\w-]*)?[ \t]*\{/g
const MATRIX = /\bmatrix[ \t]*=[ \t]*\{/g
const ASSIGNMENT = /(?:^|[\n{;,])[ \t]*([A-Za-z_][\w-]*)[ \t]*=(?![=>])[ \t]*/g
const HEREDOC = /<<-?([A-Za-z_]\w*)[ \t]*\r?\n/y

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The kind that a name of a file says it is (a `.hcl` file, a `.json` file, a file of services), or that only its text can tell. */
export function hintOfName(name: string): BakeHint {
  if (/\.hcl$/i.test(name)) return 'hcl'
  if (/\.json$/i.test(name)) return 'json'
  return /\.ya?ml$/i.test(name) ? 'none' : 'sniff'
}

/** The kind of file of builds that a text is, or null where it is neither. A text of json is one where it names a block of builds. */
export function bakeKind(text: string): BakeKind | null {
  if (text.trimStart().startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(text)
      return isRecord(parsed) && BLOCK_KEYS.some((key) => key in parsed) ? 'json' : null
    } catch {
      return null
    }
  }
  return HCL_FILE.test(text) ? 'hcl' : null
}

/** The place after the string that starts at `start`: a string ends at its closing quote or at the end of its line, and may hold `${…}` with strings of its own. */
export function endOfString(text: string, start: number, depth: number): number {
  let at = start + 1
  while (at < text.length) {
    const character = text[at]
    if (character === '\\') at += 2
    else if (character === '"') return at + 1
    else if (character === '\n') return at
    else if (text.startsWith('$${', at)) at += 3
    else if (character === '$' && text[at + 1] === '{') at = depth >= MOST_NESTING ? text.length : endOfTemplate(text, at + 2, depth + 1)
    else at += 1
  }
  return text.length
}

/** The place after the `}` that closes a `${` whose inside starts at `from`. */
export function endOfTemplate(text: string, from: number, depth: number): number {
  let open = 1
  let at = from
  while (at < text.length && open > 0) {
    const character = text[at]
    if (character === '"') at = endOfString(text, at, depth)
    else {
      if (character === '{') open += 1
      else if (character === '}') open -= 1
      at += 1
    }
  }
  return at
}

/** Where the opening line of a heredoc that starts at `at` ends and where its body ends (the line that holds its name alone), or null where none starts there. */
function heredocAt(text: string, at: number): { readonly opening: number; readonly end: number } | null {
  HEREDOC.lastIndex = at
  const found = HEREDOC.exec(text)
  if (found === null) return null
  const opening = at + found[0].length
  let line = opening
  while (line < text.length) {
    const next = text.indexOf('\n', line)
    const end = next === -1 ? text.length : next
    if (text.slice(line, end).trim() === found[1]) return { opening, end }
    line = end + 1
  }
  return { opening, end: text.length }
}

/** The text with each comment and each body of a heredoc blanked (outside strings), and the same with the inside of each string masked: both as long as the text, so that a place in one is a place in the other. */
export function blanked(text: string): { readonly plain: string; readonly masked: string } {
  const plain: string[] = []
  const masked: string[] = []
  const put = (from: string, shown: string): void => {
    plain.push(from)
    masked.push(shown)
  }
  const blank = (part: string): string => part.replace(/[^\n]/g, ' ')
  let at = 0
  while (at < text.length) {
    const character = text[at] as string
    const heredoc = character === '<' && text[at + 1] === '<' ? heredocAt(text, at) : null
    if (heredoc !== null) {
      put(text.slice(at, heredoc.opening), text.slice(at, heredoc.opening))
      const body = blank(text.slice(heredoc.opening, heredoc.end))
      put(body, body)
      at = heredoc.end
    } else if (character === '"') {
      const end = endOfString(text, at, 0)
      put(text.slice(at, end), end - at >= 2 ? `"${MASK.repeat(end - at - 2)}"` : '"')
      at = end
    } else if (character === '#' || (character === '/' && text[at + 1] === '/')) {
      const found = text.indexOf('\n', at)
      const end = found === -1 ? text.length : found
      put(' '.repeat(end - at), ' '.repeat(end - at))
      at = end
    } else if (character === '/' && text[at + 1] === '*') {
      const found = text.indexOf('*/', at + 2)
      const end = found === -1 ? text.length : found + 2
      const spaces = blank(text.slice(at, end))
      put(spaces, spaces)
      at = end
    } else {
      put(character, character)
      at += 1
    }
  }
  return { plain: plain.join(''), masked: masked.join('') }
}

/** The place where the expression that starts at `from` ends: at a line break, a semicolon or a comma outside brackets, or at a closing bracket that nothing opened. */
export function endOfExpression(masked: string, from: number): number {
  let depth = 0
  for (let at = from; at < masked.length; at += 1) {
    const character = masked[at] as string
    if ('([{'.includes(character)) depth += 1
    else if (')]}'.includes(character)) {
      depth -= 1
      if (depth < 0) return at
    } else if (depth === 0 && '\n;,'.includes(character)) return at
  }
  return masked.length
}

/** The elements of a list that is written out, as expressions; the expression itself where it is no list. */
function elementsOf(expression: string, masked: string): readonly string[] {
  if (!expression.startsWith('[') || !expression.endsWith(']')) return [expression]
  const inside = masked.slice(1, -1)
  const elements: string[] = []
  let depth = 0
  let from = 0
  for (let at = 0; at <= inside.length; at += 1) {
    const character = inside[at]
    if (character !== undefined && '([{'.includes(character)) depth += 1
    else if (character !== undefined && ')]}'.includes(character)) depth -= 1
    else if (at === inside.length || (depth === 0 && character === ',')) {
      elements.push(expression.slice(1 + from, 1 + at).trim())
      from = at + 1
    }
  }
  return elements.filter((one) => one !== '')
}

/** The place of the `}` that closes each `{`, found in one pass; a brace that is not closed is not in it. */
function closings(masked: string): ReadonlyMap<number, number> {
  const closes = new Map<number, number>()
  const open: number[] = []
  for (let at = 0; at < masked.length; at += 1) {
    if (masked[at] === '{') open.push(at)
    else if (masked[at] === '}') closes.set(open.pop() ?? -1, at)
  }
  return closes
}

export type Block = { readonly name: string; readonly from: number; readonly to: number }

/** The variables that are declared, each with the place of its block, in the order they stand. */
function variableBlocks(plain: string, masked: string, closes: ReadonlyMap<number, number>): readonly Block[] {
  const blocks: Block[] = []
  for (const found of masked.matchAll(VARIABLE_BLOCK)) {
    const start = found.index
    const name = /variable[ \t]*(?:"([^"\n]*)"|([A-Za-z_][\w-]*))/.exec(plain.slice(start, start + found[0].length))
    blocks.push({ name: (name?.[1] ?? name?.[2] ?? '') as string, from: start, to: closes.get(start + found[0].length - 1) ?? masked.length })
  }
  return blocks
}

/** The last block that starts before the place and ends after it. */
export function blockAt(blocks: readonly Block[], place: number): Block | undefined {
  let low = 0
  let high = blocks.length
  while (low < high) {
    const middle = (low + high) >> 1
    if ((blocks[middle] as Block).from < place) low = middle + 1
    else high = middle
  }
  for (let at = low - 1; at >= 0 && at >= low - MOST_NESTING; at -= 1) if ((blocks[at] as Block).to > place) return blocks[at]
  return undefined
}

/** For each place, how many braces are open there. */
function depths(masked: string): Uint16Array {
  const depth = new Uint16Array(masked.length)
  let open = 0
  for (let at = 0; at < masked.length; at += 1) {
    if (masked[at] === '}' && open > 0) open -= 1
    depth[at] = open
    if (masked[at] === '{') open += 1
  }
  return depth
}

function readHcl(text: string): BakeValues {
  const { plain, masked } = blanked(text)
  const closes = closings(masked)
  const blocks = variableBlocks(plain, masked, closes)
  const matrixStarts = [...masked.matchAll(MATRIX)]
  const matrices = matrixStarts.slice(0, MOST_MATRICES).map((found) => ({ from: found.index, to: closes.get(found.index + found[0].length - 1) ?? masked.length }))
  const depth = depths(masked)
  const values = new Map<string, string[]>()
  let isTooMany = matrixStarts.length > MOST_MATRICES
  let scanned = 0
  const add = (name: string, expression: string): void => {
    const known = values.get(name)
    if (expression.length > MOST_VALUE_LENGTH || (known === undefined && values.size >= MOST_NAMES) || (known?.length ?? 0) >= MOST_VALUES) isTooMany = true
    else if (known === undefined) values.set(name, [expression])
    else if (!known.includes(expression)) known.push(expression)
  }
  for (const found of masked.matchAll(ASSIGNMENT)) {
    const start = found.index + found[0].indexOf(found[1] as string)
    const from = found.index + found[0].length
    const owner = found[1] === 'default' ? blockAt(blocks, from) : undefined
    const isNamable = found[1] !== 'default' && (depth[start] === 0 || matrices.some((one) => one.from < start && start < one.to))
    if (owner === undefined && !isNamable) continue
    const end = endOfExpression(masked, from)
    scanned += end - from
    if (scanned > MOST_SCANNED) return { kind: 'hcl', text: plain, values, isTooMany: true }
    const expression = plain.slice(from, end).trim()
    const name = owner?.name ?? (found[1] as string)
    if (name === '') continue
    for (const element of elementsOf(expression, masked.slice(from, end).trim())) add(name, element)
  }
  return { kind: 'hcl', text: plain, values, isTooMany }
}

function readJson(text: string): BakeValues {
  const parsed = JSON.parse(text) as Readonly<Record<string, unknown>>
  const values = new Map<string, string[]>()
  let isTooMany = false
  const add = (name: string, value: unknown): void => {
    if (typeof value !== 'string') return
    const known = values.get(name)
    if (value.length > MOST_VALUE_LENGTH || (known === undefined && values.size >= MOST_NAMES) || (known?.length ?? 0) >= MOST_VALUES) isTooMany = true
    else values.set(name, [...(known ?? []), value])
  }
  if (isRecord(parsed.variable)) {
    for (const [name, declared] of Object.entries(parsed.variable)) {
      for (const one of Array.isArray(declared) ? declared : [declared]) if (isRecord(one)) add(name, one.default)
    }
  }
  for (const [name, value] of Object.entries(parsed)) add(name, value)
  return { kind: 'json', text, values, isTooMany }
}

/** What the text gives to names, or null where it is no file of builds of the kind that the program that reads it knows (for a name that says nothing, of the kind that its text shows). */
export function readBakeValues(text: string, hint: BakeHint): BakeValues | null {
  if (hint === 'none') return null
  const kind = hint === 'sniff' ? bakeKind(text) : hint === 'json' ? (bakeKind(text) === 'json' ? 'json' : null) : 'hcl'
  return kind === null ? null : kind === 'json' ? readJson(text) : readHcl(text)
}
