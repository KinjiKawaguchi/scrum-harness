/** A machine of a test that judges the calls of the team `loom` from a copy, and the writing of that copy. */
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseConfig, type Config } from '../src/config.ts'
import type { Ports } from '../src/ports/index.ts'
import { paths, type Paths } from '../src/store.ts'
import { publishView, type Published } from '../src/view/publish.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

export const ME = process.getuid?.() ?? 0
export type Machine = { readonly top: string; readonly p: Paths; readonly viewDir: string; readonly config: Config; readonly raw: Readonly<Record<string, unknown>> }

/** The state folder of the team `loom` with its configuration, and (unless `hasMarker` is false) the marker that says its calls are judged from a copy. */
export function machine(extra: (top: string) => Readonly<Record<string, unknown>> = () => ({}), hasMarker = true): Machine {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-publish-')))
  const [stateRoot, viewRoot, work] = ['state', 'view', 'work'].map((name) => join(top, name)) as [string, string, string]
  const [stateDir, viewDir] = [join(stateRoot, 'loom'), join(viewRoot, 'loom')]
  for (const folder of [stateRoot, stateDir, viewRoot, work]) mkdirSync(folder)
  const ticket = { worktrees: join(top, 'tickets'), repos: { 'example-org/app': work }, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 2, handoffLabel: 'merge-ready', requiredChecks: ['pr-result'] }
  const launch = { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir: work }, Alice: { dir: work } }, mcp: { command: '/bin/agency', org: 'acme', team: 'app' }, ticket }
  const raw = { ...base, techlead: 'Lead', members: ['Alice'], launch, ...extra(work) }
  writeFileSync(join(stateDir, 'config.json'), JSON.stringify(raw))
  const marker = join(top, 'view.json')
  if (hasMarker) writeFileSync(marker, JSON.stringify({ stateRoot, viewRoot }), { mode: 0o644 })
  const p = { ...paths(stateDir), viewMarker: { path: marker, owners: [ME] } }
  return { top, p, viewDir, config: parseConfig(raw) as Config, raw }
}

export const publish = (m: Machine, ports: Ports = fakePorts()): Published => publishView({ p: m.p, ports, now: NOW })

export const reasonOf = (done: Published): string => (done.kind === 'failed' ? done.reason : done.kind)
