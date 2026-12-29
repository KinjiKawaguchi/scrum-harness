import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** A project folder with a folder of keys and a hook file inside it, so that a word with no mark of a path names one of them. */
const ROOT = mkdtempSync(join(tmpdir(), 'compose-line-words-'))
const STORE = join(ROOT, 'scrum')
let counter = 0
function projectWith(files: Readonly<Record<string, string>>): string {
  counter += 1
  const folder = join(ROOT, `app-${counter}`)
  mkdirSync(join(folder, 'agent-keys'), { recursive: true })
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(folder, name, '..'), { recursive: true })
    writeFileSync(join(folder, name), text)
  }
  return folder
}
type Scope = { readonly name: string; readonly word: string; readonly guard: (folder: string) => Parameters<typeof selfGuardReason>[2] }
const SCOPES: readonly Scope[] = [
  { name: 'a folder of keys', word: 'agent-keys', guard: (folder) => ({ isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(folder, 'agent-keys')], launchers: [] }, refusesUnknownTargets: true }) },
  { name: 'a file of the project', word: 'hook.json', guard: (folder) => ({ isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(ROOT, 'other-keys')], launchers: [] }, refusesUnknownTargets: true, project: { root: folder, files: [join(folder, 'hook.json')] } }) },
]
const judged = (scope: Scope, files: Readonly<Record<string, string>>, command: string): string | null => {
  const folder = projectWith(files)
  return selfGuardReason({ tool_name: 'Bash', cwd: folder, tool_input: { command } }, paths(STORE), scope.guard(folder))
}
const isRefused = (scope: Scope, files: Readonly<Record<string, string>>, command: string): boolean => judged(scope, files, command) !== null

const SERVICES = { 'compose.yaml': 'services:\n  app:\n    build: ${SRC}\n' }
const PATHS = { 'compose.yaml': 'services:\n  app:\n    volumes:\n      - "${SRC}:/x"\n' }
const JOINED = { 'compose.yaml': 'services:\n  app:\n    build: ${A}${B}\n' }
const UNDERSCORED = { 'compose.yaml': 'services:\n  app:\n    build: ${_SRC}\n' }
const COMPOSE = 'docker compose up'
const BAKE = 'docker buildx bake -f compose.yaml'
type Row = readonly [string, Readonly<Record<string, string>>, string]

/** The files of settings that the lines name: `k.env` gives the word, `s.env` a harmless value. */
const SETTINGS = (word: string): Readonly<Record<string, string>> => ({ 'k.env': `SRC=${word}\n`, 's.env': 'SRC=sub\n', 'k.json': `{"SRC": "${word}"}\n`, 'two.env': `SRC="${word}" # x\n` })

