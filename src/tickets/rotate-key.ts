import { basename, dirname, join } from 'node:path'
import type { Config } from '../config.ts'
import { GRANT_DAYS, keyPlanOf } from './worker-key.ts'
import type { GrantRead, WorkerKeyPlan } from '../ports/index.ts'
import { talkOf } from '../agency-runtime/config.ts'
import { orgUnitOf } from '../members/org-check.ts'

/** An address a grant takes calls from: an IPv4 or IPv6 address, as the node's `--from` takes it. */
export const isAddress = (text: string): boolean => /^[0-9A-Fa-f:.]{2,45}$/.test(text) && (text.includes('.') || text.includes(':'))

/** The most addresses one grant takes: `agency agent-key add` takes 16 `--from` at most. */
export const MOST_FROMS = 16

const quoted = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`

/** The active grants of the team's Worker in the node's list: the ones a rotation ends once the new key works. */
export function oldGrantsOf(grants: readonly GrantRead[], config: Config): readonly string[] {
  const org = talkOf(config)?.org
  const team = orgUnitOf(config)
  const worker = config.launch?.ticket?.agent
  if (org === undefined || team === null || worker === undefined) return []
  return grants.filter((grant) => grant.state === 'active' && grant.team === `${org}/${team}` && grant.agent.toLowerCase() === worker.toLowerCase()).map((grant) => grant.fingerprint)
}

/** The agent that is sent the test message: the lead above the team, as `upperLead` or `launch.ticket.liveness.lead` names it. */
const leadOf = (config: Config): { readonly team: string; readonly name: string } | undefined => config.upperLead ?? config.launch?.ticket?.liveness?.lead

export type Rotation = {
  readonly config: Config
  /** The team's configuration file on this machine, which the script points at the new folder */
  readonly configPath: string
  readonly machine: string
  /** The addresses the grant takes calls from */
  readonly froms: readonly string[]
  /** `YYYYMMDD`, for the name of the new folder */
  readonly stamp: string
  /** The fingerprints of the grants that end once the new key works */
  readonly old: readonly string[]
}

const pointConfig = `python3 -I - "$CONFIG" "$NEW" "$MACHINE" <<'PY'
import json, os, sys
path, new_dir, machine = sys.argv[1], sys.argv[2], sys.argv[3]
c = json.load(open(path))
entry = c["launch"]["ticket"]["machines"][machine]
ticket = {**c["launch"]["ticket"], "machines": {**c["launch"]["ticket"]["machines"], machine: {**entry, "keys": {**entry["keys"], "dir": new_dir}}}}
with open(path + ".tmp", "w") as f:
    json.dump({**c, "launch": {**c["launch"], "ticket": ticket}}, f, ensure_ascii=False, indent=2); f.write("\\n")
