#!/bin/sh
# Backup of the Docker data: database (consistent copy), encryption key, access token, files. Keeps the last 14.
# The archive holds your key and saved passwords: treat it like a password.
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p backups
out="backups/jobpilot-$(date +%Y%m%d-%H%M%S).tar.gz"
docker compose exec -T jobpilot sh -c '
  set -e
  t=$(mktemp -d)
  node --disable-warning=ExperimentalWarning -e "const {DatabaseSync}=require(\"node:sqlite\"); new DatabaseSync(\"/data/jobpilot.db\").exec(\"VACUUM INTO \x27$t/jobpilot.db\x27\")"
  cd /data
  tar -czf - -C "$t" jobpilot.db -C /data $(ls -d access-token artifacts out .config/jobpilot 2>/dev/null)
  rm -rf "$t"
' > "$out.part"
tar -tzf "$out.part" | grep -qx jobpilot.db
mv "$out.part" "$out"
ls -1t backups/jobpilot-*.tar.gz | tail -n +15 | xargs -r rm --
echo "$out"
