#!/bin/sh
# The built images run as non-root, and neither their history nor their files hold a secret of .env.
set -eu
cd "$(dirname "$0")/.."

secrets=$(sed -n 's/^\(POSTGRES_PASSWORD\|MSSQL_SA_PASSWORD\|BETTER_AUTH_SECRET\|ENCRYPTION_KEY\|SAMPLE_DB_ADMIN_PASSWORD\|SAMPLE_DB_PASSWORD\)=//p' .env)
[ -n "$secrets" ] || { echo "no secrets found in .env" >&2; exit 1; }

failed=0
for service in migrate api worker web sql-parser; do
  image=$(docker compose images -q "$service" | head -n 1)
  [ -n "$image" ] || { echo "FAIL $service: no image, start the stack first" >&2; exit 1; }
  user=$(docker image inspect --format '{{.Config.User}}' "$image")
  case "$user" in
    "" | root | 0 | 0:*) echo "FAIL $service runs as root"; failed=1 ;;
    *) echo "ok   $service runs as $user" ;;
  esac
  history=$(docker history --no-trunc --format '{{.CreatedBy}}' "$image")
  if printf '%s\n' "$history" | grep -qF -e "$secrets"; then
    echo "FAIL $service: docker history shows a secret"; failed=1
  else
    echo "ok   $service: docker history shows no secret"
  fi
done

for service in api worker web; do
  if docker compose exec -T "$service" sh -c 'find /app -name ".env*" | grep -q .'; then
    echo "FAIL $service holds an .env file"; failed=1
  else
    echo "ok   $service holds no .env file"
  fi
done
exit "$failed"
