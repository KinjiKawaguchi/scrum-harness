import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const state = join(mkdtempSync(join(tmpdir(), 'scrum-git-keys-')), 'scrum')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const guarded = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const isRefused = (command: string): boolean => guarded(command) !== null || isUnreadable(command)
const RUN = '\u0073crum runtime'

/** One row for each configuration key whose value git runs as a program: the key as a user writes it, and the value that names a guarded program. */
const COMMAND_KEYS: ReadonlyArray<readonly [key: string, value: string]> = [
  ['core.pager', RUN], ['core.editor', RUN], ['core.sshCommand', RUN], ['core.fsmonitor', RUN], ['core.askPass', RUN], ['core.gitProxy', RUN], ['core.alternateRefsCommand', RUN],
  ['diff.external', RUN], ['sequence.editor', RUN], ['gpg.program', RUN], ['gpg.openpgp.program', RUN], ['gpg.x509.program', RUN], ['gpg.ssh.program', RUN], ['gpg.ssh.defaultKeyCommand', RUN],
  ['pager.log', RUN], ['difftool.x.cmd', RUN], ['difftool.x.path', RUN], ['mergetool.x.cmd', RUN], ['mergetool.x.path', RUN],
  ['browser.x.cmd', RUN], ['browser.x.path', RUN], ['man.x.cmd', RUN], ['man.x.path', RUN], ['web.browser', RUN], ['help.browser', RUN], ['guitool.x.cmd', RUN],
  ['diff.x.textconv', RUN], ['diff.x.command', RUN], ['filter.x.clean', RUN], ['filter.x.smudge', RUN], ['filter.x.process', RUN], ['merge.x.driver', RUN],
  ['lfs.customtransfer.x.path', RUN], ['lfs.extension.x.clean', RUN], ['lfs.extension.x.smudge', RUN],
  ['trailer.x.cmd', RUN], ['trailer.x.command', RUN], ['remote.o.uploadpack', RUN], ['remote.o.receivepack', RUN],
  ['interactive.diffFilter', RUN], ['uploadpack.packObjectsHook', RUN],
  ['sendemail.smtpServer', RUN], ['sendemail.work.smtpServer', RUN], ['sendemail.toCmd', RUN], ['sendemail.ccCmd', RUN],
  ['alias.x', `!${RUN}`], ['credential.helper', `!${RUN}`], ['credential.https://app.example.org.helper', `!${RUN}`], ['credential.helper', `/usr/local/bin/${RUN}`], ['submodule.x.update', `!${RUN}`],
]

describe('a configuration key that git runs a value of as a program', () => {
  for (const [key, value] of COMMAND_KEYS) {
    it(`${key} is judged like the program its value names, given with -c, with git config, with the newer git config set and in another file`, () => {
      assert.ok(isRefused(`git -c ${key}='${value}' status`), `-c ${key}`)
      assert.ok(isRefused(`git config --global ${key} '${value}'`), `config ${key}`)
      assert.ok(isRefused(`git config set --global ${key} '${value}'`), `config set ${key}`)
      assert.ok(isRefused(`git config --file /work/app/extra.cfg ${key} '${value}'`), `config --file ${key}`)
      assert.ok(isRefused(`git config -f /work/app/extra.cfg ${key} '${value}'`), `config -f ${key}`)
    })
  }

  it('is let through for a program that is not a guarded one, and for a key that holds no program', () => {
    for (const command of ['git -c core.pager=less log', 'git -c browser.x.cmd=firefox help -w', 'git -c credential.helper=osxkeychain push', 'git -c credential.helper=/usr/bin/true push',
      'git -c remote.o.uploadpack=git-upload-pack fetch o', 'git -c web.browser=firefox help -w', 'git -c sendemail.smtpServer=smtp.example.org send-email', 'git -c user.name=x -c diff.x.binary=true diff',
      'git config --file /work/app/extra.cfg user.name x', 'git config set user.name x', 'git config --get-all core.pager', 'git config --global --unset core.pager', 'git config --global --edit',
      'git -c submodule.x.update=merge submodule update', 'git config --global lfs.extension.x.priority 0']) assert.equal(isRefused(command), false, command)
  })
})

describe('a configuration key given by --config-env', () => {
  it('is refused when it holds a program, for the value is the variable\'s and the line does not show it', () => {
    for (const key of ['core.pager', 'core.sshCommand', 'alias.x', 'credential.helper', 'remote.o.uploadpack']) {
      assert.ok(isRefused(`git --config-env=${key}=VALUE log`), `--config-env=${key}`)
      assert.ok(isRefused(`git --config-env ${key}=VALUE log`), `--config-env ${key}`)
    }
  })

  it('is let through for a key that holds no program', () => {
    for (const command of ['git --config-env=user.name=NAME log', 'git --config-env user.email=EMAIL commit']) assert.equal(isRefused(command), false, command)
  })
})

