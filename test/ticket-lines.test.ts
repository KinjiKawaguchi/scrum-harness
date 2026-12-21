import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { endReason, isHandedOver, type HandoffRule, type PullRequestState } from '../src/tickets/end.ts'
import { COMMENT_CHARACTERS, RESTORED_FILES_SENTENCE, firstPrompt } from '../src/tickets/first-prompt.ts'
import { labelOf, parseTicketRef, sessionNameOf } from '../src/tickets/ref.ts'
import { baseOf, isSafeBranch, runsOn } from '../src/tickets/ticket-lines.ts'

describe('a ticket as it is named', () => {
  it('reads the repository and the number, with or without the owner', () => {
    assert.deepEqual(parseTicketRef('app#42'), { repo: 'app', number: 42 })
    assert.deepEqual(parseTicketRef(' acme/app.web#7 '), { owner: 'acme', repo: 'app.web', number: 7 })
    assert.equal(labelOf({ owner: 'acme', repo: 'app', number: 42 }), 'acme/app#42')
  })

  it('refuses what is not a ticket, and a repository that could not be a name or a path', () => {
    for (const bad of ['', 'app', 'app#', 'app#0', 'app#-1', '#42', 'app#4x', '../app#1', '-app#1', 'a b#1', 'app#1234567890', 'a/b/c#1']) assert.equal(parseTicketRef(bad), null, bad)
  })

  it('names the session after the repository and the number, as one word', () => {
    assert.equal(sessionNameOf({ repo: 'app', number: 42 }), 'app-42')
    assert.equal(sessionNameOf({ repo: 'app.web_x', number: 7 }), 'app-web-x-7')
  })
})

describe('what a ticket says of its base and its machine', () => {
  it('takes the Base line, or the default branch when there is none', () => {
    assert.deepEqual(baseOf('Do it.\n\nBase: feat/parent\n', 'main'), { branch: 'feat/parent' })
    assert.deepEqual(baseOf('  base : release/1.2  ', 'main'), { branch: 'release/1.2' })
    assert.deepEqual(baseOf('No such line here', 'main'), { branch: 'main' })
    assert.deepEqual(baseOf('Base: a\nBase: b', 'main'), { branch: 'a' })
  })

  it('does not take a Base line that is not a branch name, and does not fall back to the default for it', () => {
    for (const bad of ['--upload-pack=x', '../x', 'a b', 'a..b', 'x/', '/x', 'x.lock', '']) {
      const base = baseOf(`Base: ${bad}`, 'main')
      assert.ok('problem' in base, `'${bad}' is taken`)
    }
    assert.equal(isSafeBranch('feat/ticket-sessions'), true)
    assert.equal(isSafeBranch('-x'), false)
  })

  it('takes the machine of the Runs on line', () => {
    assert.equal(runsOn('x\nRuns on: build-host\n'), 'build-host')
    assert.equal(runsOn('x'), null)
    assert.equal(runsOn('Runs on:'), null)
  })
})

