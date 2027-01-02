#!/bin/sh
# Prints the sudo rule that lets the session account run the entry point of the service account as that account, with no password and no setting of the
# environment.
#
#   sh service-sudoers.sh <session account> <service account>
#
# It goes in /etc/sudoers.d only after `visudo -cf` accepts it.
set -eu

LC_ALL=C
export LC_ALL

entry=/usr/local/libexec/scrum-harness/current/bin/scrum-service
die() { echo "$*" >&2; exit 2; }
is_account() {
  case "$1" in '' | root | [!a-z_]* | *[!a-z0-9_-]*) return 1 ;; esac
  [ "${#1}" -le 32 ]
}

[ $# -eq 2 ] || die "usage: sh service-sudoers.sh <session account> <service account>"
is_account "$1" || die "the session account must be the name of an account that is not root"
is_account "$2" || die "the service account must be the name of an account that is not root"
[ "$1" != "$2" ] || die "the session account and the service account are the same"

printf 'Defaults!%s env_reset, !setenv\n' "$entry"
printf '%s ALL=(%s) NOPASSWD:NOSETENV: %s\n' "$1" "$2" "$entry"
