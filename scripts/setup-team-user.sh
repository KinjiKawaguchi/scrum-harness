#!/bin/sh
# One-time setup of an operating-system user for one team's ticket sessions on a Linux machine.
#
#   sudo scripts/setup-team-user.sh --user team-app --lead-user lead [--state-dir DIR] [--apply]
#
# Run by a person with sudo. Without --apply it only prints what it would run. It never asks for, sets or keeps a password: the account is created locked
# (no password login at all), and the harness's user reaches it through a sudo rule that asks for none. Each login the user needs (the product's, `gh`) is made
# by a person, as that user, once: `sudo -u team-app -H claude`, `sudo -u team-app -H gh auth login`.
#
# It makes the account itself and touches only an account it made: the account is marked in its comment field (`scrum-team-user:<lead>`), has a user id of 1000 or
# more, and belongs to no group but its own. An account that exists without that mark is refused, whatever its name: a sudo rule for the harness's user into an
# administrator's or a person's account (or one in the docker group) would hand over that account.
#
# What it makes, for the user U and the harness's own user L (L's home folder should be mode 750 or 700):
#   /home/U                                  U's home; the group of U may enter and read it (L is added to that group), no other account may
#   /home/U/.local/share/agency/agent-keys   the folder of U's agent keys: U only (mode 700), not even the group
#   /home/U/repos, /home/U/worktrees         U's clones and worktrees (the group reads)
#   --state-dir DIR                          the team's harness state: L owns it and U's group only reads it; what U's hooks write goes to the folders below,
#                                            which are sticky (U can add files and change its own, and cannot rename, remove or link L's)
#   DIR/team, DIR/identity, DIR/cache/shell-runs, DIR/cache/auth-refusals   those folders (mode 3770, L's, U's group)
#   DIR/log/errors.log                       one file L made and U's group may write; U cannot replace it
#   /var/lib/scrum-start/U                   where L leaves the start scripts of long first messages for U to read and remove (L and the group of U only)
#   /etc/sudoers.d/scrum-team-U              L may run commands as U without a password, and as no one else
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

die() { echo "$*" >&2; exit 2; }
is_name() { printf '%s' "$1" | grep -Eq '^[a-z_][a-z0-9_-]{0,31}$'; }
is_name "$user" || die "--user must be an account name of lower-case letters, digits, _ and - (up to 32)"
is_name "$lead" || die "--lead-user must be an account name of lower-case letters, digits, _ and - (up to 32)"
[ "$user" != root ] && [ "$lead" != root ] || die "root is neither the team's user nor the harness's"
[ "$user" != "$lead" ] || die "the team's user must be another account than the harness's"
case "$state_dir" in '' | /*) ;; *) die "--state-dir must be an absolute path" ;; esac
case "$state_dir" in *[!A-Za-z0-9_./-]*) die "--state-dir may hold only letters, digits and _ . / -" ;; esac
case "$state_dir" in *..*) die "--state-dir may not hold .." ;; esac

mark="scrum-team-user:$lead"
exists=0
if id "$user" >/dev/null 2>&1; then
  exists=1
  # An account that this script did not make is not touched, whatever it is: it may be a person's, an administrator's, or one that reaches root.
  comment="$(getent passwd "$user" 2>/dev/null | cut -d: -f5 || true)"
  [ "$comment" = "$mark" ] || die "the account $user exists and was not made by this script (its comment is not '$mark'), so it is refused"
  [ "$(id -u "$user")" -ge 1000 ] || die "the account $user has a user id below 1000, so it is refused"
  [ "$(id -Gn "$user")" = "$user" ] || die "the account $user belongs to a group besides its own, so it is refused"
fi

if [ "$apply" = 1 ]; then
  [ "$(id -u)" = 0 ] || die "run it with sudo (or without --apply, to see what it does)"
  id "$lead" >/dev/null 2>&1 || die "the harness's user $lead does not exist"
  [ "$(id -u "$lead")" -ge 1000 ] || die "the harness's user $lead has a user id below 1000, so it is refused"
fi

step() { if [ "$apply" = 1 ]; then "$@"; else printf '%s\n' "$*"; fi; }
# A folder that root makes for L and U's group: made only when it is not there, and refused when it is a link or is another account's, since `install` follows a link.
owned_dir() {
  mode="$1"; owner="$2"; group="$3"; path="$4"
  # The folder is made with the permissions of the mode and the special bits (sticky, setgid) are set after, so that it is never open wider than the mode says.
  if [ "${#mode}" = 4 ]; then perm="${mode#?}"; else perm="$mode"; fi
  if [ "$apply" = 1 ] && { [ -L "$path" ] || { [ -e "$path" ] && { [ ! -d "$path" ] || [ "$(stat -c %U:%G "$path")" != "$owner:$group" ]; }; }; }; then
    die "$path exists and is a link, not a folder, or not $owner's with the group $group: it is refused"
  fi
  if [ "$apply" = 1 ] && [ -d "$path" ]; then chmod "$mode" "$path"; else step install -d -m "$perm" -o "$owner" -g "$group" "$path"; [ "$perm" = "$mode" ] || step chmod "$mode" "$path"; fi
}

home="/home/$user"
keys="$home/.local/share/agency/agent-keys"
start="/var/lib/scrum-start/$user"
rule="/etc/sudoers.d/scrum-team-$user"

if [ "$state_dir" != '' ] && [ -e "$state_dir" ]; then
  [ "$(cat "$state_dir/.scrum-team-state" 2>/dev/null || true)" = "$user" ] || die "$state_dir exists and was not made by this script for $user, so it is refused: move it away, or let the script make it"
fi

[ "$exists" = 1 ] || step useradd --create-home --home-dir "$home" --user-group --shell /bin/bash --comment "$mark" "$user"
step passwd -l "$user"
step usermod -aG "$user" "$lead"
step chmod 750 "$home"
# The folders of the user's own home are made as the user, so that nothing the user put there (a link) can make root change another file.
step runuser -u "$user" -- sh -c "umask 027 && mkdir -p '$home/.local/share/agency' '$home/repos' '$home/worktrees' && mkdir -p -m 700 '$keys'"
if [ -n "$state_dir" ]; then
  owned_dir 750 "$lead" "$user" "$state_dir"
  owned_dir 750 "$lead" "$user" "$state_dir/cache"
  owned_dir 750 "$lead" "$user" "$state_dir/log"
  step runuser -u "$lead" -- sh -c "umask 027 && printf '%s\n' '$user' > '$state_dir/.scrum-team-state'"
  for folder in team identity cache/shell-runs cache/auth-refusals; do owned_dir 3770 "$lead" "$user" "$state_dir/$folder"; done
  step runuser -u "$lead" -- sh -c "touch '$state_dir/log/errors.log' && chgrp '$user' '$state_dir/log/errors.log' && chmod 660 '$state_dir/log/errors.log'"
fi
owned_dir 755 root root /var/lib/scrum-start
owned_dir 2770 "$lead" "$user" "$start"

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
