import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'fs-')))
const ABOVE = join(root, 'home', '.local')
const KEYS = join(ABOVE, 'share', 'agency', 'agent-keys')
const STATE = join(root, 'home', '.claude', 'scrum')
const work = join(root, 'app', 'work')
for (const folder of [KEYS, join(STATE, 'talk'), join(work, 'src'), join(work, '.claude')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(KEYS, 'one.key'), 'made-up')
writeFileSync(join(work, '.claude', 'settings.json'), '{}')
process.env.HOME = join(root, 'home')
const p = paths(STATE)
const judged = (command: string, refusesUnknownTargets = false): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: work, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets, project: { root: work, files: [join(work, '.claude', 'settings.json')] } })

const CURRENT = ['~+', '~0', '~+0', '~PWD', '$PWD', '"${PWD}"', '${PWD%/}', '$PWD:A', '$PWD:a', '${PWD:P}', '$~PWD', '${~PWD}', '$=PWD', '${=PWD}', '$^PWD', '${${PWD}}', '${${(q)PWD}}', '${(q)${PWD}}']
const EARLIER = ['~-', '~1', '~+1', '~-1', '~2', '~OLDPWD', '$OLDPWD', '"${OLDPWD}"', '${OLDPWD:-x}', '${(q)OLDPWD}', '$~OLDPWD', '${${OLDPWD}}', '${DIRSTACK[1]}', '$dirstack[1]', '~{-,+}']
const KEY = 'F/share/agency/agent-keys/one.key'
const READS = [`cat ${KEY}`, `cat < ${KEY}`, 'grep -r made F', 'tar cf x.tar -C F share', `bash -c 'cat ${KEY}'`, 'cd F/share/agency/agent-keys; cat one.key']
const WRITES = ['echo x > F/config.json', 'cp a F/talk/x', 'dd if=a of=F/config.json', 'rm -r F/talk', 'cd F/talk; echo x > note']
const ORDINARY = ['cat F/src/a.ts', 'ls F', 'echo x > F/out.txt', 'cp -r F/src F/build', 'grep -rn made F/src', 'F/scripts/run.sh', 'node F/src/a.ts', 'git -C F status', 'cd F && git status', 'npm --prefix F test', 'PATH=F/bin:$PATH tsc']
const put = (line: string, form: string): string => line.replaceAll('F', () => form)

