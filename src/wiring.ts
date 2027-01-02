import { join } from 'node:path'
import { claudeTranscriptIn } from './adapters/claude-code/transcript-in.ts'
import { gitWorktrees } from './adapters/git/worktrees.ts'
import { agencyWorkerKeys } from './adapters/agency/worker-keys.ts'
import { agencyAgentMessages } from './adapters/agency/agent-messages.ts'
import { agencyGrants } from './adapters/agency/grants.ts'
import { sameProgramAsTeams } from './adapters/self/teams.ts'
import { sudoServiceEntry } from './adapters/sudo/service-entry.ts'
import type { ServiceEntry } from './ports/service-entry.ts'
import { sshRemote } from './adapters/ssh/remote.ts'
import { claudeCodeProjectTrust } from './adapters/claude-code/project-trust.ts'
import { claudeHookGaps } from './adapters/claude-code/hooks-check.ts'
import { claudeConfigDirs, projectsDirs, sessionsDirs, settingsPaths } from './adapters/claude-code/config-dirs.ts'
import { settingsTargets as claudeSettingsTargets } from './adapters/claude-code/settings-targets.ts'
import { claudeCodeSessions } from './adapters/claude-code/sessions.ts'
import { claudeCodeTranscripts } from './adapters/claude-code/transcripts.ts'
import { bashActionReader } from './adapters/github/action-reader.ts'
import { githubPorts } from './adapters/github/index.ts'
import { claudeCodeLauncher } from './adapters/claude-code/launch.ts'
import { withCodexHooks } from './adapters/codex/hooks-on.ts'
import { codexLauncher } from './adapters/codex/launch.ts'
import { agencyAgentRecords } from './adapters/agency/agent-record.ts'
import { agencyTimeline } from './adapters/agency/timeline.ts'
import { agencyBudgetReader } from './adapters/agency/budget.ts'
import { agencyFundingLister, agencyFundingPicker } from './adapters/agency/funding.ts'
import { codexTranscripts } from './adapters/codex/transcripts.ts'
import { composeTranscripts } from './adapters/compose-transcripts.ts'
import { commandPorts } from './adapters/command/ports.ts'
import { checkBoardModule } from './adapters/module/check.ts'
import { loadModulePorts, type ModulePorts } from './adapters/module/load.ts'
import { isCommandConfig, type AdaptersConfig } from './adapter-module.ts'
import { tmuxHost } from './adapters/tmux/host.ts'
import { linuxFreeMemoryMB } from './adapters/linux/memory.ts'
import { linuxNotifier } from './adapters/linux/notify.ts'
import { macosFreeMemoryMB } from './adapters/macos/memory.ts'
import { machineProbe } from './adapters/system/machine-load.ts'
import { ownLoadPerCpu } from './adapters/system/own-load.ts'
import type { MachineProbe } from './ports/machine-load.ts'
import { runAsUser } from './adapters/as-user.ts'
import { realRun, type Run } from './adapters/run.ts'
import { placementOf } from './tickets/machines.ts'
import { localMachine } from './tickets/start.ts'
import { systemdScheduler } from './adapters/linux/systemd.ts'
import { launchdScheduler } from './adapters/macos/launchd.ts'
import { macosNotify } from './adapters/macos/notify.ts'
import type { Flags } from './cli-commands.ts'
import { stateDir, type Config } from './config.ts'
import { readFundingDirs, type FundingDirs } from './members/funding-dirs.ts'
import { withCopyFirst } from './view/members.ts'
import { publishView } from './view/publish.ts'
import { expandHome } from './paths.ts'
import { paths } from './store.ts'
import type { Notifier, Ports, Scheduler, WorkerKeys } from './ports/index.ts'

/** The login directories of the node's funding sources, as of the last time the node was asked (empty without a funding command). */
function fundingDirsOf(config: Config): FundingDirs {
  return config.launch?.funding === undefined ? { at: '', claude: [], codex: [] } : readFundingDirs(paths(stateDir()).fundingDirs)
}

/** The Claude Code configuration directories to read: the configured ones, and those of the funding sources. */
const claudeDirsWith = (config: Config, funding: readonly string[]): readonly string[] => [...new Set([...claudeConfigDirs(config.claudeConfigDirs), ...funding.map(expandHome)])]

const claudeDirsOf = (config: Config): readonly string[] => claudeDirsWith(config, fundingDirsOf(config).claude)

/** What calls the entry point of the service account. It takes nothing of the configuration, which the account that calls cannot read. */
export const buildServiceEntry = (serviceUid: number): ServiceEntry => sudoServiceEntry(serviceUid)

/** What sends a session's timeline, for a team that has one; else null. */
export const buildTimelineSender = (config: Config): Ports['timeline'] => (config.launch?.mcp?.timeline === true ? agencyTimeline(config.launch.mcp) : null)

/**
 * The ports the judgement before a tool call uses, and no other: what reads the actions of a call and the records of the sessions. The funding sources' folders are
 * given, since a process that judges from a copy of the configuration reads no state of the harness.
 */
