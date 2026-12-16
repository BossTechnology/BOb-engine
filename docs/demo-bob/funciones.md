# Las 315 funciones del demo

Anexo de la [guía madre](README.md). Sale del código de `dashboard.html`; un script comprobó que no falta ni sobra ninguna (hay 316 definiciones: `doRemoveCh` está repetida).

- **Producto:** el producto debe tener este comportamiento.
- **Simulador:** existe solo para inventar datos o es código viejo; no se lleva.
- **Sin uso:** nadie la llama desde la pantalla; es código abandonado y no se lleva.
- **Con defecto:** el producto la necesita, pero corregida. `D` remite a la guía, §11.

La línea es la del archivo con las imágenes incrustadas recortadas. Las funciones anidadas dentro de otras no se listan aparte.

| Total | Producto | Simulador | Sin uso | Con defecto |
|---|---|---|---|---|
| 315 | 236 | 26 | 40 | 13 |

## Menú lateral y configuración general

| Función | Línea | Destino | Qué hace |
|---|---|---|---|
| `openSidebar` | 1498 | Producto | Abre el menú lateral y carga en él la configuración actual |
| `closeSidebar` | 1511 | Producto | Cierra el menú lateral y su velo |
| `overlayClick` | 1494 | Producto | Clic en el velo: cierra el menú o el panel que esté abierto |
| `setLogoMode` | 1515 | Producto | Alterna entre subir un logo y elegir un ícono |
| `renderIconGrid` | 1522 | Producto | Pinta los 10 íconos disponibles |
| `selectIcon` | 1525 | Producto | Elige un ícono como identidad del cliente |
| `handleLogo` | 1526 | Producto | Lee la imagen subida y la muestra en la barra superior |
| `clearLogo` | 1537 | Producto | Quita el logo |
| `onIndustryChange` | 1482 | Simulador | Cambia el contenido de ejemplo según la industria |
| `updateVol` | 1545 | Simulador | Cambia el volumen simulado, 1 a 5 |
| `updateSpeed` | 1546 | Simulador | Cambia la velocidad del simulador, 1 a 5 |
| `populateChAddSelect` | 1547 | Producto | Llena la lista de canales que se pueden agregar |
| `addChannel` | 1553 | Producto | Agrega un canal |
| `removeChannel` | 1559 | Producto | Quita un canal |
| `renderSbChannels` | 1564 | Producto | Pinta los canales activos en el menú |
| `generateAISimulationData` | 1572 | Simulador | Pide a una IA datos inventados para la industria |
| `applyAIData` | 1622 | Simulador | Aplica al tablero los datos inventados |
| `applyConfig` | 1675 | Simulador | Botón Apply Config: aplica todo y regenera el tablero |
| `_presetFallbackMsg` | 1739 | Simulador | Aviso cuando la IA no responde y se usa contenido fijo |
| `applyIndustryContent` | 1746 | Simulador | Carga temas, acciones y preguntas de la industria |
| `applyLang` | 1764 | Producto | Cambia los textos al idioma elegido |
| `getT` | 2169 | Producto | Devuelve un texto en el idioma actual |
| `buildConfigSnapshot` | 6546 | Producto | Arma la copia de la configuración para exportar |
| `exportConfig` | 6571 | Producto | Descarga la configuración en un archivo JSON |
| `handleImport` | 6586 | Producto | Lee un archivo JSON de configuración |
| `applyConfigSnapshot` | 6605 | Producto | Aplica la configuración importada |
| `init` | 6880 | Producto | Arranque: idioma, tablero, respuestas de ejemplo y reloj |

## Canales

