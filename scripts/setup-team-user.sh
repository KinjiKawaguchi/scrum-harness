#!/bin/sh
# One-time setup of an operating-system user for one team's ticket sessions on a Linux machine.
#
#   sudo scripts/setup-team-user.sh --user team-app --lead-user lead [--state-dir DIR] [--apply]
#
# Run by a person with sudo. Without --apply it only prints what it would run. It never asks for, sets or keeps a password: the account is created locked
# (no password login at all), and the harness's user reaches it through a sudo rule that asks for none. Each login the user needs (the product's, `gh`) is made
# by a person, as that user, once: `sudo -u team-app -H claude`, `sudo -u team-app -H gh auth login`.
#
# It makes the account itself and touches only an account it made: the account is marked in its comment field (`scrum-team-user=<lead>`), has a user id of 1000 or
# more, and belongs to no group but its own. An account that exists without that mark is refused, whatever its name: a sudo rule for the harness's user into an
# administrator's or a person's account (or one in the docker group) would hand over that account.
#
# What it makes, for the user U and the harness's own user L (L's home folder should be mode 750 or 700):
#   /home/U                                  U's home; the group of U may enter and read it (L is added to that group), no other account may
#   /home/U/.local/share/agency/agent-keys   the folder of U's agent keys: U only (mode 700), not even the group
#   /home/U/repos, /home/U/worktrees         U's clones and worktrees (the group reads)
#   --checkout DIR                           the harness's checkout that U's hooks run (default: the checkout this script is in); it, like the state folder, must be
#                                            outside L's home folder, which U cannot enter
#   --tools-dir DIR                          the folder of the programs U's session runs (node, gh, the product's programs) and of a copy of the harness's checkout, which the
#                                            harness's user fills and renews with scripts/publish-team-tools.sh (no sudo); L's, mode 755; the sudo rule puts DIR/bin first on the
#                                            PATH of U's sessions, and of U's sessions only
#   --needs PATH, --reads PATH               a program or folder U's session runs or enters (--needs), or a file it reads (--reads), that the machine's entry names (the product's
#                                            program, the data it reads); each is checked as U, and each may be given more than once
#   --state-dir DIR                          the team's harness state: L owns it and U's group only reads it (mode 2750: the group bit is set, so a file L makes in
#                                            it has U's group, mode 640, and config.json is given that group and mode); what U's hooks write goes to DIR/drop, below,
#                                            and L writes nothing there but the frames in DIR/drop/inbox (it reads the rest as data, opened without following a link)
#   DIR/drop, DIR/drop/shell-runs, DIR/drop/auth-refusals, DIR/drop/identity, DIR/drop/sessions, DIR/drop/shown, DIR/drop/replies   those folders: DIR/drop is mode 2750; the
#                                            others are sticky (mode 3770, L's, U's group): U can add files and change its own, and cannot rename, remove or link L's
#   DIR/drop/inbox                           the frames of the messages for U's sessions: L writes it, U's group only reads it (mode 2750)
#   DIR/log/errors.log                       one file L made and U's group may write; U cannot replace it
#   /var/lib/scrum-start/U                   where L leaves the start scripts of long first messages for U to read and remove (L and the group of U only)
#   /etc/sudoers.d/scrum-team-U              L may run commands as U without a password, and as no one else
# No pattern in an argument is expanded (the paths named by --needs and --reads are looked at as they are written).
set -euf

user=''
lead=''
state_dir=''
checkout=''
tools_dir=''
needs=''
reads=''
apply=0
while [ $# -gt 0 ]; do
  case "$1" in
    --user) user="${2:-}"; shift 2 ;;
    --lead-user) lead="${2:-}"; shift 2 ;;
    --state-dir) state_dir="${2:-}"; shift 2 ;;
    --checkout) checkout="${2:-}"; shift 2 ;;
    --tools-dir) tools_dir="${2:-}"; shift 2 ;;
    --needs) [ -n "${2:-}" ] || { echo "--needs takes a path" >&2; exit 2; }; needs="$needs$2
"; shift 2 ;;
    --reads) [ -n "${2:-}" ] || { echo "--reads takes a path" >&2; exit 2; }; reads="$reads$2
