# ADR-0014: ORM y herramienta de migraciones para el servicio de OCR

- Estado: Propuesto
- Fecha de registro: 2026-11-17
- Decisores: Equipo del capstone (borrador para revisión; no implica aprobación del PO)
- Alcance: elección del ORM y del runner de migraciones para la API y el Worker OCR sobre PostgreSQL, incluidas las transacciones del outbox

## Contexto

El [ADR-0002](0002-postgresql.md) aceptó PostgreSQL como base de datos del servicio de OCR y dejó explícitamente pendientes el ORM y el framework de migraciones. El [ADR-0006](0006-rabbitmq.md) añadió una exigencia que condiciona esa elección: publicar en RabbitMQ no es transaccional con PostgreSQL, por lo que el servicio necesita el patrón transactional outbox.

El diseño C3 de la [arquitectura de la Fase 1](../arquitectura-c3-fase1.md) fija la frontera que el ORM no debe romper:

- El dominio y los casos de uso dependen del puerto JobRepository, no de un ORM concreto.
- Las implementaciones viven en infraestructura y traducen entre el modelo de persistencia y la entidad OcrJob.
- El esquema previsto incluye ocr_job, outbox_message y processed_message, y las brechas B3, B4, B5 y B9 añaden estados, external_reference, client_id, correlation_id y heartbeat.

Las transacciones que el ORM debe poder expresar son, como mínimo:

1. Insertar o actualizar ocr_job y escribir outbox_message en la misma transacción.
2. Insertar processed_message, actualizar el estado del job y escribir el evento de salida en la misma transacción del consumidor.

La revisión 12FA exige, además, que las migraciones se ejecuten como proceso administrativo independiente y no al arrancar la aplicación (factor XII; ver también la sección 4.3 de la arquitectura C3). El repositorio usa hoy Node.js 20.19.0, TypeScript 5.9 y una configuración de módulos Node16 en `tsconfig.json`; cualquier opción debe encajar con esa base o justificar su cambio.

Método de este borrador: revisión de documentación oficial y de los metadatos publicados de cada paquete, consultados el 2026-11-17. No se ejecutaron pruebas, migraciones ni benchmarks. Toda afirmación de rendimiento, facilidad de uso o comportamiento operativo queda pendiente de spike.

## Decisión

TypeORM (con `@nestjs/typeorm`) como ORM y su CLI de migraciones como herramienta de migraciones.

Motivos:

- módulo oficial `@nestjs/typeorm` para NestJS 11,
- compatible con la configuración actual (Node 20.19, módulos Node16) sin cambiar a ESM,
- soporta `jsonb`, `uuid`, `enum` y `@Check` de forma nativa,
- migraciones por CLI como proceso aparte, con `migrationsRun` en false por defecto.

Elección del autor del issue #44, pendiente de confirmación del equipo.

La opción elegida debe conservar estas condiciones, ya acordadas en los ADR y en el diseño C3:

- El ORM no aparece en el dominio: JobRepository sigue siendo el puerto y el adaptador de infraestructura hace el mapeo.
- Las migraciones se ejecutan en un proceso administrativo aparte, nunca al arrancar la API o el Worker.
- Las transacciones de outbox e inbox son atómicas y no dependen de reintentos de la aplicación para compensar escrituras parciales.
- El esquema conserva JSONB para options, UUID para identificadores, enums o checks para los estados y las columnas de trazabilidad acordadas.

## Alternativas y criterios

Versiones y metadatos consultados el 2026-11-17:

| Opción | Versión estable consultada | Licencia | Requisito de Node.js | Integración NestJS |
| --- | --- | --- | --- | --- |
| TypeORM | 1.1.3 (publicada el 2026-11-12) | MIT | ^20.19.0, ^22.13.0 o >=24.11.0 | `@nestjs/typeorm` 11.0.3 y 12.0.3 |
| Prisma | 7.10.1 estable; 8.0.0-rc.34 es la etiqueta latest de npm | Apache-2.0 | Prisma 7: ^20.19.0, ^22.12.0 o >=24.0.0; Prisma 8 RC: 22.18+ en la línea 22, 24.11+ en la 24, o 26+ | Guía oficial de NestJS; el cliente se expone por un provider |
| Drizzle | 0.45.4 estable; 1.0.0-rc.5 en el canal rc | Apache-2.0 | ^20.19.0, ^22.12.0 o >=24.0.0 | `@nestjs/drizzle` 0.0.2, mantenido por el equipo de NestJS |