| Función | Línea | Destino | Qué hace |
|---|---|---|---|
| `renderChannelDisplay` | 1781 | Producto | Pinta los canales: ícono, conteo y casilla |
| `resortChannelDisplay` | 1801 | Producto | Reordena: activos primero y por volumen |
| `applyChOffset` | 1823 | Producto | Aplica el desplazamiento de la lista |
| `scrollChannels` | 1827 | Producto | Flechas ‹ › de canales |
| `updateScrollBtns` | 1832 | Producto | Muestra las flechas solo si hacen falta |
| `toggleDashCh` | 1838 | Producto | Casilla: incluye o excluye un canal |
| `onChannelsChanged` | 1849 | Con defecto | Recalcula el tablero con los canales activos. Defectos D2 y D3 |
| `initChannelPerf` | 4680 | Simulador | Crea la salud inicial y el límite de 70 de cada canal |
| `tickChannelPerf` | 4688 | Simulador | Simula salud, latencia, errores y desconexiones |
| `getChHealthClass` | 4719 | Producto | Decide si el ícono late lento, rápido o se pone rojo |
| `getChannelPerfContext` | 4732 | Sin uso | Resumen de salud de canales pensado para BObee; no se usa |
| `getChannelPerfForMetric` | 4743 | Producto | Adjunta la salud del canal a una alerta (RS-06) |
| `openChannelActionables` | 4750 | Producto | Clic en el ícono: abre el panel del canal |
| `renderChannelActivity` | 4757 | Producto | Vista técnica del canal |

## Sesiones, tiempo y periodo

| Función | Línea | Destino | Qué hace |
|---|---|---|---|
| `updateSesDisplay` | 4499 | Producto | Escribe Sesiones y reduce la letra si es abreviado |
| `formatNum` | 4492 | Con defecto | Abrevia: 1200 → 1.2K. Leerlo de vuelta causa D1 |
| `onTimeChange` | 4346 | Producto | Cambia el marco de tiempo y sus controles |
| `getTimeLabelShort` | 4365 | Producto | Texto corto del periodo |
| `updateTimeLabel` | 4381 | Producto | Escribe el periodo en la barra |
| `applyTimeframe` | 4389 | Simulador | Escala cifras inventadas ×8, ×40 o ×160 |
| `applyDate` | 4416 | Con defecto | Aplica el rango personalizado; solo cambia el texto (D11) |
| `toggleDateDropdown` | 4426 | Producto | Abre o cierra el selector de fechas |
| `isDynamicView` | 5816 | Producto | Dice si la vista es viva (Ahora, Hoy) |
| `setActor` | 4345 | Sin uso | Función vacía de una versión anterior |

## Sentimiento

| Función | Línea | Destino | Qué hace |
|---|---|---|---|
| `getSentThreshold` | 1951 | Sin uso | Límite de un estado |
| `isSentBad` | 1957 | Sin uso | Dice si un estado pasó su límite |
| `isSentBadFor` | 1964 | Producto | Lo mismo, por fuente: ORGA o MECA |
| `renderLollipops` | 1979 | Producto | Pinta las cinco columnas |
| `updateLollipop` | 1991 | Producto | Actualiza altura, color y porcentaje de una |
| `_lpMax` | 2016 | Producto | Máximo común para escalar las varillas |
| `_lpH` | 2021 | Producto | Altura de una varilla |
| `_lpSessions` | 2022 | Producto | Sesiones que representa el periodo |
| `_lpTip` | 2029 | Producto | Texto al pasar el cursor |
| `_lpItemHTML` | 2038 | Producto | Marcado de una columna |
| `rumApp` | 5239 | Producto | Dice si el canal emite señales de comportamiento |
| `tickRum` | 5244 | Simulador | Simula clics de rabia, clics muertos, errores y salidas |
| `computeMecaDist` | 5266 | Producto | Calcula la distribución MECA; sin señales, ausente (FR-32) |
| `rumVolumeShare` | 5285 | Producto | Parte del volumen que puede emitir esas señales |
| `mechWeight` | 5290 | Producto | Peso mecánico configurado, 35 % de fábrica |
| `applySentimentBlend` | 5296 | Producto | Mezcla ORGA y MECA (FR-34) |
| `mecaShare` | 5311 | Producto | Parte mecánica de un estado |
| `rebalance` | 5807 | Simulador | Mueve al azar los porcentajes |
| `buildFrustrationSection` | 2487 | Producto | Señales de frustración por canal en el panel |

## Rendimiento, disponibles y actores

