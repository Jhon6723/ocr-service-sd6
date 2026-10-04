# Registro de decisiones del capstone

Este documento indexa las decisiones de arquitectura y de forma de trabajo aceptadas por el equipo del capstone. Cada decisión se registra en un ADR (Architecture Decision Record) dentro de la carpeta `adr/`.

Nota: una decisión aceptada no significa implementada ni verificada; indica únicamente el acuerdo del equipo en la fecha de registro. Ninguna decisión implica aprobación del PO.

## Decisiones registradas

| ADR | Decisión | Estado | Fecha de registro |
| --- | --- | --- | --- |
| [ADR-0001](adr/0001-nestjs-node-typescript.md) | Node.js + TypeScript + NestJS para el servicio de OCR | Aceptado | 2026-10-02 |
| [ADR-0002](adr/0002-postgresql.md) | PostgreSQL como base de datos del servicio de OCR | Aceptado | 2026-10-02 |
| [ADR-0003](adr/0003-scrumban.md) | Scrumban como marco de trabajo del equipo | Aceptado | 2026-10-02 |
| [ADR-0004](adr/0004-git-flow.md) | Git Flow como estrategia de ramas | Aceptado | 2026-10-02 |

## Contexto

- El análisis de arquitectura recomendaba inicialmente la opción A (Python con FastAPI y Celery) por menor riesgo de portado. El equipo confirmó la opción C (Node.js + TypeScript + NestJS); se trata de una decisión del equipo, no de una superioridad medida de rendimiento. El análisis queda como insumo histórico en [`analisis-arquitectura-ocr.md`](./analisis-arquitectura-ocr.md).
- PostgreSQL, ya común a las tres opciones del análisis, queda ahora registrado como decisión aceptada para el servicio nuevo.

## Temas aún pendientes (candidatos, no decididos)

- Broker de mensajería: RabbitMQ o BullMQ + Redis.
- ORM y framework de migraciones.
- Confirmación del motor de OCR (conservar OCRmyPDF + Tesseract es recomendación, no decisión).
- IdP (Keycloak u otro) y mapeo de identidades/permisos con el legado.
- Proveedor de object storage para binarios y artefactos.
- Contratos exactos de la API y esquema de persistencia del servicio.
- Frecuencia de las ceremonias Scrumban, límites de WIP y herramienta del tablero.
- Detalles operativos de Git Flow: estrategia de merge, protección de ramas, sintaxis de tags, hosting y cadencia de releases.

## Ciclo de vida de un ADR

- Una decisión aceptada se sustituye mediante un ADR nuevo enlazado al anterior; las aclaraciones o correcciones editoriales pueden actualizar el ADR original de forma transparente sin alterar la decisión ni su justificación aceptadas.
- Los ADR se numeran de forma incremental y se enlazan desde esta tabla.
