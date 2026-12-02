/**
 * What the addressee's node keeps of an agent message it took for this team (agency#1478): who wrote it, to whom, when, and the SHA-256 of its text (lowercase
 * hex of the UTF-8 bytes as they are). A record of an older node release has no `at` and no `textSha256`.
 */
export type NodeRecord = {
  readonly id: string
  readonly fromTeam: string
  readonly from: string
  readonly to: string
  readonly at?: string
  readonly textSha256?: string
  readonly takenAt: string
  /** True once the runtime answered the node's call; the node writes it right after, so a hook can read the record before it is true */
  readonly isHanded: boolean
  readonly isRefused: boolean
}

/** What the node said: its record of the id, none (`record: null`: it took no message of that id), or that it could not be asked. */
export type RecordAnswer = { readonly record: NodeRecord | null } | 'failed'

/** Asks the node for its record of an agent message. Never throws: a node that cannot answer is `'failed'`. Null in the ports when the team has no `agentMessageCheck`. */
export type AgentRecordReader = (id: string) => RecordAnswer