| Función | Línea | Destino | Qué hace |
|---|---|---|---|
| `renderMetrics` | 2056 | Producto | Pinta las cinco métricas con total y reparto |
| `computeMetricAttribution` | 5209 | Producto | Reparte cada métrica por actor; siempre suma 100 (FR-10) |
| `chMix` | 5326 | Producto | Qué actores atienden cada canal |
| `chShort` | 5327 | Producto | Nombre corto del canal |
| `chName` | 5328 | Producto | Nombre del canal |
| `_namePool` | 5348 | Simulador | Lista de nombres inventados |
| `buildHumanRoster` | 5355 | Simulador | Inventa el equipo humano |
| `buildAsaFleet` | 5372 | Simulador | Inventa la flota de ASA |
| `buildUserPool` | 5391 | Simulador | Inventa usuarios y sesiones |
| `rebuildEntities` | 5406 | Simulador | Vuelve a inventar los tres grupos |
| `computeAvailability` | 5412 | Producto | Disponibles por actor, sin contar dos veces (FR-20) |
| `AVG_AVAIL_TIME` | 5422 | Simulador | Duración usada para estimar usuarios simultáneos |
| `updateAvailableRow` | 5424 | Producto | Escribe la fila Disponibles y su punto |
| `openWho` | 5444 | Producto | Clic en una celda: abre «quién está detrás» |
| `_whoCtx` | 5459 | Producto | Interpreta qué actor y métrica se abrió |
| `whoToggleRow` | 5460 | Producto | Abre o cierra la ficha de una persona, instancia o sesión |
| `whoReveal` | 5461 | Con defecto | Muestra el nombre de un miembro; no lo registra (ID-04) |
| `whoOnSearch` | 5462 | Producto | Filtra la lista |
| `_chTags` | 5463 | Producto | Etiquetas de canal |
| `_esc` | 5464 | Sin uso | Neutraliza texto antes de pintarlo |
| `renderAvailableActivity` | 5467 | Producto | Vista Disponibles y su método |
| `renderEntityActivity` | 5499 | Producto | Elige la vista según el actor |
| `_whoHumans` | 5508 | Producto | Lista de agentes humanos |
| `_whoAsa` | 5551 | Producto | Flota de ASA |
| `_whoUsers` | 5592 | Producto | Usuarios y sesiones anónimas |
| `whoScopedTab` | 5627 | Producto | Texto de las otras pestañas en vistas por actor |
| `whoAlertsTab` | 5633 | Producto | Alertas que nombran al actor |

## Temas, acciones, preguntas y palabras

| Función | Línea | Destino | Qué hace |
|---|---|---|---|
| `initDynList` | 2080 | Producto | Prepara una lista ordenada |
| `tickDynLists` | 2087 | Simulador | Intercambia puestos al azar |
| `arrowFor` | 2119 | Producto | Flecha ↑ o ↓ |
| `renderDynList` | 2125 | Producto | Pinta la lista con negritas y flechas |
| `renderFAQ` | 2149 | Producto | Pinta las preguntas |
| `renderAccTemas` | 2157 | Producto | Pinta Acciones y Temas |
| `switchFaqTab` | 4432 | Producto | Cambia entre Preguntas y Palabras |
| `renderPopularWords` | 4441 | Producto | Prepara las palabras |
| `renderWordCloud` | 4455 | Producto | Pinta las palabras con su conteo |
| `tickWords` | 4467 | Simulador | Mueve los conteos al azar |
| `openFaqActionables` | 2283 | Producto | Abre el panel de la lista visible |

## Panel Actionables

| Función | Línea | Destino | Qué hace |
|---|---|---|---|
| `openActionables` | 2226 | Producto | Abre el panel para una métrica |
| `closeActionables` | 2249 | Producto | Cierra el panel |
| `switchActTab` | 2267 | Producto | Cambia de pestaña |
| `renderActivityTab` | 2372 | Producto | Elige la vista de Activity |
| `renderFaqActivity` | 2394 | Producto | Frecuencia de preguntas |
| `renderWordsActivity` | 2413 | Producto | Frecuencia de palabras |
| `renderSessionsActivity` | 2434 | Producto | Vista Sesiones |
| `renderAvgTimeActivity` | 2459 | Producto | Vista Tiempo Prom. |
| `renderSentimentActivity` | 2526 | Producto | Vista Sentimiento |
| `renderActionsActivity` | 2550 | Producto | Frecuencia de acciones |
| `renderTemasActivity` | 2568 | Producto | Frecuencia de temas |
| `renderNpsActivity` | 4512 | Producto | Vista NPS ponderado |
| `npsCategory` | 4511 | Producto | Promotor, pasivo o detractor |
| `renderGenericActivity` | 2586 | Producto | Últimas interacciones de una métrica |
| `getContextDescs` | 2594 | Simulador | Textos de ejemplo para esas interacciones |
| `buildFeed` | 2601 | Simulador | Inventa la lista de interacciones |
| `tStr` | 4510 | Producto | Hora de hace N minutos |
| `patternInsight` | 2631 | Producto | Frase que explica la métrica |
| `renderAlertsTab` | 2683 | Producto | Historial de alertas de la métrica |
| `renderAlarmsTab` | 2289 | Producto | Alarmas de la métrica |
| `renderActionsTab` | 2332 | Producto | Acciones de la métrica |
| `renderAnomaliesTab` | 5763 | Producto | Anomalías; sin ninguna propia, muestra todas |
| `updateAnomaliesBadge` | 5795 | Producto | Contador de anomalías |
| `updateAlertsBadge` | 6168 | Con defecto | Contador de alertas; suma recuperadas (D9) |
| `toast` | 4507 | Producto | Aviso breve abajo |
| `esc` | 2257 | Producto | Neutraliza texto antes de pintarlo |
| `safeId` | 2264 | Producto | Valida un identificador |

