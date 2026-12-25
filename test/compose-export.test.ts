import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** A project folder whose file of settings names a file of services that mounts the keys, and the folder of the keys beside it. */
const ROOT = mkdtempSync(join(tmpdir(), 'compose-export-'))
const KEYS = join(ROOT, 'agent-keys')
mkdirSync(KEYS)
const FOLDER = join(ROOT, 'app')
mkdirSync(FOLDER)
writeFileSync(join(FOLDER, 'compose.yaml'), 'services:\n  web:\n    image: i\n')
writeFileSync(join(FOLDER, 'other.yaml'), `services:\n  web:\n    volumes:\n      - ${KEYS}:/in\n`)
writeFileSync(join(FOLDER, 'settings.env'), 'COMPOSE_FILE=other.yaml\n')
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: FOLDER, tool_input: { command } }, paths(join(ROOT, 'scrum')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true }) !== null

describe('the variables that a line sets for the commands after it', () => {
  it('are shown by the line, where a word that sets them is made by the shell, before a command that reads files by variables', () => {
    for (const builtin of ['export', 'declare -x', 'typeset -x', 'readonly', 'local', 'export -n']) {
      for (const made of ['$(cat settings.env)', '`cat settings.env`', '"$SETTINGS"', '$SETTINGS', '*.env', 'COMPOSE_FILE=$FILE', 'BUILDX_BAKE_FILE=$FILE']) {
        assert.ok(isRefused(`${builtin} ${made}; docker compose up`), `${builtin} ${made}`)
      }
    }
  })
  it('are shown for a command of any of the ways that a line joins commands, and for a bake command', () => {
    for (const line of ['export $(cat settings.env) && docker compose up', 'export $(cat settings.env); ls; docker compose up -d', 'x=1 export $(cat settings.env); docker compose up', 'export $(cat settings.env)\ndocker compose up', 'export $(cat settings.env); docker buildx bake']) assert.ok(isRefused(line), line)
  })
  it('are let through where the word is written out, sets another variable, or no command after it reads files by variables', () => {
    for (const line of ['export A=b; docker compose up', 'export A=$X; docker compose up', 'export PATH="$HOME/bin:$PATH"; docker compose up', 'export $(cat settings.env) && docker compose ps', 'export $(cat settings.env); ls', 'docker compose up; export $(cat settings.env)', 'export $(cat settings.env); podman kube play pod.yaml', 'export -p; docker compose up', 'export PATH; docker compose up']) {
      assert.equal(isRefused(line), false, line)
    }
  })
})