os.replace(path + ".tmp", path)
PY`

/**
 * Makes the new folder as protected as the one of the key it replaces: the same owner, and nothing for the group or others. `as_owner` runs a command as that owner,
 * which is the account that runs the script, or else the user of the machine's entry (`ENTRY_USER`) through `sudo`, and no other account. The script stops here,
 * before a key is made, when it cannot.
 */
const protectedFolder = [
  'stop() { echo "$1 This run made no key and granted nothing."; exit 1; }',
  'look() { stat -L -c "%U %a" "$1" 2>/dev/null || stat -L -f "%Su %Lp" "$1" 2>/dev/null; }',
  'ME=$(id -un)',
  'HELD=$(look "$OLD") || stop "$ME cannot look at the key folder $OLD. Run this on the machine that has it, from an account that reaches it."',
  'OWNER=${HELD% *}',
  'if [ "$OWNER" = "$ME" ]; then',
  '  as_owner() { "$@"; }',
  'elif [ "$OWNER" != "$ENTRY_USER" ]; then',
  '  stop "The key folder $OLD belongs to $OWNER, which is neither $ME nor the user of the entry of this machine. Run this as $OWNER, or, when $OWNER is the user the sessions run as, set launch.ticket.machines.$MACHINE.user to it and print the steps again."',
  'elif sudo -n -H -u "$OWNER" -- true; then',
  '  as_owner() { sudo -n -H -u "$OWNER" -- "$@"; }',
  'else',
  '  stop "The key folder $OLD belongs to $OWNER, and $ME may not run commands as $OWNER without a password. Give $ME that sudo rule (scripts/setup-team-user.sh writes it) and run this again."',
  'fi',
  'as_owner mkdir -p -m 700 "$NEW" || stop "$OWNER cannot make the folder $NEW. Let $OWNER write in the folder above it and run this again."',
  'MADE=$(look "$NEW") || MADE=""',
  '[ "${MADE% *}" = "$OWNER" ] && [ $((0${MADE#* } & 077)) -eq 0 ] || stop "The folder $NEW is not a folder of $OWNER that is closed to the group and others. Move it away and run this again."',
].join('\n')

function scriptOf(rotation: Rotation, plan: WorkerKeyPlan, lead: { readonly team: string; readonly name: string }): string {
  const dir = plan.nodeDir === undefined ? '' : ` --dir ${quoted(plan.nodeDir)}`
  const who = `--org ${quoted(plan.org)} --team ${quoted(plan.team)} --as ${quoted(plan.worker)}`
  const froms = rotation.froms.map((from) => `--from ${quoted(from)}`).join(' ')
  const ends = rotation.old.length === 0
    ? ['  echo "No old grant of this Worker was named. End it with: agency agent-key list, then agency agent-key revoke <fingerprint>"']
    : rotation.old.map((fingerprint) => `  "$AGENCY"${dir} agent-key revoke ${quoted(fingerprint)} | head -n 1`)
  return [
    '#!/bin/bash',
    `# Rotates the key of the Worker ${plan.worker} of the team ${plan.team} (org ${plan.org}) on ${rotation.machine}${plan.user === undefined ? '' : `, as the user ${plan.user}`}.`,
    "# Run it there, with the node's owner at hand: it grants a key and writes the team's configuration. It prints nothing of a private half.",
    '#  1. It makes a new key in a new folder that has the owner of the old one and is closed to the group and others; only the public half is read. It stops first when it cannot.',
    `#  2. It grants the new key for ${GRANT_DAYS} days, for calls from: ${rotation.froms.join(' ')}.`,
    '#  3. It points keys.dir of the team\'s configuration at the new folder (the old configuration is kept as <configuration>.bak-new-key).',
    `#  4. It sends one test message to ${lead.name} of ${lead.team} with the new key. When the node takes it, it ends the old grant${rotation.old.length === 1 ? '' : 's'} (${rotation.old.join(' ') || 'none is named'}).`,
    '#     When it does not, it leaves the old grant and stops, and says how to undo step 3.',
    'set -euo pipefail',
    `AGENCY=${quoted(plan.agency)}`,
    `MACHINE=${quoted(rotation.machine)}`,
    `CONFIG=${quoted(rotation.configPath)}`,
    `OLD=${quoted(dirname(plan.file))}`,
    `NEW=${quoted(`${dirname(plan.file)}-${rotation.stamp}`)}`,
    `KEY="$NEW/${basename(plan.file)}"`,
    `ENTRY_USER=${quoted(plan.user ?? '')}`,
    'PUB=""',
    protectedFolder,
    'if ! as_owner test -e "$KEY"; then',
    `  PUB=$(as_owner "$AGENCY"${dir} agent-key new ${who} --out "$KEY" | sed -n 's/^Its public key: //p')`,
    '  [ -n "$PUB" ] || { echo "no public key was printed; stopped"; exit 1; }',
    `  "$AGENCY"${dir} agent-key add ${who} --key "$PUB" --days ${GRANT_DAYS} ${froms} | head -n 1`,
    'else',
    '  echo "the new key is made already; its grant is kept"',
    'fi',
    '[ -e "$CONFIG.bak-new-key" ] || cp -p "$CONFIG" "$CONFIG.bak-new-key"',
    pointConfig,
    `if as_owner "$AGENCY"${dir} agent-key send-message ${who} --key "$KEY" --to-team ${quoted(lead.team)} --to ${quoted(lead.name)} --text ${quoted(`${plan.team}: test of the new Worker key`)}; then`,
    ...ends,
    'else',
    '  echo "The node did not take the test message. The old grant is kept."',
    '  echo "To undo: cp -p \\"$CONFIG.bak-new-key\\" \\"$CONFIG\\""',
    `  [ -z "$PUB" ] || echo "and end the new grant: agency agent-key revoke $(python3 -I -c 'import base64, hashlib, sys; print(hashlib.sha256(base64.b64decode(sys.argv[1])).hexdigest()[:16])' "$PUB")"`,
    '  exit 1',
    'fi',
    'echo "Done: the team uses the new key folder $NEW"',
  ].join('\n')
}

/** The bash procedure that replaces the key of the team's Worker on one machine, or why it cannot be made. The harness prints it and runs none of it: the grant and the configuration are the owner's to write. */
export function rotationScript(rotation: Rotation): { readonly script: string } | { readonly problem: string } {
  const plan = keyPlanOf(rotation.config, rotation.machine)
  if ('problem' in plan) return plan
  const lead = leadOf(rotation.config)
  if (lead === undefined) return { problem: 'the team names no lead to send the test message to: set upperLead (or launch.ticket.liveness.lead)' }
  if (rotation.froms.length > MOST_FROMS) return { problem: `a grant takes ${MOST_FROMS} addresses at most (agency agent-key add), and ${rotation.froms.length} were given` }
  if (rotation.froms.length === 0 || !rotation.froms.every(isAddress)) return { problem: 'name the addresses the grant takes calls from with --from <address>[,<address>...]: a key takes calls from those addresses only, and a new one cannot be granted again' }
  return { script: scriptOf(rotation, plan, lead) }
}

export const configFileOf = (stateDir: string): string => join(stateDir, 'config.json')
