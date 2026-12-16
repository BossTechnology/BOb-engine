# Guía madre de BOb: el demo, función por función

Esta es la referencia de qué debe hacer y cómo debe verse BOb. Si hay duda sobre un botón, un color, un tiempo o un panel, se busca aquí primero.

- **Demo de referencia:** https://bob.bzzzbx.com/dashboard.html, leído y probado el 16 dic 2026. Es el mismo archivo que `public/dashboard.html` de Bob-New.
- **[funciones.md](funciones.md):** las 315 funciones del código del demo, una por una.
- **Tarjeta madre en Relevo:** BOb-50, el resumen para consultar sin abrir el repositorio.

## Cómo leer esta guía

Cada pieza dice **qué hace el demo** y **qué debe hacer el producto**. No siempre coinciden: el demo es un simulador y tiene defectos (§11). Cuando chocan, manda este orden:

1. Las reglas de aceptación de BOb (`FR`, `CF`, `RS`, `ID`, `UI`).
2. Lo firmado en el contrato y los ADR.
3. El demo, que manda en todo lo visual.

Etiquetas de evidencia: **[probado]** lo ejecuté en el navegador; **[código]** lo leí en el código y no lo ejecuté. Los números de línea son del archivo con las imágenes incrustadas (base64) recortadas.

---

## 1. Qué es la pantalla

Un solo tablero responde cuántas interacciones hay, por dónde llegan, cómo se siente la gente, quién la atiende y de qué habla. Todo lo demás (detalle, alertas, configuración, asistente) se abre encima del tablero, sin cambiar de página.

![Tablero](img/01-tablero.jpg)

| Zona | Contenido |
|---|---|
| Barra superior (52 px, fija) | Menú, logo, marco de tiempo, descarga, Anomalías, Alertas, Alarmas, Acciones, BObee |
| Izquierda arriba | INTERACCIONES: Sesiones, Canales, Tiempo Prom. |
| Izquierda centro | CALIDAD Y EXPERIENCIA: NPS y Ánimo & Sentimiento |
| Derecha (420 px) | RENDIMIENTO: Disponibles, tiempo y calidad de respuesta, cinco métricas por actor |
| Abajo izquierda | Temas y Acciones |
| Abajo derecha | Preguntas Frecuentes y Palabras Populares |

Se abren encima: menú lateral izquierdo (340 px), panel **Actionables** a la derecha (440 px), cuatro centros de inteligencia (580 px) y BObee (540 px).

Los tres actores visibles son Usuario, ASA (bots e IA) y Agente Humano. ARep existe en el modelo y nunca se muestra.

---

## 2. Especificación visual

«Debe ser igual» significa cumplir esta sección.

### 2.1 Color

| Uso | Valor |
|---|---|
| Acento (azul claro) | `#C6E7FF` |
| Rojo | `#BD4444` |
| Verde | `#D0E8C5` |
| Negro de texto y barras | `#111` |
| Gris oscuro / medio / claro | `#3A3A3A` / `#8E96A8` / `#A6AEBF` |
| Borde / fondo suave / blanco | `#D8DCE4` / `#F5F7FA` / `#FFF` |
| Ámbar: punto, texto | `#C4A265`, `#A68B52` |

| Tarjeta de alerta | Fondo | Borde | Punto |
|---|---|---|---|
| Crítica | `#F5ECEC` | `rgba(224,82,82,.45)` | `#BD4444` |
| Advertencia | `#F8F0E2` | `rgba(245,158,11,.35)` | `#C4A265` |
| Recuperada | `#D0E8C5` | `rgba(34,197,94,.35)` | sin punto |

| Etiqueta | Fondo | Texto |
|---|---|---|
| CRITICAL | `#F0D4D4` | `#BD4444` |
| WARNING | `#F1DEC4` | `#A68B52` |
| Resuelta | `#D0E8C5` | `#111` |
| Abandonada | `#F0D4D4` | `#8B3232` |
| Derivada | `#F1DEC4` | `#8B6E3C` |
| Desambiguada | `#C6E7FF` | `#111` |
| Alucinación | `#F0ECF2` | `#7B6B8A` |

