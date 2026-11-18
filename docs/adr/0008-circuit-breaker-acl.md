# ADR-0008: Circuit breaker en las llamadas remotas salientes de la ACL

- Estado: Aceptado
- Fecha de registro: 2026-10-25
- Fecha de aceptación: 2026-11-18 (implementado en acl-service con opossum, umbrales por variables de entorno ACL_CB_*)
- Decisores: Equipo del capstone
- Alcance: adaptadores de salida de la Capa Anticorrupción (ACL) que hacen llamadas remotas síncronas en la fase 1

## Contexto

La ACL es el único eslabón con llamadas remotas síncronas de la cadena de ingesta: el plugin del monolito hace POST /acl/v1/parse y la ACL llama a la API OCR (/v1/ocr/jobs*) y al object storage. Si la API OCR o el object storage fallan o responden lento, cada parse() ocupa un worker de Celery durante todo el tiempo de espera (riesgo R1 del registro de la PoC), y los documentos se acumulan fallando uno por uno hasta que alguien aplica el rollback por score.

La profesora del laboratorio señaló el circuit breaker como buena práctica de resiliencia. La evaluación de tecnologías ya lo contempla para el adaptador cloud opcional y sugiere opossum (Apache-2.0, mantenido por nodeshift) como implementación.

Dentro del microservicio OCR, la comunicación entre la API y el worker es asíncrona por RabbitMQ: los reintentos con backoff mediante colas TTL y la DLQ ya frenan los reintentos, y ante la caída de PostgreSQL o del broker el consumidor responde con nack + requeue y la sonda de readiness. Un breaker por mensaje en esa ruta no aporta nada que esos mecanismos no den ya.

## Decisión

Envolver las llamadas remotas salientes de la ACL en un circuit breaker:

- Una instancia por dependencia remota: API OCR (OcrHttpClient) y object storage (S3ArtifactStorage).
- Estados habituales (closed, open, half-open) con sondas de recuperación; el threshold de fallos y el tiempo de apertura se configuran por variables de entorno.
- Cuando el breaker está abierto, la llamada falla de inmediato con el error_code ENGINE_UNAVAILABLE, que el plugin traduce a ParseError sin bloquear el worker de Celery durante el timeout.
- Los eventos del breaker (apertura, cierre, half-open) se registran en los logs JSON con el correlation id, para hacer visible la degradación.

Implementación candidata: opossum, ya evaluada en la sección 4.2 de la evaluación de tecnologías.

Esta decisión no implica:

- Añadir un circuit breaker en la política de reintentos del worker (FailurePolicy), que sigue siendo clasificación del error + colas TTL + DLQ.
- Sustituir el rollback por score del plugin: el breaker hace el fallo rápido y visible; el rollback sigue siendo la palanca manual ante una caída sostenida.

## Justificación

- Protege el recurso más frágil de la cadena, el worker de Celery, liberándolo en milisegundos en lugar de esperar ACL_TIMEOUT_MS por documento.
- Evita que una dependencia caída reciba un flujo continuo de llamadas mientras se recupera.
- El failure-fast produce ParseError con código estable, no documentos vacíos ni errores ambiguos.
- Coloca el patrón donde la única cadena síncrona existe; la ruta asíncrona (worker) ya tiene sus equivalentes documentados.

## Alternativas consideradas

- Circuit breaker en FailurePolicy del worker OCR: descartado. La ruta del worker es asíncrona; at-least-once + nack/requeue + DLQ + readiness ya cubren la degradación, y un breaker por mensaje duplicaría esa lógica.
- Circuit breaker en el plugin del monolito: descartado para mantener el plugin delgado (opción B); la protección vive en el adaptador de la ACL.
- No implementarlo y confiar solo en timeouts y rollback manual: descartado; deja a los workers de Celery bloqueados durante toda la caída.

## Consecuencias

Positivas:

- Degradación rápida y observable ante caídas de la API OCR o del object storage.
- Menos carga sobre una dependencia que se está recuperando.

Compromisos:

- Un componente adicional por dependencia que configurar y observar (umbrales, tiempos de half-open).
- Un breaker abierto convierte los fallos de la dependencia en fallos inmediatos para todos los documentos entrantes, aunque algunos habrían tenido éxito.

## Aspectos pendientes / Fuera de alcance

- Umbrales concretos resueltos en la implementación: porcentaje de fallos ACL_CB_ERROR_THRESHOLD_PCT (50 % por defecto), volumen mínimo ACL_CB_VOLUME_THRESHOLD (5 llamadas) y apertura ACL_CB_RESET_TIMEOUT_MS (30 000 ms por defecto).
- Librería confirmada: opossum 10.x en acl-service; el timeout del breaker queda deshabilitado porque el presupuesto del parse lo gobierna el AbortSignal de cada llamada.
- Extender el breaker al adaptador de búsqueda de la fase 2 si la ACL asume ese rol.

## Referencias

- [Evaluación de tecnologías pendientes](../evaluacion-tecnologias-pendientes.md) — sección 4.2, punto 8 (opossum) y taxonomía de fallos.
- [Registro de decisiones de la PoC](../poc-acl-registro-decisiones.md) — riesgos R1 y R4.
- [Arquitectura de la Fase 1](../arquitectura-c3-fase1.md) — C3 de la ACL y revisión C1/C2.
- [opossum](https://github.com/nodeshift/opossum) — circuit breaker para Node.js.