## Configuración: umbrales y respuestas

| Función | Línea | Destino | Qué hace |
|---|---|---|---|
| `_ensureResponses` | 2768 | Producto | Asegura la lista de respuestas |
| `_getThresholdOptions` | 2773 | Producto | Umbrales posibles para la métrica |
| `_webhookPicker` | 2811 | Sin uso | Selector de webhook |
| `_commChannels` | 2821 | Sin uso | Contactos disponibles |
| `_ncTypeIcon` | 2822 | Producto | Ícono del tipo de contacto |
| `renderConfigTab` | 2826 | Producto | Pinta la pestaña ⚙ |
| `switchConfigSubTab` | 2845 | Producto | Thresholds, Anomalies, AutoComm, AutoBotz |
| `_threshUnit` | 2856 | Producto | Unidad del límite |
| `renderThresholdsCfg` | 2958 | Producto | Pinta umbral, hora pico y respuestas |
| `_mechWeightRow` | 3090 | Producto | Control del peso mecánico |
| `_sentKeyParts` | 3105 | Producto | Separa estado y fuente de sentimiento |
| `onTS` | 3109 | Producto | Cambia qué umbral se edita |
| `toggleRespOpen` | 3110 | Producto | Abre una respuesta y guarda copia para cancelar |
| `saveResp` | 3117 | Producto | Guarda la respuesta |
| `cancelResp` | 3122 | Producto | Cancela y restaura |
| `addResp` | 3128 | Producto | Agrega una respuesta |
| `removeResponse` | 3129 | Producto | Borra una respuesta |
| `toggleRC` | 3130 | Producto | Marca un contacto en la respuesta |
| `commitThreshold` | 3133 | Producto | Guarda el umbral al cambiarlo |
| `saveTCfg` | 3155 | Producto | Guarda toda la subpestaña |
| `_thToggle` | 4852 | Producto | Abre o cierra una sección |
| `_thHead` | 4853 | Producto | Encabezado de sección |
| `_thKey` | 5656 | Producto | Clave del umbral según alcance |
| `_overrideIds` | 5660 | Producto | Actores con umbral propio |
| `_whoScopeRow` | 5663 | Producto | Selector: cada uno, grupo o específico |
| `_whoOptions` | 5706 | Producto | Umbrales según el alcance (CF-14) |
| `_whoUnit` | 5737 | Producto | Unidad en vistas por actor |
| `_respChooser` | 3302 | Producto | Menú Alert, Alarm, Action |
| `_toggleRespMenu` | 3311 | Producto | Abre ese menú |
| `_closeRespMenu` | 3312 | Producto | Cierra ese menú |
| `_flashSaved` | 3395 | Sin uso | Muestra «✓ Saved» |
| `_snapTake` | 4807 | Producto | Copia antes de editar |
| `_snapRestore` | 4808 | Producto | Restaura la copia (CF-21) |
| `_snapDrop` | 4814 | Producto | Descarta la copia |
| `_editBtns` | 4817 | Producto | Botones Save o Update y Cancel |
| `_askDel` | 4827 | Producto | Pide confirmar el borrado en la fila |
| `_cancelDel` | 4828 | Producto | Cancela el borrado |
| `_delRow` | 4829 | Producto | Fila de confirmación con cuántos lo usan (CF-23) |
| `_usageCount` | 4839 | Producto | Cuenta las respuestas que usan algo |

