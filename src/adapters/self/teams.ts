import { spawnSync } from 'node:child_process'
import type { TeamHost } from '../../ports/index.ts'

const TIMEOUT_MS = 120_000

/** How a run of this same program is made: the program, then what it was started with. A test passes another. */
export type SpawnSelf = (argv: readonly string[], env: NodeJS.ProcessEnv) => { readonly status: number | null; readonly stdout: string; readonly stderr: string }

const spawnThisProgram: SpawnSelf = (argv, env) => {
  const run = spawnSync(process.execPath, [...process.execArgv, process.argv[1] ?? '', ...argv], { encoding: 'utf8', env, timeout: TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] })
  return { status: run.error === undefined ? run.status : null, stdout: run.stdout ?? '', stderr: run.stderr ?? run.error?.message ?? '' }
}

/** Runs this program again as another team of the machine: the same command, with the state directory of that team (`SCRUM_STATE_DIR`). The identity (`SCRUM_NAME`) stays. */
export function sameProgramAsTeams(spawn: SpawnSelf = spawnThisProgram): TeamHost {
  return {
    run: (stateDir, argv) => {
      const result = spawn(argv, { ...process.env, SCRUM_STATE_DIR: stateDir })
      return { isOk: result.status === 0, output: (result.status === 0 ? result.stdout : `${result.stdout}${result.stderr}`).trim() }
    },
  }
}
