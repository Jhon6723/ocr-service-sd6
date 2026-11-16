# ADR-0013: Expand–Migrate–Contract para la transición incremental del OCR

- Estado: Aceptado para el diseño y el ensayo del Laboratorio E.7 por solicitud de Jhon Rivera; el corte productivo requiere validación posterior.
- Fecha de registro: 2026-11-15.
- Decisores: Jhon Rivera solicita adoptar EMC; revisión operativa del equipo y autorización del corte pendientes. No implica aprobación del PO.
- Alcance: historia #53, backfill selectivo de documentos y transición del procesamiento OCR; no migración completa de Paperless-ngx.
- Estado de ejecución: estrategia documentada; backfill, reconciliación entre motores y rollback operacional todavía no ejecutados.

## Contexto

La Fase 1 extrae una capacidad de procesamiento, no el sistema documental completo. Paperless-ngx conserva la SPA, la subida, los documentos y su gobierno. El plugin delgado llama a una ACL independiente y esta consume la API OCR. La API y el Worker modernos poseen sus trabajos y resultados.

El laboratorio exige diseñar y ejecutar una migración con backfill, idempotencia, validación, corte y rollback. Una prueba sobre controladores inventados o la ejecución de una operación sobre fixtures no demuestra que el pipeline OCR haya procesado documentos reales. Este ADR separa el diseño aprobado de la evidencia que falta producir.

En develop existe el scaffold OCR con adaptadores in-memory. El README declara pendientes los adaptadores reales de PostgreSQL, RabbitMQ, almacenamiento, autenticación y motor/consumidor OCR. La definición de la frontera de artefactos de ADR-0009 también sigue pendiente. Estas capacidades son condiciones de entrada del ensayo integral, no resultados de este ADR.

## Decisión

Se adopta Expand–Migrate–Contract como estrategia principal:

1. **Expand:** incorporar capacidades y contratos compatibles sin retirar la ruta OCR anterior ni modificar la entrada por Paperless.
2. **Migrate:** procesar un corpus autorizado, pequeño y trazable mediante un backfill reanudable; reconciliar cada documento antes de habilitar el corte.
3. **Contract:** retirar únicamente elementos transitorios de la extracción después de la estabilización y una revisión explícita. No eliminar documentos, metadatos, usuarios, permisos ni migraciones aplicadas.

No se adopta escritura dual por defecto. Las subidas continúan teniendo un único propietario: Paperless. Comparar resultados en sombra no autoriza dos escritores sobre el documento ni dos jobs remotos para una misma intención. Si surge una necesidad de escritura dual, deberá justificarse con su resolución de conflictos, duración, mecanismo de deduplicación y criterio de retiro antes de implementarla.

Aceptar este ADR no acepta ADR-0008 ni ADR-0009, no implementa sus propuestas y no habilita una migración productiva.

## Ownership, alcance y exclusiones

| Información | Propietario | Tratamiento |
| --- | --- | --- |
| Originales, archivos históricos y versiones documentales | Paperless-ngx | Permanecen disponibles en el legado; acceso por API/exportación autorizada |
| Metadatos, usuarios, permisos y auditoría documental | Paperless-ngx | No se copian como tablas al OCR |
| Texto OCR histórico | Paperless-ngx | Baseline inmutable de comparación; no se presenta como salida de Scribe.js |
| Jobs, intentos, estados y referencias de resultados modernos | OCR | Persistencia y contratos propios del servicio |
| Artefactos de entrada/salida del OCR | Frontera de almacenamiento pendiente de #45/ADR-0009 | Solo se utilizan después de definir quién los publica y su contrato |
| Ledger, checkpoints y discrepancias del backfill | Comando administrativo de OCR | Estructuras temporales del servicio, nunca de la ACL |
| Traducción de payloads y polling síncrono del plugin | ACL independiente | Sin acceso a ninguna base del legado ni del OCR |

Se excluyen del backfill inicial documentos no autorizados, eliminados, versiones inestables, archivos cifrados sin autorización de apertura y objetos sin una identidad de origen verificable. Cada exclusión se registra; no se oculta para aumentar artificialmente la cobertura.

No se redirigen las subidas de la SPA directamente al OCR ni se traslada esta orquestación a Kong. Tampoco se pone todo Paperless en solo lectura: se congela el manifiesto del corpus, no la aplicación.

## Fases y puertas de control