export function buildJudgePorts(config: Config, funding: FundingDirs): Pick<Ports, 'actions' | 'sessions'> {
  const dirs = claudeDirsWith(config, config.launch?.funding === undefined ? [] : funding.claude)
  return { actions: bashActionReader(config), sessions: claudeCodeSessions(sessionsDirs(dirs), projectsDirs(dirs), settingsPaths(dirs)) }
}

/** The settings files `scrum install` writes the hooks into (Claude Code's); `--all` includes the funding sources' directories. */
export function settingsTargets(flags: Flags, config: Config | null): readonly string[] | string {
  return claudeSettingsTargets(flags, config === null ? null : { ...config, claudeConfigDirs: claudeDirsOf(config) })
}

export { checkBoardModule }

/** Notifies on macOS with a desktop notification. Everywhere else, with `notify-send` or a line in the state directory's log. */
export function buildNotifier(platform: NodeJS.Platform = process.platform, dir: string = stateDir()): Notifier {
  return platform === 'darwin' ? macosNotify : linuxNotifier(join(dir, 'log', 'notifications.log'))
}

/** The scheduler of this platform: launchd on macOS, systemd user units on Linux. Null elsewhere. */
export function buildScheduler(platform: NodeJS.Platform = process.platform): Scheduler | null {
  if (platform === 'darwin') return launchdScheduler()
  if (platform === 'linux') return systemdScheduler(realRun, process.env.XDG_CONFIG_HOME)
  return null
}

/**
 * Builds, from the config, the ports handed to the core. The core code does not import adapters and receives only what is built here.
 * The board and code are GitHub, sessions and transcripts are Claude Code, and notifications depend on the platform.
 */
/** The ports of the board module or the tracker program the configuration names. */
function adapterPorts(spec: AdaptersConfig, config: Config): ModulePorts {
  return isCommandConfig(spec) ? commandPorts(spec, config) : loadModulePorts(spec, config)
}

/** The Worker keys of this machine, which `scrum epic-team key|remove` use before any configuration is read. */
export const buildWorkerKeys = (): WorkerKeys => agencyWorkerKeys(realRun)

/** The probe of this machine's load: the free memory is read as the system tells it. Reads nothing on a system that is neither. */
export function buildMachineProbe(platform: NodeJS.Platform = process.platform): MachineProbe {
  const own = (): number | null => (typeof process.getuid === 'function' ? ownLoadPerCpu(realRun, process.getuid(), process.pid) : null)
  if (platform === 'darwin') return machineProbe(() => macosFreeMemoryMB(realRun), own)
  if (platform === 'linux') return machineProbe(() => linuxFreeMemoryMB(), own)
  return { read: () => null }
}

/** The program runner for git in the team's worktrees: as the operating-system user that this machine's entry of `launch.ticket.machines` names, else as the harness's own user. */
export const localUserOf = (config: Config, local: string = localMachine()): string | undefined => placementOf(local, config.launch?.ticket?.machines ?? {}).machine?.user

export function runOfLocalUser(config: Config, local: string = localMachine()): Run {
  const user = localUserOf(config, local)
  return user === undefined ? realRun : runAsUser(user, realRun)
}

export function buildPorts(config: Config): Ports {
  const dirs = claudeDirsOf(config)
  const codexHomes = [...new Set([undefined, ...fundingDirsOf(config).codex.map(expandHome)])]
  // A board module, when the configuration names one, replaces the GitHub adapters it provides; the rest stays GitHub. A module that cannot be loaded throws: reading GitHub instead would read the wrong system.
  const board = { ...githubPorts(config), ...(config.adapters === undefined ? {} : adapterPorts(config.adapters, config)) }
  const ports: Ports = { ...board, ticketMaker: config.adapters === undefined ? board.ticketMaker : null, sessions: claudeCodeSessions(sessionsDirs(dirs), projectsDirs(dirs), settingsPaths(dirs)), transcripts: composeTranscripts([claudeCodeTranscripts(projectsDirs(dirs), sessionsDirs(dirs)), ...codexHomes.map((home) => codexTranscripts(home))]), members: withCopyFirst(withCodexHooks(tmuxHost()), () => publishView({ p: paths(stateDir()), ports, now: new Date() })), worktrees: gitWorktrees(runOfLocalUser(config), undefined, localUserOf(config) !== undefined), remote: sshRemote(realRun), machine: buildMachineProbe(), teams: sameProgramAsTeams(), projectTrust: claudeCodeProjectTrust(), workerKeys: buildWorkerKeys(), agentMessages: agencyAgentMessages(), grants: config.launch?.ticket?.grants === undefined ? null : agencyGrants(config.launch.ticket.grants.command, realRun), hookGapsIn: (dir) => claudeHookGaps(dir, config.hookTools ?? []), hasTranscriptIn: claudeTranscriptIn, funding: config.launch?.funding === undefined ? null : agencyFundingPicker(config.launch.funding), budget: config.launch?.budget === undefined ? null : agencyBudgetReader(config.launch.budget), agentRecords: agencyAgentRecords(config), timeline: buildTimelineSender(config), fundingSources: config.launch?.funding === undefined ? null : agencyFundingLister(config.launch.funding), launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher }, notify: buildNotifier() }
  return ports
}
