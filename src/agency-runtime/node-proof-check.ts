import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { runtimeOf } from './config.ts'
import { isNodeProofReadable, type UnsignedRecord } from './node-proof.ts'

/** How long a call without a proof counts as recent. */
const RECENT_MS = 24 * 60 * 60_000

/**
 * M-NODE-PROOF-CONFIG: `runtime.nodeProof` is set and cannot be read (a mode that is not `off`, `warn` or `require`, a key that is not a public key, another key
 * in it), so every call that changes work is refused until it is mended. High, since the app's changes of priority, status and new tickets stop.
 * M-NODE-PROOF-UNSIGNED: the mode is `warn` and a call that changes work came without a proof of the node in the last day: the node does not sign yet, or the call is
 * not the node's. Low, until the mode is `require`.
 */
export function lintNodeProof(config: Config, unsigned: UnsignedRecord | null, now: Date): readonly Finding[] {
  const setting = runtimeOf(config).nodeProof
  if (setting === undefined || setting.mode === 'off') return []
  if (!isNodeProofReadable(setting)) {
    return [
      makeFinding({
        rule: 'M-NODE-PROOF-CONFIG',
        subject: 'runtime.nodeProof',
        severity: 'high',
        message: 'runtime.nodeProof cannot be read, so the calls that change work (prioritize, moveTicket, createTicket, setStatus, assign) are refused',
        fix: 'Set it to { "mode": "off" | "warn" | "require", "key": "<the node\'s public key>" }: the key is the node\'s own, as the protocol writes a public key, and nothing else is in it',
      }),
    ]
  }
  const lastAt = unsigned === null ? Number.NaN : Date.parse(unsigned.lastAt)
  if (setting.mode !== 'warn' || Number.isNaN(lastAt) || now.getTime() - lastAt > RECENT_MS) return []
  return [
    makeFinding({
      rule: 'M-NODE-PROOF-UNSIGNED',
      subject: 'runtime.nodeProof',
      severity: 'low',
      message: `${unsigned?.count ?? 0} call(s) that change work came without a proof of the node, the last at ${unsigned?.lastAt}, while runtime.nodeProof is "warn"`,
      fix: 'Once the node signs these calls, set the mode to "require"; until then the harness takes them',
    }),
  ]
}
