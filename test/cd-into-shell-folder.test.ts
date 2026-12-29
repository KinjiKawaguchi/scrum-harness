import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isUnreadable, SHELLS } from '../src/hooks/command-reach.ts'

const MOVES = ['cd N', 'cd ./N', 'cd scripts/N', 'cd /a/N/', 'cd -- N', 'cd -P N', 'pushd N', 'builtin cd N', 'cd a && cd N', '(cd N', 'cd "$HOME/N"']
const lineOf = (move: string, folder: string, rest: string): string => `${move.replace('N', folder)}${rest}${move.startsWith('(') ? ')' : ''}`

describe('a cd into a folder that has the name of a shell', () => {
  it('is a change of folder: an ordinary command behind it is read', () => {
    for (const shell of SHELLS)
      for (const move of MOVES)
        for (const rest of ['', ' && ls', '; git status', ' && grep -c foo x.ts', ' && npm test | cut -c1-80', ' && echo $(pwd)', '\nls']) assert.equal(isUnreadable(lineOf(move, shell, rest)), false, lineOf(move, shell, rest))
    assert.equal(isUnreadable('root="$(cd scripts/sh && pwd)" && ls "$root"'), false)
  })

  it('leaves the rest of the line judged as behind any other cd', () => {
    for (const move of MOVES)
      for (const rest of [' && sh', '; echo ls | sh', ' && bash -c "$X"', ' && eval "$X"', ' | sh', ' && xargs env', ' && source <(ls)']) {
        assert.equal(isUnreadable(lineOf(move, 'folder', rest)), true, rest)
        assert.equal(isUnreadable(lineOf(move, 'sh', rest)), true, lineOf(move, 'sh', rest))
      }
  })

  it('is not read where something in the line can give cd another meaning', () => {
    const given = ['. ./fn', 'source ./fn', 'alias cd=env', 'cd() { "$@"; }', 'function cd { "$@"; }', 'hash -p ./x cd', 'autoload cd', 'functions[cd]=env', 'PATH=.:$PATH', "eval 'alias cd=env'", 'enable -f ./x cd', 'disable cd', 'zmodload x']
    for (const one of given) for (const use of ['; echo ls | cd sh', '; cd sh < x', ' && pushd /a/bash < x']) assert.equal(isUnreadable(one + use), true, one + use)
    for (const front of ['noglob', 'nocorrect', '-', 'repeat 2', '$E', "''", '$(true)', 'builtin', 'noglob builtin', 'command noglob', 'x=1', '!'])
      for (const one of ['. ./fn', 'alias cd=env', 'enable -f ./x cd']) assert.equal(isUnreadable(`${front} ${one}; echo ls | cd sh`), true, `${front} ${one}`)
  })

  it('is not read in a string for another shell, which may load a meaning of cd first', () => {
    for (const line of ["bash --rcfile ./fn -ic 'echo ls | cd sh'", "BASH_ENV=./fn bash -c 'cd sh < x'"]) assert.equal(isUnreadable(line), true, line)
  })

  it('is not read where cd is given more than one folder, or another program is', () => {
    for (const line of ['cd a sh < x', 'env sh < x', 'my-cd sh < x']) assert.equal(isUnreadable(line), true, line)
  })

  it('is judged in the time a hook has in a long line', () => {
    for (const line of [`${'noglob exec '.repeat(15_000)}ls; cd sh`, `${'cd sh; '.repeat(25_000)}ls`]) {
      const started = Date.now()
      isUnreadable(line)
      assert.ok(Date.now() - started < 4000, `${line.length} characters: ${Date.now() - started} ms`)
    }
  })
})
