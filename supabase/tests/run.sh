#!/usr/bin/env bash
# Runs the migration + security tests against a local PostgreSQL. Usage: supabase/tests/run.sh "-h /tmp/pg -p 5433 -U postgres"
set -euo pipefail
cd "$(dirname "$0")/../.."
PG=${1:-}
psql $PG -q -c "drop database if exists caisse_test" -c "create database caisse_test"
psql $PG -d caisse_test -q -v ON_ERROR_STOP=1 -f supabase/tests/auth_stub.sql -f supabase/migrations/*.sql -f supabase/tests/security_test.sql
