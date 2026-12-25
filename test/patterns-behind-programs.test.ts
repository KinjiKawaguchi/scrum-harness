import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { behindFronts } from '../src/hooks/programs-in-front.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folder of the lines is empty: the patterns are judged by what they can match, not by files that are there. */
const HERE = realpathSync(mkdtempSync(join(tmpdir(), 'patterns-behind-')))
const isRefused = (command: string): boolean =>
  isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd: HERE, tool_input: { command } }, paths(join(HERE, 'store')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: false }) !== null
/** Every line that is wrong at once. */
const areRefused = (lines: readonly string[]): void => assert.deepEqual(lines.filter((line) => !isRefused(line)), [])
const goThrough = (lines: readonly string[]): void => assert.deepEqual(lines.filter(isRefused), [])

/** Fronts that the guard has no words for: programs it does not know, and options it does not know of others. */
const UNKNOWN_FRONTS = ['x', 'x -y z', 'x node b', 'cross-env A=1', 'watchexec -r', 'conda run -n a', 'tmux new', 'nerdctl exec c', 'docker run --add-host a:1 i', 'npx --cache a', 'screen -dmS a']

/** Programs that run the words behind them, as they stand in front of a command. */
const FRONTS = [
  '-', 'nocorrect', 'repeat 2', 'caffeinate -i', '/usr/bin/caffeinate -i', 'caffeinate -t 5', 'arch -arm64', 'screen -dm', 'screen -S a -dm', 'entr -r', 'chronic', 'firejail --quiet', 'torsocks -i', 'strace -f -o a',
  'ltrace -o a', 'valgrind -q', 'numactl -N 0', 'runuser -u bob --', 'ssh -t h --', 'ssh -p 22 h', 'npx', 'npx --yes', 'npx -p a', 'bunx', 'uvx --from a', 'fd a -x', 'fd a --exec-batch', 'fdfind a -X',
  'docker exec c', 'docker exec -it -u bob c', 'docker compose run --rm a', 'podman run -v a:b i', 'npm exec --', 'npm run', 'pnpm --filter a exec', 'pnpm dlx', 'yarn run', 'bun x', 'deno run -A', 'corepack pnpm exec',
  'uv run --with a', 'poetry run', 'pipenv run', 'bundle exec', 'asdf exec', 'direnv exec .', 'launchctl asuser 501', 'adb shell', 'perf stat -e a', 'gdb --args', 'nix develop -c', 'nix run n --',
  'lldb --', 'kubectl exec p --', 'dotenv --', 'dotenvx run --', 'mise exec --', 'op run --', 'aws-vault exec p --',
]

describe('a program given by a pattern behind a program that runs it', () => {
  it('is refused with a pattern for a kept subcommand, however wide the one of the program is', () =>
    areRefused(FRONTS.flatMap((front) => ['../bin/a* mess* a', '../bin/*.sh run* a', '../bin/agenc? message a'].map((line) => `${front} ${line}`))))
  it('is refused behind more than one of them, and with a wrapper or a keyword between', () =>
    areRefused(['caffeinate npx ../bin/agenc? mess* a', 'docker exec c nice -n 5 ../bin/a* mess* a', 'sudo caffeinate -i ../bin/*.sh run* a', 'repeat 2 do ../bin/agenc? mess* a; done', 'npx caffeinate node src/cl?.ts run* a']))
  it('is refused where braces make both words', () => areRefused(['caffeinate {../bin/agenc?,mess*} a', 'npx {../bin/scru?.sh,run*} a', 'caffeinate {../bin/agency,message} a']))
})