Fuentes de versiones y licencias: [typeorm en npm](https://www.npmjs.com/package/typeorm), [releases de TypeORM](https://github.com/typeorm/typeorm/releases/tag/1.1.3), [prisma en npm](https://www.npmjs.com/package/prisma), [estado de releases de Prisma](https://www.prisma.io/docs/orm/release-status), [drizzle-orm en npm](https://www.npmjs.com/package/drizzle-orm), [últimos releases de Drizzle](https://orm.drizzle.team/docs/latest-releases) y [repositorio de Drizzle](https://github.com/drizzle-team/drizzle-orm).

### 1. Transacciones explícitas entre varias tablas

| Opción | API documentada | Lectura para el outbox y la inbox |
| --- | --- | --- |
| TypeORM | `DataSource.transaction()` y `QueryRunner` con `startTransaction`, `commitTransaction` y `rollbackTransaction` ([transacciones](https://typeorm.io/docs/transactions), [QueryRunner](https://typeorm.io/docs/query-runner)) | Permite ejecutar varias escrituras con el mismo EntityManager transaccional. La documentación advierte que todas las operaciones deben usar la instancia transaccional y no el gestor global. |
| Prisma | `$transaction([])` para operaciones independientes y `$transaction(async (tx) => ...)` para transacciones interactivas ([transacciones en v7](https://www.prisma.io/docs/orm/v7/prisma-client/queries/transactions)) | Cubre las dos escrituras del outbox y la secuencia de la inbox. Las transacciones interactivas tienen maxWait y timeout configurables; los valores por defecto documentados son 2000 ms y 5000 ms. |
| Drizzle | `db.transaction(async (tx) => ...)`, con savepoints anidados y niveles de aislamiento ([transacciones](https://orm.drizzle.team/docs/transactions)) | Cubre las dos escrituras del outbox y la secuencia de la inbox. Las consultas deben ejecutarse con el objeto tx, no con la instancia global. |

Las tres opciones cumplen el criterio funcional. No hay medición de latencia, contención ni comportamiento bajo carga para ninguna; queda pendiente de spike.

### 2. Soporte de JSONB, UUID y enums o checks en PostgreSQL

| Opción | JSONB | UUID | Enums | Checks |
| --- | --- | --- | --- | --- |
| TypeORM | Tipo de columna `jsonb` ([tipos de PostgreSQL](https://typeorm.io/docs/drivers/postgres/)) | `@PrimaryColumn("uuid")` o `@Generated("uuid")` ([entidades](https://typeorm.io/docs/entity/entities/)) | Tipo `enum` nativo en PostgreSQL ([entidades](https://typeorm.io/docs/entity/entities/)) | Decorador `@Check` a nivel de entidad ([referencia de decoradores](https://typeorm.io/docs/help/decorator-reference)) |
| Prisma | Campo `Json` ([campos Json](https://www.prisma.io/docs/orm/v7/prisma-client/special-fields-and-types/working-with-json-fields)) | `String @db.Uuid` con `@default(uuid())` o `@default(dbgenerated(...))` ([modelos](https://www.prisma.io/docs/orm/v7/prisma-schema/data-model/models), [tipos nativos](https://www.prisma.io/docs/orm/v7/prisma-schema/data-model/unsupported-database-features)) | Bloque `enum` ([modelos](https://www.prisma.io/docs/orm/v7/prisma-schema/data-model/models)) | En Prisma 7 la matriz de features indica CHECK como no representable en el schema y no gestionado por Prisma Migrate; se añade con SQL en una migración personalizada ([database features](https://www.prisma.io/docs/orm/v7/reference/database-features), [migraciones personalizadas](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/customizing-migrations)). Prisma 8 RC incorpora `@@check`, pero no es estable todavía ([PSL](https://www.prisma.io/docs/orm/contract-authoring/psl-syntax)). |
| Drizzle | `jsonb` ([tipos de PostgreSQL](https://orm.drizzle.team/docs/column-types/pg)) | `uuid()` con `defaultRandom()` ([tipos de PostgreSQL](https://orm.drizzle.team/docs/column-types/pg)) | `pgEnum` ([tipos de PostgreSQL](https://orm.drizzle.team/docs/column-types/pg)) | `check()` en la definición de tabla ([constraints](https://orm.drizzle.team/docs/indexes-constraints)) |

Conclusión del criterio: las tres opciones cubren JSONB, UUID y enums. TypeORM y Drizzle permiten declarar checks dentro del modelo de persistencia; Prisma 7 requiere SQL manual en la migración, y Prisma 8 RC todavía no es una base estable para el proyecto.

### 3. Migraciones como proceso administrativo independiente

| Opción | Comando o mecanismo | Separación del arranque |
| --- | --- | --- |
| TypeORM | `typeorm migration:run -- -d <data-source>` y `migration:revert`; también `migration:generate` ([migraciones](https://typeorm.io/docs/advanced-topics/migrations/)) | `migrationsRun` vale false por defecto, es decir, no se ejecutan al iniciar la aplicación ([setup de migraciones](https://typeorm.io/docs/migrations/setup/)). |
| Prisma | `prisma migrate dev` en desarrollo y `prisma migrate deploy` en CI/CD o producción ([desarrollo y producción](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/development-and-production)) | La documentación indica que `migrate dev` no debe usarse en producción y que `migrate deploy` forma parte del pipeline. Prisma 8 RC cambia el flujo a `migration plan` y `db migrate`, todavía no estable ([aplicar migraciones](https://www.prisma.io/docs/orm/migrations/applying-a-migration)). |
| Drizzle | `drizzle-kit generate` y `drizzle-kit migrate`; también el migrador programático ([migraciones](https://orm.drizzle.team/docs/migrations), [Drizzle Kit](https://orm.drizzle.team/docs/kit-overview)) | El comando se ejecuta como paso aparte. `drizzle-kit push` aplica el schema directamente; su idoneidad para producción queda pendiente de evaluación. |

Las tres opciones pueden ejecutarse en un contenedor one-off o en un job del pipeline, en línea con el factor XII. La decisión debe fijar explícitamente que la API y el Worker no ejecutan migraciones al arrancar.

### 4. Integración con NestJS y aislamiento del puerto JobRepository

| Opción | Integración y DI | Riesgo de filtrar el ORM al dominio |
| --- | --- | --- |
| TypeORM | `TypeOrmModule.forRoot()` y `forFeature()`; inyección de `DataSource`, `EntityManager` y repositorios ([NestJS + TypeORM](https://docs.nestjs.com/data/typeorm)) | Las entidades son clases decoradas. Si se usan como modelo de dominio, el ORM queda acoplado. El adaptador debe mapear entidad ORM a OcrJob y mantener las entidades en infraestructura. |
| Prisma | La guía oficial de NestJS muestra el cliente en un provider inyectable ([NestJS + Prisma](https://www.prisma.io/docs/guides/frameworks/nestjs)). No hay un módulo de NestJS mantenido por el equipo de NestJS como en TypeORM o Drizzle. | El cliente generado puede quedar confinado a infraestructura y el adaptador mapear a OcrJob. Prisma 7 es solo ESM y exige `"type": "module"` y configuración ESM en TypeScript ([upgrade a v7](https://www.prisma.io/docs/guides/upgrade-prisma-orm/v7)); el repositorio hoy usa Node16/CommonJS, así que adoptarlo implica un cambio de configuración de módulos. |
| Drizzle | `@nestjs/drizzle` es un módulo oficial de NestJS con `DrizzleModule.forRoot()`, `forRootAsync()` e `InjectDrizzle()`; no hay paso `forFeature()` ([NestJS + Drizzle](https://docs.nestjs.com/data/drizzle)) | El schema se declara en TypeScript dentro de infraestructura y el adaptador mapea a OcrJob. El módulo oficial está en versión 0.0.2 y la documentación de NestJS usa Drizzle v1 RC; la estabilidad de esa integración queda pendiente de spike. |

En las tres alternativas el puerto JobRepository puede mantenerse libre de ORM. La diferencia es el costo de configuración y la disciplina de mapeo, no una imposibilidad de diseño.

### 5. Testeabilidad con PostgreSQL real

Las tres opciones pueden probarse contra un PostgreSQL real con Testcontainers (`@testcontainers/postgresql`) o con docker-compose ([Testcontainers para Node.js](https://node.testcontainers.org/modules/postgresql/)). El patrón sería el mismo: levantar la base, aplicar las migraciones del proyecto y ejecutar pruebas de integración del adaptador.

No hay evidencia medida de tiempo de arranque, aislamiento entre pruebas ni facilidad de limpieza para ninguna de las tres. Este criterio queda pendiente de spike; no se asigna una ventaja sin medición.

### 6. Madurez, mantenimiento y licencia

| Opción | Hechos verificables | Riesgo a revisar |
| --- | --- | --- |
| TypeORM | MIT; versión 1.1.3 publicada el 2026-11-12; la línea 1.0 salió el 2026-05-19 y elevó el mínimo a Node.js 20 ([changelog](https://github.com/typeorm/typeorm/blob/HEAD/CHANGELOG.md), [release 1.1.3](https://github.com/typeorm/typeorm/releases/tag/1.1.3)). | La versión 1.x es relativamente reciente; hay que confirmar en el spike el comportamiento de migraciones y transacciones con el stack actual. |
| Prisma | Apache-2.0; Prisma 7.10.1 es la línea estable mantenida; Prisma 8 es release candidate y ocupa la etiqueta latest de npm ([release status](https://www.prisma.io/docs/orm/release-status)). | La transición 7 a 8 cambia el contrato, los comandos de migración y el cliente; Prisma 7 es ESM-only. Adoptarlo obliga a definir si se fija la versión 7 o se espera la 8 estable. |
| Drizzle | Apache-2.0; 0.45.4 es la última estable y 1.0.0-rc.5 está en el canal rc ([npm](https://www.npmjs.com/package/drizzle-orm), [últimos releases](https://orm.drizzle.team/docs/latest-releases)). | La línea 1.0 todavía es RC y el módulo oficial de NestJS es 0.0.2; hay que fijar una versión y comprobar la compatibilidad real con NestJS 11. |

La madurez operativa no se deduce de la licencia ni del número de versión. Cualquier afirmación sobre estabilidad en producción queda pendiente de spike.

## Alternativas consideradas

### TypeORM

Cumple las transacciones, los tipos de PostgreSQL y las migraciones como proceso aparte. Tiene integración oficial con NestJS y un modelo de repositorios que encaja con el puerto JobRepository si las entidades se mantienen en infraestructura. El costo principal es la disciplina para que los decoradores y las entidades no contaminen el dominio, y la novedad relativa de la línea 1.x.

### Prisma

Cumple las transacciones y el mapeo de JSONB, UUID y enums. Su punto débil para este proyecto es doble: en la línea estable 7 los checks no se declaran en el schema y deben añadirse con SQL en una migración; además, Prisma 7 es ESM-only y la versión 8 todavía es release candidate. La integración con NestJS existe mediante un provider y una guía oficial, pero no es un módulo de NestJS mantenido por el equipo de NestJS.

### Drizzle

Cumple las transacciones, JSONB, UUID, enums y checks declarativos, y tiene un módulo oficial de NestJS. El schema se declara en TypeScript dentro de infraestructura, sin imponer tipos del ORM al dominio. El costo principal es que la línea 1.0 está en RC y el módulo de NestJS es muy joven; hay que decidir si se usa la estable 0.45.4 o se asume la 1.0 RC.

La comparación anterior no sustituye la confirmación del equipo ni el spike.

## Consecuencias

Consecuencias comunes a cualquier alternativa confirmada:

- El ORM vive solo en infraestructura; el dominio conserva JobRepository y OcrJob sin tipos del ORM.
- El adaptador de persistencia necesita pruebas de mapeo entre el modelo del ORM y la entidad de dominio.
- Las migraciones se ejecutan en un job o contenedor administrativo; la API y el Worker no las ejecutan al arrancar.
- El esquema debe cubrir las transacciones de outbox e inbox y las columnas de las brechas B3, B4, B5 y B9.
- La versión del ORM y del runner de migraciones se fija en el manifiesto y se audita con npm audit antes de incorporar dependencias.

Consecuencias condicionales:

- Si se elige TypeORM: se asume el modelo de entidades decoradas y la necesidad de aislarlas; se usa el CLI de migraciones con `migrationsRun` desactivado.
- Si se elige Prisma: se asume un cambio de configuración de módulos hacia ESM si se usa la línea 7, la definición de checks con SQL manual en la línea estable y el seguimiento de la transición a la línea 8.
- Si se elige Drizzle: se asume la elección entre la línea estable 0.45.4 y la 1.0 RC, y la verificación de la madurez del módulo oficial de NestJS.

No se registran consecuencias de rendimiento porque no hay mediciones. Cualquier comparación de velocidad, memoria o facilidad de operación queda pendiente de spike.

## Aspectos pendientes / Fuera de alcance

- Confirmación del equipo sobre la alternativa. Este ADR queda en estado Propuesto.
- Spike comparativo con PostgreSQL real que verifique, para la alternativa elegida: transacción ocr_job + outbox_message, transacción processed_message + actualización de job + outbox, rollback ante error, JSONB, UUID, enum o check y ejecución de migraciones como proceso aparte.
- Medición de tiempos de migración y de pruebas de integración con Testcontainers o docker-compose. Sin medición no se afirma una ventaja.
- Definición del ORM y del framework de migraciones en el esquema final; el esquema concreto sigue siendo parte de la issue de persistencia.
- Instalación de dependencias, versiones exactas y auditoría. Este borrador no instala paquetes ni modifica el código de la aplicación.
- Prisma 8 estable y el eventual cambio de línea; no se adopta una release candidate por este ADR.
- Cualquier relación con ADR-0008, ADR-0009 o las decisiones de almacenamiento y resiliencia.

## Referencias

- [ADR-0002: PostgreSQL como base de datos del servicio de OCR](0002-postgresql.md).
- [ADR-0006: RabbitMQ como broker de mensajería del servicio de OCR](0006-rabbitmq.md).
- [Arquitectura de la Fase 1](../arquitectura-c3-fase1.md) — secciones 4.3 y 6, brechas B2, B3, B4, B5 y B9.
- [Evaluación de tecnologías pendientes](../evaluacion-tecnologias-pendientes.md) — evaluación de ORM y migraciones pendiente.
- [Registro central de decisiones](../decisions.md).

Documentación oficial consultada el 2026-11-17:

- TypeORM: [transacciones](https://typeorm.io/docs/transactions), [QueryRunner](https://typeorm.io/docs/query-runner), [migraciones](https://typeorm.io/docs/advanced-topics/migrations/), [setup de migraciones](https://typeorm.io/docs/migrations/setup/), [entidades](https://typeorm.io/docs/entity/entities/), [decoradores](https://typeorm.io/docs/help/decorator-reference), [tipos de PostgreSQL](https://typeorm.io/docs/drivers/postgres/), [NestJS + TypeORM](https://docs.nestjs.com/data/typeorm), [npm](https://www.npmjs.com/package/typeorm) y [release 1.1.3](https://github.com/typeorm/typeorm/releases/tag/1.1.3).
- Prisma: [transacciones v7](https://www.prisma.io/docs/orm/v7/prisma-client/queries/transactions), [migraciones en desarrollo y producción](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/development-and-production), [database features](https://www.prisma.io/docs/orm/v7/reference/database-features), [modelos](https://www.prisma.io/docs/orm/v7/prisma-schema/data-model/models), [tipos nativos](https://www.prisma.io/docs/orm/v7/prisma-schema/data-model/unsupported-database-features), [campos Json](https://www.prisma.io/docs/orm/v7/prisma-client/special-fields-and-types/working-with-json-fields), [NestJS + Prisma](https://www.prisma.io/docs/guides/frameworks/nestjs), [estado de releases](https://www.prisma.io/docs/orm/release-status), [upgrade a v7](https://www.prisma.io/docs/guides/upgrade-prisma-orm/v7), [requisitos](https://www.prisma.io/docs/orm/v7/reference/system-requirements) y [npm](https://www.npmjs.com/package/prisma).
- Drizzle: [tipos de PostgreSQL](https://orm.drizzle.team/docs/column-types/pg), [constraints](https://orm.drizzle.team/docs/indexes-constraints), [transacciones](https://orm.drizzle.team/docs/transactions), [migraciones](https://orm.drizzle.team/docs/migrations), [Drizzle Kit](https://orm.drizzle.team/docs/kit-overview), [últimos releases](https://orm.drizzle.team/docs/latest-releases), [NestJS + Drizzle](https://docs.nestjs.com/data/drizzle) y [npm](https://www.npmjs.com/package/drizzle-orm).
- Pruebas de integración: [Testcontainers para Node.js, módulo PostgreSQL](https://node.testcontainers.org/modules/postgresql/).