| Fase | Actividades | Condición de salida |
| --- | --- | --- |
| Expand | Verificar contratos versionados, autenticación aplicable, persistencia, broker, artefactos, observabilidad y rollback por configuración; preservar ruta anterior | #51 aprobada y #52/#47 ejecutadas para el recorrido que se ensayará; restauración verificada |
| Migrate: inventario | Obtener un export o snapshot lógico autorizado, identificar documento/versión, baseline de texto y hash binario | Manifiesto inmutable y conciliado; exclusiones explícitas; sin acceso directo a la DB del legado |
| Migrate: backfill | Reservar intención, publicar artefacto por el contrato acordado, crear job 202, persistir su ID y consultar estado/resultado | Cada intención tiene un resultado terminal o una excepción identificada; no hay envíos ambiguos ocultos |
| Migrate: verificación | Repetir, interrumpir y reanudar; reconciliar conteos, archivos y texto; ensayar rollback | Mismos documentos/versiones, sin duplicados ni pérdidas; evidencia anterior/posterior preservada |
| Corte | Habilitar la configuración moderna solo en el entorno autorizado y ejecutar el corpus de aceptación | Documentos históricos y nuevos accesibles; umbrales satisfechos; autorización registrada |
| Contract | Mantener observación y reversibilidad; revisar retiro de estructuras temporales | Ventana de estabilización cumplida y aprobación específica de retiro |

El score del parser es una palanca de configuración, no un balanceador porcentual. Este ADR no afirma que exista canary automatizado por documento. Un corte por cohortes requerirá un mecanismo explícito y probado; no se simula con porcentajes escritos en un runbook.

## Diseño del backfill e idempotencia

El ejecutable administrativo deberá vivir en ocr-service, en TypeScript, sin importar internals de la ACL o del legado. Consumirá únicamente una API/exportación autorizada. La implementación se coordina con #44 y #45; no se introduce otro motor de persistencia de producción para evitar esas dependencias.

### Identidad y trazabilidad

La clave de intención incluye sistema de origen, identificador de documento, versión binaria inmutable y versión/configuración del motor. No incluye el ID de ejecución: repetir el mismo corpus con otra ejecución no debe generar otro trabajo por ese solo hecho.

Se preservan:

- Identificador de documento y versión de Paperless.
- SHA-256 del original exportado, calculado sobre bytes. No se compara contra un checksum legado si usa otro algoritmo.
- Identificador de ejecución, versión del manifiesto y configuración del motor.
- Referencia del artefacto de entrada y job_id confirmado por la API.
- correlation_id y external_reference para trazabilidad, no como identidad autenticada.
- Referencia al resultado y estado de reconciliación.

### Estructuras de control propuestas, todavía no creadas

| Estructura | Finalidad y restricciones |
| --- | --- |
| ocr_migration_run | Versión del manifiesto, operador, tiempos, configuración y estado de la ejecución |
| ocr_migration_item | Identidad de origen, versión/configuración del motor, estado, job_id, referencias y último error; índice único sobre la clave de intención, independiente del run |
| ocr_migration_checkpoint | Posición de descubrimiento en el manifiesto y ejecución propietaria; no sustituye el estado por ítem |
| ocr_migration_discrepancy | Diferencia detectada, severidad, evidencia, resolución y responsable |

Estas tablas pertenecen a la DB del OCR. Se crearán con migraciones incrementales cuando se acuerde el mecanismo de persistencia. No se modifica ni se elimina ninguna migración aplicada. La ACL no consulta este ledger.

### Protocolo de ejecución

1. Validar el manifiesto y reservar la intención mediante una restricción única y un mecanismo de exclusión concurrente.
2. Verificar/publicar el artefacto usando el adaptador acordado y persistir su referencia.
3. Persistir el estado SUBMITTING antes de invocar POST /v1/ocr/jobs.
4. Ante 202 válido, guardar el job_id y continuar mediante GET de estado y resultado con polling acotado.
5. Persistir cada transición y avanzar el checkpoint de descubrimiento. Al reanudar, consultar primero los ítems no terminales; un checkpoint avanzado no significa que todos terminaron.
6. Reutilizar jobs confirmados; no volver a crearlos por reiniciar el proceso o cambiar el run_id.
7. Si la creación pudo llegar al servidor pero no se confirmó el ID, marcar UNCERTAIN y detener esa intención. No hacer un POST ciego.

Una restricción única local no garantiza exactamente una creación remota: existe una ventana entre la aceptación HTTP y la persistencia del ID. El contrato actual no publica una clave de idempotencia ni una consulta inequívoca de jobs por intención. Hasta resolver esa ventana, la recuperación exige conciliación operativa y no puede declararse automática. Debe definirse un contrato compatible o un procedimiento verificable antes de cerrar #53.

Los cambios del origen posteriores al manifiesto se registran como una nueva versión o discrepancia. No se mezclan silenciosamente con el snapshot.

## Verificación y umbrales

