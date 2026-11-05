# API Gateway en el Capstone: papel, alcance y candidatos (Fase 2)

- Fecha: 2026-11-03
- Estado: análisis documentado; la herramienta concreta sigue pendiente de decisión del equipo.
- Insumos: diagramas del PO [`diagrams/phase-1.png`](diagrams/phase-1.png) y [`diagrams/phase-2.png`](diagrams/phase-2.png), flujos de interacción del Laboratorio E.5 en [`orquestacion-coreografia-flujos.md`](orquestacion-coreografia-flujos.md), diseño C3 en [`arquitectura-c3-fase1.md`](arquitectura-c3-fase1.md), modelo de autenticación en [`modelo-autenticacion-ocr.md`](modelo-autenticacion-ocr.md) y la evaluación de opciones de traducción en [`evaluacion-tecnologias-pendientes.md`](evaluacion-tecnologias-pendientes.md) (opción D descartada).

## 1. Qué problema resuelve y por qué solo aparece en la Fase 2

En la Fase 1 el punto de entrada del usuario sigue siendo el monolito Paperless-ngx: la SPA del legado habla con la API de Django y el acoplamiento con el OCR nuevo ocurre dentro del worker de Celery (una llamada de función al plugin, no un endpoint HTTP). Un gateway de borde no puede interceptar ese flujo porque el punto de corte no es HTTP, y por eso la migración usa la ACL más el plugin delgado en lugar de un gateway.

En la Fase 2 el escenario cambia: la SPA moderna (Fancy UI/UX del diagrama del PO) habla directamente con los microservicios. Sin un punto de entrada único, la SPA tendría que conocer la URL de cada servicio (OCR, búsqueda y lo que quede en el monolito durante la coexistencia) y cada servicio tendría que implementar por su cuenta autenticación de borde, límites de tráfico y trazabilidad de entrada. El API Gateway concentra esas funciones transversales en un solo componente de infraestructura.

## 2. Responsabilidades en nuestro flujo

Correspondencia con el diagrama [`diagrams/subida-modern-saga.png`](diagrams/subida-modern-saga.png) y la secuencia [`diagrams/subida-modern-secuencia.png`](diagrams/subida-modern-secuencia.png):

