#!/usr/bin/env bash
set -Eeuo pipefail

deploy_target="${1:?usage: rollout-release.sh <test|production> <release-images.env> <commit-sha> <registry-user>}"
manifest_file="${2:?usage: rollout-release.sh <test|production> <release-images.env> <commit-sha> <registry-user>}"
release_sha="${3:?usage: rollout-release.sh <test|production> <release-images.env> <commit-sha> <registry-user>}"
registry_user="${4:?usage: rollout-release.sh <test|production> <release-images.env> <commit-sha> <registry-user>}"

case "$deploy_target" in
  test)
    expected_project='gather-lite-test'
    expected_domain='gather-test.imtelak.com'
    deploy_env="${HOME}/.config/gather-lite/test/.env"
    backup_dir="${HOME}/.local/backups/gather-lite-test"
    state_dir="${HOME}/.local/state/gather-lite-test"
    ;;
  production)
    expected_project='gather-lite-pilot'
    expected_domain='gather.imtelak.com'
    deploy_env="${GATHER_PRODUCTION_DEPLOY_ENV_FILE:-/tmp/gather-main-deploy/infra/deploy/.env}"
    backup_dir="${GATHER_PRODUCTION_BACKUP_DIR:-/var/backups/gather-lite}"
    state_dir="${HOME}/.local/state/gather-lite"
    ;;
  *)
    echo 'Deployment target must be exactly test or production.' >&2
    exit 2
    ;;
esac
environment_dir="$(dirname "$deploy_env")"
project="$expected_project"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
deployment_tools_root="$(cd "$script_dir/../.." && pwd)"