/** Each way for the words in front of the command to give it the variable `SRC`, with the files that the words name. */
const GIVEN = (word: string): readonly Row[] => {
  const files = SETTINGS(word)
  const [head, tail] = [word.slice(0, 4), word.slice(4)]
  return [
    ['pkexec and env', {}, `pkexec env SRC=${word} ${COMPOSE}`],
    ['a value with a space, whose words are paths', { 'compose.yaml': 'services:\n  app:\n    command: ${SRC}\n' }, `SRC='x ./${word}' ${COMPOSE}`],
    ['pkexec with a user and env', {}, `pkexec --user root env SRC=${word} ${COMPOSE}`],
    ['pkexec with a short option and env', {}, `pkexec -u root env SRC=${word} ${COMPOSE}`],
    ['systemd-run, --setenv with an equal sign', {}, `systemd-run --setenv=SRC=${word} ${COMPOSE}`],
    ['systemd-run, --pipe and --setenv with an equal sign', {}, `systemd-run --pipe --setenv=SRC=${word} ${COMPOSE}`],
    ['systemd-run, -E with the name stuck to it', {}, `systemd-run -ESRC=${word} ${COMPOSE}`],
    ['systemd-run, -E', {}, `systemd-run -E SRC=${word} ${COMPOSE}`],
    ['systemd-run, a property Environment', {}, `systemd-run -p Environment=SRC=${word} ${COMPOSE}`],
    ['systemd-run, a property Environment after --property=', {}, `systemd-run --property=Environment=SRC=${word} ${COMPOSE}`],
    ['systemd-run, a property Environment with the option stuck to it', {}, `systemd-run -pEnvironment=SRC=${word} ${COMPOSE}`],
    ['systemd-run, a property Environment that holds two variables', {}, `systemd-run -p 'Environment=A=1 SRC=${word}' ${COMPOSE}`],
    ['systemd-run, a property Environment in quotes', {}, `systemd-run -p 'Environment="SRC=${word}"' ${COMPOSE}`],
    ['systemd-run, a property Environment with two items in quotes', {}, `systemd-run -p 'Environment="A=1" "SRC=${word}"' ${COMPOSE}`],
    ['dotenv, -v', {}, `dotenv -v SRC=${word} -- ${COMPOSE}`],
    ['dotenv, -v with the name stuck to it', {}, `dotenv -vSRC=${word} -- ${COMPOSE}`],
    ['dotenv, -v after an equal sign', {}, `dotenv -v=SRC=${word} -- ${COMPOSE}`],
    ['dotenv, a file', files, `dotenv -e k.env -- ${COMPOSE}`],
    ['dotenv, a file stuck to the option', files, `dotenv -ek.env -- ${COMPOSE}`],
    ['dotenv, a file after an equal sign', files, `dotenv -e=k.env -- ${COMPOSE}`],
    ['dotenv, two files', files, `dotenv -e s.env -e k.env -- ${COMPOSE}`],
    ['dotenv, the first of two files', files, `dotenv -e k.env -e s.env -- ${COMPOSE}`],
    ['dotenv, cascade and a file', files, `dotenv -c -e k.env -- ${COMPOSE}`],
    ['dotenv, cascade with a name, then a file', files, `dotenv -c production -e k.env -- ${COMPOSE}`],
    ['dotenv, a file and cascade with a name, no --', files, `dotenv -e k.env -c production ${COMPOSE}`],
    ['dotenv, a variable of the line and cascade with a name', {}, `SRC=${word} dotenv -c production ${COMPOSE}`],
    ['dotenv, a variable to print and a file', files, `dotenv -p HOME -e k.env -- ${COMPOSE}`],
    ['dotenv, override: the file beats the line', files, `SRC=sub dotenv -o -e k.env -- ${COMPOSE}`],
    ['dotenv, override, long form', files, `SRC=sub dotenv --override -e k.env -- ${COMPOSE}`],
    ['dotenv, override: the last file', files, `dotenv -o -e s.env -e k.env -- ${COMPOSE}`],
    ['dotenv, a variable beats the file', files, `dotenv -v SRC=${word} -e s.env -- ${COMPOSE}`],
    ['dotenv, a file behind sudo', files, `sudo dotenv -e k.env -- ${COMPOSE}`],
    ['env-cmd, every option that takes a value', files, `env-cmd -r r.json -e prod --environments x --rc-file y -f k.env ${COMPOSE}`],
    ['env-cmd, -f', files, `env-cmd -f k.env ${COMPOSE}`],
    ['env-cmd, -f stuck to the file', files, `env-cmd -fk.env ${COMPOSE}`],
    ['env-cmd, --file', files, `env-cmd --file k.env ${COMPOSE}`],
    ['env-cmd, --file with an equal sign', files, `env-cmd --file=k.env ${COMPOSE}`],
    ['env-cmd, a file and --', files, `env-cmd -f k.env -- ${COMPOSE}`],
    ['env-cmd, a file with a comment', files, `env-cmd -f two.env -- ${COMPOSE}`],
    ['env-cmd, the file beats the line', files, `SRC=sub env-cmd -f k.env ${COMPOSE}`],
    ['env-cmd, the file beats a variable that was exported', files, `export SRC=sub; env-cmd -f k.env ${COMPOSE}`],
    ['env-cmd, a file that is read as json', files, `env-cmd -f k.json ${COMPOSE}`],
    ['systemd-run, EnvironmentFile', files, `systemd-run -p EnvironmentFile=k.env ${COMPOSE}`],
    ['systemd-run, EnvironmentFile after --property=, optional', files, `systemd-run --property=EnvironmentFile=-k.env ${COMPOSE}`],
    ['systemd-run, the file beats a property', files, `systemd-run -p Environment=SRC=sub -p EnvironmentFile=k.env ${COMPOSE}`],
    ['systemd-run, the file beats the line', files, `SRC=sub systemd-run -p EnvironmentFile=k.env ${COMPOSE}`],
    ['a file of settings, read by bake', files, `dotenv -e k.env -- ${BAKE}`],
    ['pkexec and env, read by bake', {}, `pkexec env SRC=${word} ${BAKE}`],
    ['a variable of a unit, read by bake', {}, `systemd-run --setenv=SRC=${word} ${BAKE}`],
    ['a command run by a shell, with a file', files, `dotenv -e k.env -- sh -c '${COMPOSE}'`],
    ['a command run by a shell, with env-cmd', files, `env-cmd -f k.env sh -c '${COMPOSE}'`],
    ['a command run by a shell, with a variable of the line', {}, `SRC=${word} sh -c '${COMPOSE}'`],
    ['a command run by a shell, with pkexec', {}, `pkexec env SRC=${word} sh -c '${COMPOSE}'`],
    ['a command run by a shell, with systemd-run', {}, `systemd-run --setenv=SRC=${word} sh -c '${COMPOSE}'`],
    ['a variable of the line, then a word that is no setting', {}, `SRC=${word} Environment=SRC=sub ${COMPOSE}`],
    ['a variable of the line, then env and a word that is no setting', {}, `SRC=${word} env Environment=SRC=sub ${COMPOSE}`],
    ['a variable that was exported, then a word that is no setting', {}, `export SRC=${word}; Environment=SRC=sub; ${COMPOSE}`],
    ['a variable that was exported, then command -v stuck', {}, `export SRC=${word}; command -vSRC=sub; ${COMPOSE}`],
    ['a variable that was exported, then env -v stuck', {}, `export SRC=${word}; env -vSRC=sub; ${COMPOSE}`],
    ['a variable that was exported, then declare -E stuck', {}, `export SRC=${word}; declare -ESRC=sub; ${COMPOSE}`],
    ['a file of settings of the folder, and a program in front that names another', { '.env': `SRC=${word}\n`, ...files }, `dotenv -e s.env -- ${COMPOSE}`],
    ['a file of settings of the folder, and a program behind the service that names another', { '.env': `SRC=${word}\n`, ...files }, 'docker compose run app dotenv -e s.env -- npm test'],
    ['a file of settings of the folder, and env-cmd behind the service', { '.env': `SRC=${word}\n`, ...files }, 'docker compose run app env-cmd -f s.env npm test'],
    ['a file of settings of the folder, and EnvironmentFile behind the service', { '.env': `SRC=${word}\n`, ...files }, 'docker compose run app EnvironmentFile=s.env'],
    ['dotenv, -v and the command with no -- between them', {}, `dotenv -v SRC=${word} ${COMPOSE}`],
    ['dotenv, -v with a name and no value, behind a variable of the line', {}, `SRC=${word} dotenv -v X ${COMPOSE}`],
    ['a variable whose name starts with an underscore, by --setenv', UNDERSCORED, `systemd-run --setenv=_SRC=${word} ${COMPOSE}`],
    ['a variable whose name starts with an underscore, by dotenv -v stuck to it', UNDERSCORED, `dotenv -v_SRC=${word} -- ${COMPOSE}`],
    ['systemd-run, a property Environment with an item in single quotes', {}, `systemd-run -p "Environment='SRC=${word}'" ${COMPOSE}`],
    ['systemd-run, a property Environment with two items in single quotes', {}, `systemd-run -p "Environment='A=1' 'SRC=${word}'" ${COMPOSE}`],
    ['a variable of the line, behind a program that has a flag -c', {}, `SRC=${word} setsid -c ${COMPOSE}`],
    ['two variables, each given twice: the first of one and the last of the other', JOINED, `systemd-run -E A=${head} -E A=x -E B=y -E B=${tail} ${COMPOSE}`],
    ['two variables, each given twice: the first of both', JOINED, `systemd-run -E A=${head} -E A=x -E B=${tail} -E B=y ${COMPOSE}`],
    ['two variables, one of them set by the line and given again', JOINED, `export A=${head}; dotenv -vA=ok -vB=${tail} -- ${COMPOSE}`],
    ['two variables, set by the line and each given twice: the last of both', JOINED, `export A=c; export B=d; dotenv -vA=x -vA=${head} -vB=y -vB=${tail} -- ${COMPOSE}`],
  ]
}

