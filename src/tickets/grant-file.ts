import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

/** One key `epic-team create` made: the machine it was made on, its public half, and the fingerprint the node lists it by. */
export type MadeKey = { readonly machine: string; readonly publicKey: string; readonly fingerprint: string }

/** The beginning of the file `create` writes beside the team's state directory: the commands that grant the keys, with the machine each one was made on. */
export const grantFileOf = (stateDir: string): string => `${stateDir}.agent-keys.txt`

/** The file of the revoke commands that `remove` writes beside it. */
export const revokeFileOf = (stateDir: string): string => `${stateDir}.agent-keys-revoke.txt`

/** The name the node lists a key by: the first 8 bytes of the SHA-256 of the public key, in hex. Null for text that is not a public key. */
export function fingerprintOf(publicKey: string): string | null {
  const bytes = Buffer.from(publicKey, 'base64')
  return bytes.length === 32 ? createHash('sha256').update(bytes).digest('hex').slice(0, 16) : null
}

/** The keys a grant file names, in its order. A line that is not a `# the key made on <machine>` comment with an `agent-key add ... --key <public>` line after it is skipped. */
export function parseGrantFile(text: string): readonly MadeKey[] {
  const keys: MadeKey[] = []
  let machine: string | null = null
  for (const line of text.split('\n')) {
    const made = /^# the key made on (\S+)$/.exec(line)
    if (made !== null) machine = made[1] ?? null
    const key = /^agency agent-key add .* --key (\S+)(?: --days \d+)?$/.exec(line)?.[1]
    const fingerprint = key === undefined ? null : fingerprintOf(key)
    if (machine !== null && key !== undefined && fingerprint !== null) keys.push({ machine, publicKey: key, fingerprint })
    if (key !== undefined) machine = null
  }
  return keys
}

/** The keys that were made for the team whose state directory this is; none when it has no grant file. */
export const readGrantFile = (stateDir: string): readonly MadeKey[] => (existsSync(grantFileOf(stateDir)) ? parseGrantFile(readFileSync(grantFileOf(stateDir), 'utf8')) : [])

/** The commands the node's owner runs to end the grants of keys. */
export const revokeLinesOf = (keys: readonly MadeKey[]): string => `${keys.flatMap((key) => [`# the key made on ${key.machine}`, `agency agent-key revoke ${key.fingerprint}`]).join('\n')}\n`

/** Writes the revoke commands of the team's keys beside its state directory; the file's path, or null when the team made no keys. */
export function writeRevokeFile(stateDir: string): string | null {
  const keys = readGrantFile(stateDir)
  if (keys.length === 0) return null
  writeFileSync(revokeFileOf(stateDir), revokeLinesOf(keys))
  return revokeFileOf(stateDir)
}
