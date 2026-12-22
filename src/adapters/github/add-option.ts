import { isSameName, type Config } from '../../config.ts'
import type { GhRun } from './gh.ts'

/** What a name may be, so that it can stand in the text of the write: letters, digits, and `_ . -`, from 1 to 64 characters. */
const OPTION_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/

type Option = { readonly id: string; readonly name: string; readonly color: string; readonly description: string }
type Field = { readonly id: string; readonly options: readonly Option[] }

const FIELD_QUERY =
  'query($id:ID!, $name:String!){ node(id:$id){ ... on ProjectV2 { field(name:$name){ ... on ProjectV2SingleSelectField { id options{ id name color description } } } } } }'

const COUNT_QUERY =
  'query($id:ID!, $name:String!, $after:String){ node(id:$id){ ... on ProjectV2 { items(first:100, after:$after){ pageInfo{ hasNextPage endCursor } nodes{ value: fieldValueByName(name:$name){ ... on ProjectV2ItemFieldSingleSelectValue{ optionId } } } } } } }'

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

/** How many items of the board have a value in the field: a write that clears the values of the field shows as a smaller number. */
function itemsWithValue(run: GhRun, config: Config, fieldName: string): number {
  let count = 0
  let after = ''
  for (let page = 0; page < 100; page += 1) {
    const out = run(['api', 'graphql', '-f', `query=${COUNT_QUERY}`, '-F', `id=${config.projectId}`, '-f', `name=${fieldName}`, ...(after === '' ? [] : ['-f', `after=${after}`])])
    const items = (JSON.parse(out) as { data?: { node?: { items?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string }; nodes?: readonly ({ value?: { optionId?: string } | null } | null)[] } } } }).data?.node?.items
    if (items?.nodes === undefined) throw new Error('the items of the board could not be read')
    count += items.nodes.filter((one) => typeof one?.value?.optionId === 'string').length
    if (items.pageInfo?.hasNextPage !== true || typeof items.pageInfo.endCursor !== 'string') return count
    after = items.pageInfo.endCursor
  }
  throw new Error('the board has too many items to count')
}

/** One option as the write states it. Every text goes in as a JSON string, which is how a GraphQL string is written. */
const optionInput = (one: { readonly id?: string; readonly name: string; readonly color: string; readonly description: string }): string =>
  `{${one.id === undefined ? '' : `id:${JSON.stringify(one.id)},`}name:${JSON.stringify(one.name)},color:${one.color},description:${JSON.stringify(one.description)}}`

/**
 * Adds an option to a single-select field of the board and leaves the ones there are as they are. The write of a field's options replaces them, and an option the write
 * does not name by its id is made anew, so that the items that had it lose their value: every option there is goes in with its id, its name, its colour and its text. The
 * field is read again afterwards, and the add is called done only when each option there was is there with the same id and name, the new one is there, and no item of the
 * board has lost its value in the field. Answers 'exists' (and writes nothing) when the field has the option already, in any case.
 */
export function addFieldOption(run: GhRun, config: Config, fieldName: string, name: string): 'added' | 'exists' {
  if (!OPTION_NAME.test(name)) throw new Error(`"${name.slice(0, 40)}" is not a name an option can have: letters, digits, and _ . -, at most 64 characters`)
  const before = readField(run, config, fieldName)
  if (before.options.some((one) => isSameName(one.name, name))) return 'exists'
  const valuesBefore = itemsWithValue(run, config, fieldName)
  const options = [...before.options.map((one) => optionInput(one)), optionInput({ name, color: 'GRAY', description: '' })].join(',')
  const mutation = `mutation($f:ID!){ updateProjectV2Field(input:{fieldId:$f, singleSelectOptions:[${options}]}){ projectV2Field{ ... on ProjectV2SingleSelectField { id } } } }`
  run(['api', 'graphql', '-f', `query=${mutation}`, '-f', `f=${before.id}`])
  const after = readField(run, config, fieldName)
  const lost = before.options.filter((one) => !after.options.some((now) => now.id === one.id && now.name === one.name))
  if (lost.length > 0) throw new Error(`the options of "${fieldName}" were written, but ${lost.length} of the ${before.options.length} there were are not as they were (${lost.map((one) => one.name).join(', ')}): the items that had them have lost their value`)
  if (!after.options.some((one) => one.name === name)) throw new Error(`"${name}" is not an option of "${fieldName}" after it was written`)
  const valuesAfter = itemsWithValue(run, config, fieldName)
  if (valuesAfter < valuesBefore) throw new Error(`"${name}" was added to "${fieldName}", but ${valuesBefore - valuesAfter} item${valuesBefore - valuesAfter === 1 ? '' : 's'} lost the value in it`)
  return 'added'
}
