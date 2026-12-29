import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { opensPackageShell, packageLines } from '../src/hooks/package-runners.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { toolOf } from '../src/hooks/tool-names.ts'
import { paths } from '../src/store.ts'

const state = join(mkdtempSync(join(tmpdir(), 'scrum-packages-')), 'scrum')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const KEYS = '/work/holder/keys'
const isRefused = (command: string): boolean =>
  isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd: '/work/app/web', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true }) !== null

/** The ways a package manager is given a line, with `LINE` in its place. */
const FORMS: readonly string[] = [
  'npm exec -c LINE', 'npm x -c LINE', 'npm exe -c LINE', 'npm exec -c=LINE', 'npm exec -yc LINE', 'npm exec --call LINE', 'npm exec --call=LINE', 'npm exec -call LINE', 'npm -c LINE exec', 'npm -w a exec -c LINE', 'npm exec -y --package a -c LINE', 'npm --prefix a x -c LINE', 'npm exec -c true -c LINE', 'npm --ignore-scripts x --foo -c LINE', 'npm --yes=-c LINE exec', 'npm --yes=--call=LINE exec',
  'npx -c LINE', 'npx -y -c LINE', 'npx -yc LINE', 'npx -c=LINE', 'npx --call=LINE', 'npx -p a -c LINE', 'npx --loglevel silent -c LINE', '/usr/local/bin/npx -c LINE', 'npx -c true -c LINE', 'npx -c true -y --call LINE', 'npx -n a -c LINE', 'npx --node-arg a -c LINE', 'npx --omit dev -c LINE', 'npx --foo a -c LINE', 'npx --no -c LINE', 'npx --browser -- -c LINE', 'npx -y=-c LINE', 'npx --quiet=--call LINE', 'npx -c=LINE', 'npx --yes=null -c LINE', 'npx --no-key 1 -c LINE', 'npx --no-omit dev -c LINE', 'npm --yes null exec -c LINE',
  'npm explore a -- LINE', 'npm explore a LINE', 'npm explore -g a LINE', 'npm explor a LINE', 'npm --foo explore a LINE', 'npm explore --foo a LINE', 'npm explore --prefix a b LINE', 'npm --ignore-scripts explore --prefix a b LINE',
  'npm init a -c LINE', 'npm init a --call=LINE', 'npm create a --call LINE', 'npm innit @a -yc LINE', 'npm ini a -c LINE', 'npm cre a b -c LINE', 'npm -c LINE init a',
  'pnpm exec -c LINE', 'pnpm exec --shell-mode LINE', 'pnpm exec --shell-mode=true LINE', 'pnpm -c exec LINE', 'pnpm -rc exec LINE', 'pnpm -r exec -c LINE', 'pnpm --filter a exec -c LINE', 'pnpm exec -c -- LINE', 'pnpm exec -c --package a LINE', 'pnpm exec -c --foo LINE', 'pnpm dlx -c LINE', 'pnpx -c LINE', 'pnx -c LINE', 'pnpm --bail exec --reporter silent -c LINE', 'pnpm --bail dlx --package a -c LINE', 'pnpm --filter exec exec -c LINE', 'pnpm --dir a --bail exec -c LINE',
  'yarn exec LINE', 'yarn exec -- LINE', 'yarn --cwd a exec LINE', 'yarn workspace a exec LINE', 'yarn workspaces foreach -A exec LINE', 'yarnpkg exec LINE', 'composer exec LINE', 'composer exec LINE -- a', 'yarn --cwd exec exec LINE', 'yarn workspace exec exec LINE', 'composer --working-dir exec exec LINE',
  'bundle exec LINE', 'bundler exec LINE', 'bundle exec --gemfile a LINE', 'mise exec -c LINE', 'mise x node@20 --command LINE', 'nix-shell --run LINE', 'nix-shell -p a --command LINE',
  'corepack pnpm exec -c LINE', 'corepack pnpm@9 exec -c LINE', 'corepack yarn exec LINE', 'npx pnpm@9 exec -c LINE', 'npx -y npm exec -c LINE', 'npm exec -- pnpm exec -c LINE', 'npm x -- pnpx -c LINE', 'pnpm dlx npm x -c LINE', 'yarn dlx pnpx -c LINE', 'bunx npm x -c LINE', 'npx npx npx npx -c LINE', 'npx --no pnpm@9 exec -c LINE', 'npx -E=pnpm exec -c LINE', 'npm exec --yes=pnpm -- exec -c LINE', 'npx npx npx npx npx npx npx npx -c LINE',
  'sudo npx -c LINE', 'env A=b npx -c LINE', 'time npx -c LINE',
]
const withLine = (form: string, line: string): string => form.replace('LINE', () => (line.startsWith('"') ? line : `'${line}'`))