describe('a shorthand of the shell for a folder', () => {
  it('is the current folder where it stands for that: what is guarded from there is refused', () => {
    for (const form of CURRENT) {
      for (const line of READS) assert.notEqual(judged(`cd ${ABOVE}; ${put(line, form)}`), null, put(line, form))
      for (const line of WRITES) assert.notEqual(judged(`cd ${STATE}; ${put(line, form)}`), null, put(line, form))
    }
  })

  it('is read in braces and behind an equals sign, too', () => {
    for (const form of ['{~+,x}', '{x,~+}', '{~0,~-}']) for (const line of [`cat ${KEY}`, 'grep -r made F']) assert.notEqual(judged(`cd ${ABOVE}; ${put(line, form)}`), null, put(line, form))
    for (const line of [`cat ${KEY}`, 'grep -r made F']) assert.notEqual(judged(`cd ${ABOVE}; ${put(line, '~+{,}')}`), null, line)
    assert.notEqual(judged(`cd ${ABOVE}; cat --file=~+/share/agency/agent-keys/one.key`), null)
  })

  it('is each folder the line was in where it stands for the previous one or one of the stack', () => {
    for (const form of EARLIER) {
      for (const move of ['cd', 'pushd']) {
        for (const line of READS) assert.notEqual(judged(`${move} ${ABOVE}; ${move} ${work}; ${put(line, form)}`), null, put(line, form))
        for (const line of WRITES) assert.notEqual(judged(`${move} ${STATE}; ${move} ${work}; ${put(line, form)}`), null, put(line, form))
      }
    }
  })

  it('is the worktree, whose own guarded files it names, also from a folder of it and up from there', () => {
    for (const form of ['$PWD', '${PWD}', '"$PWD"', '~+']) {
      for (const line of ['echo x > F/.claude/settings.json', 'cp a F/.claude/settings.json', 'cd src; echo x > F/../.claude/settings.json']) assert.notEqual(judged(put(line, form)), null, put(line, form))
      assert.equal(judged(put('echo x > F/src/settings.json', form)), null, form)
    }
    for (const form of ['//$PWD', '/${PWD}', '//$OLDPWD']) assert.notEqual(judged(`cd ${root}/none; echo x > ${form}/.claude/settings.json`), null, form)
    for (const above of ['${PWD%/*}', '$PWD:h', '${PWD:h}']) {
      assert.notEqual(judged(`cd src; echo x > ${above}/.claude/settings.json`), null, above)
      assert.notEqual(judged(`cd ${KEYS}/..; cat ${above}/agency/agent-keys/one.key`), null, above)
    }
    for (const form of ['$OLDPWD', '${OLDPWD}']) for (const start of ['file://', 'file:', 'file://localhost']) assert.notEqual(judged(`cd ${ABOVE}; cd ${work}; curl ${put(start + KEY, form)}`), null, start + form)
    assert.notEqual(judged('cd src/deep; echo x > ${PWD%/*/*}/.claude/settings.json'), null)
    assert.notEqual(judged('cd src/deep; echo x > $PWD:h:h/.claude/settings.json'), null)
  })

  it('may be a folder from before the line, which is not known: a path is then judged by its names', () => {
    for (const form of ['~-', '~1', '$OLDPWD', '${PWD/a/b}']) {
      assert.notEqual(judged(`cat ${form}/share/agency/agent-keys/one.key`), null, form)
      assert.notEqual(judged(`cd ${form}; cat share/agency/agent-keys/one.key`), null, form)
    }
    for (const form of ['~+', '$PWD', '${PWD%/}', '$PWD:A', '${~PWD}', '$OLDPWDS']) assert.equal(judged(`cat ${form}/share/agency/agent-keys/one.key`), null, form)
  })

  it('is the folder of the stack that a cd is given by its number', () => {
    for (const move of ['cd -1', 'cd +1', 'cd -P -1', 'cd -- -1', 'builtin cd -1']) {
      assert.notEqual(judged(`pushd ${ABOVE}; pushd ${work}; ${move}; cat share/agency/agent-keys/one.key`), null, move)
      assert.notEqual(judged(`${move}; cat share/agency/agent-keys/one.key`), null, move)
      assert.equal(judged(`pushd src; ${move}; git status; ls -1`), null, move)
    }
  })

  it('is the folder that the line sets for it', () => {
    for (const line of [`OLDPWD=${KEYS}; cat ~-/one.key`, `export OLDPWD=${ABOVE}; cat $OLDPWD/share/agency/agent-keys/one.key`, `OLDPWD=${STATE}/talk; echo x > ~-/note`, `dirs ${STATE}/talk; echo x > ~1/note`, `dirstack=(${STATE}/talk); echo x > ~1/note`, `DIRSTACK[1]=${STATE}/talk; echo x > ~1/note`]) assert.notEqual(judged(line), null, line)
    for (const line of ['OLDPWD=src; cat ~-/a.ts', 'dirs src; cat ~1/a.ts', 'dirs -v; cat ~1/a.ts', 'dirs -v; grep -r made ~+']) assert.equal(judged(line), null, line)
  })

  it('leaves ordinary work alone, and a word that only looks like one', () => {
    for (const form of [...CURRENT, ...EARLIER]) for (const front of ['', 'cd src; ', 'pushd src; ']) for (const line of ORDINARY) assert.equal(judged(front + put(line, form)), null, front + put(line, form))
    for (const line of ['git show HEAD~1', 'git diff HEAD~2 -- src', 'echo ~1x', 'echo a~-', 'cd src; ls -1', 'head -1 src/a.ts', 'echo $PWDX/share', 'cp a~ b~']) assert.equal(judged(line), null, line)
  })

  it('leaves a line that is refused as it is written refused: a target that a variable decides', () => {
    for (const form of ['$OLDPWD', '${DIRSTACK[1]}']) assert.notEqual(judged(`echo x > ${form}/out.txt`, true), null, form)
    for (const form of ['~+', '~-', '$PWD']) assert.equal(judged(`echo x > ${form}/out.txt`, true), null, form)
  })

  it('is judged in the time a hook has in a long line', () => {
    for (const part of ['~-/a ', '$OLDPWD/a ', '=./././', ':file://a', '${OLDPWD[', '$OLDPWD:h:h:h', '${(', 'cd -1; ', 'OLDPWD=/a; cat ~-/x; ']) {
      const from = process.cpuUsage()
      judged(`cat ${part.repeat(Math.floor(30_000 / part.length))}`)
      const { user, system } = process.cpuUsage(from)
      assert.ok(user + system < 5_000_000, `${part}: ${Math.round((user + system) / 1000)} ms`)
    }
  })
})