> **Contradicción.** La regla UI-20 reserva el azul para el sentimiento y la columna de IA. El demo también lo usa en NPS, el aviso de canales filtrados, los conteos filtrados y las etiquetas de patrón. Propuesta: copiar el demo, porque el pedido es «igual», y ajustar la regla.

### 2.2 Tipografía y piezas

Fuente **DM Sans**, base 13 px, interlineado 1.4.

| Elemento | Estilo |
|---|---|
| Título de sección | 10 px, 700, mayúsculas, espaciado 1.8 px, gris claro |
| Título de métrica | 13 px, 700, con barra negra de 3×15 px a la izquierda |
| Número de Sesiones | 60 px, 800, espaciado −3 px; si es abreviado, 48 px |
| Tiempo Prom. | 38 px, 800; la unidad, 20 px, gris medio |
| Conteo de canal | 20 px, 800 |
| Total de métrica / porcentaje | 13 px, 800 / 11 px, 500 (la IA en 700 negro) |
| Temas y Acciones | 11 px |
| Tarjetas | borde de 1 px, radio 8 px, sin sombra |
| Botón principal | fondo negro, texto blanco, radio 8 px |

### 2.3 Medidas

| Bloque | Medida |
|---|---|
| Cuerpo | `1fr` más 420 px |
| Tarjeta de Interacciones | 148 px, `1fr`, 172 px |
| Canales | 5 visibles; el resto con flechas |
| Fila de métrica | 28 px, `1fr`, 40, 52, 58, 52 px |
| Marco de la columna IA | 54 px de ancho, 3 px azul, radio 12 px, sobresale 12 px arriba y abajo, continuo en toda la tabla |
| Sentimiento | 5 columnas con separador punteado; altura mínima 190 px |

### 2.4 Movimiento

| Qué | Duración |
|---|---|
| Menú y Actionables entran y salen | 0,32 s, `cubic-bezier(.4,0,.2,1)`; velo negro 35 % en 0,3 s |
| Centros de inteligencia y BObee | aparecen sin animación; velo 45 % con desenfoque de 4 px |
| Varillas de sentimiento | 0,6 s, `cubic-bezier(.34,1.2,.64,1)` |
| Cabeza de varilla | color 0,5 s, tamaño 0,3 s |
| Barras del panel | 0,6 s |
| Fondo al pasar el cursor | 0,15 s a `#F5F7FA` |
| Aviso inferior (toast) | visible 2,4 s |
| «✓ Saved» | 1,4 s |

---

## 3. Colores y alertas en el tiempo

### 3.1 El valor en el tablero

![Estados de color: 10, 11, 12 y 14 con límite 13](img/02-estados-de-color.jpg)

**[probado]** con Tiempo Prom., límite superior 13:

| Estado | Cuándo | Cómo se ve | Valor probado |
|---|---|---|---|
| Normal | a más de 20 % del límite | negro, quieto | 10 |
| Cerca | a 20 % o menos | negro que se atenúa al 55 % cada 2,4 s | 11 |
| Muy cerca | a 10 % o menos, incluido el límite exacto | negro que se atenúa al 40 % cada 0,9 s | 12 y 13 |
| Incumplido | pasó el límite | rojo fijo; la tarjeta destella una vez en rojo, 1,1 s | 14 |
| Recuperado | volvió dentro | negro otra vez y tarjeta verde en el historial | 10 |

Con límite inferior es igual al revés: Resueltos con límite 70 late lento en 84, rápido en 77 y 70, y se pone rojo en 69 **[probado]**.

El tablero no usa ámbar: antes del límite el número **late**, no cambia de color. El ámbar es solo de las tarjetas de alerta.

### 3.2 La tarjeta de alerta

![Ámbar, roja tras sostenerse, verde al recuperarse](img/03-tarjetas-de-alerta.jpg)

| Momento | Qué pasa |
|---|---|
| Cruza el límite | Nace la alerta. Menos de 20 % pasado: **ámbar**. 20 % o más: **roja** de entrada |
| Sigue incumplida | En el ciclo 21 la tarjeta ámbar pasa a **roja**, una sola vez **[probado]** |
| Vuelve dentro | Se añade una tarjeta **verde** «Recovered»; la anterior queda en el historial |
| Vuelve a cruzar pronto | Se pinta rojo pero no crea otra alerta durante el enfriamiento **[probado]** |
| 3 cruces en 5 minutos | Nace una anomalía; con 5 o más es crítica. No se repite en 10 minutos **[código]** |

