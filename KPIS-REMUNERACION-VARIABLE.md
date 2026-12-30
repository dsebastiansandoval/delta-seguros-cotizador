# KPIs y remuneración variable — Beta 1.0

Fuente: "Especificación técnica para David — KPIs y remuneración variable (Beta 1.0)", Diego Viera, 28-dic-2026 (16 páginas). Transcrita acá completa para no depender de volver a abrir el PDF (`/Users/davidsandoval/Downloads/Especificación técnica para David — KPIs y remuneración variable (Beta 1.0).pdf`) si una conversación futura se compacta. Este documento es la referencia de negocio; el estado de la implementación vive en `ARCHITECTURE.md` (grep `KPI`).

## Terminología (mapeo confirmado con David, 30-dic-2026)

- **"Colaborador"** del documento = usuario con rol `AGENTE` en Cotizador Delta Seguros (Richard Escobar, Fernando Cabrera, Jorge, Amy — los 4 ya existen como usuarios `AGENTE` reales en producción).
- **"Freelance"** del documento = usuario con rol `FREELANCE` (ya existe en `src/db/seed.ts`, sin usarse todavía en ningún flujo antes de esta feature).
- `employee_id` de la especificación = `users.id` de un `AGENTE`.

## Decisiones de alcance (confirmadas con David, 30-dic-2026)

1. **Fase 1** (lo que se construye primero, ver `ARCHITECTURE.md` para el estado real): esquema completo de las 12 entidades + configuración + evaluación gerencial manual (las 13 notas) + motor de cálculo + dashboard. La nota de encuesta/freelance y el conteo de ventas de Jorge quedan en modo **manual** (Diego/David las digitan directamente), marcadas como tales — no se construye todavía el envío de correos con token ni la integración con Soft Seguros.
2. **Fase 2** (después, plan aparte): automatizar de verdad el envío de encuestas por correo + tokens de un solo uso, el conteo automático de ventas de Jorge contra el cotizador/Soft Seguros, y la exportación real a nómina. Depende de que Diego resuelva lo que el propio documento deja pendiente (sección 12 de este archivo).
3. El piloto de 3 meses es con **pago simulado** — no se exportan pagos reales a nómina todavía, pero el motor de cálculo se construye correcto desde ya, no es una maqueta.
4. El permiso para configurar sueldo fijo (dato protegido) es **solo `ADMIN`/`PLATFORM_ADMIN`**. El usuario `info@deltaseguros.com.ec` (usado por el equipo para probar conexiones con APIs de aseguradoras) se degrada de `ADMIN` a `SUPERVISOR` en producción para que no quede con acceso a sueldos, sin perder su capacidad de cotizar/probar APIs.
5. Calendario: envío de encuesta día 20 09:00, corte día 27 23:59:59, zona `America/Guayaquil`.
6. El boceto previo sin terminar (rama local `feature/desempeno-agentes`, nunca pusheada) **no se usa como base** — su tabla `agentFreelancers` es 1 freelance→1 agente, pero la especificación real exige muchos a muchos (ver sección 11 abajo). Se construye directo sobre `staging`.
7. Copia *soft* de identidad hacia staging: `npm run db:seed:kpi-from-prod` (`delta-check/src/db/kpi-seed-from-prod.ts`), corrido por David con `PROD_DATABASE_URL="postgres://...prod..." npm run db:seed:kpi-from-prod` — nunca se le pasa la connection string de producción al asistente. Copia solo email/nombre/rol/ramos de los 4 `AGENTE` + `info@deltaseguros.com.ec`, sin clave ni datos de negocio; para probar en staging se usa "Ver como este usuario" (`user:impersonate`). Solo lee de producción, nunca escribe ahí.

## 1. Alcance y criterios aprobados

- Cuatro colaboradores: Richard Escobar (ramos generales), Fernando Cabrera (vehículos y siniestros), Jorge (agentes y venta de leads vehiculares propios), Amy (asistencia médica y reembolsos).
- Calificación gerencial mensual de 1 a 10, una nota por indicador manual; comentario breve opcional. No enviar notas individuales ni comentarios durante el mes.
- Una encuesta consolidada por freelance cada mes, con preguntas diferenciadas por colaborador asignado, notas de 1 a 10 y opción "No aplica".
- Un indicador comercial objetivo: pólizas de vehículos efectivamente emitidas a partir de leads propios de Delta Seguros asignados a Jorge. Meta: ocho por ciclo; cumplimiento proporcional con tope del 100%.
- Resultado ponderado de 0 a 100 puntos. Bono máximo configurable como porcentaje de sueldo fijo; nunca exceder el máximo individual. Un único corte el día 27 y pago por nómina del mes siguiente.
- No automatizar pagos bancarios ni modificar Soft Seguros. El sistema de cotizaciones es el módulo central; aprovechar IDs existentes.

