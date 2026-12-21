/**
 * The settings a node hands with `applySettings`, read strictly: a field this reader does not know, or one of the wrong shape, makes the whole settings
 * malformed, since a node hands a field only to a harness that listed it. Nothing here decides anything; `check.ts` compares what is read with the definition.
 */

export type RunsOn = { readonly product: string; readonly model?: string; readonly effort?: string }

export type Participant = {
  readonly name: string
  readonly kind: 'member' | 'agent'
  readonly id: string
  readonly job?: string
  readonly brief?: string
  readonly runsOn?: RunsOn
}

export type HandedSettings = {
  readonly owner: string
  readonly participants: readonly Participant[]
  readonly talkCustody: readonly string[]
  readonly practices?: string
  /** How the team runs, by section (`units[].team.workingSettings`); left out when the definition says none */
  readonly workingSettings?: Readonly<Record<string, unknown>>
}

/** The most participants a team's definition holds. */
const MOST_PARTICIPANTS = 500
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/
const SETTINGS_FIELDS = new Set(['owner', 'participants', 'talkCustody', 'plan', 'practices', 'workingSettings'])
const PARTICIPANT_FIELDS = new Set(['name', 'kind', 'id', 'job', 'brief', 'runsOn'])
const RUNS_ON_FIELDS = new Set(['product', 'model', 'effort'])

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const hasOnly = (value: Record<string, unknown>, fields: ReadonlySet<string>): boolean => Object.keys(value).every((key) => fields.has(key))
const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value)
/** A field the node leaves out when there is none; an explicit null counts as left out. */
const optionalText = (value: unknown): string | undefined | null => (value === undefined || value === null ? undefined : typeof value === 'string' ? value : null)

function runsOnOf(value: unknown): RunsOn | undefined | null {
  if (value === undefined || value === null) return undefined
  if (!isRecord(value) || !hasOnly(value, RUNS_ON_FIELDS) || typeof value.product !== 'string') return null
  const model = optionalText(value.model)
  const effort = optionalText(value.effort)
  if (model === null || effort === null) return null
  return { product: value.product, ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) }
}

function participantOf(value: unknown): Participant | null {
  if (!isRecord(value) || !hasOnly(value, PARTICIPANT_FIELDS)) return null
  const { name, kind, id } = value
  const job = optionalText(value.job)
  const brief = optionalText(value.brief)
  const runsOn = runsOnOf(value.runsOn)
  if (!isId(name) || (kind !== 'member' && kind !== 'agent') || !isId(id) || job === null || brief === null || runsOn === null) return null
  return { name, kind, id, ...(job === undefined ? {} : { job }), ...(brief === undefined ? {} : { brief }), ...(runsOn === undefined ? {} : { runsOn }) }
}

/** The settings as handed, or null when they are not shaped as the protocol gives them. */
export function readHanded(value: unknown): HandedSettings | null {
  if (!isRecord(value) || !hasOnly(value, SETTINGS_FIELDS)) return null
  const { owner, participants, talkCustody } = value
  const practices = optionalText(value.practices)
  const workingSettings = value.workingSettings === undefined || value.workingSettings === null ? undefined : isRecord(value.workingSettings) ? value.workingSettings : null
  if (!isId(owner) || practices === null || workingSettings === null) return null
  if (!Array.isArray(participants) || participants.length > MOST_PARTICIPANTS) return null
  if (!Array.isArray(talkCustody) || !talkCustody.every((word): word is string => typeof word === 'string')) return null
  const read = participants.map(participantOf)
  if (read.includes(null)) return null
  return { owner, participants: read.filter((one): one is Participant => one !== null), talkCustody, ...(practices === undefined ? {} : { practices }), ...(workingSettings === undefined ? {} : { workingSettings }) }
}