[[ "$release_sha" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid release commit SHA.' >&2; exit 2; }
[[ "$project" == "$expected_project" ]] || { echo 'Compose project does not match the deployment target.' >&2; exit 2; }
[[ "$registry_user" =~ ^[A-Za-z0-9_.-]+$ ]] || { echo 'Invalid registry user.' >&2; exit 2; }
[[ -f "$manifest_file" && -r "$manifest_file" ]] || { echo 'Release manifest is missing or unreadable.' >&2; exit 2; }
[[ -f "$deploy_env" && ! -L "$deploy_env" && -r "$deploy_env" && -w "$deploy_env" ]] || {
  echo 'Protected deployment .env is missing, linked, or inaccessible.' >&2
  exit 2
}
[[ "$environment_dir" == /* ]] || { echo 'Deployment environment path must be absolute.' >&2; exit 2; }

env_mode="$(stat -c '%a' "$deploy_env")"
if (( (8#$env_mode & 077) != 0 )); then
  echo 'Protected deployment .env must not be readable or writable by group/other.' >&2
  exit 2
fi

python3 - "$manifest_file" <<'PY'
import re
import sys

path = sys.argv[1]
patterns = {
    "GATHER_API_IMAGE": r"ghcr\.io/ibrahim8ismael/gather-lite-api@sha256:[0-9a-f]{64}",
    "GATHER_WORKER_IMAGE": r"ghcr\.io/ibrahim8ismael/gather-lite-worker@sha256:[0-9a-f]{64}",
    "GATHER_MEDIA_GUARD_IMAGE": r"ghcr\.io/ibrahim8ismael/gather-lite-media-guard@sha256:[0-9a-f]{64}",
    "GATHER_WEB_IMAGE": r"ghcr\.io/ibrahim8ismael/gather-lite-web@sha256:[0-9a-f]{64}",
    "GATHER_WEB_CORE_IMAGE": r"ghcr\.io/ibrahim8ismael/gather-lite-web-core@sha256:[0-9a-f]{64}",
}
values = {}
with open(path, encoding="utf-8") as stream:
    for raw in stream:
        line = raw.rstrip("\r\n")
        if not line or line.lstrip().startswith("#"):
            continue
        key, separator, value = line.partition("=")
        if not separator or key not in patterns or key in values:
            raise SystemExit("Release manifest has an unexpected or duplicate entry.")
        if re.fullmatch(patterns[key], value) is None:
            raise SystemExit("Release manifest contains an invalid image reference.")
        values[key] = value

required = set(patterns)
if set(values) != required:
    raise SystemExit("Release manifest does not contain the expected image set.")
PY

python3 - "$deploy_env" "$deploy_target" "$expected_project" "$expected_domain" "$environment_dir" <<'PY'
import os
import sys

path, target, expected_project, expected_domain, environment_dir = sys.argv[1:]
values = {}
with open(path, encoding="utf-8") as stream:
    for raw in stream:
        line = raw.rstrip("\r\n")
        if not line or line.lstrip().startswith("#"):
            continue
        key, separator, value = line.partition("=")
        if separator and key in {"APP_DOMAIN", "COMPOSE_PROJECT_NAME", "GATHER_DEPLOY_ENV"}:
            if key in values:
                raise SystemExit(f"Duplicate {key} in protected deployment .env.")
            values[key] = value

if values.get("APP_DOMAIN") != expected_domain:
    raise SystemExit("APP_DOMAIN does not match the explicit deployment target.")
if values.get("COMPOSE_PROJECT_NAME", expected_project if target == "production" else None) != expected_project:
    raise SystemExit("COMPOSE_PROJECT_NAME does not match the explicit deployment target.")
if values.get("GATHER_DEPLOY_ENV") != target and not (target == "production" and "GATHER_DEPLOY_ENV" not in values):
    raise SystemExit("GATHER_DEPLOY_ENV does not match the explicit deployment target.")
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

compose_files=(
  "$deployment_tools_root/infra/deploy/compose.yaml"
  "$deployment_tools_root/infra/deploy/compose.media-pilot.yaml"
  "$deployment_tools_root/infra/deploy/compose.mailpit.yaml"
)
for compose_file in "${compose_files[@]}"; do
  [[ -f "$compose_file" ]] || { echo 'A trusted deployment Compose file is missing.' >&2; exit 2; }
done

compose_args=(compose -p "$project" --project-directory "$deployment_tools_root/infra/deploy" --env-file "$deploy_env" --profile media-pilot --profile mailpit --profile mail)
for compose_file in "${compose_files[@]}"; do compose_args+=(-f "$compose_file"); done
compose() { docker "${compose_args[@]}" "$@"; }

wait_healthy() {
  local service="$1"
  local attempts="${2:-60}"
  local id status
  for ((attempt = 0; attempt < attempts; attempt++)); do
    id="$(compose ps -q "$service" 2>/dev/null | head -n 1 || true)"
    if [[ -n "$id" ]]; then
      status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' "$id" 2>/dev/null || true)"
      [[ "$status" == healthy ]] && return 0
      [[ "$status" == unhealthy ]] && return 1
    fi
    sleep 5
  done
  return 1
}

require_service_container() {
  local service="$1"
  local id
  id="$(compose ps -aq "$service" | head -n 1)"
  [[ -n "$id" ]] || { echo "$deploy_target Compose service '$service' is absent; refusing rollout." >&2; return 1; }
}

require_service_container api
require_service_container caddy
require_service_container media-guard

worker_running=()
worker_existing=()
for service in worker worker-mailpit; do
  if [[ -n "$(compose ps -q "$service" | head -n 1)" ]]; then
    worker_running+=("$service")
  fi
  if [[ -n "$(compose ps -aq "$service" | head -n 1)" ]]; then
    worker_existing+=("$service")
  fi
done
if (( ${#worker_running[@]} > 1 )); then
  echo "Both $deploy_target mail workers are running; refusing to change queue consumers." >&2
  exit 2
elif (( ${#worker_running[@]} == 1 )); then
  worker_service="${worker_running[0]}"
elif (( ${#worker_existing[@]} == 1 )); then
  worker_service="${worker_existing[0]}"
else
  echo "Could not determine the active $deploy_target mail worker; refusing to start a second queue consumer." >&2
  exit 2
fi
deploy_services=(api caddy media-guard "$worker_service")

app_domain="$(python3 - "$deploy_env" <<'PY'
import re
import sys

value = None
with open(sys.argv[1], encoding="utf-8") as stream:
    for line in stream:
        if line.startswith("APP_DOMAIN="):
            value = line.partition("=")[2].strip()
            break
if value is None or re.fullmatch(r"[A-Za-z0-9.-]+", value) is None:
    raise SystemExit("APP_DOMAIN is not configured as a hostname.")
print(value)
PY
)"
[[ "$app_domain" == "$expected_domain" ]] || { echo 'APP_DOMAIN no longer matches the deployment target.' >&2; exit 2; }

IFS= read -r registry_token || [[ -n "${registry_token:-}" ]]
[[ -n "${registry_token:-}" ]] || { echo 'Temporary registry credential was not provided.' >&2; exit 2; }
docker_config="$(mktemp -d /tmp/gather-ghcr-auth.XXXXXX)"
chmod 0700 "$docker_config"
export DOCKER_CONFIG="$docker_config"
promotion_applied=false
deployment_verified=false
rollback_attempted=false
cleanup() {
  local status="$?"
  if [[ "$promotion_applied" == true && "$deployment_verified" != true && "$rollback_attempted" != true ]]; then
    rollback || true
  fi
  unset registry_token
  rm -rf -- "$docker_config"
  return "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if ! printf '%s' "$registry_token" | docker login ghcr.io --username "$registry_user" --password-stdin; then
  unset registry_token
  echo "Temporary GHCR authentication failed; $deploy_target was not changed." >&2
  exit 1
fi
unset registry_token

# A successful MongoDB ping does not mean the single-node replica set has
# elected a writable primary. Reconcile this environment's data-plane
# networking, wait for the services, then verify/elect the replica-set
# primary before taking the pre-deploy backup.
if ! compose up -d --no-build --pull never mongo redis-queue; then
  echo "Could not reconcile $deploy_target database and queue services before backup." >&2
  exit 1
fi
for service in mongo redis-queue; do
  if ! wait_healthy "$service"; then
    echo "$deploy_target service '$service' is not healthy before backup." >&2
    exit 1
  fi
done
if ! compose --profile setup run --rm --no-deps --pull never mongo-init; then
  echo "Replica-set primary was not ready for the $deploy_target pre-deploy backup." >&2
  exit 1
fi

install -d -m 0700 "$backup_dir"
umask 077
backup_stamp="$(date -u +%Y%m%dT%H%M%SZ)"
database_backup="$backup_dir/gather-lite-${backup_stamp}-${release_sha:0:12}.archive.gz"
temporary_backup="$database_backup.partial"
if ! compose exec -T mongo mongodump --db gather_lite --archive --gzip > "$temporary_backup"; then
  rm -f -- "$temporary_backup"
  echo "MongoDB pre-deploy $deploy_target backup failed; no application image was changed." >&2
  exit 1
fi
if ! gzip -t "$temporary_backup"; then
  rm -f -- "$temporary_backup"
  echo "MongoDB $deploy_target backup validation failed; no application image was changed." >&2
  exit 1
fi
mv -- "$temporary_backup" "$database_backup"
chmod 0600 "$database_backup"

env_backup="${deploy_env}.pre-${release_sha:0:12}-${backup_stamp}"
cp -p -- "$deploy_env" "$env_backup"
chmod 0600 "$env_backup"

python3 - "$manifest_file" "$deploy_env" "$release_sha" "$deploy_target" <<'PY'
import os
import re
import stat
import sys
import tempfile

manifest_path, env_path, _, _ = sys.argv[1:]
keys = {
    "GATHER_API_IMAGE",
    "GATHER_WORKER_IMAGE",
    "GATHER_MEDIA_GUARD_IMAGE",
    "GATHER_WEB_IMAGE",
    "GATHER_WEB_CORE_IMAGE",
    "GATHER_RELEASE_SHA",
    "GATHER_DEPLOY_ENV",
}
updates = {}
with open(manifest_path, encoding="utf-8") as stream:
    for raw in stream:
        line = raw.rstrip("\r\n")
        if not line or line.lstrip().startswith("#"):
            continue
        key, _, value = line.partition("=")
        if key in keys:
            if key in updates:
                raise SystemExit("Duplicate image key in release manifest.")
            updates[key] = value
images = keys - {"GATHER_RELEASE_SHA", "GATHER_DEPLOY_ENV"}
if set(updates) != images:
    raise SystemExit("Release manifest is missing an application image reference.")
updates["GATHER_RELEASE_SHA"] = sys.argv[3]
updates["GATHER_DEPLOY_ENV"] = sys.argv[4]

mode = stat.S_IMODE(os.stat(env_path, follow_symlinks=False).st_mode)
with open(env_path, encoding="utf-8", newline="") as stream:
    lines = stream.readlines()
counts = {key: 0 for key in keys}
updated = []
for line in lines:
    body = line.rstrip("\r\n")
    ending = line[len(body):]
    key, separator, _ = body.partition("=")
    if separator and key in keys:
        counts[key] += 1
        if counts[key] > 1:
            raise SystemExit("Duplicate managed key in protected .env.")
        updated.append(f"{key}={updates[key]}{ending}")
    else:
        updated.append(line)
for key in sorted(keys):
    if counts[key] == 0:
        if updated and not updated[-1].endswith(("\n", "\r")):
            updated[-1] += "\n"
        updated.append(f"{key}={updates[key]}\n")

directory = os.path.dirname(env_path)
fd, temporary = tempfile.mkstemp(prefix=".gather-env-", dir=directory, text=True)
try:
    with os.fdopen(fd, "w", encoding="utf-8", newline="") as stream:
        stream.writelines(updated)
        stream.flush()
        os.fsync(stream.fileno())
    os.chmod(temporary, mode)
    os.replace(temporary, env_path)
finally:
    if os.path.exists(temporary):
        os.unlink(temporary)
PY
promotion_applied=true

rollback() {
  rollback_attempted=true
  echo "The $deploy_target deployment failed verification; restoring its previous image references and restarting only its services." >&2
  cp -p -- "$env_backup" "$deploy_env"
  if compose up -d --no-build --pull never "${deploy_services[@]}" \
    && wait_healthy api 60 \
    && compose restart media-guard \
    && wait_healthy media-guard 60 \
    && wait_healthy caddy 60; then
    echo 'Application rollback completed; persistent database and queue data were retained.' >&2
  else
    echo 'Automatic application rollback did not pass health checks; inspect the recorded previous image references and service logs.' >&2
  fi
}

verify_public_release() {
  local payload headers
  payload="$(curl --fail --silent --show-error --max-time 15 "https://${app_domain}/api/health/live")" || return 1
  python3 - "$payload" "$release_sha" "$deploy_target" <<'PY' || return 1
import json
import sys

payload, expected_sha, expected_env = sys.argv[1:]
try:
    result = json.loads(payload)
except json.JSONDecodeError:
    raise SystemExit(1)
if result.get("status") != "ok" or result.get("releaseSha") != expected_sha or result.get("deployEnv") != expected_env:
    raise SystemExit(1)
PY
  headers="$(curl --fail --silent --show-error --max-time 15 --head "https://${app_domain}/")" || return 1
  python3 - "$headers" "$release_sha" "$deploy_target" <<'PY'
import sys

headers, expected_sha, expected_env = sys.argv[1:]
values = {}
for line in headers.splitlines():
    key, separator, value = line.partition(":")
    if separator:
        values[key.lower().strip()] = value.strip()
if values.get("x-gather-release-sha") != expected_sha or values.get("x-gather-deploy-env") != expected_env:
    raise SystemExit(1)
PY
}

if ! compose pull "${deploy_services[@]}"; then
  rollback
  exit 1
fi
for image_key in GATHER_API_IMAGE GATHER_WORKER_IMAGE GATHER_MEDIA_GUARD_IMAGE GATHER_WEB_IMAGE GATHER_WEB_CORE_IMAGE; do
  image_ref="$(python3 - "$deploy_env" "$image_key" <<'PY'
import sys

path, requested = sys.argv[1:]
values = []
with open(path, encoding="utf-8") as stream:
    for line in stream:
        key, separator, value = line.rstrip("\r\n").partition("=")
        if separator and key == requested:
            values.append(value)
if len(values) != 1:
    raise SystemExit("Deployment image reference is missing or duplicated.")
print(values[0])
PY
  )"
  docker pull "$image_ref" >/dev/null
  image_revision="$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$image_ref")"
  if [[ "$image_revision" != "$release_sha" ]]; then
    echo "Image $image_key was not built from the CI-verified commit." >&2
    rollback
    exit 1
  fi
done
if ! compose --profile setup run --rm --no-deps --pull never indexes; then
  echo 'Index provisioning failed before the updated API was started.' >&2
  rollback
  exit 1
fi
if ! compose up -d --no-build --pull never "${deploy_services[@]}"; then
  rollback
  exit 1
fi
if ! wait_healthy api 60 || ! compose restart media-guard || ! wait_healthy media-guard 60 \
  || ! wait_healthy caddy 60; then
  rollback
  exit 1
fi

public_ok=false
for attempt in {1..6}; do
  if verify_public_release; then
    public_ok=true
    break
  fi
  sleep 5
done
if [[ "$public_ok" != true ]]; then
  rollback
  exit 1
fi
deployment_verified=true

if install -d -m 0700 "$state_dir" \
  && printf '%s\n' "$release_sha" > "$state_dir/last-successful-sha.tmp" \
  && chmod 0600 "$state_dir/last-successful-sha.tmp" \
  && mv -- "$state_dir/last-successful-sha.tmp" "$state_dir/last-successful-sha"; then
  :
else
  echo 'Warning: deployment succeeded but the local release marker could not be saved.' >&2
fi
echo "$deploy_target rollout verified for ${release_sha}; MongoDB backup: ${database_backup}"
