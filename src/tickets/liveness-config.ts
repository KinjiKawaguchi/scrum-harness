const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** What to press when a session's window shows a question that contains `contains` (read from its last lines, case and spacing as the program prints them). */
export type PromptAnswer = { readonly contains: string; readonly keys: readonly string[] }

/** The agent told, as an agent message, of a question nothing answers once it has stood for `promptMinutes`: its team, an id of the org, and its name there. */
export type PromptLead = { readonly team: string; readonly name: string }

/** The `launch.ticket.liveness` section: how long a window may show a question before the harness acts, and which questions it answers by itself. */
export type TicketLiveness = {
  /** Minutes a window shows the same question before it is answered (when an answer is set for it) or reported (when not) */
  readonly promptMinutes?: number
  /** Minutes a question that nothing answers has stood before the owner is told: the lead's finding stands from `promptMinutes` on, so the lead is told first */
  readonly ownerMinutes?: number
  /** Minutes a running session may go with no change on its issue, its pull request or its branch before the lead has the finding M-TICKET-IDLE */
  readonly idleMinutes?: number
  /** Answers set by the team, besides the ones the harness knows */
  readonly answers?: readonly PromptAnswer[]
  /** Who is told at `promptMinutes`, by agent message: the setting names the addressee, the harness does not look for one. None: only the finding stands until the owner is told */
  readonly lead?: PromptLead
}

export const DEFAULT_PROMPT_MINUTES = 10
export const DEFAULT_OWNER_MINUTES = 60
export const DEFAULT_IDLE_MINUTES = 120

/** The questions the harness answers without being told, with the safe choice for each: the one that changes nothing. */
export const KNOWN_ANSWERS: readonly PromptAnswer[] = [{ contains: 'Teach auto mode about your environment?', keys: ['2', 'Enter'] }]

const KEYS = ['promptMinutes', 'ownerMinutes', 'idleMinutes', 'answers', 'lead']
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
export const isPromptLead = (raw: unknown): raw is PromptLead => isObject(raw) && Object.keys(raw).sort().join() === 'name,team' && [raw.team, raw.name].every((one) => typeof one === 'string' && NAME.test(one))
const isMinutes = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 1440
const KEY = /^(?:Enter|Escape|Tab|Up|Down|Space|[A-Za-z0-9])$/
const MOST_ANSWERS = 20
const MOST_KEYS = 5

export const LIVENESS_WORDS =
  'it takes optionally promptMinutes (1 to 1440, 10 by default: how long a window shows a question before the harness answers or reports it), ownerMinutes (1 to 1440, 60 by default: how long a question that nothing answers stands before the owner is told; the lead has the finding from promptMinutes on), idleMinutes (1 to 1440, 120 by default: how long a running session may go with no change on its issue, its pull request or its branch before the lead has the finding M-TICKET-IDLE) and answers (a list of objects with contains: words of the question as the window shows them, 3 to 120 characters, and keys: up to 5 keys to press, each Enter, Escape, Tab, Up, Down, Space, or one letter or digit) and lead (an object with team: a team of the org, and name: an agent of it, letters, digits and . _ -: the agent told by agent message, written as the Worker of the team with its key on this machine, of a question nothing answers once it has stood for promptMinutes)'

/** The section as a value of its own type, or null when a key is not known or a value is of the wrong shape. */
export function parseLiveness(raw: unknown): TicketLiveness | null {
  if (!isObject(raw) || Object.keys(raw).some((key) => !KEYS.includes(key))) return null
  const { promptMinutes, ownerMinutes, idleMinutes, answers, lead } = raw
  if (lead !== undefined && !isPromptLead(lead)) return null
  if (promptMinutes !== undefined && !isMinutes(promptMinutes)) return null
  if (ownerMinutes !== undefined && !isMinutes(ownerMinutes)) return null
  if (idleMinutes !== undefined && !isMinutes(idleMinutes)) return null
  if (answers !== undefined) {
    if (!Array.isArray(answers) || answers.length > MOST_ANSWERS) return null
    const isAnswer = (one: unknown): one is PromptAnswer =>
      isObject(one) && Object.keys(one).every((key) => key === 'contains' || key === 'keys') && typeof one.contains === 'string' && one.contains.length >= 3 && one.contains.length <= 120 && !/[\u0000-\u001f\u007f]/.test(one.contains) &&
      Array.isArray(one.keys) && one.keys.length >= 1 && one.keys.length <= MOST_KEYS && one.keys.every((key) => typeof key === 'string' && KEY.test(key))
    if (!answers.every(isAnswer)) return null
  }
  return { ...(promptMinutes === undefined ? {} : { promptMinutes }), ...(ownerMinutes === undefined ? {} : { ownerMinutes }), ...(idleMinutes === undefined ? {} : { idleMinutes }), ...(answers === undefined ? {} : { answers: answers as readonly PromptAnswer[] }), ...(lead === undefined ? {} : { lead }) }
}

/** The settings with the defaults applied: the minutes, and the answers the team set before the ones the harness knows. */
export function livenessOf(section: TicketLiveness | undefined): { readonly promptMinutes: number; readonly ownerMinutes: number; readonly idleMinutes: number; readonly answers: readonly PromptAnswer[] } {
  return { promptMinutes: section?.promptMinutes ?? DEFAULT_PROMPT_MINUTES, ownerMinutes: section?.ownerMinutes ?? DEFAULT_OWNER_MINUTES, idleMinutes: section?.idleMinutes ?? DEFAULT_IDLE_MINUTES, answers: [...(section?.answers ?? []), ...KNOWN_ANSWERS] }
}
