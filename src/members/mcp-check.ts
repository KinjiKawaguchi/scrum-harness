import { talkOf } from '../agency-runtime/config.ts'
import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'

/**
 * M-MCP-MISSING: the owner's messages are on (`runtime.talk`), the team runs members from `launch.members`, and `launch.mcp` is not set, so a member is started
 * without the node's MCP entry and cannot call `ask_owner`, `my_requests` or `message_agent`. Nothing else says so: the member starts and talks through the hooks, and
 * finds out only when it looks for the tool. Medium, with the team as the subject and the one entry that fixes it.
 */
export function lintTalkWithoutMcp(config: Config): readonly Finding[] {
  const talk = talkOf(config)
  const members = Object.keys(config.launch?.members ?? {})
  if (talk === null || members.length === 0 || config.launch?.mcp !== undefined) return []
  return [
    makeFinding({
      rule: 'M-MCP-MISSING',
      subject: talk.team,
      severity: 'medium',
      message: `The team ${talk.team} has the owner's messages on and runs ${members.length === 1 ? 'a member' : `${members.length} members`} from \`launch.members\`, but \`launch.mcp\` is not set, so they are started without the node's MCP entry and cannot ask the owner (\`ask_owner\`) or write to another agent (\`message_agent\`)`,
      fix: `Set \`launch.mcp\` in the configuration: \`"mcp": { "org": "${talk.org}", "team": "${talk.team}", "command": "<path of the agency program>" }\`; for a node that refuses local clients, the command is a wrapper script that passes \`--key\` and \`--node\``,
    }),
  ]
}