## Configuración: reglas de contenido y anomalías

| Función | Línea | Destino | Qué hace |
|---|---|---|---|
| `_ensureTextRules` | 2876 | Producto | Asegura la lista de reglas |
| `renderTextRulesCfg` | 2881 | Producto | Pinta las reglas de contenido |
| `addTextRule` | 2926 | Producto | Agrega una regla |
| `removeTextRule` | 2931 | Producto | Borra una regla |
| `addTextRuleResp` | 2935 | Producto | Abre el menú y agrega la respuesta a la regla |
| `doAddTextRuleResp` | 2943 | Sin uso | Copia anterior de addTextRuleResp |
| `saveTextRules` | 2949 | Con defecto | Guarda las reglas; el evaluador no las lee (D6) |
| `renderAnomaliesCfg` | 3181 | Producto | Pinta Known y Unknown Unknowns |
| `rules_addKnown` | 3263 | Producto | Agrega una regla conocida |
| `rules_openRule` | 3270 | Producto | Abre una regla |
| `rules_closeRule` | 3277 | Producto | Cierra una regla |
| `rules_saveRule` | 3278 | Producto | Guarda una regla |
| `rules_cancelRule` | 3283 | Producto | Cancela; si era nueva, la quita (CF-22) |
| `saveAnomalyCfg` | 3289 | Producto | Guarda la subpestaña |
| `rules_removeKnown` | 3298 | Producto | Borra una regla |
| `rules_addResp` | 3319 | Producto | Elige la respuesta de una anomalía |
| `doAddAResp` | 3322 | Producto | Agrega esa respuesta |
| `_anomRespCard` | 3330 | Producto | Tarjeta de respuesta de anomalía |
| `toggleAROpen` | 3353 | Producto | Abre una respuesta de anomalía |
| `_aRespAt` | 3369 | Producto | Localiza la respuesta |
| `_aRerender` | 3379 | Producto | Repinta la respuesta |
| `saveAResp` | 3383 | Producto | Guarda la respuesta |
| `cancelAResp` | 3388 | Producto | Cancela la respuesta |
| `toggleARC` | 3400 | Producto | Marca un contacto |
| `rules_removeResp` | 3414 | Producto | Borra la respuesta |

## AutoComm, AutoBotz y alcances

| Función | Línea | Destino | Qué hace |
|---|---|---|---|
| `renderAutoBotzCfg` | 3428 | Producto | Entrada a la lista de automatizaciones |
| `renderChannelsCfg` | 3437 | Producto | Lista de contactos y formulario |
| `editCh` | 3485 | Producto | Edita un contacto |
| `cancelEditCh` | 3490 | Producto | Cancela la edición |
| `saveEditCh` | 3494 | Producto | Guarda el contacto |
| `addNC` | 3503 | Producto | Crea un contacto |
| `updateNcPlaceholder` | 3512 | Producto | Ejemplo según correo, SMS, Slack o llamada |
| `doRemoveCh` | 3527, 3581 | Producto | Borra un contacto (definida dos veces) |
| `confirmRemoveCh` | 3532 | Sin uso | Confirmación anterior de borrado |
| `verifyNC` | 5121 | Con defecto | Botón Test; solo simula (D10) |
| `_scopeSelect` | 3432 | Producto | Selector de alcance |
| `_scopeChain` | 4870 | Producto | Cadena individuo → celda → métrica → Company (CF-02) |
| `_scopeLevelOf` | 4884 | Producto | Nivel de un alcance |
| `_scopeLabel` | 4890 | Producto | Nombre del alcance |
| `_scopeOptions` | 4903 | Producto | Alcances posibles aquí |
| `_inScope` | 4909 | Producto | Dice si una entrada aplica aquí (CF-01) |
| `_visibleComms` | 4913 | Producto | Contactos visibles; en Alarm solo Company (RS-10) |
| `_visibleBotz` | 4918 | Producto | Automatizaciones visibles |
| `_scopeChip` | 4921 | Producto | Etiqueta de alcance (CF-04) |
| `_cfgContext` | 4927 | Producto | Contexto que se configura |
| `abState` | 4987 | Producto | Estado de verificación; calcula STALE a 30 días (RS-31) |
| `abStateLabel` | 4994 | Producto | Texto del estado |
| `_abAgo` | 4999 | Producto | «Hace X» |
| `abById` | 5005 | Producto | Busca una automatización |
| `verifyAB` | 5008 | Con defecto | Verify y Run test; solo simulan (D10) |
| `_abFieldInputs` | 5023 | Producto | Campos según el tipo |
| `renderABFields` | 5037 | Producto | Repinta esos campos |
| `addAB` | 5041 | Producto | Crea una automatización |
| `cancelEditAB` | 5057 | Producto | Cancela la edición |
| `saveEditAB` | 5061 | Producto | Guarda e invalida la verificación (RS-32) |
| `renderChannelsCfgOrBotz` | 5079 | Producto | Repinta la subpestaña activa |
| `_abFormFields` | 5084 | Producto | Formulario de edición |
| `openAB` | 5108 | Producto | Abre una automatización |
| `closeAB` | 5113 | Producto | La cierra |
| `removeAB` | 5114 | Producto | La borra |
| `_autoBotzPicker` | 5133 | Producto | Selector en la respuesta, con su estado (RS-34) |
| `_renderAutoBotz` | 5148 | Producto | Pinta la lista |