## 2. Indicadores por colaborador

**Richard Escobar — ramos generales** (evaluación directa 60% incl. nota operativa; gerencia+equipo 45% común)

| Código | Indicador | Peso | Fuente |
|---|---|---|---|
| R-01 | Emisiones de ramos generales | 30% | Diego |
| R-02 | Atención a freelance | 40% | Encuesta |
| R-03 | Operatividad y siniestros RG | 15% | Diego |
| R-04 | Trabajo en equipo | 15% | Diego |

R-01: equilibrio entre oportunidad de emisión (referencia: 24 horas laborables desde pedido completo), exactitud, seguimiento de pendientes y proactividad. Nota retrospectiva, no medir automáticamente SLA ni revisar todo el correo. R-03: orden y seguimiento de siniestros y demás pendientes de la operación, actualización y comunicación oportuna. R-04: colaboración, seguimiento de compromisos y mantener informado al equipo. Richard atiende a dos freelance según el organigrama conversado — confirmar la asignación vigente.

**Fernando Cabrera — vehículos y siniestros** (notas directas 80%)

| Código | Indicador | Peso | Fuente |
|---|---|---|---|
| F-01 | Evaluación gerencial | 30% | Diego |
| F-02 | Gestión operativa de siniestros vehiculares | 25% | Diego |
| F-03 | Atención a freelance | 20% | Encuesta |
| F-04 | Trabajo en equipo | 15% | Diego |
| F-05 | Gestión interna de cotizaciones | 10% | Diego |

F-01: criterio, autonomía, priorización y resolución de situaciones, sin repetir la nota operativa. F-02: orden, seguimiento, oportunidad y comunicación con clientes en siniestros vehiculares de toda la compañía. No medir por monto indemnizado o rechazo; distinguir retrasos de aseguradora. F-04: colaboración, seguimiento y comunicación interna. F-05: orden del proceso, seguimiento y calidad de las cotizaciones; la encuesta mide la experiencia externa, no el mismo criterio interno.

**Jorge — atención a agentes y leads** (notas directas 45%)

| Código | Indicador | Peso | Fuente |
|---|---|---|---|
| J-01 | Evaluación gerencial | 30% | Diego |
| J-02 | Atención y cotización a agentes | 35% | Encuesta |
| J-03 | Ventas de leads propias emitidas | 20% | Conteo validado |
| J-04 | Trabajo en equipo | 15% | Diego |

J-01: criterio, autonomía, organización y prioridades, no duplicar el número de ventas. J-02: calidad, rapidez, seguimiento y atención a agentes. J-03: cada emisión válida aporta 2,5 puntos globales hasta ocho; no cuentan contactos, cotizaciones, negocios pendientes, renovaciones ajenas ni leads de terceros. J-04: colaboración, seguimiento y comunicación interna.

**Amy — asistencia médica** (notas directas 80%)

| Código | Indicador | Peso | Fuente |
|---|---|---|---|
| A-01 | Evaluación gerencial | 30% | Diego |
| A-02 | Servicio de cuentas corporativas e individuales y reembolsos | 30% | Diego |
| A-03 | Atención a freelance | 20% | Encuesta |
| A-04 | Trabajo en equipo | 15% | Diego |
| A-05 | Gestión interna de cotizaciones | 5% | Diego |

A-01: criterio, autonomía, prioridades y resolución. A-02: oportunidad, seguimiento, orden y comunicación respecto a cuentas médicas y reembolsos; una sola nota global. A-04: colaboración, seguimiento y comunicación interna. A-05: orden, seguimiento y calidad del proceso interno de cotización. Amy atiende a todos los freelance en asistencia médica.

**Total de notas manuales directas de Diego: 13** (R-01,03,04 + F-01,02,04,05 + J-01,04 + A-01,02,04,05 = 3+4+2+4).

## 3. Calificaciones gerenciales