| Control | Criterio de aceptación del ensayo |
| --- | --- |
| Conteos | Descubiertos = verificados + pendientes + fallidos/cuarentena + ambiguos; categorías excluyentes |
| Cobertura | 100 % del corpus elegible verificado antes del corte; excepciones explícitas bloquean su inclusión |
| Duplicados | Cero intenciones duplicadas y cero jobs adicionales por repetición o reanudación confirmada |
| Huérfanos | Cero resultados/jobs sin origen conciliado y cero ítems aceptados sin job_id |
| Campos requeridos | Cero identidades, versiones, referencias o estados obligatorios ausentes |
| Integridad binaria | SHA-256 del archivo leído de destino igual al del original autorizado; algoritmos iguales |
| Calidad OCR | Similitud normalizada y revisión de campos críticos; umbral calibrado y aprobado sobre un piloto |
| Acceso | Todos los documentos anteriores y los de transición accesibles por la API de Paperless después del rollback |
| Seguridad | Sin secretos, contenido documental ni trazas expuestos en respuestas de error o informes públicos |

Para texto se propone normalización Unicode NFKC y de espacios, preservando el contenido significativo, y dos métricas:

```text
similitud_levenshtein = 1 - distancia(a, b) / max(longitud(a), longitud(b))
jaccard_tokens = |tokens(a) ∩ tokens(b)| / |tokens(a) ∪ tokens(b)|
```

Si ambos textos están vacíos, el caso no se acepta automáticamente: se distingue página en blanco conocida de fallo de extracción. Los hashes del texto no son una medida de calidad OCR.

Un 0,98 copiado de otro documento no es un umbral justificado. El piloto debe incluir documentos cortos/largos y degradados; revisar cambios de cifras, identificadores y negaciones aunque la similitud global sea alta. Se documentarán la distribución de diferencias, el umbral aprobado y su justificación. Actualmente no hay resultados Tesseract/Scribe.js comparables del pipeline definitivo y no se publica una métrica ficticia.

## Ventanas, responsables y observabilidad

Las siguientes son ventanas de control propuestas para el ensayo, no mediciones ni promesas de duración productiva:

| Ventana | Trabajo y presupuesto | Responsable |
| --- | --- | --- |
| W0: preparación | Registrar inicio/fin, versiones, autorización y manifiesto; no admitir nuevas versiones dentro del lote | Operador del ensayo; Jhon coordina la documentación |
| W1: backfill | Lote inicial de hasta 10 documentos sintéticos; pausar entre lotes para conciliar, sin concurrencia hasta validar idempotencia | Responsable OCR y operador |
| W2: fallo y recuperación | Interrumpir tras un checkpoint confirmado; reanudar y repetir; un fallo tras SUBMITTING debe quedar ambiguo, no reenviado | Responsable de pruebas |
| W3: corte y rollback | Cambios únicamente en el stack aislado autorizado; parar si falla cualquier control de integridad | Operador y responsable del legado |
| W4: estabilización | Observación propuesta de 24 horas antes de considerar Contract; duración definitiva acordada por el equipo | Equipo y responsable de aprobación |

El acta de ejecución deberá identificar a las personas que asumieron esos roles, el inicio/fin real, incidencias y aprobación. Las asignaciones de roles no acreditan participación ya realizada.

Monitorear progreso, pendientes, UNCERTAIN, discrepancias, jobs fallidos, edad de cola, 5xx y p95. Comparar latencia y tasa de error con una línea base medida; el presupuesto de regresión debe aprobarse antes del corte. Un fallo de integridad o pérdida de acceso siempre detiene el lote, aunque las métricas agregadas sean buenas.

## Riesgos y mitigaciones

| Riesgo | Mitigación y disparador de parada |
| --- | --- |
| POST aceptado sin ID conocido | Estado UNCERTAIN, sin reenvío automático; resolución de la ventana de ambigüedad obligatoria |
| Documento modificado durante el backfill | Snapshot/versionado, hash binario y comparación previa; cuarentena si cambia |
| Resultados distintos entre motores | Comparación normalizada y revisión humana; no sobrescribir el histórico |
| Saturación del legado o del broker | Lotes pequeños y presupuesto de carga medido; pausa por crecimiento sostenido |
| Archivo o resultado huérfano | Reconciliación de identidades y referencias; bloqueo del corte |
| Confundir score con fallback automático | Rollback operacional explícito; el circuit breaker no sustituye la conmutación |
| Pérdida de evidencias | Preservar manifiesto, logs saneados, versiones y reportes antes de vencer los artifacts de CI |

## Runbook de ejecución y rollback por fase

### Antes del ensayo

