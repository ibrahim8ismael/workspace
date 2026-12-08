#!/usr/bin/env bash
set -Eeuo pipefail

target="${1:?usage: enable-media-host.sh <test|production> <absolute-environment/.env> [acme-email] [backup-directory]}"
env_file="${2:?usage: enable-media-host.sh <test|production> <absolute-environment/.env> [acme-email] [backup-directory]}"
acme_email="${3:-}"

case "$target" in
  test)
    expected_domain='gather-test.imtelak.com'
    expected_project='gather-lite-test'
    expected_web_port='18444'
    expected_guard_port='18887'
    expected_media_tcp='17961'
    expected_rtc_udp_start='17962'
    expected_rtc_udp_end='17969'
    expected_turn_udp='17970'
    expected_relay_udp_start='17971'
    expected_relay_udp_end='18034'
    source_name='gather-test.imtelak.com.nginx.conf'
    trusted_ca='/etc/nginx/ssl/gather-lite-test-caddy-root.pem'
    backup_dir="${4:-/var/backups/gather-lite-test}"
    ;;
  production)
    expected_domain='gather.imtelak.com'
    expected_project='gather-lite-pilot'
    expected_web_port='18443'
    expected_guard_port='18885'
    expected_media_tcp='17881'
    expected_rtc_udp_start='17882'
    expected_rtc_udp_end='17889'
    expected_turn_udp='17890'
    expected_relay_udp_start='17891'
    expected_relay_udp_end='17954'
    source_name='gather.imtelak.com.nginx.conf'
    trusted_ca='/etc/nginx/ssl/gather-lite-caddy-root.pem'
    backup_dir="${4:-/var/backups/gather-lite}"
    ;;
  *)
    echo 'Target must be exactly test or production.' >&2
    exit 2
    ;;
esac

script_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