| Nota | Guía común |
|---|---|
| 1–4 | Deficiente: incumplimientos importantes o reiterados atribuibles |
| 5–6 | Por debajo de expectativas: fallas relevantes de oportunidad, gestión o calidad |
| 7–8 | Buen desempeño: gestión generalmente cumplida, con oportunidades de mejora |
| 9 | Muy buen desempeño: consistente, oportuno, ordenado |
| 10 | Excelente: gestión sobresaliente y confiable |

En una sola pantalla, Diego selecciona la nota de cada indicador manual y opcionalmente escribe una frase. Permitir guardar borrador y retomarlo. No exigir checklists, adjuntos ni observaciones por cada trámite. Si se detecta una incidencia grave, mostrar alerta privada y requerir revisión antes de aprobar, sin aplicar automáticamente sanciones ni alterar la escala aprobada. No penalizar retrasos no atribuibles ni premiar ocultación de reclamos. **Una nota faltante es pendiente, nunca cero.**

## 4. Encuesta mensual a freelance (Fase 2)

Envío aprobado: día 20 de cada mes desde `info@deltaseguros.com.ec`. Un correo por agente (freelance) con un enlace individual a los bloques de las personas (colaboradores) que tiene asignadas, sin importar si evalúa una, dos o cuatro personas. Las preguntas son específicas de cada función. Todos los ítems aceptan 1–10 o No aplica; comentarios opcionales. El encuestado no ve salarios, ponderaciones, resultados de otros ni respuestas de otros agentes.

**Preguntas sugeridas (validar redacción final con Diego):**

| Colaborador | Preguntas (califique cada aspecto de 1 a 10 o No aplica) |
|---|---|
| Richard | Rapidez en respuesta a cotizaciones; oportunidad y seguimiento de siniestros de ramos generales; tiempo de respuesta en solicitudes de pagos; calidad y oportunidad general de la atención. |
| Fernando | Rapidez en respuesta a cotizaciones vehiculares; oportunidad y seguimiento de siniestros vehiculares; calidad y oportunidad general de atención. |
| Jorge | Rapidez de cotización vehicular; claridad y calidad de cotizaciones; seguimiento comercial; calidad y oportunidad general de atención. |
| Amy | Rapidez de respuesta en cotizaciones de asistencia médica; oportunidad y seguimiento de reembolsos; respuesta a consultas de asistencia médica; calidad y oportunidad general de atención. |

**Cálculo de encuesta y faltantes:** cada agente (freelance) tiene igual peso dentro del bloque de cada colaborador. Primero se obtiene el promedio de las respuestas numéricas válidas de ese agente sobre el colaborador, excluyendo "No aplica". Después se promedian las notas de todos los agentes con evaluación válida. Ejemplo: agente A califica 8, 10, No aplica, 9 → promedio 9. Agente B califica 7, 8, 9, 8 → promedio 8. Nota del bloque = 8,5; para Richard aporta 40 × 8,5 / 10 = 34 puntos.

Si un freelance no responde al corte, Diego puede responder por él con una nota sustitutiva, identificada como `GERENCIA_SUSTITUTA` (nunca falsificar una respuesta del freelance). Los "No aplica" de encuestas contestadas quedan fuera del cálculo, sin penalización. Si todo un bloque queda "No aplica" y no existe ninguna nota numérica aplicable, dejarlo **pendiente** y solicitar nota sustitutiva de Diego — no usar un cero ni un diez automático. Prohibido doble conteo: si hay una respuesta válida del agente, no usar sustitución en el mismo bloque.

**Reglas de envío y captura:** maestro de freelance con ID, nombre, correo activo, relación vigente con cada colaborador (**muchos a muchos**); congelar destinatarios y versión de preguntas por ciclo, sin permitir que un evaluado escoja quién lo califica. Token aleatorio único por agente/ciclo, con vencimiento al corte; almacenar hash, no exponer ID ni notas en URL. Enlace HTTPS; permitir una sola respuesta final por agente con sus bloques (o un único envío definitivo). Envío desde `info@deltaseguros.com.ec` mediante canal autorizado — **ya resuelto para este proyecto: se reusa Resend** (`src/lib/email.ts`), no hace falta integrar Microsoft 365 Graph API. No hay recordatorio automático (opción configurable para Diego). Resultados desglosados por agente solo visibles para Diego.

## 5. Conteo de ventas emitidas de Jorge (Fase 2)