"; shift 2 ;;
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
[ -n "$checkout" ] || checkout="$(cd "$(dirname "$0")/.." && pwd -P)"
case "$checkout" in /*) ;; *) die "--checkout must be an absolute path" ;; esac
case "$checkout" in *[!A-Za-z0-9_./-]*) die "--checkout may hold only letters, digits and _ . / -" ;; esac
case "$tools_dir" in '' | /*) ;; *) die "--tools-dir must be an absolute path" ;; esac
case "$tools_dir" in *[!A-Za-z0-9_./-]*) die "--tools-dir may hold only letters, digits and _ . / -" ;; esac
case "$tools_dir" in *..*) die "--tools-dir may not hold .." ;; esac
# Every other path that the entry of the machine names and that U's session runs or reads (the product's program, the data it reads) is named here.
for path in $needs $reads; do
  case "$path" in /*) ;; *) die "--needs and --reads take absolute paths ($path)" ;; esac
  case "$path" in *[!A-Za-z0-9_./-]*) die "--needs and --reads may hold only letters, digits and _ . / - ($path)" ;; esac
  case "$path" in *..*) die "--needs and --reads may not hold .. ($path)" ;; esac
done

mark="scrum-team-user=$lead"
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
  if [ "$apply" = 1 ] && { [ -L "$path" ] || { [ -e "$path" ] && { [ ! -d "$path" ] || [ "$(stat -c %U:%G "$path" 2>/dev/null || stat -f %Su:%Sg "$path")" != "$owner:$group" ]; }; }; }; then
    die "$path exists and is a link, not a folder, or not $owner's with the group $group: it is refused"
  fi
  if [ "$apply" = 1 ] && [ -d "$path" ]; then chmod "$mode" "$path"; else step install -d -m "$perm" -o "$owner" -g "$group" "$path"; [ "$perm" = "$mode" ] || step chmod "$mode" "$path"; fi
}

home="/home/$user"
keys="$home/.local/share/agency/agent-keys"
start="/var/lib/scrum-start/$user"
rule="/etc/sudoers.d/scrum-team-$user"
# What the sessions of U find by name: the tools folder first (when there is one), then U's own programs (the product it installs for itself, and what its toolchains put in `.cargo/bin`), then the system's.
system_path="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
if [ -n "$tools_dir" ]; then session_path="$tools_dir/bin:$home/.local/bin:$home/.cargo/bin:$system_path"; else session_path="$system_path"; fi

# The owner and the mode of a path (GNU stat, else BSD stat).
owner_of() { stat -c %U "$1" 2>/dev/null || stat -f %Su "$1" 2>/dev/null || true; }
mode_of() { stat -c %a "$1" 2>/dev/null || stat -f %Mp%Lp "$1" 2>/dev/null || echo 777; }
# The folders above the state folder are the harness user's or root's and are not written by anyone else: a folder that U can write could be swapped for a link.
check_ancestors() {
  path="$(dirname "$1")"
  while [ "$path" != / ] && [ "$path" != . ]; do
    if [ -e "$path" ]; then
      [ ! -L "$path" ] || die "$path is a link, so $1 is refused"
      owner="$(owner_of "$path")"
      mode="$(mode_of "$path")"
      [ "$owner" = root ] || [ "$owner" = "$lead" ] || die "$path is owned by $owner, not by root or $lead, so $1 is refused"
      # Open for writing to the group or others: refused, unless it is sticky and root's, as /tmp is.
      bits=$((0$mode))
      if [ $((bits & 18)) != 0 ] && { [ $((bits & 512)) = 0 ] || [ "$owner" != root ]; }; then die "$path can be written by the group or others, so $1 is refused"; fi
    fi
    path="$(dirname "$path")"
  done
}
# The harness user's home folder is the way to everything of its that is open to others, so others may not enter it: a mode that gives them anything is said, not changed.
lead_home="$(getent passwd "$lead" 2>/dev/null | cut -d: -f6 || true)"
# The home folder may be a link to the folder it is made in (a home on another disk): it is the folder that is looked at.
[ -z "$lead_home" ] || [ ! -d "$lead_home" ] || lead_home="$(cd "$lead_home" && pwd -P)"
if [ -n "$lead_home" ] && [ -d "$lead_home" ]; then
  case "$(mode_of "$lead_home")" in
    *[1-7]) echo "warning: the home folder of $lead ($lead_home) can be entered by other accounts; make it mode 750 or 700 (chmod 750 $lead_home)" >&2 ;;
  esac
fi
[ -z "$state_dir" ] || check_ancestors "$state_dir"
[ -z "$tools_dir" ] || check_ancestors "$tools_dir"
if [ "$state_dir" != '' ] && [ -e "$state_dir" ]; then
  [ "$(cat "$state_dir/.scrum-team-state" 2>/dev/null || true)" = "$user" ] || die "$state_dir exists and was not made by this script for $user, so it is refused: move it away, or let the script make it"
fi

# The sudo configuration must parse before this run changes anything: one that is broken already would otherwise be taken for a fault of the new rule at the end, and the rule removed for it.
if [ "$apply" = 1 ]; then visudo -c >/dev/null || true "the sudo configuration does not parse before this run: mend it first (visudo -c says where), then run this again"; else printf '%s\n' "visudo -c"; fi
[ "$exists" = 1 ] || step useradd --create-home --home-dir "$home" --user-group --shell /bin/bash --comment "$mark" "$user"
step passwd -l "$user"
step usermod -aG "$user" "$lead"
step chmod 750 "$home"
# The folders of the user's own home are made as the user, so that nothing the user put there (a link) can make root change another file.
# What U's hooks run and read must be reachable by U: a folder above them that is closed to U (L's home folder, which is mode 750 or 700) makes every call of the session fail.
# The first argument is the test: -x for what is run or entered, -r for what is read.
reach() {
  if [ "$apply" = 1 ]; then
    runuser -u "$user" -- test "$1" "$2" || die "$user cannot reach $2: a folder above it is closed to $user (the home folder of $lead, say); put it outside the home folder"
  else
    printf '%s\n' "runuser -u $user -- test $1 $2"
  fi
}
# The state folder is made only where U reaches: the nearest folder that is there already is looked at as U first, and nothing is made when it is closed to U.
if [ -n "$state_dir" ]; then
  nearest="$state_dir"
  while [ ! -e "$nearest" ]; do nearest="$(dirname "$nearest")"; done
  reach -x "$nearest"
fi
step runuser -u "$user" -- sh -c "cd / && umask 027 && mkdir -p '$home/.local/share/agency' '$home/repos' '$home/worktrees' && mkdir -p -m 700 '$keys'"
if [ -n "$state_dir" ]; then
  # The folders have the group bit set, so that a file the harness makes in them has the group of the team's user, which reads it (mode 640).
  owned_dir 2750 "$lead" "$user" "$state_dir"
  owned_dir 2750 "$lead" "$user" "$state_dir/cache"
  owned_dir 2750 "$lead" "$user" "$state_dir/log"
  step runuser -u "$lead" -- sh -c "cd / && umask 027 && printf '%s\n' '$user' > '$state_dir/.scrum-team-state'"
  # What U put in the drop folders is data, and nothing of L's follows or opens it as anything else: anything there that is not a plain file with one name (a link, a
  # folder, a pipe, a second name of a file) is refused here, before the folders are made again, so that it is looked at.
  drop="$state_dir/drop"
  if [ -d "$drop" ]; then
    odd="$(find "$drop" -mindepth 1 \( \( ! -type f ! -type d \) -o \( -type d ! -path "$drop/shell-runs" ! -path "$drop/auth-refusals" ! -path "$drop/identity" ! -path "$drop/sessions" ! -path "$drop/shown" ! -path "$drop/replies" ! -path "$drop/inbox" ! -path "$drop/inbox/*" \) -o \( -type f -links +1 \) \) 2>/dev/null | head -n 1)"
    [ -z "$odd" ] || die "$odd in $drop is not a plain file with one name; remove it (as $lead) and run again"
  fi
  owned_dir 2750 "$lead" "$user" "$state_dir/drop"
  # The user id of U, for the reader of the drop folders: a note counts only when U's account wrote it, not a file of another account (the state of a former user) left there.
  step runuser -u "$lead" -- sh -c "cd / && umask 027 && printf '%s\\n' \"\$(id -u '$user')\" > '$state_dir/drop/team-uid'"
  for folder in shell-runs auth-refusals identity sessions shown replies; do owned_dir 3770 "$lead" "$user" "$state_dir/drop/$folder"; done
  # The frames of the messages for U's sessions: L writes them and U's group only reads them (mode 2750, so a file L makes in it has U's group); U cannot add, change or remove one.
  owned_dir 2750 "$lead" "$user" "$state_dir/drop/inbox"
  # The configuration, when it is there already, is the harness user's file that the group reads: done as the harness user, so no link is followed as root.
  step runuser -u "$lead" -- sh -c "cd / && if [ -f '$state_dir/config.json' ] && [ ! -L '$state_dir/config.json' ]; then chgrp '$user' '$state_dir/config.json' && chmod 640 '$state_dir/config.json'; fi"
  step runuser -u "$lead" -- sh -c "cd / && touch '$state_dir/log/errors.log' && chgrp '$user' '$state_dir/log/errors.log' && chmod 660 '$state_dir/log/errors.log'"
fi
if [ -n "$tools_dir" ]; then
  lead_group="$(id -gn "$lead" 2>/dev/null || echo "$lead")"
  owned_dir 755 "$lead" "$lead_group" "$tools_dir"
  owned_dir 755 "$lead" "$lead_group" "$tools_dir/bin"
fi
owned_dir 755 root root /var/lib/scrum-start
owned_dir 2770 "$lead" "$user" "$start"

reach_all() {
  [ -z "$state_dir" ] || reach -x "$state_dir"
  [ -z "$tools_dir" ] || reach -x "$tools_dir/bin"
  # A checkout inside the tools folder is put there by scripts/publish-team-tools.sh, after this script made the folder: on the first run it is not there yet, and the next run looks.
  case "$tools_dir" in
    '') ;;
    *) case "$checkout" in "$tools_dir"/*) if [ "$apply" = 1 ] && [ ! -e "$checkout/bin/scrum" ]; then echo "note: $checkout is not there yet: fill $tools_dir with scripts/publish-team-tools.sh and run this script again to check" >&2; checkout_missing=1; fi ;; esac ;;
  esac
  if [ "${checkout_missing:-0}" = 0 ]; then
    reach -x "$checkout/bin/scrum"
    if [ "$apply" = 1 ]; then
      # The program, not only the file: the checkout's own code is read, and node is found, by the user.
      if ! runuser -u "$user" -- env "PATH=$session_path" "$checkout/bin/scrum" help >/dev/null 2>&1; then
        # The tools folder is made here and filled by the harness's user afterwards, so on the first run it holds no node yet: that is said, and the next run looks again.
        if [ -n "$tools_dir" ] && [ ! -e "$tools_dir/bin/node" ]; then
          echo "note: $user cannot run $checkout/bin/scrum yet, since $tools_dir/bin has no node: fill it (scripts/publish-team-tools.sh) and run this script again to check" >&2
        else
          die "$user cannot run $checkout/bin/scrum (it needs to read the checkout, and node on its path: $session_path)"
        fi
      fi
    else
      printf '%s\n' "runuser -u $user -- env PATH=$session_path $checkout/bin/scrum help"
    fi
  fi
  # A program that is run is read too (a script is read by its interpreter).
  for path in $needs; do reach -x "$path"; reach -r "$path"; done
  for path in $reads; do reach -r "$path"; done
}
reach_all

# The file of the rule, written and printed by this one function: the dry run shows the lines that apply writes. L may run commands as U; and, for U only (`Defaults>U`,
# not a rule for every run-as user, which would give root's `sudo` this path too), the programs the sessions of U find by name.
rule_text() {
  printf '%s ALL=(%s) NOPASSWD: ALL\n' "$lead" "$user"
  [ -z "$tools_dir" ] || printf 'Defaults>%s secure_path="%s"\n' "$user" "$session_path"
}

if [ "$apply" = 1 ]; then
  scratch="$(mktemp)"
  trap 'rm -f "$scratch"' EXIT
  rule_text > "$scratch"
  visudo -cf "$scratch" >/dev/null
  previous="$(mktemp)"
  trap 'rm -f "$scratch" "$previous"' EXIT
  had_previous=0
  if [ -f "$rule" ] && [ ! -L "$rule" ]; then cp "$rule" "$previous"; had_previous=1; fi
  install -m 440 -o root -g root "$scratch" "$rule"
  # The whole of the sudo configuration is read again with the rule in it: one that does not parse together with the rest is not left to lock sudo. The rule that was there
  # before is put back (a run that fails does not take a working rule away); when there was none, the new one is removed.
  if ! visudo -c >/dev/null; then
    if [ "$had_previous" = 1 ]; then
      install -m 440 -o root -g root "$previous" "$rule"
      die "the sudo configuration does not parse with the new $rule: the one before was put back"
    fi
    rm -f "$rule"
    die "the sudo configuration does not parse with the new $rule: it was removed, and there was none before"
  fi
else
  printf '%s\n' "install -m 440 -o root -g root <the lines below> $rule"
  rule_text | sed 's/^/  rule: /'
fi
echo "done: set machines.<machine>.user to $user, and log in as $user once (claude, gh) as the notes at the top of this script say. $lead joins the group of $user at its next login."