[[ "$env_file" == /* && -f "$env_file" && ! -L "$env_file" ]] || {
  echo 'Deployment .env must be an absolute regular file, not a symbolic link.' >&2
  exit 2
}
[[ "$backup_dir" == /* ]] || { echo 'Backup directory must be absolute.' >&2; exit 2; }
mode="$(stat -c '%a' "$env_file")"
if (( (8#$mode & 077) != 0 )); then
  echo 'Deployment .env must not be readable or writable by group/other.' >&2
  exit 2
fi

read_env() {
  python3 - "$env_file" "$1" <<'PY'
import sys

path, requested = sys.argv[1:]
values = []
with open(path, encoding="utf-8") as stream:
    for raw in stream:
        key, separator, value = raw.rstrip("\r\n").partition("=")
        if separator and key == requested:
            values.append(value)
if len(values) > 1:
    raise SystemExit(f"Duplicate {requested} in deployment .env.")
print(values[0] if values else "")
PY
}

python3 - "$env_file" "$target" "$expected_domain" "$expected_project" <<'PY'
import sys

path, target, domain, project = sys.argv[1:]
values = {}
with open(path, encoding="utf-8") as stream:
    for raw in stream:
        key, separator, value = raw.rstrip("\r\n").partition("=")
        if separator and key in {"APP_DOMAIN", "COMPOSE_PROJECT_NAME", "GATHER_DEPLOY_ENV"}:
            if key in values:
                raise SystemExit(f"Duplicate {key} in deployment configuration.")
            values[key] = value
if values.get("APP_DOMAIN") != domain or values.get("COMPOSE_PROJECT_NAME", project if target == "production" else None) != project:
    raise SystemExit("The domain or Compose project does not match the selected host target.")
if values.get("GATHER_DEPLOY_ENV") != target and not (target == "production" and "GATHER_DEPLOY_ENV" not in values):
    raise SystemExit("GATHER_DEPLOY_ENV does not match the selected host target.")
PY

for pair in \
  "GATHER_WEB_BIND_PORT:$expected_web_port" \
  "MEDIA_GUARD_BIND_PORT:$expected_guard_port" \
  "MEDIA_RTC_TCP_PORT:$expected_media_tcp" \
  "MEDIA_RTC_UDP_START:$expected_rtc_udp_start" \
  "MEDIA_RTC_UDP_END:$expected_rtc_udp_end" \
  "MEDIA_TURN_UDP_PORT:$expected_turn_udp" \
  "MEDIA_RELAY_UDP_START:$expected_relay_udp_start" \
  "MEDIA_RELAY_UDP_END:$expected_relay_udp_end"; do
  key="${pair%%:*}"
  expected="${pair#*:}"
  actual="$(read_env "$key")"
  if [[ -z "$actual" && "$target" == production ]]; then actual="$expected"; fi
  [[ "$actual" == "$expected" ]] || {
    echo "$key does not match the isolated allowlisted host assignment for $target." >&2
    exit 2
  }
done

source_file="$script_root/infra/deploy/$source_name"
target_file="/etc/nginx/sites-available/$expected_domain"
enabled_file="/etc/nginx/sites-enabled/$expected_domain"
[[ -f "$source_file" ]] || { echo 'Trusted Nginx site configuration is missing.' >&2; exit 2; }
install -d -m 0700 "$backup_dir"

if [[ "$target" == test ]]; then
  public_ip="$(read_env MEDIA_PUBLIC_IP)"
  python3 - "$public_ip" "$acme_email" <<'PY'
import ipaddress
import re
import sys
try:
    address = ipaddress.IPv4Address(sys.argv[1])
except ipaddress.AddressValueError:
    raise SystemExit("Test MEDIA_PUBLIC_IP must be a public IPv4 address.")
if not address.is_global:
    raise SystemExit("Test MEDIA_PUBLIC_IP must be a public IPv4 address.")
if re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", sys.argv[2]) is None:
    raise SystemExit("A valid ACME contact email is required for the Test certificate.")
PY
  dns_ipv4="$(getent ahostsv4 "$expected_domain" | awk '{print $1}' | sort -u || true)"
  [[ "$dns_ipv4" == "$public_ip" ]] || {
    echo "Test A records must resolve to MEDIA_PUBLIC_IP ($public_ip); found: ${dns_ipv4:-none}." >&2
    exit 2
  }
  raw_dns_ipv6="$(getent ahostsv6 "$expected_domain" | awk '{print $1}' | sort -u || true)"
  dns_ipv6="$(printf '%s\n' "$raw_dns_ipv6" | python3 "$script_root/infra/deploy/normalize-ipv6-addresses.py")"
  if [[ -n "$dns_ipv6" ]]; then
    host_ipv6="$(ip -6 -o addr show scope global | awk '{split($4, address, "/"); print address[1]}' | sort -u)"
    if ! ip -6 route show default | grep -q '^default '; then
      echo 'Test has an AAAA record, but the host has no IPv6 default route.' >&2
      exit 2
    fi
    python3 - "$dns_ipv6" "$host_ipv6" <<'PY'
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
fi

[[ -s "/etc/letsencrypt/live/$expected_domain/fullchain.pem" \
  && -s "/etc/letsencrypt/live/$expected_domain/privkey.pem" ]] || {
  [[ "$target" == test ]] || { echo 'Production certificate is missing; refusing host configuration.' >&2; exit 2; }
  command -v certbot >/dev/null || { echo 'Certbot is required to issue the separate Test certificate.' >&2; exit 2; }
  install -d -m 0755 /var/www/letsencrypt/.well-known/acme-challenge

  if [[ -e "$target_file" && -L "$target_file" ]]; then
    echo 'Test Nginx site file must not be a symbolic link.' >&2
    exit 2
  fi
  if [[ -e "$enabled_file" && ! -L "$enabled_file" ]]; then
    echo 'Test Nginx enabled site must be a symbolic link to its allowlisted site file.' >&2
    exit 2
  fi
  if [[ -L "$enabled_file" && "$(readlink -f "$enabled_file")" != "$target_file" ]]; then
    echo 'An existing Nginx site already claims the Test domain; refusing to replace it.' >&2
    exit 2
  fi

  challenge_backup=""
  original_exists=false
  created_link=false
  if [[ -f "$target_file" ]]; then
    challenge_backup="$backup_dir/$expected_domain.nginx-before-acme.$(date -u +%Y%m%dT%H%M%SZ).conf"
    install -m 0600 "$target_file" "$challenge_backup"
    original_exists=true
  fi
  restore_challenge_site() {
    if [[ -n "$challenge_backup" && -f "$challenge_backup" ]]; then
      install -m 0644 "$challenge_backup" "$target_file"
    elif [[ "$original_exists" != true ]]; then
      rm -f -- "$target_file"
    fi
    if [[ "$created_link" == true ]]; then rm -f -- "$enabled_file"; fi
    nginx -t >/dev/null 2>&1 && systemctl reload nginx || true
  }
  challenge_config="$(mktemp /etc/nginx/sites-available/.gather-test-acme.XXXXXX)"
  cat > "$challenge_config" <<'NGINX'
server {
    listen 80;
    listen [::]:80;
    server_name gather-test.imtelak.com;
    location ^~ /.well-known/acme-challenge/ {
        root /var/www/letsencrypt;
        default_type "text/plain";
        try_files $uri =404;
    }
    location / { return 404; }
}
NGINX
  install -m 0644 "$challenge_config" "$target_file"
  rm -f -- "$challenge_config"
  if [[ ! -e "$enabled_file" ]]; then
    ln -s "$target_file" "$enabled_file"
    created_link=true
  fi
  if ! nginx -t || ! systemctl reload nginx; then
    restore_challenge_site
    echo 'Could not install the temporary Test ACME challenge site; restored its prior Nginx configuration.' >&2
    exit 1
  fi
  if ! certbot certonly --webroot --webroot-path /var/www/letsencrypt \
    --non-interactive --agree-tos --email "$acme_email" --cert-name "$expected_domain" \
    -d "$expected_domain"; then
    restore_challenge_site
    echo 'ACME issuance failed; restored the previous Test Nginx configuration.' >&2
    exit 1
  fi
}

openssl x509 -in "/etc/letsencrypt/live/$expected_domain/fullchain.pem" -noout >/dev/null
[[ -s "/etc/letsencrypt/live/$expected_domain/privkey.pem" ]] || {
  echo 'The issued TLS private-key file is missing.' >&2
  exit 2
}

if [[ "$target" == test ]]; then
  container_id="$(docker ps -q --filter "label=com.docker.compose.project=$expected_project" --filter 'label=com.docker.compose.service=caddy' | head -n 1)"
  [[ -n "$container_id" ]] || { echo 'The Test Caddy container must be running to export its independent internal CA.' >&2; exit 2; }
  install -d -m 0755 /etc/nginx/ssl
  ca_temporary="$(mktemp /etc/nginx/ssl/.gather-lite-test-ca.XXXXXX)"
  trap 'rm -f -- "$ca_temporary"' EXIT HUP INT TERM
  docker cp "$container_id:/data/caddy/pki/authorities/local/root.crt" "$ca_temporary" >/dev/null
  openssl x509 -in "$ca_temporary" -noout >/dev/null
  install -m 0644 "$ca_temporary" "$trusted_ca"
  rm -f -- "$ca_temporary"
  trap - EXIT HUP INT TERM
fi
[[ -s "$trusted_ca" ]] || { echo 'The target Caddy CA trust file is missing.' >&2; exit 2; }

if [[ -e "$target_file" && -L "$target_file" ]]; then
  echo 'Nginx site file must not be a symbolic link.' >&2
  exit 2
fi
if [[ -e "$enabled_file" && ! -L "$enabled_file" ]]; then
  echo 'Nginx enabled site must be a symbolic link to its allowlisted site file.' >&2
  exit 2
fi
if [[ -L "$enabled_file" && "$(readlink -f "$enabled_file")" != "$target_file" ]]; then
  echo 'An existing Nginx site already claims this deployment domain; refusing to replace it.' >&2
  exit 2
fi

backup=""
if [[ -f "$target_file" ]]; then
  backup="$backup_dir/$expected_domain.nginx.$(date -u +%Y%m%dT%H%M%SZ).conf"
  install -m 0600 "$target_file" "$backup"
fi
install -m 0644 "$source_file" "$target_file"
created_link=false
if [[ ! -e "$enabled_file" ]]; then
  ln -s "$target_file" "$enabled_file"
  created_link=true
fi

restore_config() {
  if [[ -n "$backup" && -f "$backup" ]]; then
    install -m 0644 "$backup" "$target_file"
  else
    rm -f -- "$target_file"
  fi
  if [[ "$created_link" == true ]]; then rm -f -- "$enabled_file"; fi
  nginx -t >/dev/null 2>&1 && systemctl reload nginx || true
}

if [[ "$target" == test ]]; then
  ufw allow "$expected_media_tcp/tcp"
  ufw allow "$expected_rtc_udp_start:$expected_rtc_udp_end/udp"
  ufw allow "$expected_turn_udp/udp"
  ufw allow "$expected_relay_udp_start:$expected_relay_udp_end/udp"
fi
if ! nginx -t || ! systemctl reload nginx; then
  restore_config
  echo "Nginx validation or reload failed; restored the previous $target virtual host." >&2
  exit 1
fi
echo "$target HTTPS, /rtc proxy, Caddy CA trust, and isolated media ports are configured."
