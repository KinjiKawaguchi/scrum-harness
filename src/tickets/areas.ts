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
  'areas (a list of objects, the first one whose label the ticket carries counts: label, and as (the member the dispatch takes the board item for) or brief (a text file added to the session\'s first message), or both)'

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

/** The first area of the list whose label the ticket carries, or null. */
export function areaOf(areas: readonly TicketArea[] | undefined, labels: readonly string[] | undefined): TicketArea | null {
  const carried = new Set((labels ?? []).map((one) => one.toLowerCase()))
  return areas?.find((area) => carried.has(area.label.toLowerCase())) ?? null
}

/** The member the dispatch takes the item for: the one its area names, else `fallback`. */
export const memberOf = (areas: readonly TicketArea[] | undefined, labels: readonly string[] | undefined, fallback: string): string => areaOf(areas, labels)?.as ?? fallback

/** The brief of a ticket's area, as its session's first message carries it. */
export type AreaBrief = { readonly label: string; readonly text: string }

/**
 * The brief of the ticket's area: none when its area has none or it has no area, and a problem when the file cannot be read or is empty. A session is not started
 * without the brief its area gives (the brief holds the area's rules), so a problem refuses the start.
 */
export function areaBriefOf(areas: readonly TicketArea[] | undefined, labels: readonly string[] | undefined, read: (path: string) => string = (path) => readFileSync(path, 'utf8')): AreaBrief | { readonly problem: string } | null {
  const area = areaOf(areas, labels)
  if (area?.brief === undefined) return null
  try {
    const text = read(expandHome(area.brief)).trim()
    return text === '' ? { problem: `the brief of the area "${area.label}" (${area.brief}) is empty` } : { label: area.label, text }
  } catch {
    return { problem: `the brief of the area "${area.label}" cannot be read: ${area.brief}` }
  }
}