### 3.3 Cuánto es «cierto tiempo»

El ciclo del demo depende de *Update Speed*. Medí 51 ciclos en 75 s a velocidad normal, que es lo esperado.

| Velocidad | Ciclo | Ámbar → roja | Enfriamiento |
|---|---|---|---|
| Muy lenta | 4 s | 84 s | 60 s |
| Lenta | 2,5 s | 52,5 s | 37,5 s |
| **Normal** | **1,5 s** | **31,5 s** | **22,5 s** |
| Rápida | 0,8 s | 16,8 s | 12 s |
| Muy rápida | 0,28 s | 5,9 s | 4,2 s |

**En producción los tiempos son otros, y es correcto.** El motor trabaja en periodos de 5 minutos: enfriamiento 30 min, escalamiento 2 h, recuperación 5 min, configurables por umbral. Se copian los estados visuales, no los segundos del simulador.

### 3.4 El color del canal

El color del ícono es **salud técnica**; el número es **volumen**. Son independientes (UI-23).

| Rendimiento (límite 70) | Ícono |
|---|---|
| Más de 84 % | negro |
| 84 % o menos | late lento, 2 s |
| 77 % o menos | late rápido, 1 s |
| 70 % o menos | rojo |

En el demo cada canal tiene cerca de 3 % de probabilidad por ciclo de degradarse entre 8 y 20 s, hasta 45–70 %.

### 3.5 Otros colores y marcas

| Elemento | Regla |
|---|---|
| Flecha de Tiempo Prom. | sube: ↑ roja; baja: ↓ verde. Atenuada en semana, mes y personalizado |
| Temas, Acciones y Preguntas | al cambiar de puesto: negrita y ↑ verde o ↓ roja; la flecha dura 4 ciclos y la negrita 2 más |
| Cabeza de sentimiento | ORGA círculo lleno, MECA cuadrado hueco; al pasar el límite, roja; crece 20 % |
| NPS | 9 o más verde, 7–8 azul, menos de 7 rojo (en el demo está fijo en 07, §11) |
| Porcentaje de Abandonados del usuario | rojo fijo |
| Sesiones con canales apagados | el número se pinta azul y aparece «N of M channels active» |

### 3.6 Límites de fábrica del demo

| Métrica | Límite |
|---|---|
| Sesiones | inferior 650 |
| Tiempo Prom. | superior 13 min |
| Resueltos | inferior 70 |
| Abandonados, Derivaciones | superior 110 |
| Alucinaciones | superior 60 |
| NPS | inferior 5 |
| Salud de canal | inferior 70 % |
| Enojado | mezcla mayor a 8 % |
| Insatisfecho | ORGA mayor a 22 % |
| Satisfecho | MECA menor a 35 % |
| Contento | mezcla menor a 12 % |
| Feliz | parte mecánica menor a 4 % |

Horas pico: 9–11 y 14–16. Dentro de ellas no se evalúa el umbral ni se crea alerta.

---

## 4. Barra superior

| Control | Qué hace | Qué debe hacer el producto |
|---|---|---|
| ≡ Menú y logo | Los dos abren «BOb Configuration» | Igual, según el rol |
| Marco de tiempo | Ahora, Hoy, Esta Semana, Este Mes, Personalizado; cambia todo el tablero | Igual. Ninguna cifra puede quedar fuera del periodo (FR-01) |
| Rango personalizado | From, To y hora; Apply | Debe releer los datos. En el demo solo cambia el texto |
| Descarga | Solo en semana, mes y personalizado: PDF del periodo | Igual, con datos reales |
| Anomalías, Alertas, Alarmas, Acciones | Abren su centro de inteligencia; contador rojo | El contador debe decir cuántos eventos abiertos hay |
| BOb (abeja) | Abre BObee | Igual |

Ahora y Hoy son vistas vivas. Semana, Mes y Personalizado son resúmenes quietos: ni laten ni crean alertas.

---

## 5. Tablero: qué hace cada clic

