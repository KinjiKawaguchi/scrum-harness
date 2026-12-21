import type { Config } from '../config.ts'
import { offsetMinutes } from '../dispatch/idle-ack.ts'
import { isConfigPath } from '../paths.ts'
import { parsePublicKey } from '../talk/keys.ts'
import { MAX_NODE_KEYS, type NodeProofSetting } from './node-proof.ts'

/**
 * Settings for the agency-runtime/1 commands. All optional.
 * `blockedReasons` names the board's blocked reasons that Agency's fixed set does not have a name for.
 * The "needs decision" reason is the top-level `reasonJudge`; an unlisted reason is reported as `external`.
 */
/**
 * Messages from the owner to the team's agents (agency#808). Off unless `enabled` is true, and then only with the pin: the org's root public key, the
 * member id of the team's owner, and the team this harness serves. A harness left at its defaults after an update takes no message.
 */
export type AgentMessageCheck = {
  /** The absolute path of the node's `agency` program (the one `launch.mcp.command` names). */
  readonly command: string
  /** The node's data directory, for `--dir`. Without it the node's own default (`AGENCY_DIR`, else `~/.agency`) is used, which a hook's environment may not carry. */
  readonly dir?: string
}

export type TalkConfig = {
  readonly enabled: boolean
  /** The org's root public key, as the protocol writes it. A definition not signed by it is refused. */
  readonly rootKey: string
  /** The member id of the team's owner, as the node's configuration of the hosted team names it. */
  readonly owner: string
  /** The org this harness serves. A definition or a message of another org is refused, even one the same root key signed (an older org may share the account key as its root). */
  readonly org: string
  /** The team this harness serves, as the org names it (the `team` of every runtime call). A message written to another team is refused, whoever put it here. */
  readonly team: string
  /** The kinds of key custody a device may have to write to an agent (default `["hardware"]`). */
  readonly custody?: readonly string[]
  /**
   * How the harness asks the addressee's node about an agent message before it puts it into a session (agency#1478). Agent messages are taken only while this is
   * set: without it nothing could tell a message the node handed over from a file someone wrote into the store.
   */
  readonly agentMessageCheck?: AgentMessageCheck
}

/** Where the tickets the app creates are made (agency#1525): one of the team's repositories. The runtime lists `createTicket` only when this is set. */
export type CreateTicketConfig = { readonly repo: string }

export type RuntimeConfig = {
  /** The team's display name. Defaults to the team id the node sends. */
  readonly label?: string
  /** The time zone `tokenUsage` cuts days in, as an offset from UTC ("+09:00"). Defaults to the sprint's offset, then to UTC. */
  readonly utcOffset?: string
  /** Reads the parent (epic) of every issue, so the events of the `activity` op carry their epic. Off by default: it adds a field to every issue the board read asks for, and an older GitHub Enterprise Server may not have it. */
  readonly activity?: boolean
  /** How many days an epic stays in the view after its last child was finished (default 30; 0 drops it at once) */
  readonly finishedEpicDays?: number
  /** Messages from the team's owner to its agents. Off by default. */
  readonly talk?: TalkConfig
  /** The tickets the app creates. Off by default. */
  readonly createTicket?: CreateTicketConfig
  /**
   * Whether a call that changes the team's work (`prioritize`, `moveTicket`, `createTicket`) must carry a proof from the node (node-proof.ts). `off` when the
   * section is not there; a section that cannot be read is `require` with no key, so that a mistake in it never opens what it was written to close.
   */
  readonly nodeProof?: NodeProofSetting
  readonly blockedReasons?: {
    readonly external?: string
    readonly waitingOnPrevious?: string
    readonly timeOrEquipment?: string
  }
}

const OFFSET = /^[+-]\d{2}:\d{2}$/
const MEMBER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/
const CUSTODIES = ['hardware', 'browser'] as const
const REASON_KEYS = ['external', 'waitingOnPrevious', 'timeOrEquipment'] as const

const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value !== ''