Regla aprobada: ocho ventas válidas = 100% del indicador, con progreso proporcional desde la primera póliza; tope 20 puntos globales. Fórmula: `nota_leads = min(10, 10 × ventas_válidas / 8)`; `puntos J-03 = 20 × nota_leads / 10`. Cada una aporta 2,5 puntos: 0 = 0, 4 = 10, 7 = 17,5, 8 o más = 20.

Para validar una venta: ramo vehículos, origen lead propio Delta, Jorge asignado, estado EMITIDA, número/ID único de póliza y fecha real de emisión dentro del ciclo. No exigir pago confirmado como condición adicional — la evidencia aprobada es póliza emitida. Verificar vínculo con lead y cotización, deduplicar por ID de póliza o llave aseguradora+número de póliza; no contabilizar dos cotizaciones de la misma venta. El sistema debe mostrar listado de emisiones elegibles y rechazadas con motivo. No permitir a Jorge cambiar el origen o fecha sin trazabilidad y autorización.

**Integración mínima propuesta:** revisar si el cotizador ya guarda ID de lead, vendedor, ramo, estado, número de póliza y fecha de emisión. Si faltan campos, agregarlos al flujo existente. Soft Seguros registra las pólizas; si no existe API o exportación confiable, crear un registro de emisión validable en el cotizador, con referencia verificable a Soft Seguros. Diego revisa solo discrepancias o un resumen, no transcribe todas las pólizas. La confirmación de póliza, reglas de endosos/anulaciones/reemisiones y atribución de ventas múltiples del mismo lead deben validarse antes de programar. No descontar bonos ya liquidados sin política laboral aprobada.

## 6. Motor de cálculo

Todos los pesos se almacenan como puntos de 0 a 100 (30 representa 30 puntos), no como fracciones. Cada nota manual (M) está entre 1 y 10; la encuesta (E) es promedio numérico entre 1 y 10; la nota de leads (L) está entre 0 y 10. **Puntos de un indicador = peso × nota / 10**. **Puntuación global S = suma de los puntos de todos los indicadores del colaborador**. No redistribuir pesos ni sustituir sin registro y aprobación. Mantener alta precisión decimal y usar S sin redondeo intermedio para seleccionar tramo; presentar dos decimales sin ocultar el tramo real. El resultado final de dinero se redondea a centavos.

**Escala de bonificación aprobada (común a los cuatro):**

| Puntuación global S | Factor de pago F |
|---|---|
| S inferior a 70 | 0% |
| 70 ≤ S < 80 | 30% |
| 80 ≤ S < 90 | 60% |
| 90 ≤ S < 95 | 80% |
| 95 ≤ S ≤ 100 | 100% |

No interpolar ni pagar más del máximo. Ejemplo: 79,99 paga 30%; 80 paga 60%. El bono no es igual al porcentaje de cumplimiento. Salario fijo no se reduce por incumplimiento.

**Fórmulas de remuneración:**

| Colaborador | Tasa máxima sobre sueldo fijo |
|---|---|
| Richard | 15% |
| Amy | 15% |
| Fernando | 17% |
| Jorge | 17% |

`Bono máximo = sueldo fijo mensual × tasa individual`. `Bono bruto ganado = bono máximo × F`. `Remuneración bruta = sueldo fijo + bono bruto ganado`. Los salarios reales se configuran exclusivamente por gerencia en el sistema seguro. El sueldo de referencia, tasa y versión de escala se congelan para cada ciclo; cambios efectivos únicamente hacia períodos futuros, salvo corrección auditada.

**Ejemplo de prueba con sueldo ficticio (Fernando):** gerencia 9 × 30/10 = 27 puntos; siniestros 8 × 25/10 = 20; freelance 8 × 20/10 = 16; equipo 9 × 15/10 = 13,5; cotizaciones 8 × 10/10 = 8. S = 84,5; factor 60%. Para un sueldo de prueba USD 500, la tasa 17% da un máximo de USD 85 y un bono de USD 51. El correo indica 84,50% de cumplimiento, 60% del bono máximo y USD 51,00 brutos.

**Presupuesto de referencia interno aprobado:** USD 437,90 de bonos brutos máximos mensuales para los cuatro, más una provisión estimada de 33% para cargas laborales, equivalente a USD 582,41 de costo incremental mensual (USD 6.988,88 al año sin redondeo mensual). Techo presupuestario orientativo USD 600 mensuales. No programar el 33% como tasa legal, ni reducir automáticamente un bono ganado si el presupuesto se supera. La contabilización de IESS patronal, fondos de reserva, décimo tercero, vacaciones y otras obligaciones aplicables debe confirmarla el contador según la situación de la empresa y cada empleado; no es un cálculo de nómina definitivo.

