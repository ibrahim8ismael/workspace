#!/usr/bin/env bash
set -Eeuo pipefail

manifest_file="${1:?usage: bootstrap-test.sh <release-images.env> <commit-sha> <registry-user> <public-ipv4> <acme-email>}"
release_sha="${2:?usage: bootstrap-test.sh <release-images.env> <commit-sha> <registry-user> <public-ipv4> <acme-email>}"
registry_user="${3:?usage: bootstrap-test.sh <release-images.env> <commit-sha> <registry-user> <public-ipv4> <acme-email>}"
public_ip="${4:?usage: bootstrap-test.sh <release-images.env> <commit-sha> <registry-user> <public-ipv4> <acme-email>}"
acme_email="${5:?usage: bootstrap-test.sh <release-images.env> <commit-sha> <registry-user> <public-ipv4> <acme-email>}"
[[ "$release_sha" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid release commit SHA.' >&2; exit 2; }
[[ "$registry_user" =~ ^[A-Za-z0-9_.-]+$ ]] || { echo 'Invalid registry user.' >&2; exit 2; }
python3 - "$acme_email" <<'PY'
import re
import sys
if re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", sys.argv[1]) is None:
    raise SystemExit("A valid ACME contact email is required for the Test certificate.")
PY

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
deployment_tools_root="$(cd "$script_dir/../.." && pwd)"
environment_dir="${HOME}/.config/gather-lite/test"
deploy_env="$environment_dir/.env"
backup_dir="${HOME}/.local/backups/gather-lite-test"
state_dir="${HOME}/.local/state/gather-lite-test"
expected_domain='gather-test.imtelak.com'
expected_project='gather-lite-test'
node_runtime_image='node:24.18.0-bookworm-slim@sha256:6f7b03f7c2c8e2e784dcf9295400527b9b1270fd37b7e9a7285cf83b6951452d'

run_deployment_node() {
  docker run --rm --network none --read-only \
    --tmpfs /tmp:rw,noexec,nosuid,size=16m \
    --cap-drop ALL --security-opt no-new-privileges:true \
    --user "$(id -u):$(id -g)" \
    --mount "type=bind,src=$deployment_tools_root/infra/deploy,dst=$deployment_tools_root/infra/deploy,readonly" \
    --mount "type=bind,src=$environment_dir,dst=$environment_dir" \
    "$node_runtime_image" node "$@"
}

python3 - "$manifest_file" "$release_sha" "$public_ip" <<'PY'
import ipaddress
import re
import sys

path, sha, public_ip = sys.argv[1:]
if re.fullmatch(r"[0-9a-f]{40}", sha) is None:
    raise SystemExit("Invalid release commit SHA.")
try:
    address = ipaddress.IPv4Address(public_ip)
except ipaddress.AddressValueError:
    raise SystemExit("The Test media host must be an IPv4 address.")
if not address.is_global:
    raise SystemExit("The Test media host must use its public IPv4 address.")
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
            raise SystemExit("Release manifest contains an invalid digest-pinned image.")
        values[key] = value
if set(values) != set(patterns):
    raise SystemExit("Release manifest does not contain all five expected images.")
PY

resolved_v4="$(getent ahostsv4 "$expected_domain" | awk '{print $1}' | sort -u || true)"
if [[ "$resolved_v4" != "$public_ip" ]]; then
  echo "Test DNS A records must resolve only to the configured host IPv4 ($public_ip); found: ${resolved_v4:-none}." >&2
  exit 2
fi
raw_resolved_v6="$(getent ahostsv6 "$expected_domain" | awk '{print $1}' | sort -u || true)"
resolved_v6="$(printf '%s\n' "$raw_resolved_v6" | python3 "$deployment_tools_root/infra/deploy/normalize-ipv6-addresses.py")"
if [[ -n "$resolved_v6" ]]; then
  host_v6="$(ip -6 -o addr show scope global | awk '{split($4, address, "/"); print address[1]}' | sort -u)"
  if ! ip -6 route show default | grep -q '^default '; then
    echo 'Test DNS has an AAAA record, but the host has no IPv6 default route.' >&2
    exit 2
  fi
  python3 - "$resolved_v6" "$host_v6" <<'PY'
import ipaddress
import sys

resolved = set(filter(None, sys.argv[1].splitlines()))
assigned = set(filter(None, sys.argv[2].splitlines()))
try:
    valid = resolved and resolved == assigned and all(ipaddress.IPv6Address(value).is_global for value in resolved)
except ipaddress.AddressValueError:
    valid = False
if not valid:
    raise SystemExit("Test AAAA records must resolve only to global IPv6 addresses assigned to this host.")
PY
fi

if [[ -L "$environment_dir" ]]; then
  echo 'Test environment directory must not be a symbolic link.' >&2
  exit 2
fi
if [[ ! -e "$deploy_env" && ! -L "$deploy_env" \
  && ! -e "$environment_dir/api.env" && ! -L "$environment_dir/api.env" \
  && ! -e "$environment_dir/worker.env" && ! -L "$environment_dir/worker.env" ]]; then
  docker info >/dev/null
  existing_containers="$(docker ps -aq --filter "label=com.docker.compose.project=$expected_project")"
  existing_volumes="$(docker volume ls -q --filter "label=com.docker.compose.project=$expected_project")"
  existing_networks="$(docker network ls -q --filter "label=com.docker.compose.project=$expected_project")"
  if [[ -n "$existing_containers$existing_volumes$existing_networks" ]]; then
    echo 'Test Docker resources already exist without their protected environment files; refusing to attach newly generated credentials to existing data.' >&2
    exit 2
  fi
fi

mkdir -p "$environment_dir"
chmod 0700 "$environment_dir"
if [[ ! -e "$deploy_env" && ! -e "$environment_dir/api.env" && ! -e "$environment_dir/worker.env" ]]; then
  docker pull "$node_runtime_image" >/dev/null
  run_deployment_node "$deployment_tools_root/infra/deploy/init-env.mjs" test "$expected_domain" "$environment_dir"
  run_deployment_node "$deployment_tools_root/infra/deploy/init-media-env.mjs" test "$deploy_env" "$public_ip"
elif [[ ! -f "$deploy_env" || ! -f "$environment_dir/api.env" || ! -f "$environment_dir/worker.env" ]]; then
  echo 'Test environment files are only partially initialized; refusing to overwrite them.' >&2
  exit 2
fi

python3 - "$deploy_env" "$environment_dir/api.env" "$environment_dir/worker.env" "$expected_domain" "$expected_project" "$environment_dir" "$public_ip" <<'PY'
import os
import sys

env_path, api_path, worker_path, domain, project, environment_dir, public_ip = sys.argv[1:]
for path in (env_path, api_path, worker_path):
    if os.path.islink(path) or not os.path.isfile(path):
        raise SystemExit("Test environment file is missing or is a symbolic link.")
    if os.stat(path).st_mode & 0o077:
        raise SystemExit("Test environment files must have mode 0600 or stricter.")
values = {}
with open(env_path, encoding="utf-8") as stream:
    for line in stream:
        key, separator, value = line.rstrip("\r\n").partition("=")
        if separator and key in {
            "APP_DOMAIN", "COMPOSE_PROJECT_NAME", "GATHER_DEPLOY_ENV", "LIVEKIT_URL",
            "MEDIA_PUBLIC_IP", "GATHER_API_ENV_FILE", "GATHER_WORKER_ENV_FILE",
        }:
            if key in values:
                raise SystemExit("Duplicate Test routing configuration.")
            values[key] = value
if values.get("APP_DOMAIN") != domain or values.get("COMPOSE_PROJECT_NAME") != project:
    raise SystemExit("Test domain and Compose project do not match the allowlisted target.")
if values.get("GATHER_DEPLOY_ENV") != "test" or values.get("LIVEKIT_URL") != f"wss://{domain}":
    raise SystemExit("Test deployment marker or LiveKit origin is not configured correctly.")
if values.get("MEDIA_PUBLIC_IP") != public_ip:
    raise SystemExit("Test media public address does not match the requested host address.")
for key, expected in (
    ("GATHER_API_ENV_FILE", api_path),
    ("GATHER_WORKER_ENV_FILE", worker_path),
):
    configured = values.get(key)
    if not configured or os.path.realpath(configured) != os.path.realpath(expected):
        raise SystemExit(f"{key} must point to the matching Test environment file.")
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
compose_args=(compose -p "$expected_project" --project-directory "$deployment_tools_root/infra/deploy" --env-file "$deploy_env" --profile setup --profile media-pilot --profile mailpit --profile mail)
for compose_file in "${compose_files[@]}"; do compose_args+=(-f "$compose_file"); done
compose() { docker "${compose_args[@]}" "$@"; }

wait_healthy() {
  local service="$1" attempts="${2:-60}" id status
  for ((attempt = 0; attempt < attempts; attempt++)); do
    id="$(compose ps -q "$service" | head -n 1)"
    if [[ -n "$id" ]]; then
      status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' "$id" 2>/dev/null || true)"
      [[ "$status" == healthy ]] && return 0
      [[ "$status" == unhealthy ]] && return 1
    fi
    sleep 5
  done
  return 1
}

IFS= read -r registry_token || [[ -n "${registry_token:-}" ]]
[[ -n "${registry_token:-}" ]] || { echo 'Temporary registry credential was not provided.' >&2; exit 1; }
docker_config="$(mktemp -d /tmp/gather-test-ghcr-auth.XXXXXX)"
chmod 0700 "$docker_config"
export DOCKER_CONFIG="$docker_config"
cleanup() { unset registry_token; rm -rf -- "$docker_config"; }
trap cleanup EXIT
if ! printf '%s' "$registry_token" | docker login ghcr.io --username "$registry_user" --password-stdin; then
  unset registry_token
  echo 'Temporary GHCR authentication failed; Test was not changed.' >&2
  exit 1
fi
unset registry_token

python3 - "$manifest_file" <<'PY' | while IFS='=' read -r key image; do
import sys
with open(sys.argv[1], encoding="utf-8") as stream:
    for raw in stream:
        line = raw.rstrip("\r\n")
        if line and not line.lstrip().startswith("#"):
            print(line)
PY
  docker pull "$image" >/dev/null
  image_revision="$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$image")"
  if [[ "$image_revision" != "$release_sha" ]]; then
    echo "Image $key was not built from the requested CI commit." >&2
    exit 1
  fi
done

if [[ -n "$(compose ps -q mongo | head -n 1)" ]]; then
  bash "$deployment_tools_root/infra/deploy/backup.sh" test "$environment_dir" "$backup_dir"
fi
install -d -m 0700 "$backup_dir"
python3 - "$manifest_file" "$deploy_env" "$release_sha" <<'PY'
import os
import stat
import sys
import tempfile

manifest_path, env_path, sha = sys.argv[1:]
managed = {"GATHER_API_IMAGE", "GATHER_WORKER_IMAGE", "GATHER_MEDIA_GUARD_IMAGE", "GATHER_WEB_IMAGE", "GATHER_WEB_CORE_IMAGE"}
updates = {}
with open(manifest_path, encoding="utf-8") as stream:
    for raw in stream:
        line = raw.rstrip("\r\n")
        if not line or line.lstrip().startswith("#"):
            continue
        key, _, value = line.partition("=")
        if key in managed:
            updates[key] = value
if set(updates) != managed:
    raise SystemExit("Release manifest is missing an application image.")
updates["GATHER_RELEASE_SHA"] = sha
updates["GATHER_DEPLOY_ENV"] = "test"
managed |= {"GATHER_RELEASE_SHA", "GATHER_DEPLOY_ENV"}
with open(env_path, encoding="utf-8", newline="") as stream:
    lines = stream.readlines()
counts = {key: 0 for key in managed}
output = []
for line in lines:
    body = line.rstrip("\r\n")
    ending = line[len(body):]
    key, separator, _ = body.partition("=")
    if separator and key in managed:
        counts[key] += 1
        if counts[key] > 1:
            raise SystemExit("Duplicate managed setting in Test environment file.")
        output.append(f"{key}={updates[key]}{ending}")
    else:
        output.append(line)
for key in sorted(managed):
    if counts[key] == 0:
        if output and not output[-1].endswith(("\n", "\r")):
            output[-1] += "\n"
        output.append(f"{key}={updates[key]}\n")
fd, temporary = tempfile.mkstemp(prefix=".gather-test-env-", dir=os.path.dirname(env_path), text=True)
try:
    with os.fdopen(fd, "w", encoding="utf-8", newline="") as stream:
        stream.writelines(output)
        stream.flush()
        os.fsync(stream.fileno())
    os.chmod(temporary, stat.S_IMODE(os.stat(env_path, follow_symlinks=False).st_mode))
    os.replace(temporary, env_path)
finally:
    if os.path.exists(temporary):
        os.unlink(temporary)
PY

compose config --quiet
if ! compose pull mongo redis-queue mailpit api caddy media-livekit media-guard media-state-init worker-mailpit; then
  echo 'A Test image could not be pulled; persistent Test volumes were left untouched.' >&2
  exit 1
fi
compose up -d mongo redis-queue
for service in mongo redis-queue; do
  if ! wait_healthy "$service"; then
    echo "Test bootstrap could not start '$service' before database setup. Persistent Test data was left untouched." >&2
    exit 1
  fi
done
compose --profile setup run --rm --no-deps --pull never mongo-init
compose --profile setup run --rm --no-deps --pull never indexes
compose --profile setup run --rm --no-deps --pull never caddy-data-init
compose up -d mongo redis-queue mailpit media-livekit media-guard api caddy worker-mailpit

for service in api media-guard caddy mailpit; do
  if ! wait_healthy "$service"; then
    echo "Test bootstrap started the project but '$service' did not become healthy. Data was retained for diagnosis." >&2
    exit 1
  fi
done

sudo -n bash "$deployment_tools_root/infra/deploy/enable-media-host.sh" \
  test "$deploy_env" "$acme_email" "$backup_dir"

verify_public_release() {
  local payload headers
  payload="$(curl --fail --silent --show-error --max-time 15 "https://${expected_domain}/api/health/live")" || return 1
  python3 - "$payload" "$release_sha" <<'PY' || return 1
import json
import sys
try:
    result = json.loads(sys.argv[1])
except json.JSONDecodeError:
    raise SystemExit(1)
if result.get("status") != "ok" or result.get("releaseSha") != sys.argv[2] or result.get("deployEnv") != "test":
    raise SystemExit(1)
PY
  headers="$(curl --fail --silent --show-error --max-time 15 --head "https://${expected_domain}/")" || return 1
  python3 - "$headers" "$release_sha" <<'PY'
import sys
values = {}
for line in sys.argv[1].splitlines():
    key, separator, value = line.partition(":")
    if separator:
        values[key.lower().strip()] = value.strip()
if values.get("x-gather-release-sha") != sys.argv[2] or values.get("x-gather-deploy-env") != "test":
    raise SystemExit(1)
PY
}

public_ok=false
for attempt in {1..6}; do
  if verify_public_release; then public_ok=true; break; fi
  sleep 5
done
if [[ "$public_ok" != true ]]; then
  echo 'Test containers are healthy, but public HTTPS did not serve the requested release identity. Test data and containers were retained; finish DNS/TLS/reverse-proxy setup and rerun.' >&2
  exit 1
fi

install -d -m 0700 "$state_dir"
printf '%s\n' "$release_sha" > "$state_dir/last-successful-sha.tmp"
chmod 0600 "$state_dir/last-successful-sha.tmp"
mv -- "$state_dir/last-successful-sha.tmp" "$state_dir/last-successful-sha"
echo "Test bootstrap verified $release_sha; no Production resources were used."
