import { join } from 'node:path'
import { sharedDir } from '../../board/shared.ts'
import { isSameName, type Config } from '../../config.ts'
import { releaseLock, tryLock } from '../../store.ts'
import type { GhRun } from './gh.ts'

/** What a name may be, so that it can stand in the text of the write: letters, digits, and `_ . -`, from 1 to 64 characters. */
const OPTION_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/

type Option = { readonly id: string; readonly name: string; readonly color: string; readonly description: string }
type Field = { readonly id: string; readonly options: readonly Option[] }

const FIELD_QUERY =
  'query($id:ID!, $name:String!){ node(id:$id){ ... on ProjectV2 { field(name:$name){ ... on ProjectV2SingleSelectField { id options{ id name color description } } } } } }'

const COUNT_QUERY =
  'query($id:ID!, $name:String!, $after:String){ node(id:$id){ ... on ProjectV2 { items(first:100, after:$after){ pageInfo{ hasNextPage endCursor } nodes{ id content{ ... on Issue{ number } ... on PullRequest{ number } } value: fieldValueByName(name:$name){ ... on ProjectV2ItemFieldSingleSelectValue{ optionId } } } } } } }'

function readField(run: GhRun, config: Config, fieldName: string): Field {
  const out = run(['api', 'graphql', '-f', `query=${FIELD_QUERY}`, '-F', `id=${config.projectId}`, '-f', `name=${fieldName}`])
  const field = (JSON.parse(out) as { data?: { node?: { field?: { id?: unknown; options?: readonly Record<string, unknown>[] } | null } | null } }).data?.node?.field
  if (field === undefined || field === null || typeof field.id !== 'string' || field.options === undefined) throw new Error(`the board has no single-select field "${fieldName}"`)
  const options = field.options.map((one): Option => {
    if (typeof one['id'] !== 'string' || typeof one['name'] !== 'string' || typeof one['color'] !== 'string' || !/^[A-Z_]+$/.test(one['color'])) throw new Error(`an option of "${fieldName}" could not be read, so none is added`)
    return { id: one['id'], name: one['name'], color: one['color'], description: typeof one['description'] === 'string' ? one['description'] : '' }
  })
  return { id: field.id, options }
}

type Held = { readonly option: string; readonly label: string }

/** The items of the board that have a value in the field, by their id, with the option each has. */
function itemsWithValue(run: GhRun, config: Config, fieldName: string): ReadonlyMap<string, Held> {
  let held: readonly (readonly [string, Held])[] = []
  let after = ''
  for (let page = 0; page < 100; page += 1) {
    const out = run(['api', 'graphql', '-f', `query=${COUNT_QUERY}`, '-F', `id=${config.projectId}`, '-f', `name=${fieldName}`, ...(after === '' ? [] : ['-f', `after=${after}`])])
    const items = (JSON.parse(out) as { data?: { node?: { items?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string }; nodes?: readonly ({ id?: string; content?: { number?: number } | null; value?: { optionId?: string } | null } | null)[] } } } }).data?.node?.items
    if (items?.nodes === undefined) throw new Error('the items of the board could not be read')
    held = [...held, ...items.nodes.flatMap((one) => (typeof one?.id === 'string' && typeof one.value?.optionId === 'string' ? [[one.id, { option: one.value.optionId, label: one.content?.number === undefined ? one.id : `#${one.content.number}` }] as const] : []))]
    if (items.pageInfo?.hasNextPage !== true || typeof items.pageInfo.endCursor !== 'string') return new Map(held)
    after = items.pageInfo.endCursor
  }
  throw new Error('the board has too many items to count')
}

/** The items that held one of the options, as `: #12 (alice), #40 (bob)`: what a value that was lost was, since GitHub keeps no record of it. Empty when none did. */
function holdersOf(values: ReadonlyMap<string, Held>, options: readonly Option[], names: readonly Option[]): string {
  const ids = new Set(options.map((one) => one.id))
  const held = [...values.values()].filter((one) => ids.has(one.option)).map((one) => `${one.label} (${names.find((option) => option.id === one.option)?.name ?? one.option})`)
  return held.length === 0 ? '' : `: ${held.join(', ')}`
}

