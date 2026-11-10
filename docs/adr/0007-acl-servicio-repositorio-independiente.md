# ADR-0007: ACL como servicio NestJS en repositorio independiente y plugin delgado en Paperless-ngx

- Estado: Aceptado
- Fecha de registro: 2026-11-10
- Decisores: Equipo del capstone, por confirmación del usuario; no implica aprobación del PO
- Alcance: frontera del legado, servicio ACL y organización de sus repositorios en la Fase 1

## Contexto

La PoC validó la opción B de la evaluación: un plugin parser delgado de Paperless-ngx invoca una ACL NestJS que traduce al contrato de la API OCR. Sin embargo, la PoC ejecuta ACL y API OCR en el mismo proceso y contiene imports de tipos internos entre ambas. El registro central todavía presentaba el despliegue de la ACL como pendiente.

La separación del plugin Python hacia paperless-legacy ya estaba acordada. Esto no decidía dónde debía vivir la ACL: usar TypeScript en ambos servicios no implica que compartan repositorio, dependencias internas o ciclo de entrega. El backlog y el contexto del workspace dejaban esa frontera ambigua.

El usuario confirmó la opción B y la separación de repositorios. Creó el proyecto [acl-service](https://gitlab.com/jala-university1/cohort-3/ES.CSSD-365.GA.T2.26.M2/SE/group-01/acl-service). Este ADR registra la decisión, no afirma que el servicio definitivo ya esté implementado.

## Decisión

Se acepta una ACL como aplicación NestJS/TypeScript independiente, alojada en su propio repositorio GitLab acl-service. El monolito conserva únicamente el plugin Python delgado; no se implementa la traducción completa dentro del monolito, del servicio OCR ni del gateway.

| Repositorio | Código y responsabilidad |
| --- | --- |
| paperless-legacy | Imagen de Paperless-ngx y plugin Python que satisface ParserProtocol y llama a la ACL. |
| acl-service | Servicio NestJS, contrato legado, traductores, cliente HTTP OCR, polling y adaptadores de salida de la ACL. Imagen, dependencias, pruebas y pipeline propios. |
| ocr-service | API OCR, Worker OCR y comandos administrativos del mismo servicio OCR. Dominio, persistencia y mensajería propios; documentación central y PoCs históricas. |

### Frontera de ejecución y código

- La ACL expone POST /acl/v1/parse y se ejecuta en su propio proceso/contenedor, con puerto y configuración de entorno propios.
- El plugin hace una llamada HTTP síncrona y recibe texto, archivo y metadatos en el contrato legado. La ACL encapsula la creación del trabajo y el polling acotado de la API OCR.
- ACL y OCR se comunican por el contrato HTTP OCR v1. La ACL mantiene sus DTOs de ese contrato y valida las respuestas; no importa entidades, módulos NestJS, repositorios ni tipos internos de ocr-service.
- No se permiten dependencias locales entre repositorios, enlaces simbólicos, dependencias de workspace ni montajes de código del servicio vecino para construir, probar o ejecutar la ACL. Compartir una librería técnica genérica no equivale a compartir el dominio.
- La ACL no lee ni escribe las bases de datos del legado o del OCR y no ejecuta el motor OCR. No toma propiedad de la cola, del outbox ni de la máquina de estados de OcrJob.
- API OCR y Worker OCR pueden compartir el código del servicio OCR y ejecutarse como tipos de proceso distintos; esta decisión no exige un repositorio por cada proceso.

### Contratos, configuración y entrega

- Cada aplicación tiene manifiesto y lockfile propios, build autocontenido, tests y pipeline independiente. Se aplica Git Flow de ADR-0004 en el nuevo proyecto.
- Se conservan los contratos del plugin y la taxonomía de siete errores de la PoC: UNSUPPORTED_MEDIA_TYPE, FILE_TOO_LARGE, ENCRYPTED_PDF, OCR_TIMEOUT, ENGINE_UNAVAILABLE, INTERNAL e INVALID_REQUEST. Los cambios incompatibles requieren versionado y coordinación, no imports compartidos.
- Se propagan correlation_id y external_reference. Las opciones del legado se traducen en la ACL; no cruzan como dependencias de Django hacia el OCR.
- Se mantiene la separación de credenciales: alcance acl para plugin -> ACL y alcance ocr para ACL -> API OCR. La implementación JWT/JWKS y Client Credentials se coordina con las issues #41 y #42 de ocr-service.
- La ACL es sin estado persistente propio. La integración de artefactos se coordina con la issue #45 y ADR-0009; este ADR no resuelve por sí solo la brecha B6 ni acepta el proveedor de storage.
- El timeout de la llamada del plugin debe superar el presupuesto total acotado de la ACL. El circuit breaker se mantiene como propuesta de ADR-0008 hasta su aprobación específica en la issue #46.
- El pipeline de acl-service construye y prueba sin clonar el código de producción de ocr-service o paperless-legacy. Puede usar dobles HTTP, fixtures de contrato y dependencias de prueba aisladas; publica su propia imagen después de superar las verificaciones.

## Justificación

- La traducción del legado tiene una razón de cambio distinta al motor, dominio y persistencia del OCR.
- Un repositorio propio hace explícitos los permisos, dependencias y ciclo de entrega de la ACL; evita que su ubicación como carpeta se interprete como autorización para importar internals.
- El plugin permanece pequeño y el servicio OCR no incorpora conceptos de Paperless-ngx.
- El diseño sigue la separación de aplicaciones de 12FA Factor I. No se afirma que todo monorepo esté acoplado ni que separar repositorios elimine automáticamente el acoplamiento: la independencia se verifica también con contratos, dependencias y pruebas.

## Alternativas consideradas

- Plugin completo en el monolito: no elegido; concentra traducción y polling en Python/Django y dificulta evolucionarlos fuera del legado.
- ACL como módulo de la API OCR: no elegido; introduce conceptos del legado dentro del servicio que se desea proteger.
- ACL y OCR como paquetes independientes en un monorepo: viable con fronteras y pipelines estrictos, pero no elegida para este proyecto; se prefieren repositorios y entregas explícitamente independientes.
- Traducción en el gateway: no elegida; el gateway no debe asumir esta orquestación de dominio.

## Consecuencias y transición

- Se mantienen tres repositorios de producción con responsabilidades distintas; esto añade coordinación de contratos y operación de un servicio HTTP más.
- Separar repositorios no elimina el salto de red, el bloqueo síncrono de Celery durante la espera ni la necesidad de timeouts, observabilidad y pruebas.
- La documentación central y este ADR permanecen en ocr-service. La documentación operativa de la ACL y sus contratos se versionarán en acl-service.
- Las PoCs bajo `pocs/acl-poc/` son referencia histórica, no una dependencia de ejecución del nuevo servicio. No se borran ni se trasladan automáticamente por aceptar este ADR.
- La issue #38 queda limitada al scaffold de API y Worker OCR. El scaffold, la fachada HTTP y la entrega de la ACL se planifican en el nuevo proyecto; #42, #45, #46 y #47 siguen coordinando las integraciones entre repositorios.
- El rollback del plugin no requiere reconstruir imágenes; cambiar variables de entorno de un contenedor existente requiere recrearlo para que sus procesos reciban la nueva configuración.

## Fuera de alcance

- Aceptar automáticamente ADR-0008, ADR-0009 o una elección del IdP.
- Cambiar los contratos publicados sin versionarlos o implementar un frontend nuevo.
- Crear ramas remotas, publicar commits, desplegar servicios o mover código por el solo hecho de registrar el ADR.

## Seguimiento de implementación

Las nuevas historias se alojan en el proyecto acl-service y están asignadas a Jhon Rivera (Jhon6723). La decisión aceptada no equivale a que sus criterios ya estén cumplidos.

- [acl-service#1](https://gitlab.com/jala-university1/cohort-3/ES.CSSD-365.GA.T2.26.M2/SE/group-01/acl-service/-/work_items/1): scaffold, configuración, healthchecks y build independiente.
- [acl-service#2](https://gitlab.com/jala-university1/cohort-3/ES.CSSD-365.GA.T2.26.M2/SE/group-01/acl-service/-/work_items/2): fachada HTTP, traducción, polling y errores; depende de #1.
- [acl-service#3](https://gitlab.com/jala-university1/cohort-3/ES.CSSD-365.GA.T2.26.M2/SE/group-01/acl-service/-/work_items/3): imagen y pipeline propios; depende de #1 y #2 para su verificación completa.
- [ocr-service#38](https://gitlab.com/jala-university1/cohort-3/ES.CSSD-365.GA.T2.26.M2/SE/group-01/ocr-service/-/work_items/38): scaffold exclusivo de API y Worker, conservando su responsable original.

## Referencias

- [Registro central de decisiones](../decisions.md).
- [Evaluación de opciones de ACL, sección 5](../evaluacion-tecnologias-pendientes.md).
- [Registro de la PoC: D1, D3 y riesgo R5](../poc-acl-registro-decisiones.md).
- [Arquitectura C3, sección 3](../arquitectura-c3-fase1.md).
- [Modelo de autenticación](../modelo-autenticacion-ocr.md).
- [ADR-0004: Git Flow](0004-git-flow.md).
