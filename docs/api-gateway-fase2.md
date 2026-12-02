# API Gateway en el Capstone: papel, alcance y elección de Kong Gateway (Fase 2)

- Fecha: 2026-11-03 (actualizado 2026-11-13)
- Estado: Kong Gateway elegido por el equipo; spike DB-less ejecutado y [ADR-0011](adr/0011-kong-gateway.md) registrado en estado Propuesto, pendiente de aceptación del equipo.
- Insumos: diagramas del PO [`diagrams/historicos/phase-1.png`](diagrams/historicos/phase-1.png) y [`diagrams/historicos/phase-2.png`](diagrams/historicos/phase-2.png), flujos de interacción del Laboratorio E.5 en [`orquestacion-coreografia-flujos.md`](orquestacion-coreografia-flujos.md), diseño C3 en [`arquitectura-c3-fase1.md`](arquitectura-c3-fase1.md), modelo de autenticación en [`modelo-autenticacion-ocr.md`](modelo-autenticacion-ocr.md) y la evaluación de opciones de traducción en [`evaluacion-tecnologias-pendientes.md`](evaluacion-tecnologias-pendientes.md) (opción D descartada).

## 1. Qué problema resuelve y alcance tras descartar una UI nueva

En la Fase 1 el punto de entrada del usuario es el monolito Paperless-ngx: la SPA existente de Paperless-ngx habla con la API de Django y el acoplamiento con el OCR nuevo ocurre dentro del worker de Celery (una llamada de función al plugin, no un endpoint HTTP). Un gateway de borde no puede interceptar el disparo del OCR porque el punto de corte no es HTTP, y por eso la migración de OCR usa la ACL más el plugin delgado.

Actualización de alcance (Semana 6): el equipo acordó no construir una interfaz de usuario nueva (la caja SPA Fancy UI/UX del diagrama conceptual del PO se descarta como desarrollo nuevo) y conservar la SPA Angular existente de Paperless-ngx como única interfaz de usuario. Por tanto, toda subida de documentos sigue entrando siempre por Paperless-ngx (plugin -> ACL -> OCR) y, al finalizar el procesamiento, el servicio OCR publica el evento OcrCompleted en RabbitMQ hacia el Microservicio de Búsqueda (ver [`diagrams/vigentes/subida-modern-saga.png`](diagrams/vigentes/subida-modern-saga.png) y [`orquestacion-coreografia-flujos.md`](orquestacion-coreografia-flujos.md)).

Bajo esta decisión, el papel de un API Gateway (Kong, NGINX o Traefik) en la Fase 2 se acota estrictamente a actuar como proxy inverso / enrutador de borde delante de la SPA existente de Paperless-ngx: encamina las operaciones de ingesta y gestión documental hacia el monolito y desvía las consultas de búsqueda hacia el Microservicio de Búsqueda (o expone un punto de entrada unificado con validación de tokens, límites de tráfico y correlation_id).

## 2. Responsabilidades en el borde (Fase 2)

