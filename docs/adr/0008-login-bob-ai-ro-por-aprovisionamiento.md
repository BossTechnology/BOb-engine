# 0008 — El LOGIN de `bob_ai_ro` se da en un paso de aprovisionamiento, no en una migración

- **Fecha:** 2026-12-12
- **Estado:** propuesta (la firma Henry). Si se acepta, reemplaza solo el punto del LOGIN de la ADR 0003.

## Contexto
La ADR 0003 dice que el LOGIN de `bob_ai_ro` llega con «una migración en el mismo
PR que trae el servicio» y que Henry aplica esa migración. `bob_migrador` es
`NOCREATEROLE`, la cadena de migraciones se aplica entera en cada caja y en CI, y
no puede hacer `ALTER ROLE … LOGIN`. P5 §4 ya dice que un rol recibe LOGIN al
aprovisionar, no en una migración. `docs/bobee-inference.md` §6 se aparta de la
letra de la ADR 0003 por esa razón, y una spec no puede apartarse de una ADR
firmada sin otra ADR (F-90).

## Opciones consideradas
1. **Migración con el LOGIN**, como dice la ADR 0003. No la puede correr
   `bob_migrador`, y daría LOGIN a `bob_ai_ro` en toda caja que aplique la cadena.
2. **Paso de aprovisionamiento fuera de la cadena**, que corre `postgres` solo
   donde Henry lo decide: `ALTER ROLE bob_ai_ro LOGIN PASSWORD NULL CONNECTION LIMIT 4`.
3. **Dejar el LOGIN para después**, sin camino definido. No cierra la segunda
   mitad de BI-3.

## Decisión
**Opción 2.** El LOGIN de `bob_ai_ro` se da en un paso de aprovisionamiento,
fuera de la cadena (`supabase/provision/`), que corre `postgres` en la caja
cuando Henry lo decide. La migración del PR que trae el servicio no da LOGIN: deja
`bob_ai_ro` en NOLOGIN y CONNECTION LIMIT 0. Se mantienen de la ADR 0003 las dos
pruebas vistas fallar y luego pasar (salto de tenant en la base; dos requests de
dos tenants sobre la misma conexión). Un job de CI corre el paso después de la
cadena para probar la segunda mitad de BI-3.

## Consecuencias
- Se gana: la cadena sigue aplicándose sin `CREATEROLE`, y ninguna caja tiene
  `bob_ai_ro` con LOGIN por haber aplicado migraciones.
- Se pierde: el LOGIN ya no viaja en el PR; hay un paso manual y un archivo más
  en `supabase/provision/`.
- Vigilar: la línea de `pg_hba` para `bob_ai_ro` es de la caja (Bzzz), no de este repo.