## 7. Calendario y cierre único

| Hito | Comportamiento |
|---|---|
| Día 20 | Envío de un correo de encuesta por freelance asignado (Fase 2; Fase 1 es no-op) |
| Días 20–27 | Respuestas, revisión de notas, conteo de ventas y sustituciones si faltan respuestas |
| Día 27 | Corte único de todos los KPIs. Congelar universo de eventos y respuestas; no hay corte adicional de ventas |
| Después del corte | Diego revisa notas pendientes/sustituciones referidas al ciclo cerrado, aprueba el resultado definitivo y dispara un único correo individual por colaborador (Fase 2) |
| Mes siguiente | Exportar el bono bruto aprobado al rol de pagos (Fase 2) |

**Regla técnica de ciclo:** período etiquetado por mes de su corte; desde el día 28 del mes anterior inclusive hasta el día 27 del actual inclusive, zona `America/Guayaquil`. Ejemplo: ciclo enero 2027 = 28 dic 2026–27 ene 2027; pago febrero 2027. Emisión del 28 de enero entra en el ciclo febrero (pago marzo). En primera activación definir desde qué fecha se contabiliza; ausencia de datos anteriores no implica cero. Horario de envío y corte: 09:00 y 23:59:59 respectivamente, incluso fines de semana (confirmado con David, 30-dic-2026). Confirmar horario de aprobación y cómo operar si falla el envío. La encuesta enviada el 20 se refiere al ciclo que cierra el 27. Las notas manuales tardías que Diego complete por una incidencia se refieren al ciclo cerrado, no implican reabrir el universo ni crear un segundo cierre.

**Estados recomendados:** `ABIERTO → ENCUESTA_ENVIADA → CORTE_CONGELADO → PENDIENTE_REVISION → APROBADO → NOTIFICADO / EXPORTADO`. Estado y marcas de envío/exportación independientes para que fallar un correo no altere la aprobación. Bloquear aprobación si hay una nota o encuesta sin resolución, venta sin validar que cambia el resultado o error de cálculo. Permitir una reapertura excepcional para corrección, autorizada por Diego con motivo y nueva versión, sin recalcular silenciosamente ni enviar correos duplicados.

## 8. Módulo dentro del sistema de cotizaciones

| Pantalla | Contenido mínimo |
|---|---|
| Configuración | Colaboradores, perfiles, sueldo protegido, tasa de bono, indicadores/pesos, escala, calendario, agentes asignados y preguntas. Versionar los cambios. |
| Evaluación mensual | Cuatro tarjetas con 13 notas manuales totales, comentario opcional por nota, guardar borrador, nota de encuesta de solo lectura y ventas de Jorge. |
| Encuestas | Fechas de envío/corte, estado por agente, resultados por colaborador, No aplica, acceso privado a respuestas, sustitución de faltantes, reintento de envío (Fase 2). |
| Leads Jorge | Conteo de pólizas emitidas válidas, progreso 0–8, lista de respaldo, inconsistencias, exclusiones y revisión (Fase 2). |
| Dashboard gerencial | Nombre, puntos por indicador, S, tramo/F, bono máximo/ganado, alertas de datos faltantes, costo agregado estimado; filtro por ciclo e histórico. |
| Cierre/aprobación | Previsualización de cuatro resultados, revisión de inconsistencias y pendientes, aprobación conjunta con una acción; bloquear si incompleto. |
| Mis resultados | Empleado: solo desglose propio, puntuación, factor y bono bruto, fecha de pago prevista; histórico propio si se incorpora portal. |
| Exportación nómina | Archivo CSV o XLSX con ID empleado, ciclo, mes de pago, sueldo de referencia si autorizado, tasa, S, F, bono bruto y versión; acceso restringido (Fase 2). |

La versión beta debe priorizar una experiencia simple: en el tablero del 27, Diego ve las cuatro tarjetas con las notas pendientes; puede sustituir encuestas que falten, inspeccionar excepciones y aprobar todo. El módulo no obliga a generar reportes individuales manuales ni a registrar datos operativos que hoy no están disponibles.

