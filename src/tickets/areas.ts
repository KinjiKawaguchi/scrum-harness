import { readFileSync } from 'node:fs'
import { expandHome, isConfigPath } from '../paths.ts'

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * One area of the team's work, named by a label of the ticket: the member a ticket of the area is taken for when the dispatch starts it, and the brief its
 * session is given whoever starts it (for an area whose work has rules of its own: the paths it may touch, the review it waits for, whom its pull request goes to).
 */
export type TicketArea = {
  /** The label of the ticket that puts it in the area (compared without case) */
  readonly label: string
  /** The member the board item is taken for when the dispatch starts the ticket. None: `dispatch.as` */
  readonly as?: string
  /** A text file whose content is added to the session's first message. None: no brief */
  readonly brief?: string
}

const MOST_AREAS = 30
const KEYS = ['label', 'as', 'brief']
const LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._:/-]{0,49}$/
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export const AREAS_WORDS =
  'areas (a list of objects: label, and as (the member the dispatch takes the board item for; of the areas whose labels the ticket carries, the first that names one counts) or brief (a text file added to the first message of the session of every ticket that carries the label), or both)'

function parseArea(raw: unknown): TicketArea | null {
  if (!isObject(raw) || Object.keys(raw).some((key) => !KEYS.includes(key))) return null
  const { label, as, brief } = raw
  if (typeof label !== 'string' || !LABEL.test(label)) return null
  if (as !== undefined && !(typeof as === 'string' && NAME.test(as))) return null
  if (brief !== undefined && !isConfigPath(brief)) return null
  if (as === undefined && brief === undefined) return null
  return { label, ...(as === undefined ? {} : { as: as as string }), ...(brief === undefined ? {} : { brief: brief as string }) }
}

/** The list as a value of its own type, or null when an entry is of the wrong shape or a label is listed twice. */
export function parseAreas(raw: unknown): readonly TicketArea[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MOST_AREAS) return null
  const areas = raw.map(parseArea)
  if (areas.some((one) => one === null)) return null
  const parsed = areas as readonly TicketArea[]
  return new Set(parsed.map((one) => one.label.toLowerCase())).size === parsed.length ? parsed : null
}

/** The areas of the list whose labels the ticket carries, in the order of the list. */
export function areasOf(areas: readonly TicketArea[] | undefined, labels: readonly string[] | undefined): readonly TicketArea[] {
  const carried = new Set((labels ?? []).map((one) => one.toLowerCase()))
  return (areas ?? []).filter((area) => carried.has(area.label.toLowerCase()))
}

/** The member the dispatch takes the item for: the one the first of its areas that names a member names, else `fallback`. */
export const memberOf = (areas: readonly TicketArea[] | undefined, labels: readonly string[] | undefined, fallback: string): string => areasOf(areas, labels).find((area) => area.as !== undefined)?.as ?? fallback

/** The brief of one of a ticket's areas, as its session's first message carries it. */
export type AreaBrief = { readonly label: string; readonly text: string }

/** The text of one area's brief, or a problem when the file cannot be read or is empty. */
function briefOf(area: TicketArea & { readonly brief: string }, read: (path: string) => string): AreaBrief | { readonly problem: string } {
  try {
    const text = read(expandHome(area.brief)).trim()
    return text === '' ? { problem: `the brief of the area "${area.label}" (${area.brief}) is empty` } : { label: area.label, text }
  } catch {
    return { problem: `the brief of the area "${area.label}" cannot be read: ${area.brief}` }
  }
}

/**
 * The briefs of every area the ticket is of, in the order of the list: a brief is never left out because another area is listed before it (a ticket of a
 * guarded area that is also of another one gets the guarded area's rules). A problem when one of them cannot be read or is empty: a session is not started
 * without a brief its areas give, since a brief holds an area's rules.
 */
export function areaBriefsOf(areas: readonly TicketArea[] | undefined, labels: readonly string[] | undefined, read: (path: string) => string = (path) => readFileSync(path, 'utf8')): readonly AreaBrief[] | { readonly problem: string } {
  const briefs: AreaBrief[] = []
  for (const area of areasOf(areas, labels)) {
    if (area.brief === undefined) continue
    const one = briefOf({ ...area, brief: area.brief }, read)
    if ('problem' in one) return one
    briefs.push(one)
  }
  return briefs
}
