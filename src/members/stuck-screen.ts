import { createHash } from 'node:crypto'

/**
 * What a member's window shows when the member is stuck, read from the text of its last lines. Pure: the window is read by the caller. The marks are those of
 * Claude Code and Codex, and a line a mark does not name is left alone.
 */

const TAIL_LINES = 12

/** The last non-empty lines of a screen, oldest first. */
function tailOf(screen: string | null): readonly string[] {
  return (screen ?? '')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')
    .slice(-TAIL_LINES)
}

/** What the programs say when the model or the API cannot take the turn now; the turn ends and nothing goes on by itself. */
const CAPACITY = /at capacity|overloaded|rate.?limit|API Error[: ]|internal server error|service unavailable|temporarily unavailable|try again later|\b(429|500|502|503|529)\b.*(error|try)/i

/** The line of the last lines that says the turn ended on a capacity or API error, or null. */
export function errorLine(screen: string | null): string | null {
  return tailOf(screen).findLast((line) => CAPACITY.test(line))?.trim().replace(/^[^\p{L}\p{N}]+/u, '').slice(0, 160) ?? null
}

/** The mark of a prompt line, and what the programs show in an empty input box (it is drawn as text, so it is told from what a person typed by its words). */
const PROMPT = /^[ \t]*[\u203a\u276f>][ \t]+(\S.*)$/
const PLACEHOLDERS = [/^Ask Codex to do anything/i, /^Improve documentation in @/i, /^Find and fix a bug in @/i, /^Explain this codebase/i, /^Summarize recent commits/i, /^Write tests for @/i, /^Implement \{feature\}/i, /^Use \/skills/i, /^Try "/]

/** The text in the input line, or null when the line is empty (or shows only what the program shows in an empty box). Only the last prompt line of the tail counts. */
export function typedInput(screen: string | null): string | null {
  const line = tailOf(screen).findLast((one) => PROMPT.test(one))
  const text = line === undefined ? undefined : PROMPT.exec(line)?.[1]?.trim()
  if (text === undefined || text === '' || PLACEHOLDERS.some((placeholder) => placeholder.test(text))) return null
  return text
}

/** Whether the window shows that the program is working (both print how to interrupt it). */
export const looksBusy = (screen: string | null): boolean => tailOf(screen).some((line) => /esc to interrupt/i.test(line))

/**
 * What the programs print under the input box while a command or watcher they started still runs: Claude Code counts shells and monitors ("1 shell \u00b7 \u2193 to
 * manage"), Codex counts background terminals. A member that waits on such a command (a poll of its pull request's checks) shows no change for a long time.
 */
const BACKGROUND_WORK = /\b\d+ (?:shells?|monitors?)\b.*(?:to manage|\u2193)|\b\d+ background terminals? running/i

export const showsBackgroundWork = (screen: string | null): boolean => tailOf(screen).some((line) => BACKGROUND_WORK.test(line))

/** What a program prints under a question it waits to have answered: a list of choices to pick from, or a yes or no. */
const CHOICE = /enter to confirm|esc to cancel|press enter to continue|\(y\/n\)|\[y\/n\]|^[ \t]*\u276f[ \t]*\d+\.[ \t]/i

/** Whether the window shows a question that waits for a choice, with the program not working. */
export const showsChoice = (screen: string | null): boolean => !looksBusy(screen) && tailOf(screen).some((line) => CHOICE.test(line))

/** A line the program prints when its working directory is gone. */
const CWD_GONE = /invalid cwd|working directory .*(no longer exists|does not exist)|cannot (access|find) .*working directory/i

export const showsMissingDirectory = (screen: string | null): boolean => tailOf(screen).some((line) => CWD_GONE.test(line))

/**
 * What stands for the window's content, so that two looks can be told apart: the last lines with the numbers (a timer that counts) and the marks of a spinner
 * taken out, so that a window in which nothing happens has one fingerprint however long it is looked at.
 */
export function fingerprintOf(screen: string | null): string {
  const text = tailOf(screen)
    .map((line) => line.replace(/[0-9]+/g, '#').replace(/[\u2800-\u28ff\u2580-\u259f\u25cb-\u25cf\u2726\u2733\u2736\u273b\u273d\u00b7\u2022*]/g, '').replace(/\s+/g, ' ').trim())
    .join('\n')
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}
