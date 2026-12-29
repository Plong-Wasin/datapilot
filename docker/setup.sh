#!/bin/sh
# Writes .env at the repository root with generated secrets. It never overwrites an existing file.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
target="$root/.env"

if [ -e "$target" ] || [ -L "$target" ]; then
  echo "$target already exists and was left as it is."
  exit 0
fi

# Hexadecimal, so that a password can stand in a URL as it is.
hex() { head -c "$1" /dev/urandom | od -An -v -tx1 | tr -d ' \n'; }
key() { head -c "$1" /dev/urandom | base64 | tr -d '\n'; }

postgres=$(hex 24)
mssql="Dp1-$(hex 24)"
auth=$(key 48)
encryption=$(key 32)
sample_admin=$(hex 24)
sample=$(hex 24)

umask 077
# noclobber: a file that appeared since the check above is not overwritten either.
set -C
{
  sed \
    -e "s|datapilot-dev-only|$postgres|g" \
    -e "s|Datapilot_Dev_Only1|$mssql|g" \
    -e "s|^BETTER_AUTH_SECRET=.*|BETTER_AUTH_SECRET=$auth|" \
    -e "s|^ENCRYPTION_KEY=.*|ENCRYPTION_KEY=$encryption|" \
    -e "s|^# Copy to .env.*|# Written by docker/setup.sh. Keep it: saved passwords need ENCRYPTION_KEY.|" \
    "$root/.env.example"
  printf '\n# The sample shop database. Compose reads this line, so that "up" starts it and "down -v"\n'
  printf '# removes it. Delete the line to run without the sample.\n'
  printf 'COMPOSE_PROFILES=sample\n'
  printf 'SAMPLE_DB_ADMIN_PASSWORD=%s\n' "$sample_admin"
  printf '# Password of the read-only user shop_reader\n'
  printf 'SAMPLE_DB_PASSWORD=%s\n' "$sample"
  printf '# Offers "Try with a sample shop". Delete it together with COMPOSE_PROFILES.\n'
  printf 'SAMPLE_DATA_SOURCE_URL=postgres://shop_reader:%s@sample-db:5432/shop?sslmode=disable\n' "$sample"
} >"$target"

echo "Wrote $target"