| Elemento | Muestra | Al hacer clic |
|---|---|---|
| **Sesiones** | Suma de los canales activos; abrevia desde 1.000 (1.2K) | Actionables → Sesiones |
| **Ícono de canal** | Salud técnica | Actionables → rendimiento del canal |
| **Casilla de canal** | Incluye o excluye el canal | Recalcula todo el tablero y muestra el aviso azul |
| Flechas ‹ › | Más de 5 canales | Desplazan; van primero los activos, por volumen |
| **Tiempo Prom.** | Duración media y flecha | Actionables → Tiempo Prom. |
| **NPS** | Puntaje | Actionables → NPS |
| **Ánimo & Sentimiento** | Cinco estados, ORGA y MECA; el porcentaje es la mezcla | Actionables → Sentimiento. Al pasar el cursor, fuente, porcentaje y sesiones |
| **Disponibles** (nombre) | Capacidad por actor | Actionables → Disponibles |
| Tiempo de respuesta (nombre) | Minutos por actor | Actionables → Tiempo Prom. |
| Calidad de respuesta (nombre) | Low, Med, High por actor | Actionables → Calidad |
| **Cinco métricas** (fila) | Total y reparto por actor | Actionables → esa métrica |
| **Cualquier celda de actor** | Cifra de ese actor | «Quién está detrás»: personas, flota o usuarios |
| **Temas / Acciones** | 8 en orden | Actionables → frecuencias |
| **Preguntas / Palabras** | 5 preguntas o nube de palabras; el título cambia de lista | Actionables → la lista activa |

Reglas que el producto debe cumplir aquí:

- El reparto por actor de cada fila suma 100 % siempre (FR-10, FR-14).
- Al quitar un canal cambian también los porcentajes (FR-12). Sin canales, todo queda en cero (FR-03).
- Disponibles cuenta personas distintas, nunca la suma por canal (FR-20).
- Un cero o un vacío explica su causa (UI-03). «No se mide» no es cero (FR-32).
- Clic en fila y clic en celda abren cosas distintas (UI-01).

---

## 6. Panel Actionables

Se abre con cualquier dato. Arriba: nombre, periodo, valor y cerrar. Se cierra con ×, clic fuera o Escape. Tiene siete pestañas.

![Pestañas](img/07-pestanas.jpg)

| Pestaña | Contenido |
|---|---|
| **Activity** | El detalle de esa métrica (6.1) |
| **⚠ Alertas** | Historial de la métrica, lo último arriba: hora, valor contra límite, por dónde se avisó y salud del canal al disparar |
| **🔔 Alarmas** | Las difundidas y las configuradas; si no hay, explica dónde crearlas |
| **⚡ Acciones** | Las ejecutadas y las configuradas, con destino y método |
| **Anomalías** | Desviaciones de la métrica, con barra lateral por severidad, estado y etiqueta |
| **BObee** | Chat centrado en esta métrica |
| **⚙ Configuración** | Umbrales, anomalías, contactos y automatizaciones (§8) |

### 6.1 Activity según lo que se abrió

![Activity 1](img/04-activity-a.jpg)
![Activity 2](img/05-activity-b.jpg)

| Vista | Qué trae |
|---|---|
| Sesiones | Total vivo, cambio en 30 min, pico de hoy, promedio de 7 días, barras por canal |
| Tiempo Prom. | Promedio contra el límite, IA contra humano, barras por canal |
| Sentimiento | Positivo y negativo, cinco estados, qué lo impulsa, ORGA contra MECA por estado, señales de frustración por canal (rage, dead, err, exit) |
| NPS | Puntaje ponderado (humano ×4, BOb ×1) y eventos: promotor, pasivo, detractor |
| Temas, Acciones, Preguntas, Palabras | Frecuencia con barra |
| Canal | Rendimiento, estado (HEALTHY; WARNING solo con latido rápido, de 71 a 77 con límite 70; DEGRADED desde 70 hacia abajo), latencia, errores, disponibilidad, interacciones, desconexiones, tendencia |
| Disponibles | Tres cifras, actores por canal y cómo se calcula |
| Métrica (Resueltos, etc.) | Últimas interacciones: hora, canal, tema y etiqueta de resultado |

Casi todas terminan en **Pattern Insight**, una frase que explica la cifra.

