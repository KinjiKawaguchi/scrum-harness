import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** A project folder whose file of settings names a file of services that mounts the keys, and the folder of the keys beside it. */
const ROOT = mkdtempSync(join(tmpdir(), 'compose-env-'))
const KEYS = join(ROOT, 'agent-keys')
mkdirSync(KEYS)
const FOLDER = join(ROOT, 'app')
mkdirSync(FOLDER)
writeFileSync(join(FOLDER, 'compose.yaml'), 'services:\n  web:\n    image: i\n')
writeFileSync(join(FOLDER, 'other.yaml'), `services:\n  web:\n    volumes:\n      - ${KEYS}:/in\n`)
writeFileSync(join(FOLDER, 'settings.env'), 'COMPOSE_FILE=other.yaml\n')
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: FOLDER, tool_input: { command } }, paths(join(ROOT, 'scrum')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true }) !== null

describe('the variables that a compose command is given by a program in front of it', () => {
  it('are shown by the line, where the program takes words that set variables', () => {
    for (const program of ['env', 'env -i', 'sudo', 'doas', 'sudo env']) {
      for (const made of ['$(cat settings.env)', '`cat settings.env`', '"$SETTINGS"', '$SETTINGS', '*.env', '?.env', '[s]ettings.env', '{settings,x}.env', 'COMPOSE_FILE=$FILE', 'COMPOSE_PROJECT_NAME=$NAME', 'compose_file=$FILE']) {
        assert.ok(isRefused(`${program} ${made} docker compose up`), `${program} ${made}`)
      }
    }
  })
  it('are let through where the words are written out, or set a variable of another name', () => {
    for (const line of ['env docker compose up', 'env A=b docker compose up', 'env A=$X docker compose up', 'sudo docker compose up', 'nice docker compose up', 'A=$X docker compose up', 'env $(cat settings.env) ls', 'sudo $(whoami) ls', 'env docker compose version', 'COMPOSE_PROJECT_NAME=$NAME docker compose up', '"$HOME/bin/env" A=b docker compose up', 'env "a;b" ls', 'env A="x;y" docker compose up']) {
      assert.equal(isRefused(line), false, line)
    }
  })
  it('are let through where the word env stands in the line and runs nothing', () => {
    for (const line of ['grep -rn env "$DIR" docker compose', 'rg env $DIR docker compose up', 'git log --grep env $B -- docker compose', 'ls env *.yml docker compose', 'cat env "$X" docker compose', 'echo env $X docker compose up', 'printf env $X docker compose up', 'docker run img env $X docker compose up']) {
      assert.equal(isRefused(line), false, line)
    }
  })
  it('are let through for a compose command that reads no file of services', () => {
    for (const line of ['env $(cat settings.env) docker compose ps', 'env $(cat settings.env) docker compose logs', 'env $(cat settings.env) docker compose down']) assert.equal(isRefused(line), false, line)
  })
  it('are shown by the line whatever runs the program, and are made by the shell where a word of an option is', () => {
    for (const program of ['nice env', 'timeout 5 env', 'time env', 'exec env', 'command env', 'sudo env', 'doas env', 'sudo -u root', 'sudo -E']) {
      assert.ok(isRefused(`${program} $(cat settings.env) docker compose up`), program)
    }
    for (const line of ['env -C "$DIR" docker compose up', 'env -u "$X" docker compose up', 'sudo -u "$U" docker compose up', 'sudo -g "$G" docker compose up']) assert.ok(isRefused(line), line)
  })
})

describe('a bake command and a kube play command behind a program that takes words', () => {
  it('is given its files by variables, as a compose command is: a word that the shell makes in front of a bake command is refused', () => {
    for (const line of ['env $(cat settings.env) docker buildx bake -f ok.hcl', 'sudo -u "$U" docker buildx bake -f ok.hcl', 'env BUILDX_BAKE_PATH_SEPARATOR=$S BUILDX_BAKE_FILE=ok.hcl@x.hcl docker buildx bake', 'env BUILDX_BAKE_FILE=$F docker buildx bake']) assert.ok(isRefused(line), line)
  })
  it('is given its files on the line: a word that the shell makes in front of a kube play command is let go', () => {
    for (const line of ['sudo -u "$U" podman kube play pod.yaml', 'env $(cat settings.env) podman kube play pod.yaml', 'sudo $OPTS podman kube play pod.yaml']) assert.equal(isRefused(line), false, line)
  })
})

describe('a variable that a line sets for another command', () => {
  it('does not take the place of what is set for the compose command already', () => {
    for (const line of ['COMPOSE_FILE=other.yaml docker compose up; sudo COMPOSE_FILE=ok.yaml ls', 'COMPOSE_FILE=other.yaml docker compose up; nice env COMPOSE_FILE=ok.yaml ls', 'export COMPOSE_FILE=other.yaml; sudo COMPOSE_FILE=ok.yaml ls; docker compose up']) assert.ok(isRefused(line), line)
  })
  it('is read where a compose command is given it', () => {
    assert.equal(isRefused('COMPOSE_FILE=other.yaml sudo COMPOSE_FILE=ok.yaml docker compose up'), false)
    assert.ok(isRefused('sudo COMPOSE_FILE=ok.yaml ls; COMPOSE_FILE=other.yaml docker compose up'))
  })
})

describe('a file of settings that a line names in full in front of a compose command', () => {
  it('is read behind any program that runs the command, not only the bare word env', () => {
    for (const program of ['', 'env ', '/usr/bin/env ', '~/bin/env ', '"$HOME/bin/env" ', 'sudo ', 'sudo -E ', 'sudo -u root ', 'sudo env ', 'doas env ', 'nice env ', 'timeout 5 env ', 'time env ', 'exec env ', 'env -C . ']) {
      assert.ok(isRefused(`${program}COMPOSE_FILE=other.yaml docker compose up`), program)
    }
  })
  it('does not name a file of services where it sets another variable', () => {
    for (const line of ['sudo COMPOSE_PROJECT_NAME=x docker compose up', 'nice env A=b docker compose up', 'sudo -u root A=b docker compose up']) assert.equal(isRefused(line), false, line)
  })
})