| Paso | Función del gateway | Detalle en el Capstone |
| --- | --- | --- |
| 2 | Punto único de entrada HTTP | La SPA solo conoce la URL del gateway; nunca las direcciones de OCR, Search o el monolito. |
| 3 | Validación de identidad en el borde | Verifica firma y expiración del JWT contra las claves públicas del IdP (JWKS de Keycloak) antes de dejar pasar la petición. Los tokens service-to-service entre ACL, OCR y demás servicios se siguen validando dentro de cada servicio por alcance: el gateway autentica al cliente externo, no sustituye la defensa en profundidad interna (ver [`modelo-autenticacion-ocr.md`](modelo-autenticacion-ocr.md)). |
| 4 | Enrutamiento por reglas | Dirige cada ruta al balanceador del servicio correspondiente: /v1/ocr/* hacia el pool OCR, /v1/search/* hacia el pool de búsqueda, y las rutas del dominio documental hacia el monolito mientras coexistan. Combinado con descubrimiento de servicios, resuelve qué réplicas están sanas. |
| — | Inyección de correlation_id | Genera o propaga el identificador de correlación que la revisión 12FA del C2 exige para correlacionar logs JSON entre servicios (brecha B9 del análisis C3). |
| — | Límites y políticas de borde | Tamaño máximo del body para la subida de documentos (refuerzo del OCR_MAX_FILE_BYTES de la PoC), rate limiting, CORS y logs de acceso. |

## 3. Qué no es el gateway en esta arquitectura

| Componente | Función | Sabe del dominio |
| --- | --- | --- |
| API Gateway | Enruta peticiones externas, autentica al cliente en el borde, aplica límites | No: no conoce jobs, documentos ni estados |
| Capa Anticorrupción (ACL) | Traduce entre el modelo del legado (ParserProtocol, documentos, permisos) y el modelo del OCR (jobs, artefactos, error_code) | Sí: la traducción es su razón de existir |
| Balanceador (LB) | Reparte peticiones entre réplicas del mismo servicio | No |

Dos líneas rojas ya registradas en la documentación del equipo:

- **Sin lógica de dominio en el gateway.** La opción D de la evaluación de la ACL (traducir modelos con plugins de transformación en el gateway) fue descartada: el gateway no debe saber qué es un OcrJob ni un ParserProtocol.
- **Sin orquestación de flujo de negocio.** En `subida-modern-saga.png` el paso 4 aparece etiquetado como orquestación de borde; el término preciso es enrutamiento síncrono de borde: el gateway no coordina pasos ni conoce el resultado, solo reenvía la petición autenticada. Queda como corrección pendiente del diagrama.

## 4. Cómo encaja con el resto del diseño

- **Con el monolito durante la coexistencia:** el propio diagrama de la fase 2 del PO dibuja el tráfico externo repartido entre el monolito y los servicios nuevos; el gateway es quien hace ese reparto a nivel HTTP, complementario al Strangler Fig por score que opera dentro del pipeline del worker.
- **Con el IdP (Keycloak):** el gateway hace la validación estructural del token externo (firma, issuer, audience, expiración); cada servicio mantiene su propia validación de alcance para las llamadas service-to-service (tokens por scope acl y ocr, como en la PoC).
- **Con el service discovery:** el gateway consulta el estado de las réplicas para enrutar solo a instancias sanas; los health checks liveness/readiness definidos en C3-2 y C3-1 son la fuente de esa información.
- **Con la observabilidad del C2:** al inyectar correlation_id en el borde, todos los logs JSON downstream (ACL, API OCR, worker) pueden correlacionarse en la plataforma de logs del entorno.

## 5. Candidatos de herramienta y criterios de elección

Decisión pendiente del equipo. Candidatos evaluados cualitativamente:

| Candidato | A favor | En contra |
| --- | --- | --- |
| Kong Gateway | Es el que aparece en la planificación y diagramas del PO; plugins oficiales de JWT/OIDC, rate limiting y correlation; consola de administración útil para la demo | Una pieza nueva que operar; la configuración declarativa (deck) añade curva de aprendizaje |
| NGINX | El equipo ya lo conoce del análisis del despliegue del legado; routing + validación JWT vía auth_request cubre lo esencial con menos piezas | No es un gateway completo: las funciones avanzadas se construyen a mano |
| Traefik | Descubrimiento de servicios integrado por etiquetas de Docker/Compose | Menos conocido por el equipo; plugins más limitados fuera de la versión enterprise |

Criterios de elección propuestos: validación JWT/JWKS nativa, enrutamiento por path hacia varios servicios, propagación de correlation_id, límites de tamaño de body para la subida, operabilidad para el equipo y facilidad de alta disponibilidad en el borde.

## 6. Riesgos y trade-offs

- **Punto único de fallo en el borde:** si el gateway cae, la SPA moderna no llega a ningún servicio; requiere réplicas o un plan de tolerancia desde el diseño.
- **Un salto de red adicional** en cada petición externa.
- **Tentación de meter dominio:** rate limiting o transformaciones de payload en plugins pueden arrastrar lógica de negocio al borde; la revisión de arquitectura debe vigilarlo (es la misma mala práctica que se evita en la ACL).
- **Lock-in de plugins:** configuraciones específicas de Kong no son portables a NGINX; conviene mantener las reglas de ruteo simples y declarativas.

## 7. Estado y pasos siguientes

1. Elegir herramienta con el equipo (candidatos de la sección 5) y registrarla en [`decisions.md`](decisions.md) como ADR si se adopta.
2. Corregir la etiqueta orquestación de borde del diagrama `subida-modern-saga` por enrutamiento de borde.
3. Definir las rutas concretas del gateway: /v1/ocr/* y /v1/search/* hacia los pools nuevos; el resto hacia el monolito mientras dure la coexistencia.
4. Definir qué políticas viven en el borde (JWT, tamaño máximo, CORS, rate limit) y cuáles quedan dentro de cada servicio.

## Referencias

- [Diagrama de la fase 2 del PO](diagrams/phase-2.png) — gateway enrutando tráfico externo entre el monolito y los servicios nuevos.
- [Flujos de interacción del Laboratorio E.5](orquestacion-coreografia-flujos.md) — sección 3, subida al sistema modernizado.
- [Evaluación de tecnologías pendientes](evaluacion-tecnologias-pendientes.md) — opción D de traducción en gateway, descartada.
- [Modelo de autenticación del servicio OCR](modelo-autenticacion-ocr.md) — validación de tokens por alcance.
- Material del curso: SD6 — Semana 5, Arquitectura de microservicios 2: API Gateway y descubrimiento de servicios (Jala University LMS).
- [Kong Gateway](https://docs.konghq.com/), [NGINX](https://nginx.org/en/docs/), [Traefik](https://doc.traefik.io/traefik/).
