import { placeOfName } from './fed-input.ts'
import { checkTime } from './judging-time.ts'
import { simpleCommands, TOO_DEEP, type SimpleCommand } from './shell-words.ts'

/**
 * The aliases that a line gives, and what a command runs by them. The shell looks an alias up when it reads a line, and it reads one again for `eval` and `trap`: the aliases of the line
 * hold in those texts too, and an alias that such a text gives holds behind it.
 */

type Texts = ReadonlyMap<string, readonly string[]>
/** The texts that each name may stand for: as the name of a command, as any word (`alias -g`), and as the ending of a file that is named as a command (`alias -s`). */
export type Aliases = { readonly names: Texts; readonly words: Texts; readonly endings: Texts }
export const NO_ALIASES: Aliases = { names: new Map(), words: new Map(), endings: new Map() }

type Given = { readonly kind: keyof Aliases; readonly name: string; readonly text: string }

/** The aliases of one command: `alias a=b`, with `-g` or `-s`, or an entry of the table that holds them (`aliases[a]=b`). */
function givenBy(words: readonly string[], rest: readonly string[]): readonly Given[] {
  const entries = words.flatMap((word): readonly Given[] => {
    const [, table, name, text] = /^(?:dis_)?([gs]?aliases|BASH_ALIASES)\[([^\]]+)\]=(.*)$/s.exec(word) ?? []
    return table === undefined ? [] : [{ kind: table.startsWith('g') ? 'words' : table.startsWith('s') ? 'endings' : 'names', name: name as string, text: text as string }]
  })
  if (rest[0] !== 'alias') return entries
  const letters = rest.slice(1).filter((word) => /^[-+]\w/.test(word)).join('')
  const kind = letters.includes('g') ? 'words' : letters.includes('s') ? 'endings' : 'names'
  return [...entries, ...rest.slice(1).flatMap((word): readonly Given[] => {
    const [, name, text] = /^([^=]+)=(.*)$/s.exec(word) ?? []
    return name === undefined ? [] : [{ kind, name, text: text as string }]
  })]
}

/** The aliases that hold for a text: those that hold where it stands, and those that its commands give. `restOf` takes off what stands in front of the name of a command. */
export function aliasesOf(commands: readonly SimpleCommand[], outer: Aliases, restOf: (words: readonly string[]) => readonly string[]): Aliases {
  const given = commands.flatMap(({ words }) => givenBy(words, restOf(words)))
  if (given.length === 0) return outer
  const withThem = (kind: keyof Aliases): Texts => {
    const own = Map.groupBy(given.filter((one) => one.kind === kind), ({ name }) => name)
    return own.size === 0 ? outer[kind] : new Map([...outer[kind], ...[...own].map(([name, ones]): [string, readonly string[]] => [name, [...new Set([...(outer[kind].get(name) ?? []), ...ones.map(({ text }) => text)])]])])
  }
  return { names: withThem('names'), words: withThem('words'), endings: withThem('endings') }
}

/** The most aliases that are followed from one to the next: a line that goes on is not read. */
const MOST_ALIASES = 50
const asOneWord = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`

/** A text that stands for the first words of a command, up to a place among them. */
type Spelled = { readonly text: string; readonly behind: number }

/** What the name of a command stands for, or null where that goes on for too long. Behind a text that ends in a blank the shell looks the next word up too. */
function spellingsOf(words: readonly string[], at: number, { names, endings }: Aliases): readonly Spelled[] | null {
  const name = words[at] as string
  const ofEnding = (endings.get(/[^/]\.([^./]+)$/.exec(name)?.[1] ?? '') ?? []).map((text): Spelled => ({ text: `${text} ${asOneWord(name)}`, behind: at + 1 }))
  const found = (names.get(name) ?? []).map((text): Spelled => ({ text, behind: at + 1 }))
  // The list grows while it is gone through, by one word at a time.
  for (const { text, behind } of found) {
    const next = /[ \t]$/.test(text) ? names.get(words[behind] ?? '') ?? [] : []
    if (next.length > 0 && behind > at + MOST_ALIASES) return null
    checkTime()
    found.push(...next.map((one): Spelled => ({ text: text + one, behind: behind + 1 })))
  }
  return [...found, ...ofEnding]
}

/**
 * What a command runs where its name is an alias, or one of its words is one that holds anywhere: the commands of the alias, the last of them with the words of the command. As in a shell, an
 * alias is not looked up in its own text (`within`).
 */
export function behindAlias(command: SimpleCommand, aliases: Aliases, within: readonly string[] = []): readonly SimpleCommand[] {
  const { words } = command
  const at = placeOfName(words)
  if (at === -1) return []
  const isNew = (word: string): boolean => !within.includes(word)
  const isAnywhere = aliases.words.size > 0 && words.some((word) => aliases.words.has(word) && isNew(word))
  const spelled = isNew(words[at] as string) ? spellingsOf(words, at, aliases) : []
  if (spelled?.length === 0 && !isAnywhere) return []
  if (spelled === null || within.length >= MOST_ALIASES) return [{ words: [TOO_DEEP], redirects: [] }]
  checkTime()
  const ofWords = !isAnywhere ? [] : longestTexts(aliases.words).map((texts): Spelled => ({ text: words.map((word) => (isNew(word) ? texts.get(word) : undefined) ?? asOneWord(word)).join(' '), behind: words.length }))
  const used = [...within, words[at] as string, ...(isAnywhere ? words.filter((word) => aliases.words.has(word)) : [])]
  return [...spelled, ...ofWords].flatMap(({ text, behind }) => {
    // The next word is read with the text: it is the name of a command behind one that ends in `;` or `|`, and a file behind one that ends in `<`.
    const next = words[behind]
    const read = simpleCommands(next === undefined ? text : `${text} ${asOneWord(next)}`)
    const last = read.at(-1)
    const isRead = last?.words.at(-1) === next || last?.redirects.at(-1) === next || last?.inputs?.at(-1) === next
    const found = read.map((one, index): SimpleCommand => {
      const isLast = index === read.length - 1
      return { ...command, ...one, scope: [...(command.scope ?? []), ...(one.scope ?? []).map((id) => `alias/${id}`)], words: isLast ? [...one.words, ...words.slice(isRead ? behind + 1 : behind)] : one.words, isPiped: one.isPiped, filled: undefined, expanding: undefined }
    })
    return found.flatMap((one) => [one, ...behindAlias(one, aliases, used)])
  })
}

/** The texts of the aliases, one for each name at a time, so that each text of each name is in one of them. */
function longestTexts(given: Texts): readonly ReadonlyMap<string, string>[] {
  const most = Math.max(...[...given.values()].map((texts) => texts.length))
  return Array.from({ length: Math.min(most, MOST_ALIASES) }, (_, at) => new Map([...given].map(([name, texts]) => [name, texts[Math.min(at, texts.length - 1)] as string])))
}
