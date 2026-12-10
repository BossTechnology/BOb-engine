#!/usr/bin/env bash
# evaluar-bob.sh — runs bob.bob_evaluate(org) once, for the box's organization
# (ADR 0004; Henry, 9 Dec). bob-evaluar.timer starts it every 60 s through
# bob-evaluar.service. On a box there is psql and nothing else: no node, no pnpm.
#
#   evaluar-bob.sh [CONFIG]        CONFIG defaults to /opt/bob/config/evaluar.env
#
# What it reads, by key, never sourced (KEY=VALUE lines; the last one wins):
#   CONFIG, not a secret, writable by its owner only:
#     BOB_ORG_ID        the organization's uuid. Only a uuid passes.
#   $CREDENTIALS_DIRECTORY/evaluador.env, the credential systemd hands over
#   (LoadCredential=evaluador.env:/opt/bob/secrets/evaluador.env), writable by
#   nobody but its owner, owned by root or the user running (systemd's ACL
#   makes it read 0440 there):
#     EVALUADOR_USUARIO the role, bob_evaluador on a box
#     EVALUADOR_CLAVE   its password
#     EVALUADOR_HOST    default 127.0.0.1
#     EVALUADOR_PUERTO  default 5432
#     EVALUADOR_BASE    default postgres
#
# How it connects. Every PG* variable of the environment is dropped first, so
# none can point the session elsewhere (PGOPTIONS could SET ROLE, PGHOST another
# server); PGPASSWORD in the environment is refused outright. The password goes
# into a pgpass file in a private directory on tmpfs ($RUNTIME_DIRECTORY, which
# the unit gives; else $XDG_RUNTIME_DIR or /dev/shm), removed on exit. SCRAM is
# required (PGREQUIREAUTH), as in instalar-bob.sh.
#
# What it runs: one psql, -X (no psqlrc), -1 (one transaction), ON_ERROR_STOP.
# The organization reaches the server only as a psql variable, quoted by psql
# (:'org'), in a heredoc the shell does not expand. Before evaluating, the
# session refuses to go on if it is a superuser, or the owner of
# bob.bob_evaluate (or can act as it): the timer runs as bob_evaluador, which
# holds EXECUTE on that one function and nothing else (P5 §6.3, four roles).
#
# Exit: 0 when evaluated; 2 when the config or the credential is refused
# (nothing sent); otherwise psql's own code (1, 2 or 3), never 0 on a failure.
set -euo pipefail
umask 077

no() { echo "evaluar-bob: $*" >&2; exit 2; }

[ -z "${PGPASSWORD:-}" ] || no "PGPASSWORD está en el entorno: la clave llega solo por la credencial (LoadCredential), nunca por el entorno"
for v in $(env | sed -n 's/^\(PG[A-Z_]*\)=.*/\1/p'); do unset "$v"; done

CONF=${1:-/opt/bob/config/evaluar.env}
CRED=${CREDENTIALS_DIRECTORY:-}/evaluador.env

# A regular file, not a link; the config writable by its owner only. The
# credential is always inside $CREDENTIALS_DIRECTORY, where the group bits say
# nothing: with DynamicUser, systemd >= 254 on kernel >= 6.3 leaves it root:root
# 0400 with a read ACL for the service user, and the mode reads 0440 (review of
# #101). There nobody but its owner may write it, and its owner is root or the
# user running this.
[ -f "$CONF" ] && [ ! -L "$CONF" ] || no "$CONF no es un fichero normal"
[ -z "$(find "$CONF" -maxdepth 0 \( -perm -020 -o -perm -002 \))" ] || no "$CONF lo puede escribir alguien más que su dueño"
[ -n "${CREDENTIALS_DIRECTORY:-}" ] || no "sin \$CREDENTIALS_DIRECTORY: la credencial la da systemd (LoadCredential=evaluador.env:…)"
[ -f "$CRED" ] && [ ! -L "$CRED" ] || no "no hay credencial en \$CREDENTIALS_DIRECTORY/evaluador.env"
[ -z "$(find "$CRED" -maxdepth 0 \( -perm -020 -o -perm -002 \))" ] || no "la credencial la puede escribir alguien más que su dueño"
[ -n "$(find "$CRED" -maxdepth 0 \( -user 0 -o -user "$(id -u)" \))" ] || no "la credencial no es de root ni de quien corre el guion"

