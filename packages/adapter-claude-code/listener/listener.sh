#!/bin/sh
# DashLamp standing listener, macOS and Linux. POSIX sh. Protocol: ../PROTOCOL.md.
#   listener.sh <home>     hook JSON on stdin; exits 0 (nothing to do) or 2 (delivery on stderr)
# The delivery goes from the inbox file to stderr without passing through a variable, a temp file
# or an argument list, so it never shows in a process list or a shell history.

# A run with nobody at it (claude -p and the like): waiting here would stop it from finishing.
case ${CLAUDE_CODE_SESSION_ATTENDED:-} in
  0) exit 0 ;;
  '') case ${CLAUDE_CODE_ENTRYPOINT:-} in sdk-*) exit 0 ;; esac ;;
esac

home=$1
[ -n "$home" ] && [ -d "$home" ] || exit 0

json=$(dd bs=65536 count=1 2>/dev/null)
sid=$(printf '%s' "$json" | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
case $sid in
  '' | *[!0-9a-fA-F-]*) exit 0 ;;
esac
[ "${#sid}" -le 64 ] || exit 0

umask 077
dir=$home/listeners
box=$home/inbox/$sid
reg=$dir/$sid.json
mkdir -p "$dir" "$box" 2>/dev/null || exit 0

# Is the registration's process alive and its file fresh (a heartbeat within two minutes)?
alive() {
  [ -f "$1" ] || return 1
  [ -n "$(find "$1" -mmin -2 2>/dev/null)" ] || return 1
  p=$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$1" | head -n 1)
  [ -n "$p" ] || return 1
  kill -0 "$p" 2>/dev/null
}
slot_of() {
  sed -n 's/.*"slot"[[:space:]]*:[[:space:]]*"\([0-9a-f]*\)".*/\1/p' "$1" 2>/dev/null | head -n 1
}
pid_of() {
  sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$1" 2>/dev/null | head -n 1
}
register() {
  printf '{"pid":%s,"start":"%s","slot":"%s","at":%s}' "$$" "$started" "$slot" "$(date +%s)" > "$reg.tmp$$" && mv -f "$reg.tmp$$" "$reg"
}

if alive "$reg" && [ "$(pid_of "$reg")" != "$$" ]; then exit 0; fi

slot=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
started=$(ps -o lstart= -p "$$" 2>/dev/null | tr -s ' ')
register
delivery=$box/$slot.txt
beat=0

while :; do
  sleep 1
  [ -d "$home" ] || exit 0
  if [ -f "$delivery" ]; then
    exec 3< "$delivery" || exit 0
    rm -f "$delivery"
    [ "$(slot_of "$reg")" = "$slot" ] && rm -f "$reg"
    dd bs=65536 count=1 <&3 1>&2 2>/dev/null
    exit 2
  fi
  if [ ! -f "$reg" ]; then
    register
    beat=0
  else
    now=$(slot_of "$reg")
    [ -z "$now" ] || [ "$now" = "$slot" ] || exit 0 # another listener took the session
    beat=$((beat + 1))
    if [ "$beat" -ge 30 ]; then touch "$reg"; beat=0; fi
  fi
done