## Configuración de una versión anterior (no se abre desde la pantalla actual)

| Función | Línea | Destino | Qué hace |
|---|---|---|---|
| `_notifChips` | 3590 | Sin uso | Fichas de notificación |
| `_toggleN` | 3601 | Sin uso | Marca una ficha |
| `_peakRow` | 3616 | Sin uso | Control viejo de hora pico |
| `_msgRow` | 3623 | Sin uso | Mensaje |
| `_saveBtn` | 3627 | Sin uso | Botón guardar |
| `renderSessionsConfig` | 3632 | Sin uso | Formulario de Sesiones |
| `saveSessionsConfig` | 3662 | Sin uso | Su guardado |
| `renderAvgTimeConfig` | 3673 | Sin uso | Formulario de Tiempo Prom., con límite por canal |
| `toggleChTimeThresh` | 3714 | Sin uso | Activa el límite de un canal |
| `saveAvgTimeConfig` | 3718 | Sin uso | Su guardado |
| `renderSentimentConfig` | 3734 | Sin uso | Formulario de Sentimiento |
| `toggleSentThresh` | 3792 | Sin uso | Activa el límite de un estado |
| `toggleSentNotif` | 3796 | Sin uso | Notificación de un estado |
| `saveSentimentConfig` | 3805 | Sin uso | Su guardado |
| `renderKeywordConfig` | 3821 | Sin uso | Formulario de palabras clave |
| `renderKeywordRules` | 3830 | Sin uso | Lista de esas reglas |
| `addKwRule` | 3881 | Sin uso | Agrega una |
| `removeKwRule` | 3890 | Sin uso | Quita una |
| `toggleKwNotif` | 3898 | Sin uso | Su notificación |
| `_saveKwRulesInPlace` | 3906 | Sin uso | Conserva lo escrito |
| `saveKeywordConfig` | 3917 | Sin uso | Su guardado |
| `renderQualityConfig` | 3927 | Sin uso | Formulario de Calidad |
| `toggleHumanQuality` | 3967 | Sin uso | Activa el límite humano |
| `saveQualityConfig` | 3971 | Sin uso | Su guardado |
| `renderMetricColConfig` | 3984 | Sin uso | Límites por columna de actor |
| `toggleColThresh` | 4030 | Sin uso | Activa uno de esos límites |
| `saveMetricColConfig` | 4034 | Sin uso | Su guardado |
| `toggleThreshInput` | 4054 | Sin uso | Activa un campo |
| `toggleNotif` | 4058 | Sin uso | Marca una notificación |

## BObee y voz

