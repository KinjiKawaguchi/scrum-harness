/**
 * What bin/scrum reads of a team to tell, without starting node, that node has nothing to say of a call: nine lines built from the configuration. The harness keeps
 * the file in the state folder, and writes it beside the copy of a team that is judged from one (view/publish.ts).
 */
import { talkOf } from '../agency-runtime/config.ts'
import { keepsAgentsOut, type WorkPorts } from '../agency-runtime/work-ops.ts'
import { alertsOf } from '../alerts/config.ts'
import { dispatchOf, type Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import { guardsKeyFolders } from '../tickets/key-scope.ts'
import { OWNER_RULE_LINES } from './pr-owner-guard.ts'

export function shellPatternsText(config: Config, ports: Pick<Ports, 'actions'> & WorkPorts): string {
  const { post, pre } = ports.actions.shellPatterns()
  // Line 2 is what starts node before a call; empty, it starts node before every one. The owner rule's lines are among them in every team that has the rule, whatever else it has
  const asked = pre === '' || config.mergeNotice === undefined ? pre : `${pre}|${OWNER_RULE_LINES}`
  // Line 3: whether to start the member's watch (hand over the next work once free). bin/scrum reads it to decide whether to start node in a member's watch
  // Line 4: whether to start the liaison's watch (advance stall detection and receive the text to send to the liaison). 1 only when the liaison's name is set
  const alerts = alertsOf(config)
  const liaisonFlag = alerts.enabled && alerts.liaison !== undefined ? '1' : '0'
  // Line 5: the TechLead's name. Line 6: the members' names, joined with `|`. bin/scrum tells the role of a session that has `SCRUM_NAME` from these, in the shell,
  // so that a member's tool call does not start node (about 0.2 CPU-s and, on a loaded machine, seconds, for every call)
  // A member's watch also starts when messages or notices are on: it looks at the member's inbox
  const memberWatch = dispatchOf(config).enabled || talkOf(config) !== null || config.mergeNotice !== undefined
  // Line 7: whether the PreToolUse guard also keeps an agent from the runtime command, the configuration and the message store (see hooks/self-guard.ts)
  // Line 8: whether the team keeps its agents from a folder of keys, which is when bin/scrum asks node about every PreToolUse call, whatever its words are
  // Line 9: whether the hooks send agents' timelines (launch.mcp.timeline), which is when bin/scrum asks node about the calls that change one
  return `${post}\n${asked}\n${memberWatch ? '1' : '0'}\n${liaisonFlag}\n${config.techlead}\n${config.members.join('|')}\n${keepsAgentsOut(config, ports) ? '1' : '0'}\n${guardsKeyFolders(config) ? '1' : '0'}\n${config.launch?.mcp?.timeline === true ? '1' : '0'}\n`
}
