# ADR-0001: Node.js + TypeScript + NestJS para el servicio de OCR

- Estado: Aceptado
- Fecha de registro: 2026-10-02
- Decisores: Equipo del capstone (confirmación vía usuario; no implica aprobación del PO)
- Alcance: backend del nuevo servicio de OCR de la fase 1

## Contexto

La fase 1 del capstone extrae el subsistema de OCR de Paperless-ngx como un servicio independiente. El análisis previo comparó tres stacks candidatos sobre una misma arquitectura objetivo (API + worker separado + cola + base de datos propia + object storage):

- A) Python con FastAPI y Celery.
- B) .NET con ASP.NET Core y MassTransit.
- C) Node.js con TypeScript y NestJS.

El equipo debía elegir lenguaje, runtime y framework para construir el servicio nuevo.

## Decisión

Se acepta Node.js (versión LTS soportada, versión exacta pendiente) como runtime, TypeScript como lenguaje y NestJS como framework de backend para el nuevo servicio de OCR de la fase 1.

Esta decisión no implica:

- Reescribir el monolito Python/Django existente.
- Imponer automáticamente este stack a la extracción de búsqueda de la fase 2 ni al frontend.

## Justificación

- NestJS aporta estructura modular con controladores, servicios e inyección de dependencias, lo que facilita la separación de responsabilidades y la testabilidad del servicio.
- TypeScript aporta tipado estático y mejor mantenibilidad; se aclara que el tipado no reemplaza la validación en tiempo de ejecución.
- El event loop de Node.js es adecuado para orquestar trabajos asíncronos; el OCR pesado debe ejecutarse fuera del proceso, por lo que el modelo encaja con el diseño de worker separado.
- La elección corresponde a la decisión confirmada por el equipo; no se basa en benchmarks de rendimiento medidos ni se afirma que TypeScript acelere el OCR.

## Alternativas consideradas

Presentadas como opciones del análisis previo, ambas técnicamente válidas con distintos riesgos de portado:

- Opción A — Python con FastAPI y Celery: la más cercana a la lógica actual del parser y recomendación inicial del análisis por menor riesgo de portado. No elegida por el equipo.
- Opción B — C# con ASP.NET Core y MassTransit: válida, pero exige portar las heurísticas del wrapper y suma un runtime adicional en el worker. No elegida por el equipo.

## Consecuencias

Positivas:

- Estructura modular y DI nativas del framework para API y worker.
- Tipado compartido entre contratos internos, aplicación y adaptadores.
- TypeScript como lenguaje de la capa de aplicación y orquestación; el motor OCR puede requerir otros runtimes.

Compromisos:

- Se pierde la reutilización directa de la lógica Python del parser actual; las heurísticas del wrapper deben portarse o invocarse vía CLI.
- Si se conserva OCRmyPDF + Tesseract, el contenedor del worker convive con runtime de Python y dependencias nativas (doble runtime).
- El trabajo de CPU del OCR no puede ejecutarse bloqueando el event loop ni dentro de handlers HTTP: la frontera API/proceso de worker debe diseñarse explícitamente. Se recomienda el manejo de subprocesos asíncronos según la documentación de child_process.

Aclaraciones de alcance:

- Se adopta una arquitectura modular basada en NestJS, organizando responsabilidades mediante módulos, controladores, servicios y proveedores. Esta decisión no impone una arquitectura hexagonal ni Clean Architecture. La división concreta de módulos y sus dependencias se definirá durante el diseño del servicio.
- API y worker pueden ser el mismo servicio de negocio con despliegue separado: propuesta, no decidido.
- Esta decisión NO selecciona el motor de OCR. El motor actual es OCRmyPDF + Tesseract en Python; conservarlo es una recomendación para reducir el riesgo de migración, no una decisión aprobada, y tampoco se aprueba sustituirlo por tesseract.js.

## Aspectos pendientes / Fuera de alcance

- Versión LTS exacta de Node.js.
- Broker: RabbitMQ o BullMQ + Redis.
- ORM: TypeORM, Prisma u otro.
- IdP (Keycloak u otro), proveedor de object storage, versiones de contenedores, contratos exactos de la API y esquema de persistencia.
- Que el análisis presentara estos componentes dentro de la opción C NO los convierte en aceptados por esta decisión.
- Decisiones aceptadas no significan implementadas ni verificadas.

## Referencias

- [Análisis de arquitectura de OCR](../analisis-arquitectura-ocr.md) — comparación de opciones y trazabilidad del pipeline actual.
- [Visión general del capstone](../capstone.md) — fases del proyecto.
- [ADR-0002: PostgreSQL como base de datos del servicio de OCR](0002-postgresql.md).
- [Parser actual con OCRmyPDF y Tesseract](../../../../paperless-ngx/src/paperless/parsers/tesseract.py).
- [Node.js — documentación de child_process](https://nodejs.org/api/child_process.html): subprocesos asíncronos, array de argumentos sin shell.