/** Lines whose words only look like what a program in front gives: the value of another option, a property of another name, or the words of a program that stands behind the one that reads the services. They name the word that the guard refuses, and still give the command nothing. */
const LOOKS_GIVEN = (word: string): readonly Row[] => {
  const files = SETTINGS(word)
  return [
    ['a value of dotenv -p that ends like a setting', {}, `dotenv -p xxSRC=${word} -- ${COMPOSE}`],
    ['a value of dotenv -p that ends like a file', files, `dotenv -p xxk.env -- ${COMPOSE}`],
    ['values of env-cmd options that end like a file', files, `env-cmd -r xxk.env -e xxk.env ${COMPOSE}`],
    ['values of systemd-run options that end like a variable and like a property', {}, `systemd-run --unit xxSRC=${word} --description xxEnvironment=SRC=${word} ${COMPOSE}`],
    ['a property of another name', {}, `systemd-run -p Description=SRC=${word} ${COMPOSE}`],
    ['a property whose name starts like Environment', {}, `systemd-run -p EnvironmentXSRC=${word} ${COMPOSE}`],
    ['a property whose name starts like EnvironmentFile', files, `systemd-run -p EnvironmentFileXk.env ${COMPOSE}`],
    ['a program behind the service, and another behind it', files, 'docker compose run app dotenv -e k.env -- env-cmd -f s.env npm test'],
    ['a program in front that stands in front of another, whose option is no file', { prod: `SRC=${word}\n` }, `dotenv env-cmd -e prod ${COMPOSE}`],
    ['the name of the program, spelled like an option with a file', { 'k.d/dotenv': `SRC=${word}\n` }, `-e=k.d/dotenv -- ${COMPOSE}`],
    ['a command of the line that is not the one that reads the services', files, `dotenv -e k.env -- echo hi; ${COMPOSE}`],
  ]
}