/** One option as the write states it. Every text goes in as a JSON string, which is how a GraphQL string is written. */
const optionInput = (one: { readonly id?: string; readonly name: string; readonly color: string; readonly description: string }): string =>
  `{${one.id === undefined ? '' : `id:${JSON.stringify(one.id)},`}name:${JSON.stringify(one.name)},color:${one.color},description:${JSON.stringify(one.description)}}`

/**
 * Adds an option to a single-select field of the board and leaves the ones there are as they are. The write of a field's options replaces them, and an option the write
 * does not name by its id is made anew, so that the items that had it lose their value: every option there is goes in with its id, its name, its colour and its text. The
 * field is read again afterwards, and the add is called done only when each option there was is there with the same id and name, the new one is there, and no item of the
 * board has lost its value in the field (and says which items, and what they had, since GitHub keeps no record). The options are read again right before the write, so that
 * an option added while the items were read is kept; the moment between that read and the write cannot be closed, since the tracker has no conditional write, so a person adding
 * an option in the board's settings at the same moment is not guarded against. Answers 'exists' (and writes nothing) when the field has the option already, in any case.
 */
export function addFieldOption(run: GhRun, config: Config, fieldName: string, name: string, lockDir: string | null = sharedDir()): 'added' | 'exists' {
  if (lockDir === null) return addOption(run, config, fieldName, name)
  // One add at a time on this machine: the write replaces every option, so two that overlap take each other's option away.
  const lock = join(lockDir, 'add-option.lock')
  if (!tryLock(lock)) throw new Error('another add-option is running on this machine: try again in a minute')
  try {
    return addOption(run, config, fieldName, name)
  } finally {
    releaseLock(lock)
  }
}

function addOption(run: GhRun, config: Config, fieldName: string, name: string): 'added' | 'exists' {
  if (!OPTION_NAME.test(name)) throw new Error(`"${name.slice(0, 40)}" is not a name an option can have: letters, digits, and _ . -, at most 64 characters`)
  if (readField(run, config, fieldName).options.some((one) => isSameName(one.name, name))) return 'exists'
  const valuesBefore = itemsWithValue(run, config, fieldName)
  // Read again right before the write, which replaces every option: one that was added while the items were read would be taken away.
  const before = readField(run, config, fieldName)
  if (before.options.some((one) => isSameName(one.name, name))) return 'exists'
  const options = [...before.options.map((one) => optionInput(one)), optionInput({ name, color: 'GRAY', description: '' })].join(',')
  const mutation = `mutation($f:ID!){ updateProjectV2Field(input:{fieldId:$f, singleSelectOptions:[${options}]}){ projectV2Field{ ... on ProjectV2SingleSelectField { id } } } }`
  run(['api', 'graphql', '-f', `query=${mutation}`, '-f', `f=${before.id}`])
  const after = readField(run, config, fieldName)
  const lost = before.options.filter((one) => !after.options.some((now) => now.id === one.id && now.name === one.name))
  if (lost.length > 0) throw new Error(`the options of "${fieldName}" were written, but ${lost.length} of the ${before.options.length} there were are not as they were (${lost.map((one) => one.name).join(', ')}): the items that had them have lost their value${holdersOf(valuesBefore, lost, before.options)}`)
  if (!after.options.some((one) => one.name === name)) throw new Error(`"${name}" is not an option of "${fieldName}" after it was written`)
  const valuesAfter = itemsWithValue(run, config, fieldName)
  const cleared = [...valuesBefore].filter(([id]) => !valuesAfter.has(id)).map(([, one]) => `${one.label} (${before.options.find((option) => option.id === one.option)?.name ?? one.option})`)
  if (cleared.length > 0) throw new Error(`"${name}" was added to "${fieldName}", but ${cleared.length} item${cleared.length === 1 ? '' : 's'} lost the value in it: ${cleared.join(', ')}`)
  return 'added'
}
