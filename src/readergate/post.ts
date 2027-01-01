import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import type { Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import { appendLine, onceUnderLock, type Paths } from '../store.ts'
import { isReader } from './rules.ts'

/**
 * The first line of a verdict that says PASS: `PASS (<reader>) at <sha>`, the sha whole, and ` sig:<base64>` after it when the reader's agent key signed it (an Ed25519
 * signature: 64 bytes, so 86 characters and `==`).
 */
const PASS_LINE = /^PASS \(([A-Za-z0-9][A-Za-z0-9._-]{0,63})\) at ([0-9a-f]{40})( sig:[A-Za-z0-9+/]{86}==)?$/

/** How much of the verdict file is read: its first line is all that is used, and a line of the shape above is far shorter. */
const MOST_BYTES = 512

const FOOTER = "Posted from the reviewer's verdict file by scrum pass post."

/** The first line of the file, or why it cannot be read. Only a regular file is read (a link to one is not followed). */
function firstLineOf(path: string): string | { readonly problem: string } {
  try {
    if (!lstatSync(path).isFile()) return { problem: `${path} is not a regular file` }
    const fd = openSync(path, 'r')
    try {
      if (!fstatSync(fd).isFile()) return { problem: `${path} is not a regular file` }
      const buffer = Buffer.alloc(MOST_BYTES)
      const text = buffer.subarray(0, readSync(fd, buffer, 0, MOST_BYTES, 0)).toString('utf8')
      return text.split('\n')[0]?.replace(/\r$/, '') ?? ''
    } finally {
      closeSync(fd)
    }
  } catch {
    return { problem: `${path} cannot be read` }
  }
}

/** What stops a PASS line from being posted on a pull request at its head, or null: the reviewer is a configured reader and the line names the pull request's head. */
function refusalOf(config: Config, line: RegExpExecArray, head: string): string | null {
  if (!isReader(config, line[1] as string)) return `${line[1]} is not one of readerGate.readers: not posted`
  return line[2] === head ? null : `the PASS is for ${(line[2] as string).slice(0, 12)}, the pull request's head is ${head.slice(0, 12)}: not posted`
}

/**
 * Posts the PASS of a reader's verdict file on a pull request, as a comment: the PASS line as it stands, and one line saying where it came from; nothing else of the file.
 * It posts only when the file's first line is `PASS (<reader>) at <sha>`, signed or not, with a configured reader, the pull request is open, its head is that sha, and no comment of it
 * says the same PASS already (for a signed line: has that very line). What it posted is appended to the team's log. Returns what to print. A signature is
 * passed on and not checked: anyone who can write to the file can make it say PASS, so this stands for the step a person did by hand, and a merge that counts only signed
 * verdicts has to check the signature itself.
 */
export function postPass(p: Paths, config: Config, ports: Ports, target: { readonly repo: string; readonly number: number }, file: string, now: Date): string {
  const gate = config.readerGate
  const name = `${target.repo}#${target.number}`
  if (gate === undefined) return `not posted: this team has no readerGate section (it names the readers)`
  if (!gate.repos.some((repo) => repo.toLowerCase() === target.repo.toLowerCase())) return `not posted: ${target.repo} is not one of readerGate.repos`
  const first = firstLineOf(file)
  if (typeof first !== 'string') return `not posted: ${first.problem}`
  const line = PASS_LINE.exec(first)
  if (line === null) return 'not posted: the first line of the file is not `PASS (<reader>) at <sha>` with the whole sha, alone or with ` sig:<signature>` after it'
  const pull = ports.passPoster.pull(target.repo, target.number)
  if (pull === null) return `not posted: ${name} cannot be read`
  if (pull.state !== 'open') return `not posted: ${name} is ${pull.state}`
  const refusal = refusalOf(config, line, pull.headSha)
  if (refusal !== null) return `not posted: ${refusal}`
  const result = onceUnderLock(p.passPosts, () => postOnce(p, ports, target, line, now, gate.readers))
  return result ?? `not posted: another post of ${name} is running`
}

function postOnce(p: Paths, ports: Ports, target: { readonly repo: string; readonly number: number }, line: RegExpExecArray, now: Date, readers: readonly string[]): string {
  const name = `${target.repo}#${target.number}`
  const sha = line[2] as string
  const isSigned = line[3] !== undefined
  // Only the same line holds back a signed one: an unsigned PASS, or one with a wrong signature, must not keep off the line that a merge can check.
  const has = isSigned ? ports.readerGate.hasLine(target.repo, target.number, line[0]) : ports.readerGate.hasPass(target.repo, target.number, readers, sha)
  if (has === null) return `not posted: the comments of ${name} cannot be read`
  if (has) return `not posted: ${name} has ${isSigned ? 'this signed' : 'a'} PASS for ${sha.slice(0, 12)} already`
  // The head is read again just before the post: a push since the first read means the line would stand on a commit that is no longer the head.
  const again = ports.passPoster.pull(target.repo, target.number)
  if (again === null || again.state !== 'open' || again.headSha !== sha) return `not posted: ${name} changed while it was read (its head is no longer ${sha.slice(0, 12)}, or it is not open)`
  try {
    ports.passPoster.post(target.repo, target.number, `${line[0]}\n\n${FOOTER}`)
  } catch (error) {
    return `not posted: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`
  }
  appendLine(p.passPosts, JSON.stringify({ at: now.toISOString(), repo: target.repo, number: target.number, reviewer: line[1], sha, signed: isSigned }))
  return `${name}: posted the ${isSigned ? 'signed ' : ''}PASS of ${line[1]} for ${sha.slice(0, 12)}${isSigned ? ' (its signature is not checked here)' : ''}`
}