describe('a URL of the ext transport, which git runs a command from', () => {
  it('is judged like the command it names, in a word or in the value of an option', () => {
    for (const command of [`git fetch 'ext::${RUN}'`, `git clone 'ext::${RUN}' x`, `git ls-remote 'ext::sh -c ${RUN}'`, `git remote add o 'ext::${RUN}'`, `git clone --config remote.o.url='ext::${RUN}' x`,
      `git -c protocol.ext.allow=always fetch 'ext::${RUN}'`]) assert.ok(isRefused(command), command)
  })

  it('is let through for a word that only has the letters in it, and for a command that is not a guarded one', () => {
    for (const command of ['git fetch origin', 'git log ext', "git commit -m 'ext:: is a transport'", "git fetch 'ext::true'", 'git clone https://app.example.org/ext::x.git']) assert.equal(isRefused(command), false, command)
  })
})

describe('a variable that names a program, a configuration or a folder of programs git or a pager reads', () => {
  const variables = ['SUDO_ASKPASS', 'BROWSER', 'GIT_BROWSER', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_EXEC_PATH',
    'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_KEY_12', 'GIT_CONFIG_VALUE_12']

  for (const variable of variables) {
    it(`${variable} is refused when a line sets it, before a command, with export, with env, or by adding to it`, () => {
      for (const command of [`${variable}=/work/app/x git log`, `export ${variable}=/work/app/x`, `env ${variable}=/work/app/x git log`, `${variable}+=x git log`]) assert.ok(isRefused(command), command)
    })
  }

  it('LESS is refused when its options run a command, and let through for ordinary options', () => {
    for (const command of ["LESS='-R +!x' git log", "LESS='+|x' git log", "export LESS='!x'"]) assert.ok(isRefused(command), command)
    for (const command of ['LESS=-FRX git log', "LESS='-R -i' git log"]) assert.equal(isRefused(command), false, command)
  })

  it('is let through when the line leaves out the configuration of the machine, and when the name only looks like one', () => {
    for (const command of ['GIT_CONFIG_GLOBAL=/dev/null git log', 'GIT_CONFIG_SYSTEM=/dev/null git log', 'GIT_CONFIG_NOSYSTEM=1 git log', 'echo GIT_CONFIG_COUNT', 'BROWSERS=1 make', 'GIT_CONFIG_KEY=x make']) assert.equal(isRefused(command), false, command)
  })
})

/** One row for each configuration key that names a place git takes programs or settings from, with a place a line could have written. */
const PLACE_KEYS: ReadonlyArray<readonly [key: string, place: string]> = [
  ['core.hooksPath', '/work/app/hooks'], ['include.path', '/work/app/extra.cfg'], ['includeIf.gitdir:/work/.path', '/work/app/extra.cfg'], ['init.templateDir', '/work/app/template'],
]

describe('a configuration key that names a place git takes programs or settings from', () => {
  for (const [key, place] of PLACE_KEYS) {
    it(`${key} is refused when a line sets it, given with -c, with git config, with git config set, in another file and with git clone --config`, () => {
      assert.ok(isRefused(`git -c ${key}=${place} status`), `-c ${key}`)
      assert.ok(isRefused(`git config --global ${key} ${place}`), `config ${key}`)
      assert.ok(isRefused(`git config set ${key} ${place}`), `config set ${key}`)
      assert.ok(isRefused(`git config --file /work/app/other.cfg ${key} ${place}`), `config --file ${key}`)
      assert.ok(isRefused(`git clone --config ${key}=${place} https://app.example.org/x.git`), `clone --config ${key}`)
      assert.ok(isRefused(`git --config-env=${key}=PLACE status`), `--config-env ${key}`)
    })
  }

  it('is let through when the line sets the empty device, which leaves the place out, and for keys that only look alike', () => {
    for (const command of ['git -c core.hooksPath=/dev/null commit', 'git config core.hooksPath /dev/null', 'git clone --config core.hooksPath=/dev/null https://app.example.org/x.git', 'git config --get core.hooksPath',
      'git -c core.hooksPathX=/work/app/hooks status', 'git config --global --unset include.path', 'git -c user.name=x clone --config user.email=y https://app.example.org/x.git']) assert.equal(isRefused(command), false, command)
  })
})

