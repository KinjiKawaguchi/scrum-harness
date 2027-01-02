/** The entry point of the service account, reached by the one rule that lets the session account run it as that account (scripts/service-sudoers.sh). */
import { spawnSync } from 'node:child_process'
import type { ServiceEntry } from '../../ports/service-entry.ts'

const SUDO = '/usr/bin/sudo'
const ENTRY = '/usr/local/libexec/scrum-harness/current/bin/scrum-service'
const TIMEOUT_MS = 180_000
const MOST_BYTES = 16 * 1024 * 1024

export type RunSudo = (program: string, args: readonly string[], input: string) => { readonly status: number | null; readonly stdout: string; readonly stderr: string; readonly error?: Error }

const runSudo: RunSudo = (program, args, input) => {
  const done = spawnSync(program, [...args], { input, encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: MOST_BYTES })
  return { status: done.status, stdout: done.stdout ?? '', stderr: done.stderr ?? '', ...(done.error === undefined ? {} : { error: done.error }) }
}

/** The account is named by its number, which is what the file of root that switches the copies on gives. */
export function sudoServiceEntry(serviceUid: number, run: RunSudo = runSudo): ServiceEntry {
  return {
    call: (words, input) => {
      const { status, stdout, stderr, error } = run(SUDO, ['-n', '-u', `#${serviceUid}`, ENTRY, ...words], input)
      return error !== undefined || status === null ? { kind: 'cut' } : { kind: 'answered', status, stdout, stderr }
    },
  }
}