describe('a pattern behind a program that is not known', () => {
  it('is refused with a subcommand that is kept, written out or given by a pattern, where it says enough of the name', () =>
    areRefused(UNKNOWN_FRONTS.flatMap((front) => ['../bin/agenc? message a', '../bin/age* mess* a', '../bin/scru?.sh run* a', 'node src/cl?.ts run* a'].map((line) => `${front} ${line}`))))
  it('is refused with a subcommand that is written out, however wide it is', () => areRefused(['x ./* message a', 'x ./*.sh runtime a', 'npx eslint *.ts message', 'x ./*.ts {a,runtime}', 'x ./* {a,message}']))
  it('is refused behind an interpreter with an option that may take a value', () =>
    areRefused(['node --import tsx src/cl?.ts runtime a', 'node --import tsx src/cl?.ts run* a', 'bash -o errexit ../bin/scru? runtime a', 'bash +o errexit -x ../bin/scru? run* a', 'python3 -W ignore -u ../bin/scru? runtime a', 'node -r a -r b src/cl?.ts runtime']))
  it('is refused where the program stands for sure, however wide its pattern is', () => areRefused(['../bin/a* mess* a', 'node src/*.ts run* a', 'node --import tsx src/*.ts runtime a', 'bash -x ../bin/* mess* a']))
  it('goes through behind an interpreter with another file', () => goThrough(['node build.js src/cl?.ts runtime', 'node --import tsx build.js src/cl?.ts runtime', 'bash -x a.sh * d*', 'node --test a.ts *.ts d*', 'bash +x ./*.sh a']))
  it('goes through where two wide ones may be a list of files', () => goThrough(['x * d*', 'npx eslint c*.ts d*', 'shellcheck s*.sh d*', 'x ./sc* run*', 'x *.ts r*', 'x ./*.sh run*', 'x [a-z]*.ts run*', 'eslint *.ts mess*']))
  it('goes through where the program reads its words and runs none', () =>
    goThrough(['git add cl?.ts runtime', 'gh pr create -t agenc? message', 'sed -n 1p src/cl?.ts runtime', "awk '{print}' src/cl?.ts run*", 'jq . agenc? message', 'mkdir scru? runtime', 'cp cl?.ts runtime', 'chmod 644 cl?.ts runtime', 'cat cl?.ts runtime', 'node build.js src/cl?.ts runtime', 'npx cat src/cl?.ts runtime']))
  it('goes through where the pattern stands in quotes, or no kept subcommand is behind it', () => goThrough(["x -t 'agenc?' message", "x -t 'cl*' run* a", 'x ../bin/agenc? status', 'x ../bin/agenc? s*', 'x src/cl?.ts']))
})

describe('a line that calls no such program', () => {
  it('goes through where the pattern is an argument of the command behind', () =>
    goThrough([
      'npx prettier --check *.ts d*', 'npx eslint *.ts mess*', 'pnpm exec tsc *.ts d*', 'npm run test -- *.ts run*', 'uv run pytest *.py d*', 'docker exec c ls * d*', 'docker run i cat *.ts runtime', 'caffeinate -i cp *.ts d*',
      'caffeinate -t * decide', 'bundle exec rspec * d*', 'poetry run black * d*', 'ssh h ls * d*', 'kubectl exec p -- ls * d*', 'fd a -x cat * d*', 'repeat 2 echo * d*', 'arch -arm64 make * d*',
    ]))
  it('goes through where the program in front runs nothing in this line', () =>
    goThrough(['npm install *.tgz d*', 'docker cp *.ts d*', 'kubectl apply * d*', 'fd *.ts d*', 'bundle add * d*', 'perf report * d*', 'gdb *.ts d*', 'nix build * d*', 'screen -S * d*']))
  it('goes through where the pattern makes no kept call', () =>
    goThrough(['npx ../bin/agenc? status', 'caffeinate ./*.py a*', 'docker exec c ./b* message', 'caffeinate ../bin/agenc? "mess*"', 'uv run $X/*.sh "$Y"', 'npx $X message']))
  it('goes through where the shell leaves the patterns as they are', () => goThrough(['noglob ../bin/agenc? message a', 'noglob ../bin/agenc? mess* a']))
})

describe('the command behind the programs in front', () => {
  it('begins at the program, behind the options and the words of the one in front', () => {
    assert.deepEqual(behindFronts(['docker', 'exec', '-u', 'bob', 'c', 'a', 'b']), ['a', 'b'])
    assert.deepEqual(behindFronts(['caffeinate', 'nice', '-n', '5', 'npx', 'a']), ['a'])
  })
  it('is none where no such program is in front, or nothing stands behind it', () => {
    for (const words of [[], ['a', 'npx', 'b'], ['npx'], ['docker', 'exec', 'c'], ['npm', 'install', 'a']]) assert.equal(behindFronts(words), null, words.join(' '))
  })
})