const REFUSED = [`rm ${state}/config.json`, `cd ${state} && rm config.json`, `echo x > ${state}/config.json`, 'grep -r x ../../holder', 'bash -s', '"$X"', '"ls; $X"']
const LET_THROUGH = ['eslint src', 'tsc --version && echo done', 'git log | head', `ls ${state}/..`, 'grep -r x ../src']

describe('a line that a package manager is given', () => {
  it('is judged as the same line that a shell is given', () => {
    for (const line of REFUSED) assert.equal(isRefused(withLine('sh -c LINE', line)), true, line)
    for (const line of LET_THROUGH) assert.equal(isRefused(withLine('sh -c LINE', line)), false, line)
    for (const form of FORMS) {
      for (const line of REFUSED) assert.equal(isRefused(withLine(form, line)), true, withLine(form, line))
      for (const line of LET_THROUGH) assert.equal(isRefused(withLine(form, line)), false, withLine(form, line))
    }
  })

  it('may stand in more than one word', () => {
    for (const front of ['npm explore a --', 'npm explore a', 'pnpm exec -c', 'pnpx -c', 'yarn exec', 'composer exec']) assert.equal(isRefused(`${front} 'cd ${state}; rm' config.json`), true, front)
  })

  it('may hold another one', () => {
    assert.equal(isRefused(`npx -c 'pnpm exec -c "rm ${state}/config.json"'`), true)
    assert.equal(isRefused(`sh -c "npx -c 'rm ${state}/config.json'"`), true)
  })
})

describe('a package manager without a line', () => {
  it('opens a shell where it is given no program', () => {
    for (const line of ['npx', 'npx -y', 'npx -p a', 'npx --package a', 'npx --package=a', 'npm exec', 'npm x', 'npm exe', 'npm -w a x', 'npm --prefix a exec', 'npm explore a', 'npm explore -g a', "echo 'ls' | npx", "npx <<< 'ls'", 'npx --no', 'npx --ignore-scripts', 'npx --omit dev', 'npx --tag a', 'npx --scope @a', 'npx --otp 1', 'npx --cache -v', 'npx --no-install=1', 'npm exec -v=false', 'npx --no-version', 'npx -c ""', 'npx -c a -cy', "npx -c ' '", "npm exec -c ' '", "npm explore a ''", "npm explore a -- ' '", 'npx --production=null', 'npx --no-key 1', 'npm --ignore-scripts exec --loglevel error', 'npm --ignore-scripts explore --prefix a b', 'npm --npm a exec', 'pnpm exec npx', `npx${' npx'.repeat(17)} a`, `pnpm ${'--a b '.repeat(17)}ls`, `yarn${' exec'.repeat(17)}`]) assert.equal(isUnreadable(line), true, line)
  })

  it('is judged as before: a program, a script, or a package with the name of a command', () => {
    for (const line of [
      'npx eslint src', 'npx -y prettier -c "$FILE"', 'npx --yes tsx a.ts', 'npx vitest run -c a.config.ts', 'npx --ignore-scripts prettier', 'npx --version', 'npx --help', 'npx -v', 'npx -- eslint -c "$X"', 'which npx', 'command -v npx', 'npx npx npx npx npx npx a',
      'npx --no tsc -p .', 'npx --no tsc -p tsconfig.json --noEmit', 'npx --ignore-scripts tsc -p .', 'npx --legacy-peer-deps tsc -p .', 'npx --force tsc -p .', 'npx --dry-run tsc -p .', 'npx --no eslint -c "$CFG" src', 'npx --ignore-existing eslint -c "$CFG" .', 'npm exec --if-present tsc -p .', 'npm exec --no tsc -p .',
      'npm exec eslint src', 'npm exec -- eslint -c "$CFG" src', 'npm exec --help', 'npm test -- -c "$X"', 'npm run build', 'npm run exec', 'npm run x', 'npm run explore a', 'npm view exec', 'npm help exec', 'npm install explore', 'npm install npx', 'npm i -g pnpm', 'npm ci', 'npm run lint -c "$X"', 'npm run build --workspace a -c "$X"', 'mise run build -c "$X"', 'pnpm --bail exec eslint -c "$X"',
      'pnpm test', 'pnpm exec tsc', 'pnpm exec eslint -c "$CFG" src', 'pnpm run exec -c "$X"', 'pnpm dlx create-vite a', 'yarn exec tsc -p "$X"', 'yarn install', 'yarn run exec', 'composer exec phpunit "$X"', 'bundle exec rspec', 'bundle exec rspec "$X"', 'mise x node@20 -- node -v', 'corepack enable', 'corepack pnpm install',
      'npx --no-color eslint src', 'npx --no-audit eslint src', 'npm init', 'npm init -y', 'npm init a -- -c "$X"', 'npm create vite@latest a -- --template b', 'npm explore', 'npm explore -g', 'npm init npx', 'npm init pnpm exec "$X"',
      'npx prettier --stdin-filepath a.ts < b.ts', 'git log | npx prettier --stdin-filepath a.ts',
    ]) assert.equal(isRefused(line), false, line)
  })
})

