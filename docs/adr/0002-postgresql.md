# ADR-0002: PostgreSQL como base de datos del servicio de OCR

- Estado: Aceptado
- Fecha de registro: 2026-10-02
- Decisores: Equipo del capstone (confirmación vía usuario; no implica aprobación del PO)
- Alcance: persistencia relacional propiedad del nuevo servicio de OCR de la fase 1

## Contexto

El nuevo servicio de OCR requiere persistencia propia para el ciclo de vida de los jobs: estado, opciones, intentos, errores y resultados o referencias a artefactos. El diseño objetivo exige una base de datos independiente del monolito, coherente con el diagrama de la fase 1 que muestra el pool de OCR con su propia base de datos.

## Decisión

Se acepta PostgreSQL como base de datos relacional del nuevo servicio de OCR.

Esta decisión no implica:

- Migrar ni reemplazar la base de datos existente de Paperless-ngx.
- Elegir motor de búsqueda ni adelantar decisiones de la fase 2.
- Definir el esquema final del servicio.

## Justificación

- Motor relacional maduro con transacciones, restricciones de integridad y buen soporte de concurrencia entre workers, adecuado para el ciclo de vida de jobs.
- Soporta JSONB, útil de forma opcional para metadatos variables; esto no constituye un compromiso de esquema.
- Facilita el aislamiento lógico exigido: base de datos, esquema y credenciales propios, sin escrituras SQL directas ni tablas de dominio compartidas con el legado.
- En desarrollo local puede compartirse el servidor físico manteniendo la separación lógica.

## Alternativas consideradas

Alternativas relevantes para esta decisión (comparación conceptual, no registro de deliberaciones del equipo):

- SQLite: adecuado para desarrollo en un solo host, pero más débil para escritura concurrente de varios workers.
- MongoDB: no se justifica solo porque el dominio maneje documentos; el modelo de jobs es relacional.
- MariaDB: alternativa relacional igualmente válida; no se descarta por carecer de funciones necesarias, simplemente se optó por PostgreSQL.

## Consecuencias

Positivas:

- Consistencia transaccional para estados de job e idempotencia.
- Independencia de datos respecto al monolito, requisito de la frontera del servicio.
- Ecosistema maduro de migraciones y ORMs en cualquiera de los stacks evaluados.

Compromisos:

- El equipo deberá gestionar migraciones incrementales propias; no se contempla borrar bases de datos como mecanismo de cambio.
- Los binarios (PDFs, imágenes, artefactos) no se almacenan por defecto como blobs relacionales gigantes: se propone separar metadatos en PostgreSQL y binarios en object storage, cuya tecnología concreta sigue pendiente.
- Las políticas de auditoría, retención y seguridad del dato deben diseñarse; esta decisión no las resuelve ni aporta evidencia de verificación operativa.

## Aspectos pendientes / Fuera de alcance

- ORM y framework de migraciones (TypeORM, Prisma u otro).
- Versión de PostgreSQL, topología de despliegue, backups y políticas de retención.
- Esquema concreto de tablas y campos del agregado OcrJob.
- Elección de índice o motor de búsqueda de la fase 2; nada aquí reemplaza la búsqueda actual.

## Referencias

- [ADR-0001: Node.js + TypeScript + NestJS para el servicio de OCR](0001-nestjs-node-typescript.md).
- [Análisis de arquitectura de OCR](../analisis-arquitectura-ocr.md) — frontera del servicio y almacenamiento propuesto.
- [Diagrama de la fase 1](../diagrams/historicos/phase-1.png) — pool de OCR con base de datos propia.
- [Configuración de base de datos del monolito actual](../../../../paperless-ngx/src/paperless/settings/custom.py) — referencia del sistema legado, no del servicio nuevo.