/** Reads `agentMessageCheck`: an absolute `command` and an optional absolute `dir` (`~/` counts), and nothing else. One that is not of this shape is no check, so agent messages stay off. */
function parseCheck(raw: unknown): AgentMessageCheck | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const { command, dir, ...rest } = raw as Record<string, unknown>
  if (Object.keys(rest).length > 0 || !isConfigPath(command)) return null
  if (dir !== undefined && !isConfigPath(dir)) return null
  return { command, ...(dir === undefined ? {} : { dir }) }
}

/** Reads the `talk` section: a section that is not of this shape is ignored, so a mistake in the pin never turns messages on. */
function parseTalk(raw: unknown): TalkConfig | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { enabled, rootKey, owner, org, team, custody, agentMessageCheck } = raw as Record<string, unknown>
  if (typeof enabled !== 'boolean' || typeof rootKey !== 'string' || parsePublicKey(rootKey)?.kind !== 'ed25519') return null
  if (typeof owner !== 'string' || !MEMBER_ID.test(owner)) return null
  if (typeof org !== 'string' || !MEMBER_ID.test(org)) return null
  // Without the team, a real message of the owner for another team could be put into this one's inbox: messages stay off.
  if (typeof team !== 'string' || !MEMBER_ID.test(team)) return null
  if (custody !== undefined && !(Array.isArray(custody) && custody.length > 0 && custody.every((one) => (CUSTODIES as readonly unknown[]).includes(one)))) return null
  const check = agentMessageCheck === undefined ? null : parseCheck(agentMessageCheck)
  return { enabled, rootKey, owner, org, team, ...(custody === undefined ? {} : { custody: custody as readonly string[] }), ...(check === null ? {} : { agentMessageCheck: check }) }
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

const PROOF_MODES = ['off', 'warn', 'require'] as const

/**
 * Reads `nodeProof`: `{ mode, key }`, where `key` is the node's public key (not the root key), or a list of two while the node's key is replaced, and is needed
 * unless the mode is `off`. Anything else is `require` with no key.
 */
function parseNodeProof(raw: unknown): NodeProofSetting {
  const unreadable: NodeProofSetting = { mode: 'require', keys: [] }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return unreadable
  const { mode, key, ...rest } = raw as Record<string, unknown>
  if (Object.keys(rest).length > 0 || !(PROOF_MODES as readonly unknown[]).includes(mode)) return unreadable
  const keys = typeof key === 'string' ? [key] : Array.isArray(key) ? key : []
  const isGood = keys.length >= 1 && keys.length <= MAX_NODE_KEYS && keys.every((one) => typeof one === 'string' && parsePublicKey(one) !== null)
  if (mode === 'off') return { mode: 'off', keys: isGood ? (keys as string[]) : [] }
  return isGood ? { mode: mode as 'warn' | 'require', keys: keys as string[] } : unreadable
}

/** Reads `createTicket`: `{ repo }` and nothing else. One that is not of this shape is no setting, so the op stays off. */
function parseCreateTicket(raw: unknown): CreateTicketConfig | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const { repo, ...rest } = raw as Record<string, unknown>
  return Object.keys(rest).length === 0 && typeof repo === 'string' && REPO.test(repo) ? { repo } : null
}

/** The custody a device may have to write, when the configuration does not say. */
export const DEFAULT_TALK_CUSTODY: readonly string[] = ['hardware']

/** The messages configuration when messages are on and pinned, else null. */
export function talkOf(config: Config): TalkConfig | null {
  const talk = runtimeOf(config).talk
  return talk?.enabled === true ? talk : null
}

/** Where tickets are made when the setting is there and names one of the team's repositories, else null: the runtime then does not list `createTicket`. */
export function createTicketOf(config: Config): CreateTicketConfig | null {
  const setting = runtimeOf(config).createTicket
  return setting !== undefined && config.repos.includes(setting.repo) ? setting : null
}

/** The check agent messages are held against, when messages are on and it is set; null otherwise, and then no agent message is taken or delivered. */
export function agentCheckOf(config: Config): AgentMessageCheck | null {
  return talkOf(config)?.agentMessageCheck ?? null
}

/** What the runtime section holds that is not read, and why; it is shown by M-RUNTIME-UNREAD, so that a setting that was written and is not in force is never silent. */
export type RuntimeRead = { readonly runtime: RuntimeConfig | undefined; readonly problems: readonly string[] }

