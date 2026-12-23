import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isUnreadable, RUNS_NO_WORD, SHELLS } from '../src/hooks/command-reach.ts'

const passes = (line: string): void => assert.equal(isUnreadable(line), false, line)
const isRefused = (line: string): void => assert.equal(isUnreadable(line), true, line)

describe('an argument that has the name of a shell', () => {
  it('is an argument, for each command that runs none of its words', () => {
    for (const command of RUNS_NO_WORD) for (const line of [`${command} sh`, `${command} -a out/sh`, `${command} a /bin/zsh && ls`]) passes(line)
  })

  it('is one for every shell, by the name of the command or its path in the system', () => {
    for (const shell of SHELLS) for (const line of [`mkdir -p out/${shell}`, `/bin/mkdir ${shell}`, `/usr/bin/stat /bin/${shell}`, `sudo du -sh ${shell}`, `root=$(dirname /bin/${shell}) && ls`]) passes(line)
  })

  it('is a name that is looked up behind command -v', () => {
    for (const line of ['command -v bash', 'command -V zsh', 'command -pv sh', 'command -p -v sh', 'command -v bash >/dev/null && ls', 'if command -v zsh; then ls; fi', '! command -v zsh', 'LC_ALL=C command -v zsh']) passes(line)
  })

  it('is run by a command that runs its words', () => {
    for (const line of ['command sh', 'command -p sh', 'command sh -v', 'command -- sh', 'if command sh; then ls; fi', 'env command sh', 'env -v sh', 'my-tool -v sh', 'env sh', 'sudo sh', 'nice sh', 'my-tool sh', './mkdir sh', 'bin/stat sh', '/opt/x/bin/mkdir sh', 'xargs sh', 'docker run x sh', 'ssh h sh']) isRefused(line)
  })

  it('leaves the rest of the line judged as before', () => {
    for (const command of ['mkdir sh', 'stat /bin/sh', 'command -v sh']) for (const rest of ['; sh', '; echo ls | sh', ' && bash -c "$X"', ' && eval "$X"', ' | sh', ' && env sh']) isRefused(command + rest)
  })

  it('is judged as run where the line gives the command another meaning', () => {
    for (const [name, use] of [['mkdir', 'mkdir sh < x'], ['stat', 'stat /bin/sh < x'], ['command', 'command -v sh < x']])
      for (const given of [`. ./fn`, `alias ${name}=env`, `${name}() { "$@"; }`, `function ${name} { "$@"; }`, `hash -p ./x ${name}`, `autoload ${name}`, 'PATH=.:$PATH', `enable -f ./x ${name}`]) isRefused(`${given}; ${use}`)
  })

  it('is judged as run in a string for another shell, which may load another meaning first', () => {
    for (const line of ["bash --rcfile ./fn -ic 'mkdir sh < x'", "BASH_ENV=./fn bash -c 'command -v sh < x'"]) isRefused(line)
  })
})
