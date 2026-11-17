# OCR Service

Scaffold del servicio OCR con arquitectura de cuatro capas, entradas separadas para API, Worker y administración.

## Requisitos

- Node.js 20
- npm

## Instalación

```bash
npm install
```

## Scripts

| Comando | Descripción |
| --- | --- |
| `npm run build` | Compila TypeScript en `dist/`. |
| `npm run build:watch` | Compila en modo observación. |
| `npm run lint` | Ejecuta ESLint sobre `src/` y `test/`. |
| `npm run lint:fix` | Ejecuta ESLint y aplica correcciones automáticas. |
| `npm test` | Ejecuta las pruebas unitarias con Jest. |
| `npm run test:cov` | Ejecuta las pruebas unitarias con cobertura. |
| `npm run typecheck` | Verifica tipos sin emitir archivos. |
| `npm run test:e2e` | Ejecuta las pruebas e2e de la API. |
| `npm run test:integration` | Ejecuta las pruebas de integración contra PostgreSQL. |
| `npm run migration:run` | Aplica las migraciones pendientes con ts-node. |
| `npm run migration:revert` | Revierte la última migración aplicada con ts-node. |
| `npm run migration:show` | Muestra el estado de las migraciones con ts-node. |
| `npm run migration:run:prod` | Aplica las migraciones desde `dist/`, sin devDependencies. |
| `npm run migration:revert:prod` | Revierte la última migración desde `dist/`, sin devDependencies. |
| `npm run migration:show:prod` | Muestra el estado desde `dist/`, sin devDependencies. |

## Base de datos y migraciones

Las migraciones viven en `migrations/` y usan el DataSource de CLI en `src/shared/config/data-source.ts`. La configuración mantiene `synchronize` y `migrationsRun` en `false`: el esquema solo cambia por migraciones y la API o el Worker no las ejecutan al arrancar.

La base local se levanta con el `docker-compose.yml` de la raíz:

```bash
docker compose up -d postgres
```

El DataSource exige `DATABASE_URL`. Para el compose local:

```bash
export DATABASE_URL=postgres://ocr:ocr@localhost:55432/ocr
```

### Desarrollo

Con `ts-node` disponible (devDependencies):

```bash
npm run migration:run
npm run migration:revert
npm run migration:show
```

### Producción

`npm run build` compila la API y el Worker en `dist/` y las migraciones en `dist/migrations/`. Los scripts de producción usan solo los archivos compilados y el binario `typeorm` (dependencia de producción), sin ts-node:

```bash
npm run build
npm run migration:run:prod
npm run migration:revert:prod
npm run migration:show:prod
```

Una imagen que copie `dist/`, `package.json` y las dependencias de producción puede ejecutar `npm run migration:run:prod` como proceso administrativo aparte. La API y el Worker no ejecutan migraciones al arrancar porque `migrationsRun` sigue en `false`.

`migration:run` crea `ocr_job`, `outbox_message` y `processed_message` en una base vacía. `migration:revert` elimina esas tablas. Para detener la base:

```bash
docker compose down
```

Para eliminar también el volumen de datos:

```bash
docker compose down -v
```

### Pruebas de integración

Las pruebas de integración usan una base separada `ocr_test` en el mismo PostgreSQL del compose. El usuario `ocr` puede crearla:

```bash
docker exec ocr-service-postgres psql -U ocr -d postgres -c "CREATE DATABASE ocr_test"
export DATABASE_URL=postgres://ocr:ocr@localhost:55432/ocr_test
npm run migration:run
npm run test:integration
```

La prueba trunca `processed_message`, `outbox_message` y `ocr_job` antes de cada caso, por lo que no debe apuntar a una base con datos que se quieran conservar. Sin `DATABASE_URL`, el archivo de integración se omite y `npm test` no lo ejecuta.

## Entradas

Los comandos de inicio usan los archivos compilados en `dist/`, por lo que primero debe ejecutarse `npm run build`.

### API

```bash
npm run start:api
```

Inicia la aplicación HTTP de NestJS. El puerto se toma de `PORT`; si no está definido se usa `3000`. Solo se aceptan enteros entre `1` y `65535`; un valor inválido impide el inicio.

Healthchecks:

- `GET /health/live` responde `200` con `{ "status": "ok" }`.
- `GET /health/ready` responde `200` con `{ "status": "ok" }`.

Ambos comprueban únicamente que la aplicación está iniciada. No verifican PostgreSQL, RabbitMQ, S3 ni otras dependencias externas.

Endpoints OCR:

