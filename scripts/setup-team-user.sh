#!/bin/sh
# One-time setup of an operating-system user for one team's ticket sessions on a Linux machine.
#
#   sudo scripts/setup-team-user.sh --user team-app --lead-user lead [--state-dir DIR] [--apply]
#
# Run by a person with sudo. Without --apply it only prints what it would run. It never asks for, sets or keeps a password: the account is created locked
# (no password login at all), and the harness's user reaches it through a sudo rule that asks for none. Each login the user needs (the product's, `gh`) is made
# by a person, as that user, once: `sudo -u team-app -H claude`, `sudo -u team-app -H gh auth login`.
#
# What it makes, for the user U and the harness's own user L:
#   /home/U                          U's home; the group of U may enter and read it (L is added to that group), no other account may
#   /home/U/.local/share/agency/agent-keys   the folder of U's agent keys: U only (mode 700), not even the group
#   /home/U/repos, /home/U/worktrees U's clones and worktrees (the group reads)
#   --state-dir DIR                  the team's harness state: L owns it, the group of U may write it (setgid), no other account may open it
#   /var/lib/scrum-start/U           where L leaves the start scripts of long first messages for U to read and remove (L and the group of U only)
#   /etc/sudoers.d/scrum-team-U      L may run commands as U without a password, and as no one else
set -eu

user=''
lead=''
state_dir=''
apply=0
while [ $# -gt 0 ]; do
  case "$1" in
    --user) user="${2:-}"; shift 2 ;;
    --lead-user) lead="${2:-}"; shift 2 ;;
    --state-dir) state_dir="${2:-}"; shift 2 ;;
    --apply) apply=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

is_name() { printf '%s' "$1" | grep -Eq '^[a-z_][a-z0-9_-]{0,31}$'; }
is_name "$user" || { echo "--user must be an account name of lower-case letters, digits, _ and - (up to 32)" >&2; exit 2; }
is_name "$lead" || { echo "--lead-user must be an account name of lower-case letters, digits, _ and - (up to 32)" >&2; exit 2; }
[ "$user" != root ] && [ "$lead" != root ] || { echo "root is neither the team's user nor the harness's" >&2; exit 2; }
[ "$user" != "$lead" ] || { echo "the team's user must be another account than the harness's" >&2; exit 2; }
case "$state_dir" in '' | /*) ;; *) echo "--state-dir must be an absolute path" >&2; exit 2 ;; esac
case "$state_dir" in *[!A-Za-z0-9_./-]*) echo "--state-dir may hold only letters, digits and _ . / -" >&2; exit 2 ;; esac

if [ "$apply" = 1 ] && [ "$(id -u)" != 0 ]; then echo "run it with sudo (or without --apply, to see what it does)" >&2; exit 1; fi
step() { if [ "$apply" = 1 ]; then "$@"; else printf '%s\n' "$*"; fi; }

home="/home/$user"
keys="$home/.local/share/agency/agent-keys"
start="/var/lib/scrum-start/$user"
rule="/etc/sudoers.d/scrum-team-$user"

if [ "$apply" = 1 ] && id "$user" >/dev/null 2>&1; then echo "the account $user exists already; its folders are made or set as below"; else step useradd --create-home --home-dir "$home" --user-group --shell /bin/bash "$user"; fi
step passwd -l "$user"
step usermod -aG "$user" "$lead"
step chmod 750 "$home"
step install -d -m 750 -o "$user" -g "$user" "$home/.local" "$home/.local/share" "$home/.local/share/agency" "$home/repos" "$home/worktrees"
step install -d -m 700 -o "$user" -g "$user" "$keys"
[ -z "$state_dir" ] || step install -d -m 2770 -o "$lead" -g "$user" "$state_dir"
step install -d -m 755 -o root -g root /var/lib/scrum-start
step install -d -m 2770 -o "$lead" -g "$user" "$start"

if [ "$apply" = 1 ]; then
  scratch="$(mktemp)"
  trap 'rm -f "$scratch"' EXIT
  printf '%s ALL=(%s) NOPASSWD: ALL\n' "$lead" "$user" > "$scratch"
  visudo -cf "$scratch" >/dev/null
  install -m 440 -o root -g root "$scratch" "$rule"
else
  printf '%s\n' "install -m 440 -o root -g root <the rule: $lead ALL=($user) NOPASSWD: ALL> $rule"
fi
echo "done: set machines.<machine>.user to $user, and log in as $user once (claude, gh) as the notes at the top of this script say. $lead joins the group of $user at its next login."