describe('an option that names a place git takes programs from', () => {
  it('is refused for --template of init and clone, and for --exec-path=', () => {
    for (const command of ['git init --template=/work/app/template', 'git init --template /work/app/template x', 'git clone --template=/work/app/template https://app.example.org/x.git', 'git --exec-path=/work/app/bin status']) assert.ok(isRefused(command), command)
  })

  it('is let through when the template is left out, and for the option of another subcommand', () => {
    for (const command of ['git init --template= x', 'git init --template=/dev/null x', 'git init', 'git --exec-path', 'git log --template=x']) assert.equal(isRefused(command), false, command)
  })
})

describe('a variable that makes a program load libraries, or names where git copies hooks from', () => {
  for (const variable of ['LD_PRELOAD', 'LD_AUDIT', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH', 'DYLD_FRAMEWORK_PATH', 'DYLD_FALLBACK_LIBRARY_PATH', 'GIT_TEMPLATE_DIR']) {
    it(`${variable} is refused when a line sets it, before a command, with export, with env, or by adding to it`, () => {
      for (const command of [`${variable}=/work/app/x git log`, `export ${variable}=/work/app/x`, `env ${variable}=/work/app/x git log`, `${variable}+=x git log`]) assert.ok(isRefused(command), command)
    })
  }

  it('is let through for a name that only looks like one, and for the template folder left out', () => {
    for (const command of ['GIT_TEMPLATE_DIR=/dev/null git init', 'LD_X=1 make', 'DYLDX=1 make', 'echo LD_PRELOAD']) assert.equal(isRefused(command), false, command)
  })
})

describe('a variable that makes an interpreter or a runtime load code of the line\'s choosing', () => {
  /** One row for each variable: the values that load code, and the values of ordinary work that do not. */
  const ROWS: ReadonlyArray<readonly [variable: string, loads: readonly string[], ordinary: readonly string[]]> = [
    ['NODE_OPTIONS', ['--require /work/app/x.js', '-r /work/app/x.js', '-r/work/app/x.js', '--import /work/app/x.mjs', '--loader /work/app/x.mjs', '--experimental-loader=/work/app/x.mjs', '--max-old-space-size=4096 --require=/work/app/x.js'],
      ['--max-old-space-size=4096', '--experimental-strip-types', '--no-warnings --enable-source-maps', '--experimental-import-meta-resolve']],
    ['RUBYOPT', ['-r/work/app/x.rb', '-r /work/app/x.rb', '--require=/work/app/x.rb'], ['-W0', '--disable-gems', '--enable=frozen-string-literal']],
    ['PERL5OPT', ['-M/work/app/X', '-mX', '-w -MX'], ['-w', '-t']],
    ['JAVA_TOOL_OPTIONS', ['-javaagent:/work/app/x.jar', '-agentlib:jdwp=transport=dt_socket', '-agentpath:/work/app/x.so', '-Xbootclasspath/a:/work/app/x.jar'], ['-Xmx2g', '-Dfile.encoding=UTF-8']],
    ['_JAVA_OPTIONS', ['-javaagent:/work/app/x.jar'], ['-Xmx2g']],
    ['JDK_JAVA_OPTIONS', ['-javaagent:/work/app/x.jar'], ['-Xmx2g']],
    ['GOFLAGS', ['-toolexec=/work/app/x', '-mod=vendor -toolexec=/work/app/x'], ['-mod=vendor', '-count=1']],
  ]

  for (const [variable, loads, ordinary] of ROWS) {
    it(`${variable} is refused for an option that loads code, before a command, with export, with env and by adding to it, and let through for ordinary options`, () => {
      for (const value of loads) for (const command of [`${variable}='${value}' make`, `export ${variable}='${value}'`, `env ${variable}='${value}' make`, `${variable}+='${value}' make`]) assert.ok(isRefused(command), command)
      for (const value of ordinary) assert.equal(isRefused(`${variable}='${value}' make`), false, `${variable}=${value}`)
    })
  }

  for (const variable of ['PYTHONSTARTUP', 'LUA_INIT', 'LUA_INIT_5_4']) {
    it(`${variable} is refused whatever it is set to`, () => {
      for (const command of [`${variable}=/work/app/x make`, `export ${variable}=/work/app/x`, `env ${variable}=@/work/app/x make`, `${variable}+=x make`]) assert.ok(isRefused(command), command)
    })
  }

  it('is let through for a name that only looks like one', () => {
    for (const command of ['NODE_OPTIONS_X=--require=x make', 'MY_NODE_OPTIONS=-r=x make', 'PYTHONSTARTUPX=1 make', 'NODE_OPTIONS= make']) assert.equal(isRefused(command), false, command)
  })
})