describe('the first message of a ticket session', () => {
  const ref = { repo: 'app', number: 42 }
  const comment = (body: string, day = 1) => ({ body, createdAt: `2026-12-0${day}T00:00:00Z` })

  it('is the ticket, its comments, the branch and the base, and says how the session ends', () => {
    const text = firstPrompt({ ticket: { ref, title: 'Speed up the list', body: 'It is slow.\nBase: feat/x', comments: [comment('Try the cache.')] }, branch: 'app-42', base: 'feat/x' })
    assert.match(text, /ticket: app#42, "Speed up the list"/)
    assert.match(text, /on the branch app-42 \(made from feat\/x\)/)
    assert.match(text, /> It is slow\.\n> Base: feat\/x/)
    assert.match(text, /2026-12-01T00:00:00Z\n> Try the cache\./)
    assert.match(text, /merged or closed, or the ticket is closed, this session ends/)
  })

  it('tells every session to touch a file it restored from a copy, before it trusts a test', () => {
    const text = firstPrompt({ ticket: { ref, title: 't', body: 'b', comments: [] }, branch: 'b', base: 'main' })
    assert.ok(text.includes(RESTORED_FILES_SENTENCE))
    assert.match(RESTORED_FILES_SENTENCE, /`touch`/)
  })
  it('keeps the ticket whole, and the newest comments that fit, saying how many were left out', () => {
    const long = 'x'.repeat(COMMENT_CHARACTERS - 5)
    const text = firstPrompt({ ticket: { ref, title: 't', body: 'b', comments: [comment('older', 1), comment(long, 2), comment('new', 3)] }, branch: 'b', base: 'main' })
    assert.match(text, /\(the 1 oldest left out\)/)
    assert.ok(!text.includes('> older'))
    assert.ok(text.includes('> new'))
    assert.ok(text.includes(long))
  })

  it('keeps a comment that is longer than the budget when it is the only one, and says when the ticket has no text', () => {
    const huge = 'y'.repeat(COMMENT_CHARACTERS * 2)
    assert.ok(firstPrompt({ ticket: { ref, title: 't', body: '', comments: [comment(huge)] }, branch: 'b', base: 'main' }).includes(huge))
    assert.match(firstPrompt({ ticket: { ref, title: 't', body: '', comments: [] }, branch: 'b', base: 'main' }), /> \(no text\)/)
  })

  it('carries the daemon\'s words when the pull request was given back', () => {
    const text = firstPrompt({ ticket: { ref, title: 't', body: 'b', comments: [] }, branch: 'b', base: 'main', returned: { words: 'conflict in a.ts\nrebase it' } })
    assert.match(text, /handed over and then given back[\s\S]*> conflict in a\.ts\n> rebase it/)
    assert.ok(!firstPrompt({ ticket: { ref, title: 't', body: 'b', comments: [] }, branch: 'b', base: 'main' }).includes('given back'))
  })

  it('says only that the pull request came back, and to read it itself, when no words of the daemon could be taken', () => {
    const text = firstPrompt({ ticket: { ref, title: 't', body: 'b', comments: [] }, branch: 'b', base: 'main', returned: {} })
    assert.match(text, /given back, and no words of the merge daemon could be taken from it\. Read the pull request yourself/)
    assert.ok(!text.includes('with these words'))
  })
})

describe('when a ticket session is over', () => {
  const rule: HandoffRule = { handoffLabel: 'merge-ready', requiredChecks: ['pr-result'] }
  const pr = (extra: Partial<PullRequestState> = {}): PullRequestState => ({ state: 'open', labels: [], checks: {}, ...extra })
  const over = (isTicketOpen: boolean, pull: PullRequestState | null) => endReason({ isTicketOpen, pr: pull }, rule)

  it('is over when the pull request is merged or closed, and when the ticket is closed', () => {
    assert.equal(over(true, pr({ state: 'merged' })), 'merged')
    assert.equal(over(true, pr({ state: 'closed' })), 'closed')
    assert.equal(over(false, pr()), 'ticket closed')
    assert.equal(over(false, null), 'ticket closed')
    assert.equal(over(false, pr({ state: 'merged' })), 'merged')
  })

  it('goes on while the pull request is open and not handed over, or there is none', () => {
    assert.equal(over(true, null), null)
    assert.equal(over(true, pr()), null)
    assert.equal(over(true, pr({ labels: ['merge-ready'] })), null)
    assert.equal(over(true, pr({ checks: { 'pr-result': 'success' } })), null)
  })

  it('is over when the pull request is handed over: the label, and every named check succeeded at its head', () => {
    assert.equal(over(true, pr({ labels: ['merge-ready'], checks: { 'pr-result': 'success' } })), 'handed over')
    for (const result of ['failure', 'pending'] as const) assert.equal(over(true, pr({ labels: ['merge-ready'], checks: { 'pr-result': result } })), null)
    assert.equal(isHandedOver(pr({ labels: ['merge-ready'] }), { handoffLabel: 'merge-ready', requiredChecks: [] }), true)
    assert.equal(isHandedOver(pr({ state: 'closed', labels: ['merge-ready'], checks: { 'pr-result': 'success' } }), rule), false)
  })
})

describe('how the session hands its pull request over', () => {
  const facts = { ticket: { ref: { repo: 'app', number: 1 }, title: 't', body: 'b', comments: [] }, branch: 'ticket/app-1', base: 'main' }

  it('is told, from the configuration, to wait for the checks, comment on the head, add the label, and that the session ends there', () => {
    const text = firstPrompt({ ...facts, handoff: { label: 'merge-ready', requiredChecks: ['pr-result', 'lint'] } })
    assert.match(text, /on the branch ticket\/app-1 \(made from main\)/)
    assert.match(text, /If the pull request is only part of the ticket .* "Part of #<the ticket's number>" .* does not end this session, and the ticket's last pull request says "Closes #<the ticket's number>"/)
    assert.match(text, /when the checks pr-result, lint are green at the head of the branch, post a comment on the pull request that names the head commit and says those checks are green, and then add the label "merge-ready"\. The session ends there/)
  })

  it('is told only that the work is done and pushed when no check is required', () => {
    const text = firstPrompt({ ...facts, handoff: { label: 'merge-ready', requiredChecks: [] } })
    assert.match(text, /when the work is done and pushed, post a comment on the pull request that names the head commit, and then add the label "merge-ready"/)
  })

  it('says nothing of a label when the team names none, and only that it ends with the pull request or the ticket', () => {
    const text = firstPrompt(facts)
    assert.doesNotMatch(text, /label|hand/)
    assert.match(text, /merged or closed, or the ticket is closed, this session ends/)
  })
})