key() {  # <file> <KEY>: the value of the last KEY= line, unquoted; never printed
  sed -n "s/^$2=//p" "$1" | tail -1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

ORG=$(key "$CONF" BOB_ORG_ID | tr 'A-F' 'a-f')
[[ "$ORG" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] \
  || no "BOB_ORG_ID de $CONF no es un uuid"

USUARIO=$(key "$CRED" EVALUADOR_USUARIO)
HOST=$(key "$CRED" EVALUADOR_HOST); HOST=${HOST:-127.0.0.1}
PUERTO=$(key "$CRED" EVALUADOR_PUERTO); PUERTO=${PUERTO:-5432}
BASE=$(key "$CRED" EVALUADOR_BASE); BASE=${BASE:-postgres}
[[ "$USUARIO" =~ ^[a-z_][a-z0-9_]*$ ]] || no "EVALUADOR_USUARIO falta o no es un nombre de rol"
[[ "$HOST" =~ ^[A-Za-z0-9.:-]+$ ]] || no "EVALUADOR_HOST no es un host"
[[ "$PUERTO" =~ ^[0-9]{1,5}$ ]] || no "EVALUADOR_PUERTO no es un puerto"
[[ "$BASE" =~ ^[a-z_][a-z0-9_]*$ ]] || no "EVALUADOR_BASE no es un nombre de base"

priv=""
for base in "${RUNTIME_DIRECTORY:-}" "${XDG_RUNTIME_DIR:-}" /dev/shm; do
  [ -n "$base" ] && [ -d "$base" ] && [ -w "$base" ] || continue
  priv=$(mktemp -d "$base/bob-evaluar.XXXXXX") && break
done
[ -n "$priv" ] || no "sin directorio privado para el pgpass (\$RUNTIME_DIRECTORY, \$XDG_RUNTIME_DIR o /dev/shm)"
trap 'rm -rf "$priv"' EXIT
(
  pw=$(key "$CRED" EVALUADOR_CLAVE)
  [ -n "$pw" ] || no "a la credencial le falta EVALUADOR_CLAVE"
  pw=${pw//\\/\\\\}; pw=${pw//:/\\:}
  # The host too: an IPv6 address carries ':' (the pgpass format escapes it).
  h=${HOST//\\/\\\\}; h=${h//:/\\:}
  printf '%s:%s:*:%s:%s\n' "$h" "$PUERTO" "$USUARIO" "$pw" > "$priv/pgpass"
)

# libpq < 16 ignores PGREQUIREAUTH: the password could go to a server that
# does not ask for SCRAM. Fail closed (review of #101).
v=$(psql --version 2>/dev/null | sed -n 's/^psql (PostgreSQL) \([0-9][0-9]*\).*/\1/p')
[[ "$v" =~ ^[0-9]+$ ]] && [ "$v" -ge 16 ] || no "psql ${v:-desconocido}: hace falta psql/libpq 16 o más (PGREQUIREAUTH)"

export PGPASSFILE="$priv/pgpass" PGREQUIREAUTH=scram-sha-256 PGCONNECT_TIMEOUT=10 PGAPPNAME=bob-evaluar
psql -X -w -q -A -t -1 -v ON_ERROR_STOP=1 -v org="$ORG" \
  -h "$HOST" -p "$PUERTO" -U "$USUARIO" -d "$BASE" -f - <<'SQL'
SET LOCAL statement_timeout = '30s';
DO $$
DECLARE fn oid := to_regprocedure('bob.bob_evaluate(uuid)');
BEGIN
  IF fn IS NULL THEN
    RAISE EXCEPTION 'evaluar-bob: bob.bob_evaluate(uuid) no está, o % no ve el esquema bob', current_user;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolsuper AND rolname IN (current_user, session_user)) THEN
    RAISE EXCEPTION 'evaluar-bob: la sesión (%) es superusuario: el timer corre como bob_evaluador, nunca así', session_user;
  END IF;
  IF pg_has_role(current_user, (SELECT proowner FROM pg_proc WHERE oid = fn), 'MEMBER') THEN
    RAISE EXCEPTION 'evaluar-bob: la sesión (%) es dueño de bob.bob_evaluate, o puede actuar como él: el timer corre como bob_evaluador', current_user;
  END IF;
END
$$;
SELECT format('bob_evaluate %s: %s fila(s)%s', :'org', count(*),
              coalesce(' · ' || string_agg(DISTINCT outcome, ', '), ''))
  FROM bob.bob_evaluate(:'org'::uuid);
SQL