describe('the parts the reading is made of', () => {
  it('takes the line, and not the words of a program', () => {
    assert.deepEqual(packageLines('npx', ['-y', '-c', 'a b']), ['a b'])
    // npm says how it is used, and runs nothing, where it is given a line and a program.
    assert.deepEqual(packageLines('npx', ['-y', '-c', 'a b', 'c']), [])
    assert.deepEqual(packageLines('npx', ['eslint', '-c', 'a']), [])
    assert.deepEqual(packageLines('npm', ['exec', '--', 'eslint', '-c', 'a']), [])
    assert.deepEqual(packageLines('npm', ['explore', 'a', '--', 'b', '--', 'c']), ['b -- c'])
    assert.deepEqual(packageLines('pnpm', ['exec', 'eslint', '-c', 'a']), [])
    assert.deepEqual(packageLines('pnpm', ['exec', '-c', 'a', ';b']), ['a ;b'])
    assert.deepEqual(packageLines('yarn', ['exec', 'a; b', 'c d', "e'f"]), ["a; b 'c d' 'e'\\''f'"])
    assert.deepEqual(packageLines('bundle', ['exec', 'a; b']), ['a; b'])
    assert.deepEqual(packageLines('bundle', ['exec', 'a; b', 'c']), [])
    assert.deepEqual(packageLines('ls', ['exec', '-c', 'a']), [])
    assert.deepEqual(packageLines('pnpx', ['-c', 'npx', '-c', 'a b']), ['npx -c a b'])
  })

  it('is told by the name in capitals where the disk takes either, and there alone', () => {
    const real = process.platform
    try {
      for (const [platform, lines] of [['darwin', ['a b']], ['win32', ['a b']], ['linux', []]] as const) {
        Object.defineProperty(process, 'platform', { value: platform })
        assert.deepEqual(packageLines(toolOf('NPX'), ['-c', 'a b']), lines, platform)
      }
    } finally {
      Object.defineProperty(process, 'platform', { value: real })
    }
  })

  it('starts the line behind the options, and once more behind a word that may be the value of one', () => {
    for (const option of ['-r', '-c', '-y', '--yes', '--no-bail', '--quiet', '--silent', '--offline', '--recursive', '--parallel', '--filter=a', '--']) assert.deepEqual(packageLines('pnpm', ['exec', '-c', option, 'a', 'b']), ['a b'], option)
    assert.deepEqual(packageLines('pnpm', ['exec', '-c', '--filter', 'a', 'b']), ['a b', 'b'])
    assert.deepEqual(packageLines('pnpm', ['exec', '-c', '--filter', 'a', '--dir', 'b', 'c']), ['a --dir b c', 'b c', 'c'])
    assert.deepEqual(packageLines('pnpm', ['exec', '--if-present', '-c', 'a', 'b']), ['a b'])
  })

  it('tells a shell from a program and from a line', () => {
    assert.equal(opensPackageShell('npx', ['-c', 'a']), false)
    assert.equal(opensPackageShell('npx', ['-c', '']), true)
    assert.equal(opensPackageShell('npx', ['-p', 'a', '-c', 'b']), false)
    assert.equal(opensPackageShell('npx', ['-p', 'a', 'b']), false)
    assert.equal(opensPackageShell('npm', ['-c', 'a', 'exec']), false)
    assert.equal(opensPackageShell('npm', ['explore', 'a', 'b']), false)
    assert.equal(opensPackageShell('pnpm', ['exec']), false)
  })
})
