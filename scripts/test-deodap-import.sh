#!/usr/bin/env bash
# Isolated PostgreSQL integration check. Requires local peer auth + CREATEDB.
set -euo pipefail
cd "$(dirname "$0")/.."
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS
export PGHOST=/var/run/postgresql PGPORT=5432 PGUSER="$(id -un)"
db="deodap_fixture_$$_$RANDOM"
private=$(mktemp -d)
createdb "$db"
trap 'dropdb "$db"; rm -rf "$private"' EXIT
export DATABASE_URL="postgresql://$PGUSER@localhost/$db?host=$PGHOST&sslmode=disable"
export DEODAP_SELLER_ID=fixture DEODAP_AUTHORIZATION_REF=fixture
unset DEODAP_PRICING_FILE
sql(){ psql -XqAt -v ON_ERROR_STOP=1 -d "$db" "$@"; }
# Exercise first application and replay against the pre-existing marketplace schema.
sed '/^model DeoDapImport {/,$d; /deoDapImports *DeoDapImport\[\]/d' prisma/schema.prisma > "$private/base.prisma"
npx prisma db push --skip-generate --schema "$private/base.prisma" >/dev/null
sql -f prisma/migrations/20261210120000_deodap_staging/migration.sql
sql -f prisma/migrations/20261210120000_deodap_staging/migration.sql
sql <<'SQL'
INSERT INTO "User"(id,email,password,"updatedAt") VALUES ('fixture','fixture@example.invalid','disabled',now());
INSERT INTO "Seller"(id,"userId","storeName",status,"updatedAt") VALUES ('fixture','fixture','SHOPTANTRA ENTERPRISE','ACTIVE',now());
SQL
feed="$private/feed.csv"
echo 'product_id,sku,title,category,cost_paise,mrp_paise,stock' > "$feed"
for ((i=0;i<503;i++)); do echo "$((i/2)),sku$i,fixture,fixture,400,500,1"; done >> "$feed"
run(){ npx tsx scripts/deodap-import.ts "$1" "$feed" 252 503; }
run prepare
run work
test "$(sql -c 'SELECT processed FROM "DeoDapImport"')" = 0
sql -c "UPDATE \"DeoDapImport\" SET status='QUEUED'"
run work
test "$(sql -c 'SELECT status FROM "DeoDapImport"')" = STAGED
# Recreate a committed 200-row checkpoint and resume with competing workers.
sql <<'SQL'
BEGIN;
DELETE FROM "DeoDapRow" WHERE number>200;
UPDATE "DeoDapImport" SET processed=200,status='PAUSED';
COMMIT;
SQL
run work
test "$(sql -c 'SELECT count(*) FROM "DeoDapRow"')" = 200
sql -c "UPDATE \"DeoDapImport\" SET status='QUEUED'"
run work & first=$!
run work
wait "$first"
test "$(sql -c 'SELECT count(*) FROM "DeoDapRow"')" = 503
test "$(sql -c 'SELECT status FROM "DeoDapImport"')" = STAGED
echo '0,sku0,duplicate,fixture,400,500,1' >> "$feed"
run prepare
sql -c "UPDATE \"DeoDapImport\" SET status='QUEUED' WHERE status='READY'"
run work
test "$(sql -c "SELECT count(*) FROM \"DeoDapRow\" WHERE number=504 AND error='Duplicate SKU'")" = 1
test "$(sql -c "SELECT count(*) FROM \"DeoDapImport\" WHERE failed=1 AND status='INCOMPLETE'")" = 1
test "$(sql -c 'SELECT count(*) FROM "Product"')" = 0
echo 'Passed: replay, manifest, duplicate handling, pause, resume, competing workers and storefront isolation.'