| Función | Línea | Destino | Qué hace |
|---|---|---|---|
| `openBobee` | 4069 | Producto | Abre BObee Intelligence y pide los tres análisis |
| `closeBobee` | 4110 | Producto | Cierra y detiene la voz |
| `bobeeBgClick` | 4116 | Producto | Clic fuera |
| `switchBobeeInsightTab` | 4098 | Producto | Explanation, Recommendation, Prediction |
| `buildBobeeContext` | 4121 | Producto | Resume el tablero para la IA |
| `loadBobeeInsights` | 4150 | Producto | Pide los análisis |
| `setBobeeBlock` | 4198 | Producto | Escribe un análisis |
| `sendBobeeChat` | 4210 | Producto | Envía una pregunta general |
| `appendBobeeMsg` | 4256 | Producto | Añade un mensaje |
| `bobeeLearnMore` | 4271 | Producto | Deep Dive: abre la métrica de la última alerta |
| `renderActBobeeTab` | 4619 | Producto | Chat de la métrica |
| `sendActBobeeChat` | 4644 | Producto | Pregunta sobre la métrica |
| `toggleConversation` | 4287 | Producto | Modo conversación |
| `runConvListen` | 4304 | Producto | Escucha, envía, habla y repite |
| `startHoldVoice` | 4554 | Producto | Empieza a dictar al mantener pulsado |
| `stopHoldVoice` | 4574 | Producto | Termina el dictado |
| `startVoiceInput` | 4579 | Sin uso | Reconocimiento de voz |
| `speakBobee` | 4609 | Producto | Lee la respuesta |

## Reloj, umbrales y alertas

| Función | Línea | Destino | Qué hace |
|---|---|---|---|
| `jitter` | 5806 | Simulador | Variación al azar |
| `tick` | 5821 | Simulador | Un ciclo: mueve cifras y evalúa |
| `restartSim` | 5867 | Simulador | Reinicia el reloj |
| `isInPeakWindow` | 5880 | Con defecto | Hora pico fija: 9–11 y 14–16 (D7) |
| `getCooldownMs` | 5886 | Producto | Enfriamiento: 15 ciclos |
| `deriveSeverity` | 5889 | Producto | Crítica desde 20 % pasado, o sostenida |
| `logAlert` | 5898 | Producto | Crea la alerta con su salud de canal |
| `logRecovery` | 5921 | Producto | Crea el registro de recuperación (RS-05) |
| `evaluateBreach` | 5935 | Producto | Decide latido, rojo, alerta, escalamiento y recuperación |
| `checkThresholds` | 6013 | Producto | Evalúa Sesiones, tiempo, métricas, columnas, canales y sentimiento |
| `checkKeywordRules` | 6099 | Con defecto | Evalúa reglas viejas, no las nuevas (D6) |
| `checkReactiveAnomaly` | 6148 | Producto | 3 cruces en 5 minutos crean una anomalía |

## Centros de inteligencia e informe

| Función | Línea | Destino | Qué hace |
|---|---|---|---|
| `openAnomaliesModal` | 6186 | Producto | Abre Anomaly Intelligence |
| `closeAnomaliesModal` | 6190 | Producto | Lo cierra |
| `anomaliesBgClick` | 6193 | Producto | Clic fuera |
| `filterAnomalyModal` | 6196 | Producto | Filtra por píldora |
| `buildChPerfSection` | 6219 | Producto | Canales degradados |
| `renderAnomaliesModal` | 6238 | Producto | Pinta el centro |
| `openAlertsModal` | 6325 | Producto | Abre Alert Intelligence |
| `closeAlertsModal` | 6329 | Producto | Lo cierra |
| `alertsBgClick` | 6332 | Producto | Clic fuera |
| `filterAlertModal` | 6336 | Producto | Filtra por píldora |
| `renderAlertsModal` | 6360 | Producto | Pinta el centro; causa raíz fija (D12) |
| `_renderResponsesSection` | 6440 | Producto | Respuestas configuradas |
| `openAlarmsModal` | 6461 | Producto | Abre Alarm Intelligence |
| `filterGenericModal` | 6463 | Producto | Filtra Alarmas y Acciones |
| `renderAlarmsModal` | 6471 | Con defecto | Pinta como alarmas despachadas las 3 últimas alertas, aunque ninguna alarma esté configurada |
| `openActionsModal` | 6508 | Producto | Abre Action Intelligence |
| `renderActionsModal` | 6509 | Con defecto | Pinta como ejecutadas las últimas alertas de métricas con acción configurada; no ejecuta nada |
| `downloadReport` | 6672 | Producto | Botón de descarga |
| `generatePDF` | 6682 | Producto | Arma el PDF del periodo |
| `updateNpsBadgeColor` | 6870 | Con defecto | Color del NPS; nunca se llama (D4) |
