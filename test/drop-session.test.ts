import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRuntime } from '../src/agency-runtime/handle.ts'
import type { Config } from '../src/config.ts'
import { parseLaunch } from '../src/members/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { noteDropSession, ownSessionNote, takeDropFrames, writeDropReply } from '../src/talk/drop-session.ts'
import { serveDropSessions } from '../src/talk/drop-serve.ts'
import { recordMemberUser } from '../src/members/user-members.ts'
import { readFeed, readMessage } from '../src/talk/store.ts'
import { talkWithOf } from '../src/talk/target.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig } from './helpers.ts'
import { NOW, queue, talkConfig, world, type World } from './talk-fixture.ts'

const ID = '00112233445566778899aabbccddeeff'
const idOf = (n: number): string => n.toString(16).padStart(32, '0')
const MEMBER = 'SWE1'
const SESSION = 'sid-SWE1'
/** The one process here plays the harness's user and the team's user, so each side is told that the other's files are not its own: it is "someone else" by a user id that no file has. */
const REAL = process.getuid?.() ?? 0
const OTHER = REAL + 1

describe('the messages of a member that runs as the team\'s user', () => {
  let p: Paths
  let w: World
  let config: Config
  /** The configuration that names the user each of these members runs as (`launch.members.<name>.user`) */
  const withUsers = (users: Readonly<Record<string, string>>): Config => ({
    ...talkConfig(baseConfig, w),
    launch: parseLaunch({ tmuxSession: 'team', members: Object.fromEntries(Object.entries(users).map(([name, user]) => [name, { user }])) }),
  })
  const minutes = (n: number): Date => new Date(NOW.getTime() + n * 60_000)
  const serve = (now: Date = NOW): void => serveDropSessions(p, config, now, null, OTHER)
  const take = (now: Date = NOW): string | null => takeDropFrames(p, MEMBER, SESSION, now, OTHER)
  const inbox = (): readonly string[] => (existsSync(join(p.dropInbox, MEMBER)) ? readdirSync(join(p.dropInbox, MEMBER)) : [])

  beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-drop-session-'))
    p = paths(dir)
    w = world()
    config = withUsers({ [MEMBER]: 'team-app' })
    // The user id the setup wrote: the account that wrote the notes, which is this process's.
    mkdirSync(p.dropShown, { recursive: true })
    // The harness started the member as the team's user.
    recordMemberUser(p.memberUsers, { name: MEMBER, user: 'team-app', at: NOW.toISOString() })
    writeFileSync(p.dropTeamUid, `${REAL}\n`)
  })

  it('leaves the frame of a queued message for the session that said it is there, once, and the session prints it once', () => {
    queue(w, p.talk)
    serve()
    assert.deepEqual(inbox(), [], 'a session that has not said that it is there is left nothing')
    noteDropSession(p, MEMBER, SESSION, NOW)
    serve()
    assert.equal(inbox().length, 1)
    assert.equal(readMessage(p.talk, ID)?.state, 'delivered')
    assert.equal(readMessage(p.talk, ID)?.sessionId, SESSION)
    const frame = take()
    assert.match(frame ?? '', new RegExp(`\\[Agency message ${ID}\\]`))
    assert.equal(take(), null)
    assert.equal(typeof ownSessionNote(p, MEMBER, SESSION)?.takenAt, 'string')
  })

  it('leaves the frame the moment the op stores the message, and the answer to the node is the one it gives without a session', () => {
    noteDropSession(p, MEMBER, SESSION, NOW)
    mock.method(process as unknown as { getuid: () => number }, 'getuid', () => OTHER)
    try {
      const call = (signed: unknown): unknown =>
        JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'message', signed, definition: w.signedDefinition() }), { p, config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined }).stdout)
      assert.deepEqual(call({ ...w.message({ to: MEMBER }), signature: 'not a signature' }), { error: { status: 400, message: 'signature' } })
      assert.deepEqual(inbox(), [], 'a message that was refused leaves nothing')
      assert.deepEqual(call(w.message({ to: MEMBER })), { result: {} })
    } finally {
      mock.restoreAll()
    }
    assert.equal(inbox().length, 1)
    assert.equal(readMessage(p.talk, ID)?.state, 'delivered')
  })

  it('leaves no second frame while the first has not been taken, and the next one when it has', () => {
    queue(w, p.talk, [{ id: idOf(1), at: '2026-11-29T11:30:00Z' }])
    noteDropSession(p, MEMBER, SESSION, NOW)
    serve()
    queue(w, p.talk, [{ id: idOf(2), at: '2026-11-29T11:31:00Z' }])
    serve(minutes(1))
    assert.equal(inbox().length, 1)
    assert.equal(readMessage(p.talk, idOf(2))?.state, 'queued')
    take(minutes(2))
    serve(minutes(3))
    assert.equal(inbox().length, 2)
    assert.equal(readMessage(p.talk, idOf(2))?.state, 'delivered')
  })

  it('takes the reply to what the session printed only when it was said after the take, and never from a session that has printed nothing', () => {
    queue(w, p.talk)
    noteDropSession(p, MEMBER, SESSION, NOW)
    serve()
    take(minutes(1))
    writeDropReply(p, SESSION, 'said before the take', NOW)
    serve(minutes(2))
    assert.equal(readFeed(p.talk).some((entry) => entry.kind === 'reply'), false, 'a reply from before the take answers nothing')
    assert.equal(readMessage(p.talk, ID)?.repliedAt, undefined, 'and the turn of the message is not spent')
    writeDropReply(p, SESSION, 'The page is done.', minutes(3))
    serve(minutes(4))
    const reply = readFeed(p.talk).find((entry) => entry.kind === 'reply')
    assert.deepEqual([reply?.text, reply?.inReplyTo], ['The page is done.', [ID]])
    assert.equal(typeof readMessage(p.talk, ID)?.repliedAt, 'string')
  })

  it('does not take a reply said before the session took the frame of the next message, which waits', () => {
    queue(w, p.talk, [{ id: idOf(1), at: '2026-11-29T11:30:00Z' }])
    noteDropSession(p, MEMBER, SESSION, NOW)
    serve()
    take(minutes(1))
    writeDropReply(p, SESSION, 'the answer to the first', minutes(2))
    queue(w, p.talk, [{ id: idOf(2), at: '2026-11-29T11:45:00Z' }])
    serve(minutes(3))
    assert.deepEqual(readFeed(p.talk).filter((entry) => entry.kind === 'reply').map((entry) => entry.inReplyTo), [[idOf(1)]])
    assert.equal(inbox().length, 2, 'the frame of the next message was left')
    serve(minutes(4))
    assert.equal(readMessage(p.talk, idOf(2))?.repliedAt, undefined, 'a frame that was not printed is not answered by the reply that was there before it')
  })

  it('holds a reply that looks like a secret, as the hook of any session does', () => {
    queue(w, p.talk)
    noteDropSession(p, MEMBER, SESSION, NOW)
    serve()
    take(minutes(1))
    writeDropReply(p, SESSION, `the token is ghp_${'a1B2'.repeat(6)}`, minutes(2))
    serve(minutes(3))
    assert.deepEqual(readFeed(p.talk).filter((entry) => entry.kind === 'held').map((entry) => entry.text), [undefined])
    assert.equal(readFeed(p.talk).some((entry) => entry.kind === 'reply'), false)
  })

  it('leaves nothing for a session that has not been heard from for twelve hours, and still takes its reply', () => {
    queue(w, p.talk)
    noteDropSession(p, MEMBER, SESSION, NOW)
    serve()
    take(minutes(1))
    queue(w, p.talk, [{ id: idOf(2), at: '2026-11-29T11:45:00Z' }])
    writeDropReply(p, SESSION, 'late answer', minutes(2))
    serve(minutes(13 * 60))
    assert.equal(readFeed(p.talk).some((entry) => entry.kind === 'reply' && entry.text === 'late answer'), true)
    assert.equal(readMessage(p.talk, idOf(2))?.state, 'queued')
    assert.deepEqual(inbox(), [], 'the old frame was taken away and none was left')
  })

  it('serves only a member that messages can be written to, and a message another member was given stays where it is', () => {
    queue(w, p.talk, [{ to: 'SWE2' }])
    noteDropSession(p, MEMBER, SESSION, NOW)
    noteDropSession(p, 'nobody-here', 'sid-x', NOW)
    serve()
    assert.deepEqual(inbox(), [])
    assert.equal(existsSync(join(p.dropInbox, talkWithOf('nobody-here'))), false)
    assert.equal(readMessage(p.talk, ID)?.state, 'queued')
  })

  it('reads the note of a member it serves however many notes of other names the folder holds, and removes those by and by', () => {
    queue(w, p.talk, [{ id: idOf(1), to: MEMBER }])
    noteDropSession(p, MEMBER, SESSION, NOW)
    for (let n = 0; n < 250; n += 1) writeFileSync(join(p.dropSessions, `!${n}.json`), '{}')
    // Folders, which are never removed and take no place among what is.
    for (let n = 0; n < 200; n += 1) mkdirSync(join(p.dropSessions, `!!${n}`))
    serve()
    assert.equal(inbox().length, 1)
    const files = (): readonly string[] => readdirSync(p.dropSessions).filter((name) => !name.startsWith('!!'))
    assert.equal(files().length, 51)
    serve()
    assert.deepEqual(files(), [`${MEMBER}.json`])
  })

  it('serves only a member the harness started as the team\'s user: a note for another leaves its message queued, no frame, and no reply taken, and the note is removed', () => {
    queue(w, p.talk, [{ id: idOf(1), to: 'TechLead' }])
    noteDropSession(p, 'TechLead', 'sid-lead', minutes(-1), minutes(-1))
    writeDropReply(p, 'sid-lead', 'a reply', NOW)
    serve()
    assert.equal(readMessage(p.talk, idOf(1))?.state, 'queued')
    assert.equal(existsSync(join(p.dropInbox, 'TechLead')), false)
    assert.equal(existsSync(join(p.dropSessions, 'TechLead.json')), false, 'the note was removed')
    assert.equal(readFeed(p.talk).some((entry) => entry.kind === 'reply'), false)
    // Once the harness has started it so, and the configuration says the same, it is served.
    config = withUsers({ [MEMBER]: 'team-app', TechLead: 'team-app' })
    recordMemberUser(p.memberUsers, { name: 'TechLead', user: 'team-app', at: NOW.toISOString() })
    noteDropSession(p, 'TechLead', 'sid-lead', NOW)
    serve()
    assert.equal(readMessage(p.talk, idOf(1))?.state, 'delivered')
  })

  it('serves a member only while the configuration still says the user the record has: not once the user was taken out or changed, whatever started the member since', () => {
    for (const users of [{}, { [MEMBER]: 'another-user' }] as readonly Record<string, string>[]) {
      config = withUsers(users)
      queue(w, p.talk, [{ id: idOf(1) }])
      noteDropSession(p, MEMBER, SESSION, NOW)
      serve()
      assert.equal(readMessage(p.talk, idOf(1))?.state, 'queued', JSON.stringify(users))
      assert.deepEqual(inbox(), [])
      assert.equal(existsSync(join(p.dropSessions, `${MEMBER}.json`)), false, 'the note was removed')
    }
    config = withUsers({ [MEMBER]: 'team-app' })
    noteDropSession(p, MEMBER, SESSION, NOW)
    serve()
    assert.equal(readMessage(p.talk, idOf(1))?.state, 'delivered')
  })

  it('keeps when the hook last took a frame through the notes it writes after', () => {
    noteDropSession(p, MEMBER, SESSION, NOW, minutes(5))
    noteDropSession(p, MEMBER, SESSION, minutes(9))
    assert.equal(ownSessionNote(p, MEMBER, SESSION)?.takenAt, minutes(5).toISOString())
    noteDropSession(p, MEMBER, 'sid-another', minutes(10))
    assert.equal(ownSessionNote(p, MEMBER, 'sid-another')?.takenAt, undefined)
  })

  it('takes no word from a note whose session id is not one', () => {
    for (const sessionId of ['', 'a/b', '../x', 'x'.repeat(101), 'a b']) {
      noteDropSession(p, MEMBER, sessionId, NOW)
      writeDropReply(p, sessionId, 'text', NOW)
    }
    assert.equal(existsSync(p.dropSessions), false)
    assert.equal(existsSync(p.dropReplies), false)
  })

  describe('what the session prints', () => {
    const stage = (name: string, body: unknown = { frame: 'a frame', expiresAt: minutes(30).toISOString() }): string => {
      const folder = join(p.dropInbox, MEMBER)
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, name), typeof body === 'string' ? body : JSON.stringify(body))
      return join(folder, name)
    }
    const NAME = '2026-11-29T12-00-00.000Z-0123456789ab.json'

    it('is a frame of a plain file in a folder of another user, with one name, not past its time and not taken before', () => {
      stage(NAME)
      assert.equal(take(), 'a frame')
      assert.equal(take(), null)
    })

    it('is nothing when the folder or the file is the session\'s own user\'s, since only the harness\'s user may write there', () => {
      stage(NAME)
      assert.equal(takeDropFrames(p, MEMBER, SESSION, NOW, REAL), null)
    })

    it('is nothing for a link, a second name of a file, a name that is not a frame\'s, a frame past its time, and text that is not a frame', () => {
      const real = stage('real.txt', { frame: 'linked', expiresAt: minutes(30).toISOString() })
      symlinkSync(real, join(p.dropInbox, MEMBER, NAME))
      const other = stage('other.txt', { frame: 'twice', expiresAt: minutes(30).toISOString() })
      linkSync(other, join(p.dropInbox, MEMBER, '2026-11-29T12-01-00.000Z-0123456789ab.json'))
      stage('2026-11-29T12-02-00.000Z-0123456789ab.txt')
      stage('2026-11-29T12-03-00.000Z-0123456789ab.json', { frame: 'old', expiresAt: minutes(-1).toISOString() })
      stage('2026-11-29T12-04-00.000Z-0123456789ab.json', 'not json')
      stage('2026-11-29T12-05-00.000Z-0123456789ab.json', { frame: '', expiresAt: minutes(30).toISOString() })
      stage('2026-11-29T12-06-00.000Z-0123456789ab.json', { frame: 'no time' })
      assert.equal(take(), null)
      assert.equal(existsSync(p.dropShown) && readdirSync(p.dropShown).length > 0, false)
    })

    it('is the frames in time order, up to about eight thousand characters, and the rest at the next take', () => {
      for (const [index, size] of [3000, 3000, 3000, 3000].entries()) stage(`2026-11-29T12-0${index}-00.000Z-0123456789ab.json`, { frame: String(index).repeat(size), expiresAt: minutes(30).toISOString() })
      const first = take() ?? ''
      assert.equal(first.length, 3000 * 2 + 2)
      assert.equal(first.startsWith('0'), true)
      assert.equal((take() ?? '').startsWith('2'), true)
    })

    it('is printed once by two hooks that run together', () => {
      stage(NAME)
      writeFileSync(join(p.dropShown, `${MEMBER}--${NAME}`), '')
      assert.equal(take(), null, 'the frame another hook has claimed is not printed again')
    })
  })

  it('takes away the frames that are old and the files of frames that are gone', () => {
    queue(w, p.talk)
    noteDropSession(p, MEMBER, SESSION, NOW)
    serve()
    const [name] = inbox()
    assert.ok(name)
    take()
    writeFileSync(join(p.dropShown, `${MEMBER}--2026-11-29T01-00-00.000Z-0123456789ab.json`), '')
    serve(minutes(1))
    assert.equal(existsSync(join(p.dropShown, `${MEMBER}--2026-11-29T01-00-00.000Z-0123456789ab.json`)), false, 'a marker with no frame')
    assert.equal(existsSync(join(p.dropShown, `${MEMBER}--${name}`)), true)
    serve(minutes(150))
    assert.deepEqual(inbox(), [])
    serve(minutes(151))
    assert.deepEqual(existsSync(p.dropShown) ? readdirSync(p.dropShown) : [], [])
  })

  it('takes nothing from a note that another account wrote', () => {
    queue(w, p.talk)
    noteDropSession(p, MEMBER, SESSION, NOW)
    writeFileSync(p.dropTeamUid, `${REAL + 7}\n`)
    serve()
    assert.deepEqual(inbox(), [])
    assert.equal(readMessage(p.talk, ID)?.state, 'queued')
    rmSync(p.dropTeamUid)
    writeFileSync(p.dropTeamUid, `${REAL}\n`)
    serve()
    assert.equal(inbox().length, 1)
  })

  describe('the hooks of the session', () => {
    const deps = (now: Date = NOW): HookDeps => ({
      p: paths(p.dir, join(p.dir, 'drop')), config, now, identity: { sessionId: SESSION, name: MEMBER, pid: null },
      ports: { actions: fakePorts().actions, code: fakePorts().code, sessions: fakePorts().sessions }, spawnRefresh: () => undefined, spawnMoveRefused: () => undefined, spawnCheckpoint: () => undefined,
    })
    const context = (result: ReturnType<typeof handleHook>): string => (result.stdout as { hookSpecificOutput?: { additionalContext?: string } } | undefined)?.hookSpecificOutput?.additionalContext ?? ''
    beforeEach(() => {
      // In this process the session's user is another one than the files' owner, which is how the hook tells the harness's user's files from its own.
      mock.method(process as unknown as { getuid: () => number }, 'getuid', () => OTHER)
    })
    afterEach(() => mock.restoreAll())

    it('say that the session is there, print the frame at the next event, and leave what the agent said at the Stop that follows, and not at one before', () => {
      queue(w, p.talk)
      assert.equal(context(handleHook('SessionStart', { session_id: SESSION }, deps())), '')
      assert.equal(ownSessionNote(p, MEMBER, SESSION)?.takenAt, undefined)
      serve()
      handleHook('Stop', { session_id: SESSION, last_assistant_message: 'before any frame' }, deps(minutes(1)))
      assert.equal(existsSync(join(p.dropReplies, `${SESSION}.json`)), false, 'a Stop before the session printed anything leaves no reply')
      assert.match(context(handleHook('PostToolUse', { session_id: SESSION }, deps(minutes(2)))), new RegExp(`\\[Agency message ${ID}\\]`))
      assert.equal(context(handleHook('PostToolUse', { session_id: SESSION }, deps(minutes(2)))), '')
      assert.equal(ownSessionNote(p, MEMBER, SESSION)?.takenAt, minutes(2).toISOString(), 'the note of a later event keeps when the frame was taken')
      handleHook('Stop', { session_id: SESSION, last_assistant_message: 'The page is done.' }, deps(minutes(3)))
      assert.equal(existsSync(join(p.dropReplies, `${SESSION}.json`)), true)
      mock.restoreAll()
      serve(minutes(4))
      assert.equal(readFeed(p.talk).find((entry) => entry.kind === 'reply')?.text, 'The page is done.')
    })

    it('print nothing when the team has messages off', () => {
      queue(w, p.talk)
      noteDropSession(p, MEMBER, SESSION, NOW)
      serve()
      assert.equal(context(handleHook('PostToolUse', { session_id: SESSION }, { ...deps(), config: baseConfig })), '')
      assert.equal(inbox().length, 1)
    })
  })
})
