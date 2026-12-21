import { realRun, type Run } from '../run.ts'
import type { AgentMessageOutcome, AgentMessenger, AgentMessageSend } from '../../ports/index.ts'

/** The node answers within seconds; a program that takes longer is taken for a node that cannot be reached, and the message is tried again. */
const TIMEOUT_MS = 30_000

const cut = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 300)

/** The words of `agency agent-key send-message` (agency#4360): the key by its file, the text as an argument, never through a shell. */
export const sendWordsOf = (message: AgentMessageSend): readonly string[] => [
  'agent-key', 'send-message', ...(message.key.nodeDir === undefined ? [] : ['--dir', message.key.nodeDir]), '--org', message.key.org, '--team', message.key.team, '--as', message.key.worker, '--key', message.key.file, '--to-team', message.toTeam, '--to', message.to, '--text', message.text,
]

/** The one line of JSON a sent message prints: its id and state. A success that prints something else was still taken, and is not sent again. */
function takenOf(stdout: string): AgentMessageOutcome {
  try {
    const answer = JSON.parse(stdout) as { id?: unknown; state?: unknown }
    return { kind: 'taken', id: typeof answer.id === 'string' ? answer.id : '?', state: typeof answer.state === 'string' ? answer.state : '?' }
  } catch {
    return { kind: 'taken', id: '?', state: '?' }
  }
}

/** Agent messages sent with the `agency` program of the key's machine: exit 0 is taken, 1 is the node's refusal, and anything else is a node that could not be reached. */
export function agencyAgentMessages(run: Run = realRun): AgentMessenger {
  return {
    send: (message) => {
      const result = run(message.key.agency, sendWordsOf(message), TIMEOUT_MS)
      if (result.status === 0) return takenOf(result.stdout)
      const reason = cut(result.stderr || result.stdout) || `exit ${result.status ?? '?'}`
      return result.status === 1 ? { kind: 'refused', reason } : { kind: 'unreachable', reason }
    },
  }
}
