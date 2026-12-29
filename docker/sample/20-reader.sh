# The read-only user that the sample data source signs in as. Sourced or run by the postgres image.
: "${SAMPLE_DB_PASSWORD:?run docker/setup.sh first}"
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v password="$SAMPLE_DB_PASSWORD" <<'SQL'
create role shop_reader login password :'password';
alter role shop_reader set default_transaction_read_only = on;
grant usage on schema shop to shop_reader;
grant select on all tables in schema shop to shop_reader;
SQL