- [ ] Confirmar que el entorno, red, credenciales y datos son exclusivos de pruebas.
- [ ] Acordar el contrato de artefactos y la recuperación de SUBMITTING/UNCERTAIN.
- [ ] Completar las dependencias reales y ejecutar #52 para el recorrido incluido.
- [ ] Registrar imagen por digest, commits, manifiesto, baseline de acceso, conteos y hashes.
- [ ] Capturar de forma segura la configuración inicial del parser y preparar la restauración.
- [ ] Acordar umbrales de calidad/rendimiento, operador y ventana.

### Durante Expand

Si falla un contrato o la autenticación, no habilitar la ruta moderna. Mantener la configuración previa y preservar las evidencias. No hay datos históricos que revertir porque todavía no se modifican.

### Durante Migrate

Detener el productor administrativo, conservar ledger y checkpoints, y dejar de crear nuevos trabajos. Los jobs confirmados se consultan o se dejan finalizar bajo el presupuesto acordado; no se afirma que exista cancelación remota. Mantener el original y el texto legado sin sobrescritura. Conciliar los casos ambiguos antes de reanudar.

Ensayos obligatorios: una ejecución completa, una segunda idéntica, interrupción después de checkpoint, interrupción en la ventana ambigua y reanudación. Deben compararse conteos e identidades, no solo que el comando salga con código cero.

### Durante el corte

Establecer PAPERLESS_ACL_SCORE=0 en la configuración del stack aislado y recrear todos los procesos del legado que ejecutan el parser. Cambiar un archivo dotenv o reiniciar sin recreación no actualiza el entorno.

En el Compose actual, los procesos del legado están agrupados en webserver. El equivalente operacional, solo después de comprobar que se apunta al proyecto y Compose de pruebas, es:

```bash
PAPERLESS_ACL_SCORE=0 docker compose \
  --project-name "$PROYECTO_AISLADO" \
  --file "$COMPOSE_AISLADO" \
  up -d --no-build --force-recreate webserver
```

Las dos variables identifican infraestructura de ensayo que todavía debe prepararse; este bloque no es un comando ejecutado ni una invitación a usar el stack habitual. Si se separan workers y webserver, también se recrean los workers afectados.

Después de la recreación: comprobar el score efectivo, consultar todos los IDs históricos, incorporar un documento sintético nuevo por la API, esperar su consumo local y verificar acceso, contenido y ausencia de duplicados. Una prueba unitaria del score o el smoke check de la imagen no sustituyen este ensayo.

### Durante Contract

No ejecutar Contract si falla cualquier puerta o si la estabilización no está aprobada. Conservar manifiestos y trazabilidad durante la retención acordada; proponer su retiro mediante un cambio independiente. No borrar históricos ni eliminar migraciones para “volver atrás”.

## Alternativas consideradas

| Alternativa | Evaluación |
| --- | --- |
| Big bang | Mayor riesgo de corte y reversión; desalineado con Strangler Fig |
| Copiar toda la DB del monolito | Ownership incorrecto y alcance innecesario para extraer OCR |
| Escritura dual permanente | Añade coordinación y conflictos sin una necesidad demostrada |
| CDC sobre tablas del legado | Acopla al esquema interno y no resuelve por sí solo el reprocesamiento ni los artefactos |
| Solo habilitar el plugin, sin backfill | Puede servir para nuevas subidas, pero no valida históricos ni satisface el ensayo exigido por #53 |
| EMC con backfill selectivo | Elegida: preserva fuentes, habilita comparación y permite corte por puertas verificables |

## Consecuencias y estado de aceptación de #53

Se acepta una estrategia, no un resultado de ejecución. El diseño evita escritura dual innecesaria y conserva acceso al legado, a cambio de ledger, reconciliación y coordinación operativa.

Para cerrar #53 siguen faltando el ejecutable de backfill con sus fixtures, la evidencia de idempotencia/reanudación, comparación entre motores, rollback con consumo local, resultados de #52 y PDF final con participación/reflexiones confirmadas. Este ADR no modifica el estado remoto de ninguna historia.

## Referencias

- [Registro de decisiones](../decisions.md).
- [ADR-0004: Git Flow](0004-git-flow.md).
- [ADR-0007: ACL independiente](0007-acl-servicio-repositorio-independiente.md).
- [ADR-0009: artefactos, propuesta pendiente](0009-object-storage-s3.md).
- [Contrato OCR v1](../openapi-ocr-v1.yaml).
- [Estado del scaffold OCR](../../README.md).
- [Historia #53](https://gitlab.com/jala-university1/cohort-3/ES.CSSD-365.GA.T2.26.M2/SE/group-01/ocr-service/-/work_items/53).
