#!/usr/bin/env bash
#
# A backup stops the services first, so a step that fails after that must start
# them again and must not leave the plain database dump or .env copy behind.
set -euo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd)"
roomote_cli="$repo_root/deploy/host/roomote"
work_dir="$(mktemp -d)"
fake_bin="$work_dir/bin"

cleanup() {
  rm -rf "$work_dir"
}
trap cleanup EXIT

mkdir -p "$fake_bin"
cat >"$fake_bin/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

printf '%s\n' "$*" >>"$MOCK_DOCKER_LOG"

if [ "${1:-}" = compose ]; then
  shift
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --env-file | -f) shift 2 ;;
      *) break ;;
    esac
  done
  case "$*" in
    'config --images') printf 'example/roomote:backup-test\n' ;;
    'ps -aq minio') printf 'minio-container\n' ;;
    'stop web '*) [ "$MOCK_FAIL" != stop ] || exit 1 ;;
    'up -d '*)
      # A full disk must be freed before the services are started on it.
      if compgen -G "$ROOMOTE_INSTALL_ROOT/backups/.backup-staging.*" >/dev/null; then
        printf 'started with staging data on disk\n' >>"$MOCK_DOCKER_LOG"
      fi
      [ "$MOCK_FAIL" != hangup ] || kill -HUP "$PPID"
      if [ "$MOCK_FAIL" = interrupt ]; then
        # Like Compose: a handler of its own replaces the ignored signal.
        "$MOCK_NODE" -e '
          process.on("SIGINT", () => process.exit(130));
          process.kill(-Number(process.argv[1]), "SIGINT");
          setTimeout(() => process.exit(0), 300);
        ' "$(cat "$MOCK_GROUP")" || exit
        printf 'start finished\n' >>"$MOCK_DOCKER_LOG"
      fi
      [ "$MOCK_FAIL" != start ] || exit 1
      ;;
  esac
  exit 0
fi

case "${1:-} ${2:-}" in
  'image inspect')
    case "$*" in
      *RepoDigests*) printf 'example/roomote@sha256:abc\n' ;;
      *'{{.Id}}'*) printf 'sha256:abc\n' ;;
    esac
    ;;
  'inspect '*) printf 'minio-volume\n' ;;
  # A running task is attached only to the network of its own.
  'ps --filter') printf 'cid-api roomote-api-1\n' ;;
  'ps --format') printf '%s\n' 'cid-api roomote-api-1' 'cid-task roomote-worker-7' ;;
  'stop '*) [ "$*" = 'stop -t 30 cid-task' ] || exit 1 ;;
  'pull '*) [ "$MOCK_FAIL" != pull ] || exit 1 ;;
  'run '*)
    case "${*: -1}" in
      *'pg_dump --clean'*)
        printf 'plain database rows\n'
        [ "$MOCK_FAIL" != dump ] && [ "$MOCK_FAIL" != start ] || exit 1
        [ "$MOCK_FAIL" != interrupt ] || kill -INT -- "-$(cat "$MOCK_GROUP")"
        [ "$MOCK_FAIL" != hangup ] || kill -HUP "$PPID"
        ;;
      *'tar -C /source -cf'*)
        [ "$MOCK_FAIL" != minio ] || exit 1
        staging_dir=''
        while [ "$#" -gt 0 ]; do
          case "$1" in *:/backup) staging_dir="${1%:/backup}" ;; esac
          shift
        done
        tar -cf "$staging_dir/minio-data.tar" --files-from /dev/null
        ;;
    esac
    ;;
esac
EOF
# Fails like a full disk while the bundle is written, after part of it exists.
cat >"$fake_bin/openssl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

if [ "$MOCK_FAIL" = encrypt ] && [ "$1" = enc ]; then
  printf 'truncated' >"${*: -1}"
  exit 1
fi
exec "$REAL_OPENSSL" "$@"
EOF
chmod +x "$fake_bin/docker" "$fake_bin/openssl"

fail() {
  printf '%s: %s\n' "$case_name" "$1" >&2
  cat "$output_log" >&2
  exit 1
}

# Runs the host CLI with one failing step and reports its exit code in $status.
run_cli() { # <failing step> <arguments...>
  local failing_step="$1" terminal=()
  shift
  # A process group of its own, like a terminal's, that can be interrupted.
  # shellcheck disable=SC2016
  [ "$failing_step" != interrupt ] ||
    terminal=(setsid -w bash -c 'echo "$$" >"$MOCK_GROUP"; exec "$@"' terminal)
  local passphrase='correct horse battery staple'
  if [ "$failing_step" = no-terminal ]; then
    terminal=(setsid -w)
    passphrase=''
  fi
  : >"$docker_log"
  set +e
  # The group hides the shell's own report of the hangup case.
  { env PATH="$fake_bin:$PATH" \
    MOCK_FAIL="$failing_step" \
    MOCK_DOCKER_LOG="$docker_log" \
    MOCK_GROUP="$work_dir/group" \
    MOCK_NODE="$(command -v node)" \
    REAL_OPENSSL="$(command -v openssl)" \
    TMPDIR="$install_root/tmp" \
    ROOMOTE_BACKUP_PASSPHRASE="$passphrase" \
    ROOMOTE_TEST_MODE=true \
    ROOMOTE_INSTALL_ROOT="$install_root" \
    ${terminal[@]+"${terminal[@]}"} "$roomote_cli" "$@" >"$output_log" 2>&1; } 2>/dev/null
  status=$?
  set -e
}