/** Lines that give the command nothing that its files use, or that name no file the guard has a reason to refuse. */
const OTHER: readonly Row[] = [
  ['a variable that no file uses, by pkexec', {}, `pkexec env OTHER=1 ${COMPOSE}`],
  ['a variable that no file uses, by dotenv', {}, `dotenv -v OTHER=1 -- ${COMPOSE}`],
  ['a variable that no file uses, by a property', {}, `systemd-run -p Environment=OTHER=1 ${COMPOSE}`],
  ['a variable that no file uses, by --setenv', {}, `systemd-run --setenv=OTHER=1 ${COMPOSE}`],
  ['a file that gives a variable no file uses', { 'k.env': 'OTHER=1\n' }, `dotenv -e k.env -- ${COMPOSE}`],
  ['a file that gives the variable a harmless value', SETTINGS('x'), `dotenv -e s.env -- ${COMPOSE}`],
  ['a harmless value in the line and in the file', SETTINGS('x'), `SRC=sub dotenv -e s.env -- ${COMPOSE}`],
  ['env-cmd, a harmless file', SETTINGS('x'), `env-cmd -f s.env ${COMPOSE}`],
  ['a file that is not there', {}, `dotenv -e none.env -- ${COMPOSE}`],
  ['a variable with a harmless value, by pkexec', {}, `pkexec env SRC=sub ${COMPOSE}`],
  ['a variable with a harmless value, by --setenv', {}, `systemd-run --setenv=SRC=sub ${COMPOSE}`],
  ['pkexec alone', {}, `pkexec ${COMPOSE}`],
  ['a name for the cascade that is no command', SETTINGS('x'), 'dotenv -c test -- vitest run'],
  ['a variable with a space in its value, harmless', {}, `dotenv -v NAME='my app' -- ${COMPOSE}`],
  ['a property that holds two variables, harmless', {}, `systemd-run -p 'Environment=A=1 B=2' ${COMPOSE}`],
  ['a file behind the service, named by a variable', SETTINGS('x'), 'docker compose run --rm app dotenv -e $FILE -- npm test'],
  ['a file behind the service, a path', SETTINGS('x'), 'docker compose run --rm app dotenv -e /etc/app.env -- npm test'],
  ['a file behind the service with a variable of the service', SETTINGS('x'), 'docker compose run --rm -e SRC=$SRC app env-cmd -f .env.ci npm test'],
  ['a command that is no compose command', {}, 'dotenv -e "$ENV_FILE" -- npm test'],
]