### 6.2 «Quién está detrás»

![Quién](img/06-quien.jpg)

| Columna | Lista | Al abrir una fila |
|---|---|---|
| Agente Humano | Nombre, código, canales; gris si no está en turno; buscador; orden por volumen | Atendidas, resueltas, calidad, historial, asignación actual |
| ASA | Instancias, versión, canal, vivas/total | Resueltas, alucinación, respuesta, comparación con la flota |
| Usuario | Identificador; ANON si no inició sesión; primeras 40 | Sesiones, abandono, ánimo y, si es miembro, **Reveal name** |

El nombre de un miembro solo aparece al pedirlo (ID-03) y cada revelación debe quedar registrada (ID-04). El demo dice «Reveal logged», pero no registra nada.

---

## 7. Centros de inteligencia

![Centros](img/09-centros.jpg)

Los cuatro tienen la misma estructura: resumen en píldoras que filtran, lo más urgente, patrones, causa raíz y respuestas.

| Centro | Píldoras | Particular |
|---|---|---|
| **Anomaly Intelligence** | Active, Resolved, Responses | Rendimiento de canales si hay alguno degradado; causa raíz y cadena |
| **Alert Intelligence** | Critical, Warning, Recovered, Responses (y Keyword si hay) | Métrica más frecuente, críticas en hora pico, causa raíz |
| **Alarm Intelligence** | Configured, Triggered, Responses | Difusiones a toda la empresa |
| **Action Intelligence** | Configured, Executed, Responses | Automatizaciones |

| | Alerta ⚠ | Alarma 🔔 | Acción ⚡ |
|---|---|---|---|
| Para qué | Avisar a alguien | Difundir a toda la empresa | Hacer algo automático |
| Usa | AutoComm | AutoComm, solo contactos Company (RS-10) | AutoBotz verificado |

En el demo, Alarm presenta las 3 últimas alertas como difundidas, aunque no haya ninguna alarma configurada; Action hace lo mismo con las métricas que tienen una acción. Ninguna envía ni ejecuta nada. El producto debe mostrar solo lo que de verdad ocurrió (RS-20).

---

## 8. Configuración (⚙)

![Configuración](img/08-configuracion.jpg)

Vive junto al dato que configura. Cuatro subpestañas: dos detectan y dos responden.

### 8.1 Thresholds
1. **Alcance** (solo en vistas por actor): cada uno, el grupo o uno específico. Nunca un usuario concreto (ID-05).
2. **Límite:** superior o inferior, *Enabled*, valor y unidad. Se guarda al cambiar y muestra «✓ Saved».
3. **Hora pico:** Manual (ventanas y días), Observed u Off.
4. **Respuestas:** `+ Response` → Alert, Alarm o Action, con nombre, destino, asunto y mensaje. Save, Update y Cancel; cancelar restaura todo (CF-21). Borrar pide confirmación en la misma fila y dice cuántas respuestas lo usan (CF-23).

Sentimiento suma el peso mecánico (35 % de fábrica) y la fuente: mezcla, ORGA, MECA o parte mecánica. Temas, Acciones, Preguntas y Palabras usan **reglas de contenido**: palabra clave, posición, frecuencia o entrada nueva.

### 8.2 Anomalies
- **Known Unknowns:** reglas con nombre: contiene, frecuencia mayor a, o patrón.
- **Unknown Unknowns:** BOb detecta; solo se elige la respuesta para Warning y para Critical.

### 8.3 AutoComm: quién se entera
Correo, SMS, Slack o llamada. Nombre, destinatarios, alcance y **Test**. Alcances: individuo → celda → métrica → Company. Uno nuevo nace Company (CF-03).

### 8.4 AutoBotz: qué se hace
Webhook, RPA, sintético o agente de IA. Guarda una referencia a algo que ya existe, no lo crea. Estados: VERIFIED, STALE (más de 30 días), UNVERIFIED, PENDING y FAILED; al lado, el detalle («Verified … ago», «— stale», «Verifying…», «Failed», «Never verified»). Editar invalida la verificación (RS-32).

---

## 9. BObee y menú lateral

![BObee, menú, BObee por métrica y rango](img/10-bobee-menu-rango.jpg)

