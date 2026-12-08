#!/usr/bin/env bash
set -euo pipefail

target="${1:?usage: backup.sh <test|production> <environment-directory> [backup-directory]}"
environment_dir="${2:?usage: backup.sh <test|production> <environment-directory> [backup-directory]}"
[[ "$environment_dir" == /* ]] || { echo 'Environment directory must be an absolute path.' >&2; exit 2; }
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
env_file="$environment_dir/.env"

case "$target" in
  test)
    expected_project='gather-lite-test'
    expected_domain='gather-test.imtelak.com'
    backup_dir="${3:-${HOME}/.local/backups/gather-lite-test}"
    ;;
  production)
    expected_project='gather-lite-pilot'
    expected_domain='gather.imtelak.com'
    backup_dir="${3:-/var/backups/gather-lite}"
    ;;
  *)
    echo 'Backup target must be exactly test or production.' >&2
    exit 2
    ;;
esac

[[ -f "$env_file" && ! -L "$env_file" && -r "$env_file" ]] || {
  echo 'Protected environment .env is missing, linked, or unreadable.' >&2
  exit 2
}
mode="$(stat -c '%a' "$env_file")"
if (( (8#$mode & 077) != 0 )); then
  echo 'Protected environment .env must not be readable or writable by group/other.' >&2
  exit 2
fi
python3 - "$env_file" "$target" "$expected_project" "$expected_domain" "$environment_dir" <<'PY'
import os
import sys

path, target, expected_project, expected_domain, environment_dir = sys.argv[1:]
values = {}
with open(path, encoding="utf-8") as stream:
    for raw in stream:
        key, separator, value = raw.rstrip("\r\n").partition("=")
        if separator and key in {
            "APP_DOMAIN",
            "COMPOSE_PROJECT_NAME",
            "GATHER_DEPLOY_ENV",
            "GATHER_API_ENV_FILE",
            "GATHER_WORKER_ENV_FILE",
        }:
            if key in values:
                raise SystemExit(f"Duplicate {key} in environment .env.")
            values[key] = value
if values.get("APP_DOMAIN") != expected_domain:
    raise SystemExit("APP_DOMAIN does not match the backup target.")
if values.get("COMPOSE_PROJECT_NAME", expected_project if target == "production" else None) != expected_project:
    raise SystemExit("COMPOSE_PROJECT_NAME does not match the backup target.")
if values.get("GATHER_DEPLOY_ENV") != target and not (target == "production" and "GATHER_DEPLOY_ENV" not in values):
    raise SystemExit("GATHER_DEPLOY_ENV does not match the backup target.")
for key, default_name in (
    ("GATHER_API_ENV_FILE", "api.env"),
    ("GATHER_WORKER_ENV_FILE", "worker.env"),
):
    configured = values.get(key, os.path.join(environment_dir, default_name))
    if not os.path.isabs(configured):
        configured = os.path.join(environment_dir, configured)
    expected = os.path.join(environment_dir, default_name)
    if os.path.realpath(configured) != os.path.realpath(expected):
        raise SystemExit(f"{key} must point to this deployment's {default_name}.")
    if os.path.islink(expected) or not os.path.isfile(expected):
        raise SystemExit(f"This deployment's {default_name} is missing or is a symbolic link.")
    if os.stat(expected).st_mode & 0o077:
        raise SystemExit(f"This deployment's {default_name} must be mode 0600 or stricter.")
PY

export GATHER_API_ENV_FILE="$environment_dir/api.env"
export GATHER_WORKER_ENV_FILE="$environment_dir/worker.env"

compose_args=(compose -p "$expected_project" --project-directory "$repo_root/infra/deploy" --env-file "$env_file" --profile media-pilot --profile mailpit --profile mail)
for compose_file in \
  "$repo_root/infra/deploy/compose.yaml" \
  "$repo_root/infra/deploy/compose.media-pilot.yaml" \
  "$repo_root/infra/deploy/compose.mailpit.yaml"; do
  [[ -f "$compose_file" ]] || { echo 'A required Compose file is missing.' >&2; exit 2; }
  compose_args+=(-f "$compose_file")
done
compose() { docker "${compose_args[@]}" "$@"; }

install -d -m 0700 "$backup_dir"
umask 077
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
archive="$backup_dir/gather-lite-${target}-${stamp}.archive.gz"
temporary="$archive.partial"
trap 'rm -f -- "$temporary"' EXIT
compose exec -T mongo mongodump --db gather_lite --archive --gzip > "$temporary"
gzip -t "$temporary"
mv "$temporary" "$archive"
chmod 0600 "$archive"
printf 'Verified %s database archive: %s\n' "$target" "$archive"
