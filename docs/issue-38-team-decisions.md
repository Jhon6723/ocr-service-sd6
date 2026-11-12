# Registro de dudas, aclaraciones y decisiones — issue #38

- **Fecha de registro:** 2026-11-12
- **Ámbito:** scaffold de API y Worker del microservicio OCR (issue #38)
- **Fuente:** `respuesta.txt` y el estado implementado en este repositorio
- **Convención:** este documento registra el trabajo y los acuerdos del equipo. Distingue los acuerdos confirmados de las decisiones técnicas adoptadas durante la implementación y no atribuye las decisiones a una persona.

## 1. Contexto de la issue #38

La issue #38 tenía como alcance construir el scaffold del microservicio OCR: dominio, contratos de mensajes, casos de uso, API HTTP, composición de módulos, pruebas y documentación del contrato.

Quedaron fuera de alcance las integraciones reales con RabbitMQ, PostgreSQL, S3/MinIO, Scribe.js, Outbox, Inbox y autenticación. Por eso el resultado es un scaffold ejecutable con adaptadores in-memory, no el flujo completo de Fase 1.

Al momento de este registro, los archivos de la issue están en el árbol de trabajo del repositorio y no se creó ningún commit ni push.

## 2. Dudas que surgieron durante el desarrollo

1. **Transporte del documento:** ¿se enviaba como bytes/base64 en el cuerpo HTTP o mediante una referencia, artifact_ref?
2. **external_reference nullable:** ¿el campo podía ser null o debía ser obligatorio como cadena?
3. **Resultado OCR temporal:** ¿dónde se almacenaba el resultado durante el scaffold?
4. **Resultado no disponible:** ¿qué código HTTP correspondía al consultar el resultado antes de que terminara el procesamiento?
5. **Representación de external_reference en mensajes:** ¿qué valor usar cuando el contrato HTTP acepta null y ADR-0006 exige una cadena?

## 3. Aclaraciones y acuerdos del equipo

### 3.1. Documento por referencia

El equipo estableció que artifact_ref era la mejor opción para transportar la referencia del documento de entrada:

> "Lo de el artifact_ref es lo mejor, bueno cerrando lo de las inconsistencias que te hablaba se hizo la ADR 009".

También quedó registrado que el documento pasa por Storage Service y que el ACL es responsable de subirlo.

**Acuerdo:** la API HTTP no recibe binarios; el ACL sube el documento y envía artifact_ref.

### 3.2. external_reference presente y nullable

El equipo aclaró que el campo debe existir en el contrato, pero puede llegar con valor null:

> "Lo de opcional es si llega data a ese contrato (nullable) pero de que debe estar allí es si o si".

> "En los contratos se dice que debe existir pero puede ser null".

**Acuerdo:** external_reference es obligatorio en el contrato HTTP y acepta string o null.

### 3.3. Resultado OCR durante el scaffold

El equipo confirmó que era aceptable manejar el resultado dentro de OcrJob durante el scaffold:

> "Para el scaffold si".

**Acuerdo:** el resultado puede vivir temporalmente dentro de OcrJob; no se implementa persistencia separada.

### 3.4. Código HTTP cuando el resultado no está disponible

El equipo consideró adecuada la propuesta de usar 409 Conflict:

> "De hecho es una buena idea".

También indicó que la decisión debía documentarse.

**Acuerdo:** usar 409 Conflict cuando el trabajo existe pero el resultado todavía no está disponible.

### 3.5. external_reference en los mensajes

Este punto **no quedó confirmado como acuerdo del equipo**. La implementación adoptó una decisión técnica para conservar el contrato de ADR-0006: representar el null HTTP como cadena vacía en los mensajes.

Esa conversión sigue pendiente de validación y no se presenta como acuerdo confirmado.

## 4. Decisiones técnicas y reflejo en el código

La columna “Origen” distingue los acuerdos del equipo de las decisiones técnicas adoptadas durante la implementación.

| Tema | Origen | Decisión | Reflejo en el código |
| --- | --- | --- | --- |
| Documento de entrada | Acuerdo del equipo | Usar artifact_ref; no transportar binarios por HTTP. | El DTO exige artifact_ref y no acepta contenido/base64. ProcessJobUseCase obtiene el documento mediante ArtifactStorage.get(). |
| external_reference HTTP | Acuerdo del equipo | Campo obligatorio y nullable. | El parser comprueba que la propiedad exista y acepta cadena no vacía o null. El dominio usa string o null. El OpenAPI lo marca required y nullable. |
| external_reference en mensajes | Decisión técnica pendiente de validación | Mantener los cinco campos de ADR-0006 y representar null como cadena vacía. | El mapper usa job.externalReference ?? ''. Los contratos de mensaje declaran external_reference como string. README y OpenAPI documentan la conversión. |
| Resultado OCR | Acuerdo de alcance | Mantener el resultado temporalmente dentro de OcrJob. | OcrJobResult contiene resultRef, text, pageCount y warnings; OcrJob.markSucceeded() lo incorpora al agregado. |
| Resultado no disponible | Acuerdo del equipo | Devolver 409 Conflict. | GetJobResultUseCase lanza JobResultNotReadyError y JobsExceptionFilter lo traduce a 409. |
| Trabajo terminado sin resultado | Decisión técnica derivada, no consultada con el equipo | Devolver 409 con RESULT_NOT_AVAILABLE. | El filtro distingue estados no terminales de FAILED y DEAD_LETTERED. |
| correlation_id | Decisión técnica de implementación | Si no llega, generarlo y propagarlo. | CreateJobUseCase genera un identificador cuando falta y lo incluye en JobQueued y OcrCompleted. |
| Catálogo de errores | Acuerdo alineado con ADR-0007 | Usar siete códigos estables, incluido INVALID_REQUEST. | OcrErrorCode contiene los siete valores y el contrato HTTP los documenta. |
| Estado interno DEAD_LETTERED | Decisión técnica de implementación | Exponerlo como FAILED y conservar error_code. | toPublicStatus() mapea DEAD_LETTERED a FAILED; la respuesta conserva el código de error. |
| Intentos máximos | Decisión de alcance de la issue | Mantener maxAttempts = 3. | OcrJob usa 3 por defecto; ADR-0006 describe dos intentos en la PoC y no se modificó. |
| Worker | Decisión de alcance de la issue | Preparar el contexto del Worker sin consumidor real. | WorkerModule importa JobsModule; no consume RabbitMQ ni ejecuta OCR real. |

## 5. ADR relacionadas

### ADR-0006 — RabbitMQ

**Estado:** Aceptado.

- Se conservan los cinco campos obligatorios de JobQueued y OcrCompleted: job_id, artifact_ref, options, external_reference y correlation_id.
- ADR-0006 define external_reference como cadena. El contrato HTTP permite null y la implementación usa cadena vacía en los mensajes para conservar el ADR; esta conversión no es un acuerdo confirmado y requiere validación.
- ADR-0006 exige Outbox para evitar pérdidas entre la persistencia y la publicación. Outbox queda fuera de #38 y sigue pendiente.
- La topología real de RabbitMQ, los reintentos con TTL y la DLQ no se implementaron; solo se definieron los contratos y las acciones del publicador.
- ADR-0006 describe dos intentos en la PoC; la implementación conserva maxAttempts = 3 por decisión de alcance de #38, no como una modificación del ADR.

### ADR-0007 — ACL independiente

**Estado:** Aceptado.

- La ACL es un servicio NestJS separado y no forma parte de este repositorio.
- La comunicación ACL → OCR usa el contrato HTTP OCR v1.
- Se conservan los siete códigos de error, incluido INVALID_REQUEST.
- Se propagan correlation_id y external_reference según el contrato.
- ADR-0007 remite la integración de artefactos a la issue #45 y ADR-0009; no resuelve por sí solo la brecha B6.
- La indicación de que el ACL sube el documento se usó para #38, pero ADR-0007 y ADR-0009 no se modificaron.

### ADR-0009 — Object storage S3-compatible

**Estado:** Propuesto.

- Se adoptó el patrón Claim Check: el documento de entrada se referencia con artifact_ref y el PDF de salida con result_ref.
- El formato exacto de las referencias y el proveedor de storage siguen pendientes.
- ADR-0009 todavía lista como pendiente quién sube el binario de entrada (brecha B6). La indicación de que el ACL lo sube no se reflejó como cambio del ADR.

### Contrato del ACL

En este repositorio no se encontró un archivo ocr-v1.ts; por tanto, no se puede confirmar su contenido desde aquí.

El contrato histórico disponible en la PoC es `pocs/acl-poc/acl-service/src/ocr/ocr.types.ts`. Ese archivo todavía usa content_base64, seis códigos de error y un contrato anterior a las decisiones de esta issue. No se tomó como contrato vigente.

El contrato HTTP implementado y documentado para #38 es `docs/openapi-ocr-v1.yaml`.

## 6. Limitaciones y aspectos pendientes

- **Conversión null a cadena vacía:** no es un acuerdo confirmado; requiere validación del equipo.
- **Outbox:** no implementado. Si falla la publicación después de guardar el trabajo, no existe recuperación transaccional. ADR-0006 lo exige para una implementación real.
- **Persistencia:** el repositorio es in-memory. No hay PostgreSQL, migraciones ni persistencia real de OcrJob u OcrJobResult.
- **Mensajería:** el publicador es in-memory. No hay RabbitMQ, topología real, confirmaciones, reintentos con TTL ni DLQ.
- **Storage:** no hay S3/MinIO. artifact_ref y result_ref son referencias simuladas; el formato definitivo sigue pendiente en ADR-0009.
- **OCR:** no hay Scribe.js ni motor real. UnavailableOcrEngine solo permite verificar el flujo de error.
- **ACL:** no está implementada en este repositorio. No se encontró ocr-v1.ts y no se puede confirmar su contenido desde aquí; el contrato histórico del PoC no se usó como contrato vigente.
- **Autenticación:** el decorador de scopes es solo un punto de integración; no valida JWT/JWKS ni scopes reales.
- **Worker:** inicializa el contexto de NestJS, pero no consume RabbitMQ ni ejecuta trabajos reales.
- **Búsqueda y administración:** el consumidor de Search y los comandos administrativos siguen fuera de alcance.
- **Resultado en OcrJob:** es una solución temporal de scaffold, no el modelo definitivo de persistencia.
- **409 para trabajos terminados sin resultado:** extensión técnica documentada, no una decisión consultada con el equipo.

## 7. Validación ejecutada

Resultados reales de la implementación revisada:

- `npm run build`: correcto.
- `npm run lint`: correcto.
- `npm run typecheck`: correcto.
- `npm test`: 12 suites, 174 pruebas aprobadas.
- `npm run test:e2e`: 2 suites, 9 pruebas aprobadas.

No se realizaron commits ni push. Este documento no modifica código, ADR, contratos ni dependencias.