| Función del gateway | Detalle en el Capstone |
| --- | --- |
| Punto único de entrada HTTP | La SPA existente de Paperless-ngx se sirve y comunica a través de una única URL base sin acoplarse a las direcciones internas del Microservicio de Búsqueda ni del monolito. |
| Validación de identidad | **Delegada a cada servicio** (decisión 2026-11-19): cada servicio valida su propio JWT contra el JWKS de Keycloak con su audience y scope, como ya funciona en ACL y OCR. Kong no valida tokens: el plugin jwt de Kong OSS no descarga JWKS y exigiría claves embebidas con un procedimiento de rotación, complejidad que no compensa un filtro redundante. |
| Enrutamiento por reglas | Dirige las rutas de ingesta y gestión documental hacia el monolito Paperless-ngx y las rutas de consulta (/v1/search/* o endpoints equivalentes) hacia el balanceador del Microservicio de Búsqueda. |
| Inyección de correlation_id | Genera o propaga el identificador de correlación que la revisión 12FA del C2 exige para correlacionar logs JSON entre servicios (brecha B9 del análisis C3). |
| Límites y políticas de borde | Tamaño máximo del body para la subida de documentos (refuerzo del OCR_MAX_FILE_BYTES de la PoC), rate limiting, CORS y logs de acceso. |

## 3. Qué no es el gateway en esta arquitectura

| Componente | Función | Sabe del dominio |
| --- | --- | --- |
| API Gateway | Enruta peticiones externas, autentica al cliente en el borde, aplica límites | No: no conoce jobs, documentos ni estados |
| Capa Anticorrupción (ACL) | Traduce entre el modelo del legado (ParserProtocol, documentos, permisos) y el modelo del OCR (jobs, artefactos, error_code) | Sí: la traducción es su razón de existir |
| Balanceador (LB) | Reparte peticiones entre réplicas del mismo servicio | No |

Dos líneas rojas ya registradas en la documentación del equipo:

- **Sin lógica de dominio en el gateway.** La opción D de la evaluación de la ACL (traducir modelos con plugins de transformación en el gateway) fue descartada: el gateway no debe saber qué es un OcrJob ni un ParserProtocol.
- **Sin orquestación de flujo de negocio ni subida directa a OCR.** Toda subida de documentos entra por Paperless-ngx y pasa por el plugin delgado y la ACL hacia el servicio OCR; el gateway solo realiza enrutamiento síncrono de borde cuando aplica.

## 4. Cómo encaja con el resto del diseño

- **Con el monolito durante la coexistencia:** el propio diagrama de la fase 2 del PO dibuja el tráfico externo repartido entre el monolito y los servicios nuevos; el gateway es quien hace ese reparto a nivel HTTP, complementario al Strangler Fig por score que opera dentro del pipeline del worker.
- **Con el IdP (Keycloak):** cada servicio mantiene su propia validación completa del JWT (firma, issuer, audience, expiración y scope) contra el JWKS del realm; el gateway no valida tokens y se limita al enrutamiento y las políticas de borde (decisión 2026-11-19, ver decisions.md).
- **Con el service discovery:** el gateway consulta el estado de las réplicas para enrutar solo a instancias sanas; los health checks liveness/readiness definidos en C3-2 y C3-1 son la fuente de esa información.
- **Con la observabilidad del C2:** al inyectar correlation_id en el borde, todos los logs JSON downstream (ACL, API OCR, worker) pueden correlacionarse en la plataforma de logs del entorno.

## 5. Candidatos evaluados y decisión del equipo: Kong Gateway

Candidatos evaluados cualitativamente:

| Candidato | A favor | En contra |
| --- | --- | --- |
| Kong Gateway | Es el que aparece en la planificación y diagramas del PO; plugins oficiales de JWT/OIDC, rate limiting, request-size-limiting y correlation-id; modo declarativo sin base de datos (DB-less con `kong.yml`); consola de administración útil para la demo | Una pieza nueva que operar; la configuración declarativa añade curva de aprendizaje inicial |
| NGINX | El equipo ya lo conoce del análisis del despliegue del legado; routing + validación JWT vía auth_request cubre lo esencial con menos piezas | No es un gateway completo: las funciones avanzadas se construyen a mano |
| Traefik | Descubrimiento de servicios integrado por etiquetas de Docker/Compose | Menos conocido por el equipo; plugins más limitados fuera de la versión enterprise |

Decisión acordada por el equipo (2026-11-08): se elige **Kong Gateway** (en modo declarativo DB-less mediante archivo `kong.yml` versionado en el repositorio) por su alineación directa con la arquitectura del PO y sus plugins nativos para validación JWT, propagación de correlation-id, rate-limiting y límite de tamaño de payload.

## 6. Riesgos y trade-offs

- **Punto único de fallo en el borde:** si el gateway cae, la SPA existente de Paperless-ngx no llega al monolito ni al servicio de búsqueda; requiere réplicas o un plan de tolerancia desde el diseño.
- **Un salto de red adicional** en cada petición externa.
- **Tentación de meter dominio:** rate limiting o transformaciones de payload en plugins pueden arrastrar lógica de negocio al borde; la revisión de arquitectura debe vigilarlo (es la misma mala práctica que se evita en la ACL).
- **Lock-in de plugins:** configuraciones específicas de Kong no son portables a NGINX; conviene mantener las reglas de ruteo simples y declarativas en `kong.yml`.

## 7. Estado y pasos siguientes

1. Spike ejecutado: Kong Gateway OSS 3.9.4 en Docker Compose, modo DB-less con `kong.yml` versionado, ruteo por path, health checks activos y pasivos y plugins de borde. La evidencia reproducible está en [`../pocs/kong-poc/`](../pocs/kong-poc/README.md).
2. ADR registrado en [`adr/0011-kong-gateway.md`](adr/0011-kong-gateway.md), estado Propuesto, y enlazado desde [`decisions.md`](decisions.md).
3. Resuelto (2026-11-19): la autenticación queda delegada a cada servicio (validación JWT/JWKS completa dentro del servicio destino) y Kong actúa como router puro; la brecha de JWKS del ADR-0011 queda cerrada por esa delegación.
4. Ubicación de la configuración (2026-11-19): el `kong.yml` versionado y los recursos de despliegue del gateway viven en este repositorio bajo el directorio `gateway/`. No se crea un repositorio aparte: mientras Kong sea un artefacto declarativo DB-less (un YAML sin proceso de build ni plugins custom), un repositorio propio sería ceremonia sin beneficio. La ubicación no genera dependencia de código ni de runtime — el YAML referencia a los servicios por nombre DNS en la capstone-network — solo una coordinación de equipo (los cambios de rutas entran por MR a este repositorio, igual que el resto de la configuración del sistema). Si en el futuro el gateway compila plugins propios (Lua, Go) con ciclo de vida independiente, se gradúa a repositorio dedicado.
5. Pendiente: definir la política de rate limiting para varias réplicas, añadir TLS y ejecutar pruebas de carga. La autorización por alcance sigue dentro de cada servicio.

## Referencias

- [Diagrama de la fase 2 del PO](diagrams/historicos/phase-2.png) — gateway enrutando tráfico externo entre el monolito y los servicios nuevos.
- [Flujos de interacción del Laboratorio E.5](orquestacion-coreografia-flujos.md) — sección 3, subida al sistema modernizado.
- [Evaluación de tecnologías pendientes](evaluacion-tecnologias-pendientes.md) — opción D de traducción en gateway, descartada.
- [Modelo de autenticación del servicio OCR](modelo-autenticacion-ocr.md) — validación de tokens por alcance.
- Material del curso: SD6 — Semana 5, Arquitectura de microservicios 2: API Gateway y descubrimiento de servicios (Jala University LMS).
- [Kong Gateway](https://docs.konghq.com/), [NGINX](https://nginx.org/en/docs/), [Traefik](https://doc.traefik.io/traefik/).
