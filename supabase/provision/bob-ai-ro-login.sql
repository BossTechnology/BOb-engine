-- bob-ai-ro-login.sql — el paso de LOGIN de bob_ai_ro (docs/bobee-inference.md §6.3, BQ-7, BOb-44).
--
-- Lo corre `postgres` en la caja, DESPUES de la cadena de migraciones, fuera de ella: la cadena la aplica bob_migrador,
-- que es NOCREATEROLE y no puede dar LOGIN, y ninguna migracion lo da (BI-3, primera mitad). Hasta que alguien corra
-- este fichero, BObee queda apagado en la base: bob_ai_ro es NOLOGIN.
--
-- Sin contrasena (PASSWORD NULL): la base no guarda ninguna para este rol y el fichero no lleva ningun secreto. Como
-- entra el servicio de inferencia lo pone la caja, no este repo: la linea de pg_hba que lo admite solo desde
-- bzzz-vecina-bob (77.13), y que ninguna linea `trust` lo cubra, son de Bzzz. CONNECTION LIMIT 4 acota lo que puede
-- hacer una credencial robada (BQ-7).
--
-- Se niega a dar LOGIN si bob_ai_ro puede leer alguna tabla base, en cualquier esquema: solo lee las vistas v_ai_*
-- (IR-1, BI-3). Todo va en un bloque, asi que o se aplica entero o no cambia nada. Se puede correr otra vez y deja lo
-- mismo. Sin BEGIN, COMMIT, SET ROLE ni metacomandos de psql, como bob.sql.
DO $$
DECLARE
  leaks text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'bob_ai_ro') THEN
    RAISE EXCEPTION 'bob_ai_ro does not exist: run the migration chain first';
  END IF;

  SELECT string_agg(format('%I.%I', n.nspname, c.relname), ', ' ORDER BY n.nspname, c.relname) INTO leaks
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p')
     AND n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema'
     AND has_table_privilege('bob_ai_ro', c.oid, 'SELECT');
  IF leaks IS NOT NULL THEN
    RAISE EXCEPTION 'bob_ai_ro reads base tables, so it gets no LOGIN: %', leaks;
  END IF;

  ALTER ROLE bob_ai_ro LOGIN PASSWORD NULL CONNECTION LIMIT 4;
END
$$;
