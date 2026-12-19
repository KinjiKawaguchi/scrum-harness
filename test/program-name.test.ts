import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { A_SHELL_COMMAND, programNameOf } from '../src/hooks/program-name.ts'

/** Each row is a command that carries a made-up secret; the name that is kept holds no part of it. */
const SECRET = 'hunter2pass'
const TOKEN = `ghp_${'a1B2'.repeat(6)}`
const OPAQUE = 'Zk9xQ2LmP7vTn4RwYb8s'

describe('the name of the program a shell command runs', () => {
  const rows: readonly (readonly [string, string, string])[] = [
    ['S1 a token in an assignment before the program', `GH_TOKEN=${TOKEN} gh api user`, 'gh'],
    ['S2 an opaque value in an assignment before the program', `API_TOKEN=${OPAQUE} npm publish`, 'npm'],
    ['S3 a bearer header', `curl -H "Authorization: Bearer ${TOKEN}" https://example.com/api`, 'curl'],
    ['S4 a token header', `curl -H "Authorization: token ${OPAQUE}" https://example.com/api`, 'curl'],
    ['S5 an api key header', `curl -H "X-Api-Key: ${OPAQUE}" https://example.com/api`, 'curl'],
    ['S6 a password in a url', `git clone https://alice:${SECRET}@example.com/app.git`, 'git'],
    ['S7 a password option', `mysql --password=${SECRET} -u alice`, 'mysql'],
    ['S8 a short password glued to its option', `mysql -u alice -p${SECRET}`, 'mysql'],
    ['S9 a base64 blob of a login', `echo YWxpY2U6aHVudGVyMnBhc3M= | base64 -d`, 'echo'],
    ['S10 a heredoc whose second line holds a token', `cat <<EOF\nnote\n${TOKEN}\nEOF`, 'cat'],
    ['S11 the secret on a later line only', `ls\necho ${TOKEN}`, 'ls'],
    ['S12 a password given to sshpass', `sshpass -p ${SECRET} ssh alice@example.com`, 'sshpass'],
    ['S13 a token piped in', `echo ${TOKEN} | gh auth login --with-token`, 'echo'],
    ['S14 an exported key', `export OPENAI_API_KEY=${OPAQUE}`, 'export'],
  ]
  for (const [row, command, expected] of rows) {
    it(`${row}: keeps ${expected} and nothing of the secret`, () => {
      const kept = programNameOf(command)
      for (const secret of [SECRET, TOKEN, OPAQUE, 'YWxpY2U6']) assert.equal(kept.includes(secret), false, `${row}: ${kept}`)
      assert.equal(kept, expected)
    })
  }

  it('skips the assignments and the wrappers in front of the program, and reads a shell given -c through', () => {
    assert.equal(programNameOf(`A=1 B=2 env C=3 sudo -u alice timeout 5 nohup nice -n 5 xcodebuild -scheme app test`), 'xcodebuild')
    assert.equal(programNameOf('bash -c "cd app && cargo test --release"'), 'cargo')
    assert.equal(programNameOf('sh -c \'sleep 3600\''), 'sleep')
    assert.equal(programNameOf('/usr/local/bin/pnpm run build'), 'pnpm')
    assert.equal(programNameOf('cd app && pnpm test'), 'pnpm', 'a command that only sets the scene is passed')
  })

  it('writes "a shell command" for a name that is not a plain one, one that is too long, one that looks like a secret, and none', () => {
    assert.equal(programNameOf(`"${'x'.repeat(41)}" arg`), A_SHELL_COMMAND)
    assert.equal(programNameOf(`${TOKEN}`), A_SHELL_COMMAND)
    assert.equal(programNameOf('$EDITOR notes.txt'), A_SHELL_COMMAND)
    assert.equal(programNameOf('./run\u202eit.sh'), A_SHELL_COMMAND)
    assert.equal(programNameOf(''), A_SHELL_COMMAND)
    assert.equal(programNameOf('   \n  '), A_SHELL_COMMAND)
  })
})