const DROPPED = 'so the whole runtime section is ignored (only nodeProof is kept)'

/** The single fields: a mistake in one drops the whole section. */
const FIELD_RULES: readonly (readonly [string, (value: unknown) => boolean, string])[] = [
  ['label', isNonEmptyString, 'a non-empty string'],
  ['utcOffset', (value) => typeof value === 'string' && OFFSET.test(value), 'an offset such as "+09:00"'],
  ['activity', (value) => typeof value === 'boolean', 'true or false'],
  ['finishedEpicDays', (value) => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 365, 'a whole number from 0 to 365'],
]

/** Reads `blockedReasons`: the picked texts, or null with what is wrong (the section is dropped then). */
function readBlockedReasons(raw: unknown): { readonly picked: NonNullable<RuntimeConfig['blockedReasons']> | null; readonly problem?: string } {
  if (typeof raw !== 'object' || raw === null) return { picked: null, problem: `blockedReasons is not an object, ${DROPPED}` }
  const names = raw as Record<string, unknown>
  const wrong = REASON_KEYS.find((key) => names[key] !== undefined && !isNonEmptyString(names[key]))
  if (wrong !== undefined) return { picked: null, problem: `blockedReasons.${wrong} is not a non-empty string, ${DROPPED}` }
  return { picked: Object.fromEntries(REASON_KEYS.flatMap((key) => (names[key] === undefined ? [] : [[key, names[key]]]))) }
}

/** Reads the `runtime` section, and says what is not read. A section of the wrong shape is ignored, so the other features keep working. */
export function readRuntime(raw: unknown): RuntimeRead {
  if (raw === undefined) return { runtime: undefined, problems: [] }
  if (typeof raw !== 'object' || raw === null) return { runtime: undefined, problems: ['runtime is not an object, so the section is ignored'] }
  const fields = raw as Record<string, unknown>
  const { blockedReasons, talk, createTicket, nodeProof } = fields
  // A mistake in another field drops the section, and so every setting in it; the proof of the node is the one setting that is kept, since dropping it would turn it off.
  const proof = nodeProof === undefined ? null : parseNodeProof(nodeProof)
  const refused: RuntimeConfig | undefined = proof === null ? undefined : { nodeProof: proof }
  const wrongField = FIELD_RULES.find(([name, isGood]) => fields[name] !== undefined && !isGood(fields[name]))
  if (wrongField !== undefined) return { runtime: refused, problems: [`${wrongField[0]} is not ${wrongField[2]}, ${DROPPED}`] }
  const reasons = blockedReasons === undefined ? null : readBlockedReasons(blockedReasons)
  if (reasons?.picked === null) return { runtime: refused, problems: [reasons.problem as string] }
  const parsedTalk = talk === undefined ? null : parseTalk(talk)
  const parsedCreate = createTicket === undefined ? null : parseCreateTicket(createTicket)
  const problems = [
    ...(talk !== undefined && parsedTalk === null ? ['talk is not valid (the keys, the member ids and the custody are checked), so messages stay off'] : []),
    ...(createTicket !== undefined && parsedCreate === null ? ['createTicket is not { repo: "owner/name" }, so createTicket stays off'] : []),
  ]
  const head = {
    ...Object.fromEntries(FIELD_RULES.flatMap(([name]) => (fields[name] === undefined ? [] : [[name, fields[name]]]))),
    ...(parsedTalk === null ? {} : { talk: parsedTalk }),
    ...(parsedCreate === null ? {} : { createTicket: parsedCreate }),
    ...(proof === null ? {} : { nodeProof: proof }),
  } as RuntimeConfig
  return { runtime: reasons?.picked === undefined || reasons.picked === null ? head : { ...head, blockedReasons: reasons.picked }, problems }
}

export const parseRuntime = (raw: unknown): RuntimeConfig | undefined => readRuntime(raw).runtime

export function runtimeOf(config: Config): RuntimeConfig {
  return config.runtime ?? {}
}

/** The offset `tokenUsage` cuts days in, in minutes east of UTC. */
export function usageOffsetMinutes(config: Config): number {
  return offsetMinutes(runtimeOf(config).utcOffset ?? config.sprint?.utcOffset ?? '+00:00')
}