new_deployment() {
  case_name="$1"
  install_root="$work_dir/$case_name"
  docker_log="$work_dir/$case_name.docker.log"
  output_log="$work_dir/$case_name.log"
  mkdir -p "$install_root/backups" "$install_root/tmp"
  cat >"$install_root/.env" <<'EOF'
ROOMOTE_VERSION=v1.0.0
ROOMOTE_APP_DOMAIN=roomote.example.com
DATABASE_URL=postgres://postgres:password@postgres:5432/roomote
EOF
  printf 'services: {}\n' >"$install_root/docker-compose.prod.yml"
  cp "$install_root/.env" "$work_dir/original.env"
  cp "$install_root/docker-compose.prod.yml" "$work_dir/original-compose.yml"
}

assert_nothing_left() {
  cmp "$work_dir/original.env" "$install_root/.env" || fail '.env changed'
  cmp "$work_dir/original-compose.yml" "$install_root/docker-compose.prod.yml" ||
    fail 'the Compose file changed'
  [ -z "$(find "$install_root/backups" -name '.*-staging.*')" ] ||
    fail 'a staging directory was not removed'
  [ -z "$(ls -A "$install_root/tmp")" ] ||
    fail 'the temporary passphrase file was not removed'
}

for command in backup upgrade; do
  for failing_step in stop dump hangup minio encrypt; do
    new_deployment "$command-$failing_step"
    if [ "$command" = backup ]; then
      run_cli "$failing_step" backup --output "$install_root/backups/new.roomote"
    else
      run_cli "$failing_step" upgrade v1.1.0
    fi
    [ "$status" -ne 0 ] || fail 'the failure was not reported'
    [ "$command" = backup ] || grep -q 'Roomote is offline until it finishes' "$output_log" ||
      fail 'the downtime was not announced'
    tail -n 1 "$docker_log" | grep -q '^compose .* up -d --wait ' ||
      fail 'the services were not started again'
    assert_nothing_left
    [ -z "$(find "$install_root/backups" -name '*.roomote')" ] ||
      fail 'an incomplete bundle was left behind'
  done
done

new_deployment backup-success
bundle="$install_root/backups/new.roomote"
run_cli none backup --output "$bundle"
[ "$status" -eq 0 ] || fail 'a healthy backup failed'
[ -s "$bundle" ] || fail 'no bundle was written'
grep -qx 'stop -t 30 cid-task' "$docker_log" || fail 'the running task was not stopped'
grep -q '^compose .* up -d --wait ' "$docker_log" ||
  fail 'the services were not started again'
assert_nothing_left

# Ctrl-C reaches every process of the terminal: once during the dump, and again
# while the services are being started.
if command -v setsid >/dev/null 2>&1; then
  new_deployment backup-two-interrupts
  run_cli interrupt backup --output "$install_root/backups/new.roomote"
  [ "$status" -ne 0 ] || fail 'the interruption was not reported'
  tail -n 1 "$docker_log" | grep -qx 'start finished' ||
    fail 'the second interrupt ended the start of the services'
  assert_nothing_left
fi

# As under cron: no terminal to ask on, and nothing was stopped yet.
if command -v setsid >/dev/null 2>&1; then
  new_deployment backup-no-terminal
  run_cli no-terminal backup --output "$install_root/backups/new.roomote"
  [ "$status" -ne 0 ] || fail 'a backup without a passphrase was accepted'
  grep -q 'error: no terminal to ask for a passphrase; provide --passphrase-file' "$output_log" ||
    fail 'the missing passphrase was not pointed out'
  ! grep -q 'unbound variable' "$output_log" || fail 'the prompt failed without a terminal'
  assert_nothing_left
fi

new_deployment backup-start-fails
run_cli start backup --output "$install_root/backups/new.roomote"
[ "$status" -ne 0 ] || fail 'the failure was not reported'
grep -q 'did not start completely; run: sudo roomote up' "$output_log" ||
  fail 'the stopped services were not pointed out'
! grep -q 'skip-backup' "$output_log" || fail 'a plain backup named an upgrade option'

# A release that never becomes healthy also fails the backup of the next upgrade.
new_deployment upgrade-backup-start-fails
run_cli start upgrade v1.0.1
[ "$status" -ne 0 ] || fail 'the failure was not reported'
grep -q 'without a backup: sudo roomote upgrade <version> --skip-backup' "$output_log" ||
  fail 'the way past the backup was not pointed out'

# Nothing was stopped yet at this point of a restore, so nothing is started.
new_deployment restore-pull
run_cli pull restore "$bundle" --yes
[ "$status" -ne 0 ] || fail 'the failure was not reported'
if grep -qE '^compose .* (down|stop|up)' "$docker_log"; then
  fail 'the running deployment was touched'
fi
assert_nothing_left

printf 'Failed backups restart the services and leave no plain data behind.\n'