describe('the variables that the words in front of a command give it', () => {
  for (const scope of SCOPES) {
    it(`are judged for every program that sets one or reads a file that sets one: ${scope.name}`, () => {
      for (const [form, files, command] of GIVEN(scope.word)) assert.ok(isRefused(scope, { ...SERVICES, ...files }, command), form)
    })
    it(`are judged for a value with a space, in a variable that names a path: ${scope.name}`, () => {
      const target = `./my dir/../${scope.word}`
      for (const command of [`systemd-run --setenv='SRC=${target}' ${COMPOSE}`, `dotenv '-vSRC=${target}' -- ${COMPOSE}`, `systemd-run -E 'SRC=${target}' ${COMPOSE}`]) assert.ok(isRefused(scope, PATHS, command), command)
    })
    it(`are not judged for words that only look like what a program gives: ${scope.name}`, () => {
      for (const [form, files, command] of LOOKS_GIVEN(scope.word)) assert.equal(isRefused(scope, { ...SERVICES, ...files }, command), false, form)
    })
    it(`are refused as unread where a name is given more values than are judged, and not where it is given a few: ${scope.name}`, () => {
      const many = Array.from({ length: 45 }, (_, at) => `-E A=v${at}`).join(' ')
      assert.match(judged(scope, { ...SERVICES, ...JOINED }, `systemd-run ${many} ${COMPOSE}`) ?? '', /too large, too deep, too long/)
      assert.equal(isRefused(scope, { ...SERVICES, ...JOINED }, `systemd-run -E A=1 -E A=2 -E A=3 ${COMPOSE}`), false)
    })
    it(`are not judged for what no file of services uses: ${scope.name}`, () => {
      for (const [form, files, command] of OTHER) assert.equal(isRefused(scope, { ...SERVICES, ...files }, command), false, form)
    })
    it(`are refused for a variable that a program is given by a word the shell makes: ${scope.name}`, () => {
      for (const program of ['pkexec', 'systemd-run', 'dotenv', 'env-cmd']) assert.match(judged(scope, SERVICES, `${program} COMPOSE_FILE=$X ${COMPOSE}`) ?? '', /variables or options/, program)
    })
    it(`are refused as unread where the name of a file that a program reads is not spelled out: ${scope.name}`, () => {
      const files = { ...SERVICES, ...SETTINGS('x') }
      for (const command of [`dotenv -e 'k.env;' -- ${COMPOSE}`, `env-cmd -f 'k.env|s' ${COMPOSE}`, `systemd-run -p 'EnvironmentFile={k,s}.env' ${COMPOSE}`]) assert.match(judged(scope, files, command) ?? '', /too large, too deep, too long/, command)
    })
    it(`are refused where the file that a program reads is not spelled, cannot be read or is a script: ${scope.name}`, () => {
      assert.ok(isRefused(scope, SERVICES, `F=k.env; dotenv -e $F -- ${COMPOSE}`))
      assert.ok(isRefused(scope, SERVICES, `dotenv -e "$F" -- ${COMPOSE}`))
      assert.ok(isRefused(scope, SERVICES, `dotenv -e ".env.$USER" -- ${COMPOSE}`))
      assert.ok(isRefused(scope, { ...SERVICES, 'k.env/x': '' }, `dotenv -e k.env -- ${COMPOSE}`))
      assert.ok(isRefused(scope, { ...SERVICES, 'k.env/x': '' }, `env-cmd -f k.env ${COMPOSE}`))
      assert.ok(isRefused(scope, SERVICES, `env-cmd -f $F ${COMPOSE}`))
      for (const file of ['k.json', 'k.js', 'k.cjs', 'k.mjs', 'k.ts', 'k.JSON', 'k.Js', 'k.Ts']) assert.ok(isRefused(scope, { ...SERVICES, [file]: 'SRC=sub\n' }, `env-cmd -f ${file} ${COMPOSE}`), file)
    })
  }
})