**Correo automático al colaborador (Fase 2):** enviar tras aprobación, uno por colaborador, a su correo registrado. No incluir datos de otros colaboradores, respuestas identificadas de freelance ni comentarios gerenciales privados. Propuesta: permitir solicitar revisión privada a Diego sin publicar el detalle al equipo.

## 9. Diseño técnico mínimo (referencial del PDF — ver `src/db/schema/kpi.ts` por el esquema real construido)

Adaptar a las tecnologías y base de datos existentes — nombres de tablas/endpoints del PDF son referenciales, el esquema real vive en `src/db/schema/kpi.ts` y puede diferir en nombre (sigue la convención Drizzle del proyecto).

Entidades del PDF: `kpi_employee_config`, `kpi_plan`/`kpi_indicator`, `kpi_agent_assignment`, `kpi_cycle`, `kpi_manual_rating`, `kpi_question`/`kpi_invitation` (Fase 2), `kpi_response`/`kpi_answer` (Fase 2), `kpi_survey_substitution` (Fase 2), `kpi_lead_sale` (Fase 2), `kpi_result`, `kpi_payout`, `kpi_mail_job`/`audit_log` (Fase 2 para mail_job, `audit_log` ya existe en el proyecto como `auditLogs`).

**Validaciones y servicios (guía, no literal):** pesos por plan deben sumar exactamente 100; notas manuales y encuestas en rango 1–10 (enteros en captura, promedios decimales); estado No aplica mutuamente excluyente con valor numérico; tasa 0–100%; meta de leads positiva; S entre 0 y 100. No usar floats para dinero — usar centavos enteros (`src/domains/shared/money.ts`, ya existente). Guardar hora UTC y usar `America/Guayaquil` para corte. Idempotencia de cálculo y envío por ciclo+destinatario+tipo+versión; no modificar resultados aprobados por cambios posteriores de fuente — se resuelve con el snapshot en `kpi_result`.

**Permisos y confidencialidad aprobados:**

| Rol | Acceso |
|---|---|
| Diego/Gerencia | Configuración monetaria, notas, respuestas y comentarios individuales de agentes, resultados de todo el equipo, aprobación y exportación |
| Colaborador | Solo sus resultados aprobados y su bono; no puede consultar respuestas individuales de agentes ni datos de compañeros, ni editar ponderaciones o notas |
| Freelance | Únicamente su formulario asignado durante el ciclo, mediante enlace personal; no ve resultados de empleados |
| Nómina / contador | Solo archivo de nómina y datos necesarios si Diego autoriza acceso; no encuestas individuales |
| David / soporte técnico | Entorno de desarrollo con datos sintéticos; acceso productivo mínimo, temporal y auditado si se autoriza; no rol gerencial ni consulta rutinaria de sueldos/respuestas |

Aplicar autorización por objeto y servidor, no solo ocultar columnas de interfaz (ya es el criterio del proyecto, `requirePermission()`). Proteger datos salariales y respuestas con mínimos privilegios, cifrado y retención definida; no almacenar información clínica ni datos de salud de beneficiarios en la encuesta o dashboard. No registrar tokens, salarios o comentarios sensibles en logs generales.

## 10. Calidad, equidad y alertas

La calidad forma parte de las notas gerenciales y preguntas de servicio, sin multiplicador adicional ni penalización no acordada. Revisar resultados atípicos, quejas atribuibles o inconsistencias antes de aprobar. Si existen dudas, solicitar aclaración en privado y registrar motivo de cambios. Evitar premiar simples cotizaciones, duplicación de pólizas, emisiones artificiales, presión al cliente o promesas de cobertura sin respaldo. Evitar que agentes califiquen servicios que no utilizaron (No aplica); confidencialidad de comentarios; no revelar quién puntuó bajo. No castigar falta de respuesta externa (sustitución de Diego documentada). Las notas subjetivas son una limitación de la beta, se revisará consistencia al finalizar el piloto.

## 11. Pruebas de aceptación con datos sintéticos

