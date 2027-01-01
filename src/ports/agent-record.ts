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

/**
 * Why there is no answer about a message: the node's program could not be run or ended with a failure, it did not answer in time, or what it printed is not a record. The
 * first two are true of the node, whatever it is asked; the last is true of this one message.
 */
export type RecordFailure = 'failed' | 'timeout' | 'unreadable'

/** What the node said: its record of the id, none (`record: null`: it took no message of that id), or why it said neither. */
export type RecordAnswer = { readonly record: NodeRecord | null } | RecordFailure

/** Asks the node for its record of an agent message. Never throws: a node that gives no answer is a `RecordFailure`. Null in the ports when the team has no `agentMessageCheck`. */
export type AgentRecordReader = (id: string) => RecordAnswer
