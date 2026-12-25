/**
 * The words of an agent's work that a timeline carries (Agency's docs/protocol.md, "Timeline", "What it carries"). Each text is looked at whole, before it is
 * cut to length, and one that holds a secret, a command line, or a path outside the project is left out. These looks are tripwires and not a gate: what keeps
 * a secret out is that the hook reads so little.
 */
import { looksSecret } from '../talk/secrets.ts'
import { judged } from '../talk/text-rule.ts'

/** What a timeline carries of one text: a short line, or nothing, with whether something was left out. */
export type Words = { readonly text?: string; readonly isWithheld: boolean }

export const TITLE_CHARACTERS = 120
export const TEXT_CHARACTERS = 200

/** A text longer than this is left out without being read through: no title or description is this long. */
const MOST_READ = 4000

/** What a shell reads as joining, feeding or substituting commands, or a prompt sign at the start of a line. */
const COMMAND_LINE = /\$\(|&&|\|\||\s\|\s|2>&1|\/dev\/null|^\s*[$%]\s/m

/**
 * A path of the machine's own files: under a home or a system folder, or one that leads up out of a folder. Whatever stands in front of it counts, unless it is
 * what a longer word or a path of the project is written with (`src/etc`), or the slashes of an address (`https://var.example`). A route of a program
 * (`/api/orgs`, `/users/{id}`) is none of these, and is carried.
 */
const OUTSIDE_PATH =
  /(?<![A-Za-z0-9.-]|:\/)(?:~[A-Za-z0-9._-]*\/|\.\.\/|\$\{?HOME\}?["']?\/|\/(?:Users|home|root|etc|var|tmp|private|opt|usr|Volumes|Library|Applications|System|proc|srv|mnt|nix)(?![A-Za-z0-9_-])|\/(?:run|dev)\/[A-Za-z0-9._-]|\/users\/(?!me\/)[^/\s{}:[\]]+\/|[A-Za-z]:\\)|file:\/\//

/** The fewest folders a project's own folder lies under: a session that runs in a home or a system folder has no project whose paths could be shown. */
const PROJECT_DEPTH = 3

/** `text` with the paths under the project's folder written from that folder. */
function fromProject(text: string, root: string | null): string {
  if (root === null || !root.startsWith('/')) return text
  const folder = root.replace(/\/+$/, '')
  return folder.split('/').length - 1 < PROJECT_DEPTH ? text : text.replaceAll(`${folder}/`, '')
}

/** The first line that says something, without hidden characters, cut to `most` characters. */
function lineOf(text: string, most: number): string {
  const first = text.split(/\r\n|\r|\n|\u2028|\u2029/).find((line) => line.trim() !== '') ?? ''
  const shown = judged(first.toWellFormed().replaceAll('\t', ' '))
    .filter(({ isHidden }) => !isHidden)
    .map(({ character }) => character)
    .join('')
  return [...shown.trim()].slice(0, most).join('').trimEnd()
}

/** What is carried of `raw`, a text of at most `most` characters. `root` is the folder of the session's project. */
export function wordsOf(raw: unknown, most: number, root: string | null): Words {
  if (typeof raw !== 'string' || raw.trim() === '') return { isWithheld: false }
  if (raw.length > MOST_READ || looksSecret(raw) || COMMAND_LINE.test(raw)) return { isWithheld: true }
  const text = fromProject(raw, root)
  if (OUTSIDE_PATH.test(text)) return { isWithheld: true }
  const line = lineOf(text, most)
  return line === '' ? { isWithheld: false } : { text: line, isWithheld: false }
}
