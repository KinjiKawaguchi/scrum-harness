import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folder below is only a name: nothing is made or read in it. The session is in a folder that holds it. */
const HOLDER = join(homedir(), 'made-up-holder')
const STORE = join(HOLDER, 'made-up-folder', 'scrum')
const judged = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: HOLDER, tool_input: { command } }, paths(STORE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const PATCH = "patch -p1 <<'EOF'\n--- a\n+++ b; x\nEOF"

const ELSEWHERE = [
  'cd proj && tar xf a.tar', 'cd ~/proj && tar xf a.tar', 'cd "proj/a" && tar xf a.tar', 'cd -- proj && tar xf a.tar', 'mkdir -p proj && cd proj && tar xf a.tar', 'cd proj && cd x && tar xf a.tar', 'cd /tmp && tar xf a.tar 2>&1 | tail -3', 'cd /tmp && curl -sL http://a/b.tgz | tar xz',
  'cd proj && patch -p1 < a', `cd proj && ${PATCH}`, `cd proj && ${PATCH}\n`, 'cd proj && \\\n  tar xf a.tar', 'cd proj && unzip a.zip && ls', 'cd /tmp && tar xf a.tar &> log', 'cd /tmp && tar xf a.tar -C out',
  "cd 'proj' && tar xf a.tar", 'pushd proj && tar xf a.tar', 'cd proj && tar xf a.tar\n', 'cd proj && tar xf "a b.tar"', 'cd ~ && cd proj && tar xf a.tar', 'cd proj && git reset --hard HEAD~1', 'cd proj && git checkout @~2 && git clean -fd', 'cd proj && git restore -s HEAD^~1 .', 'cd /tmp && tar xf a.tar -C ~/proj', 'cd proj && tar xf a#1.tar', 'cd proj && tar xf a.tar # the new one',
  'cd proj && git clean -fd', 'cd ~/proj && git stash -u && git clean -fdx && ls', 'cd proj && git clean -fd | tail -2', 'mkdir -p b && cd b && git clean -fd', 'cd proj && git rm -r .', 'cd proj && sudo git clean -fd',
  'git -C proj clean -fd', 'git -C ~/proj clean -fd', 'git -C /tmp/proj rm -r .', 'cd proj && git -C sub clean -fd', 'git -C proj -C sub clean -fd', 'git -C proj mv made-up-folder x', 'git -C proj* clean -fd', 'git -C proj* rm -r .', 'mv proj* x', 'mv proj*/a x', 'mv *.log logs/', 'trash ./proj*', 'trash ./*.log', 'chown -R me ./proj/*', 'trash proj/../*.log', 'chown -R me proj*', 'rsync -a --delete a/ proj*/', 'git -C proj/{a,b} mv made-up-folder x', 'git -C .. -C /tmp/proj clean -fd', 'cd proj/a && git -C .. clean -fd', 'cd proj/a/b && git -C .. -C .. rm -r .', 'cd proj/a; git -C ~/proj/.. status', '(git -C proj clean -fd)', 'git -C proj clean -fd; ls', 'cd proj && git -c a=b clean -fd', 'git -C proj/ rm -r .',
]
const MAYBE_HERE = [
  'tar xf a.tar', 'cd nodir; tar xf a.tar', 'cd nodir || tar xf a.tar', 'cd nodir | tar xf a.tar', 'cd nodir & tar xf a.tar', 'cd nodir\ntar xf a.tar', '! cd nodir && tar xf a.tar', 'false && cd /tmp; tar xf a.tar', '(cd /tmp) && tar xf a.tar', 'echo x | cd /tmp && tar xf a.tar', 'cd /tmp | cat && tar xf a.tar',
  "bash -c 'cd /tmp' && tar xf a.tar", 'env cd /tmp && tar xf a.tar', 'true cd /tmp && tar xf a.tar', 'eval "cd /tmp" && tar xf a.tar', 'cd && tar xf a.tar', 'cd "$X" && tar xf a.tar', 'cd /tmp && cd - && tar xf a.tar', 'cd /tmp extra && tar xf a.tar', 'pushd /tmp && popd && tar xf a.tar',
  'cd nodir && true; tar xf a.tar', 'cd nodir && true\ntar xf a.tar', 'cd nodir && true || tar xf a.tar', 'cd nodir && true & tar xf a.tar', '(true && cd /tmp && true) && tar xf a.tar', 'echo `true && cd /tmp && true` && tar xf a.tar', 'bash -c "true && cd /tmp && true" && tar xf a.tar', "sh -c 'true && cd /tmp && true' && tar xf a.tar", 'cd /tmp && . ./x.sh && tar xf a.tar', 'cd /tmp && eval "$X" && tar xf a.tar',
  'bash -c "tar xf a.tar" && cd /tmp', 'eval tar xf a.tar && cd /tmp', 'find . -name a.tar -exec tar xf {} + && cd /tmp', 'script -q out tar xf a.tar && cd /tmp', 'watch tar xf a.tar && cd /tmp', 'ssh-agent tar xf a.tar && cd /tmp', 'parallel tar xf ::: a.tar && cd /tmp', 'echo a.tar | xargs tar xf && cd /tmp', 'sudo tar xf a.tar && cd /tmp', 'tar xf a.tar && cd /tmp',
  `cd /tmp && cd ${HOLDER} && tar xf a.tar`, 'cd proj && cd .. && tar xf a.tar', 'cd proj/.. && tar xf a.tar', 'cd made-up-folder && tar xf a.tar', 'cd made-up-folder/scrum && tar xf a.tar', `cd /tmp && tar xf a.tar -C ${HOLDER}`, `cd /tmp && tar xf a.tar && cd ${HOLDER} && tar xf a.tar`,
  'echo "a && cd /tmp && b" && ! cd nodir && tar xf a.tar', '! cd nodir && tar xf a.tar # && cd /tmp && b', "cd nodir | cat && tar xf a.tar && echo 'a && cd /tmp && b'", 'true > "a && cd /tmp && b" && ! cd nodir && tar xf a.tar',
  'cat < "a && cd /tmp && b" && ! cd nodir && tar xf a.tar', 'cat <<< "a && cd /tmp && b" && ! cd nodir && tar xf a.tar', 'X="a && cd /tmp && b" && ! cd nodir && tar xf a.tar',
  'cd nodir && echo "a|b"; tar xf a.tar', 'cd nodir && echo "a|b"\ntar xf a.tar', 'cd nodir && echo "a|b" & tar xf a.tar', 'pushd /tmp && cd ~+1 && tar xf a.tar',
  'cd /tmp && cd ~- && tar xf a.tar', 'cd /tmp && pushd - && tar xf a.tar', 'pushd /tmp && cd ~1 && tar xf a.tar', 'pushd /tmp && cd +1 && tar xf a.tar', 'cd /tmp && unzip a.zip -d ~-', 'cd /tmp && unzip a.zip -d "$OLDPWD"', 'cd /tmp && git -C ~- apply a.patch', 'cd /tmp && git -C "$OLDPWD" apply a.patch', 'pushd /tmp && tar -C ~1 -xf a.tar',
  'mv made-up-folder x', 'cd proj; mv made-up-folder x', 'cd proj || mv made-up-folder x', '(cd proj) && mv made-up-folder x', 'cd proj && cd .. && mv made-up-folder x', 'cd "$X" && mv made-up-folder x', 'cd proj && mv ../made-up-folder x', 'cd proj && env -C .. mv made-up-folder x',
  'cd proj && git -C .. mv made-up-folder x', 'git -C proj -C .. mv made-up-folder x', 'git -C . rm -r .', 'git -C made-up-folder mv scrum x', `git -C /tmp mv ${HOLDER}/made-up-folder x`, `cd proj && git -C ${HOLDER} mv made-up-folder x`, 'git -C "$X" mv made-up-folder x', 'cd /tmp && git -C ~- mv made-up-folder x', 'git -C made-up-f* mv scrum x', 'mv made-up-f* x', 'mv made-up-f*/ x', 'mv made-up-f*/. x', 'mv */scrum x', 'trash ./made-up-f*', 'trash .//made-up-f*/', 'trash proj/../made-up-f*', 'git -C . mv made-up-f* x', 'git -C "" mv made-up-folder x', 'env -C proj git -C .. mv made-up-folder x', 'cd proj/a && git -C .. -C .. mv made-up-folder x', 'cd nodir; git -C . mv made-up-folder x', 'cd proj && git -C "$X" mv made-up-folder x', 'cd proj && git -C "" clean -fd', 'git -C proj -c core.worktree=.. mv made-up-folder x', 'git -C proj -c core.workTree=.. mv made-up-folder x', 'cd proj && find -C .. made-up-folder -delete', `git -C /tmp --work-tree=${HOLDER} mv made-up-folder x`, `git --work-tree ${HOLDER} -C /tmp mv made-up-folder x`, `git -C /tmp -c core.worktree=${HOLDER} mv made-up-folder x`, 'mv * /tmp', 'chown -R me m*', 'rsync -a --delete a/ made-up-f*/', 'git -C made-up-f* rm -r .', 'git -C made-up-{folder,b} mv scrum x', 'git -C {made-up-folder,b} rm -r scrum',
  `cd proj && ${PATCH}\ntar xf a.tar`, `cd proj && ${PATCH}\ncd ${HOLDER}\ntar xf a.tar`, `cd nodir; ${PATCH}`,
]

describe('a tool that unpacks in a line that goes to another folder first', () => {
  it('goes through where nothing runs after a `cd` that failed', () => {
    for (const line of ELSEWHERE) assert.equal(judged(line), null, line)
  })

  it('is refused where it may still run in the folder that holds the one of the harness', () => {
    for (const line of MAYBE_HERE) assert.notEqual(judged(line), null, line)
  })
})