**BObee Intelligence:** pestañas Explanation, Recommendation y Prediction; chat; micrófono (mantener pulsado); modo conversación, que escucha y habla; y *Deep Dive in Actionables*, que abre la métrica de la última alerta. Se escribe **BObee**; el demo usa varias grafías.

**BOb Configuration:**

| Sección | Qué hace | ¿Va en el producto? |
|---|---|---|
| Business Context | 13 industrias, 7 actividades y texto libre; una IA inventa los datos | No: es del simulador |
| Client Identity | Logo (PNG, JPG o SVG, 2 MB) o 10 íconos | Sí |
| Language | Español, inglés, francés, portugués | Sí, toda la interfaz |
| Active Channels | 12 tipos; agregar y quitar | Sí, con canales reales |
| Activity Volume, Update Speed | Ritmo del simulador | No |
| Client name, Export, Import | Guarda la configuración en un archivo | Por decidir |
| Apply Config | Regenera el tablero | No, en esa forma |

---

## 10. Flujos completos

**De la señal a la respuesta:** métrica cambia → late al acercarse → cruza → rojo, destello y alerta → se ejecutan las respuestas → si dura, crítica → vuelve dentro → negro y tarjeta verde.

**Investigar:** número en rojo → clic → Activity explica → clic en la celda del actor → quién está detrás → BObee → ⚙ ajustar límite o respuesta.

**Canal degradado:** ícono late o se pone rojo → clic → latencia, errores e impacto → sus desconexiones empeoran MECA (FR-33) → anomalía si se repite.

**Filtrar:** quitar casilla → Sesiones, tiempo, sentimiento, reparto, disponibles, listas y preguntas cambian → aviso «N of M channels active».

---

## 11. Defectos del demo: no copiar

| # | Defecto | Evidencia |
|---|---|---|
| D1 | Sesiones abreviadas se leen mal: 6.7K se lee 6, menor a 650, y dispara una alerta crítica falsa | [probado], [imagen](img/11-defecto-hoy.jpg) |
| D2 | Al quitar un canal, las cinco métricas dejan de evaluarse y colorearse | [probado] |
| D3 | Sin canales: Sesiones 0, pero quedan 57 disponibles, 18 min y porcentajes viejos (rompe FR-03) | [probado], [imagen](img/12-defecto-sin-canales.jpg) |
| D4 | NPS fijo en 07 en el tablero y 7.5 en su panel; su función de color nunca se llama | [probado] |
| D5 | Escape no cierra Alarmas, Acciones ni el menú | [probado] |
| D6 | NPS, calidad, reglas por actor, reglas de contenido y reglas de anomalía se configuran y nunca se evalúan | [código] |
| D7 | Hora pico por métrica ignora las ventanas y días elegidos; usa 9–11 y 14–16 | [código] |
| D8 | El ícono de canal está rojo en 70 exacto, pero la alerta sale por debajo de 70; igual en sentimiento | [código] |
| D9 | El contador de Alertas suma recuperadas; los de Alarmas y Acciones cuentan lo configurado | [código] |
| D10 | Test, Verify y «Sent via» no envían nada | [código] |
| D11 | Aplicar un rango personalizado solo cambia el texto | [código] |
| D12 | La causa raíz de Alertas es un texto fijo | [código] |
| D13 | Interfaz con idiomas mezclados | [probado] |
| D14 | El umbral del demo (Alcance del actor) se guarda, pero siempre manda el de grupo (rompe CF-12) | [código] |

---

## 12. Cómo se verificó

- Código leído completo: `dashboard.html` y `bob-live.mjs`, en vivo y en Bob-New (idénticos).
- Navegador, 16 dic 2026, ventana de 1512×1027, con las escrituras bloqueadas: no se guardó nada en el sitio.
- Los cambios de color se probaron fijando el valor y corriendo el evaluador del propio demo. El ritmo se midió 75 s en marcha libre.
- En las capturas, los nombres de agentes y los correos se cambiaron por otros claramente falsos.
- Sin probar: respuestas de BObee con IA, voz, PDF, importar y exportar, y pantallas pequeñas.
- También leídos: reglas de aceptación y guía de usuario v1. El resto de los documentos entregados no se leyó completo.