- `POST /v1/ocr/jobs` crea un trabajo y responde `202`.
- `GET /v1/ocr/jobs/:id` devuelve el estado público.
- `GET /v1/ocr/jobs/:id/result` devuelve el resultado si el trabajo está en `SUCCEEDED`.

El contrato completo está en [`docs/openapi-ocr-v1.yaml`](docs/openapi-ocr-v1.yaml).

Ejemplo de creación:

```bash
curl -i -X POST http://localhost:3000/v1/ocr/jobs \
  -H 'Content-Type: application/json' \
  -d '{
    "artifact_ref": "documents/sample.pdf",
    "options": { "language": "spa" },
    "external_reference": "paperless-demo-001",
    "correlation_id": "demo-001"
  }'
```

Reglas del contrato:

- `artifact_ref` identifica el documento de entrada; la API no recibe binarios.
- `external_reference` debe estar presente y acepta `string | null`.
- `correlation_id` es opcional; si falta, el servicio genera uno.
- `GET /result` devuelve `409` mientras el trabajo está en `PENDING`, `QUEUED` o `PROCESSING`.
- `GET /result` devuelve `404` si el trabajo no existe.
- `DEAD_LETTERED` se expone como `FAILED`, conservando `error_code`.
- En los mensajes `JobQueued` y `OcrCompleted` se conservan los cinco campos obligatorios de ADR-0006. Como el ADR exige `external_reference` como cadena, un valor HTTP `null` se representa en el mensaje como cadena vacía.

### Worker

```bash
npm run start:worker
```

Inicializa el contexto de NestJS del Worker y registra el cierre ordenado ante `SIGINT` y `SIGTERM`. Todavía no consume RabbitMQ ni ejecuta trabajos OCR reales.

### Administración

```bash
npm run admin -- <comando>
```

Inicializa el contexto de NestJS de administración. Los comandos administrativos concretos todavía no están implementados.

## Estado actual

El proyecto incluye:

- Estructura de cuatro capas: dominio, aplicación, presentación e infraestructura.
- Dominio de `OcrJob` con estados y transiciones encapsuladas.
- `OcrJobResult` temporal dentro de `OcrJob` con `resultRef`, `text`, `pageCount` y `warnings`.
- Siete códigos estables de error, incluido `INVALID_REQUEST`.
- Contratos `JobQueued` y `OcrCompleted` con los cinco campos de ADR-0006.
- Casos de uso `CreateJobUseCase`, `GetJobStatusUseCase`, `GetJobResultUseCase` y `ProcessJobUseCase`.
- `JobsController`, DTOs, mapeo de estados públicos y contrato HTTP OCR v1.
- Módulo de composición con adaptadores in-memory de scaffold.
- Persistencia PostgreSQL opcional de `ocr_job`, `outbox_message` y `processed_message` con TypeORM y transacciones, activa cuando `DATABASE_URL` está definida.
- Entradas separadas para API, Worker y administración.
- Healthchecks básicos de la API.
- Pruebas unitarias, arquitectónicas y e2e.

Los adaptadores in-memory solo permiten ejecutar el scaffold: no son PostgreSQL, RabbitMQ, S3/MinIO ni un motor OCR real. El motor OCR temporal falla de forma controlada con `ENGINE_UNAVAILABLE`.

Todavía no están implementados el relay del outbox hacia RabbitMQ, el consumidor real del Worker, S3/MinIO, Scribe.js, autenticación ni el consumidor de Search. El adaptador PostgreSQL no persiste el texto OCR, el número de páginas, los warnings ni el mensaje de error porque el esquema vigente no tiene columnas para ellos; `GET /result` sigue limitado al adaptador in-memory.

## Pruebas

```bash
npm test
npm run test:e2e
```

Las pruebas e2e inician una aplicación NestJS real desde `AppModule` y consultan los endpoints con `supertest`.

## Transición y migración OCR

La estrategia principal de #53 es Expand–Migrate–Contract con backfill selectivo, sin escritura dual por defecto. El ownership, las puertas de corte, la idempotencia y los runbooks están en [ADR-0013](docs/adr/0013-emc-migracion-ocr.md).

El ADR registra el diseño, no una migración ejecutada. El backfill y el rollback operacional siguen condicionados a las integraciones reales y a las evidencias de #52; no se deben presentar los adaptadores in-memory como persistencia, broker ni motor OCR productivos.

En el workspace del curso, el documento y las evidencias del Laboratorio E.7 se mantienen en `../laboratories/lab_7/`, fuera de este repositorio desplegable. La ADR conserva aquí la decisión de arquitectura; el cierre de #52/#53 requiere los ensayos y las reflexiones correspondientes.