| Prueba | Resultado esperado |
|---|---|
| Matrices R/F/J/A | Cada suma exactamente 100 y hay 13 notas directas |
| Nota 9, peso 30 | 27 puntos |
| Encuesta A: 8, No aplica, 10; B: 8 | Promedios 9 y 8; bloque 8,5 |
| Agente sin respuesta | Pendiente; Diego registra sustitución auditada una sola vez |
| Todos No aplica | No se convierte en cero; solicitar resolución de Diego |
| 0/1/4/7/8/9 emisiones válidas de Jorge | 0/2,5/10/17,5/20/20 puntos |
| Póliza cotizada o duplicada | No incrementa contador |
| Póliza emitida el 27 y otra el 28 | Primera al ciclo actual; segunda al siguiente |
| S = 69,99/70/79,99/80/89,99/90/94,99/95/100 | Factor 0/30/30/60/60/80/80/100/100% |
| Sueldo de prueba $500, tasa 17%, S=84,5 | Bono máximo $85; bono bruto $51 |
| Nota manual faltante | No permite aprobación; no la sustituye por cero |
| Agente asignado a 4 empleados | Un correo y un formulario con cuatro bloques; solo una respuesta válida por bloque |
| Empleado intenta abrir dato ajeno o respuesta de agente | Acceso denegado también por API y exportación |
| Job ejecutado dos veces o se reintenta tras fallo | No hay correos duplicados ni doble conteo |
| Cambio de sueldo o escala posterior al cierre | No altera histórico aprobado |
| Enero cerrado 27 enero | Exportación identifica pago febrero; las ventas del 28 van a febrero |

## 12. Parámetros por validar antes del lanzamiento (quién debe resolver cada uno)

| Responsable | Decisión / verificación |
|---|---|
| Diego | Lista actual de freelance y correos por colaborador; preguntas definitivas; promedio igual por agente y tratamiento de sustitución para bloques sin notas; distinguir No aplica de falta de respuesta |
| Diego | Confirmar hora del corte/envío (**ya confirmado: 09:00/23:59:59 América/Guayaquil**); primera fecha de ciclo; aprobación y si el piloto de tres meses será con pago real o simulación (**ya confirmado: simulado**); política de ausencias, vacaciones, licencias, altas, bajas y cambios salariales |
| Diego y David | Validar origen lead propio, unicidad de venta, acceso a datos de emisiones de Soft Seguros/cotizador, anulaciones, endosos, reemisiones y quién verifica discrepancias — **pendiente, bloquea Fase 2** |
| David | Tecnología existente (**resuelto: Resend ya integrado, no Microsoft 365**); campos disponibles; permisos del buzón info; proveedor de correo, reintentos, protección de tokens, permisos de acceso, exportación, respaldos y ambiente de pruebas |
| Contador / asesor laboral | Confirmar tratamiento del variable en rol de pagos, aportes, fondos de reserva, décimos, vacaciones, provisiones e impuestos aplicables; costo real frente a USD 600; comunicación y condiciones del esquema |
| Diego y David | Revisar la propuesta de USD 990 y confirmar entregables, alcance, cronograma, pruebas, capacitación y soporte; no se presume que todas las funcionalidades aquí descritas estén incluidas en el precio |

## 13. Entrega y salida a producción

1. David revisa esta especificación y devuelve el mapa de campos existentes, integración de emisiones, método de correo y dudas de alcance — **hecho, 30-dic-2026, ver decisiones de alcance arriba**.
2. Diego confirma los parámetros pendientes de negocio; el contador valida el presupuesto y la nómina. Cargar datos reales de remuneración solo en configuración protegida.
3. Desarrollar configuración, formulario de gerencia, encuestas (Fase 2), contador de Jorge (Fase 2) y motor de cálculo; completar aprobación, correos (Fase 2), exportación (Fase 2) y seguridad.
4. Validar los casos de aceptación con datos ficticios; hacer prueba integral desde el correo de encuesta hasta la exportación, sin enviar comunicaciones reales ni liquidar pagos.
5. Piloto de tres meses; medir minutos que Diego dedica a la revisión, respuestas de agentes, consistencia de notas, incidencias y costo. Revisar escalas y metas de forma prospectiva, sin alterar períodos ya liquidados. El modo pagado o simulado se define antes del arranque (**ya confirmado: simulado**).

**Criterio de aceptación de la beta:** Diego puede completar sus 13 notas directas, resolver excepciones de encuesta, revisar el conteo de Jorge, aprobar los cuatro resultados en una pantalla y obtener cuatro comunicaciones individuales y un archivo de nómina, todo con un único corte, sin operar en paralelo una planilla manual y sin exponer salarios ni encuestas individuales. (Encuestas/conteo automático/correos/exportación son Fase 2 — en Fase 1 esas piezas son manuales pero el resto del criterio ya aplica.)
