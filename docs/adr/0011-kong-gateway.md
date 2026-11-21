# ADR-0011: Kong Gateway en modo declarativo DB-less como gateway de borde de la Fase 2

- Estado: Aceptado
- Fecha de registro: 2026-11-13
- Fecha de aceptación: 2026-11-21
- Decisores: Equipo del capstone
- Alcance: gateway de borde de la Fase 2 delante de la SPA existente de Paperless-ngx y del Microservicio de Búsqueda

## Contexto

La Fase 2 mantiene la SPA Angular existente de Paperless-ngx como única interfaz de usuario y añade el Microservicio de Búsqueda. El gateway de borde debe encaminar las operaciones de ingesta y gestión documental hacia el monolito, desviar las consultas de búsqueda hacia el servicio nuevo y aplicar políticas de borde sin convertirse en un punto de lógica de dominio. La evaluación y la decisión preliminar del equipo están en [`../api-gateway-fase2.md`](../api-gateway-fase2.md): Kong Gateway fue elegido sobre NGINX y Traefik, pendiente de un spike en modo declarativo DB-less y del registro formal del ADR.

El diseño C3 identifica la brecha B9: el OcrJob no registra correlation_id y los logs JSON de los servicios no se pueden correlacionar extremo a extremo. El gateway es el lugar natural para generar o propagar esa cabecera antes de que la petición llegue a los servicios. Además, la PoC de la ACL ya limita el tamaño de archivo con OCR_MAX_FILE_BYTES y responde 413 FILE_TOO_LARGE; el borde puede reforzar ese límite antes de consumir recursos en el monolito. La validación de tokens externos corresponde al gateway, mientras que la autorización por alcance de las llamadas service-to-service sigue en cada servicio, según [`../modelo-autenticacion-ocr.md`](../modelo-autenticacion-ocr.md).

El modo DB-less es coherente con los factores I y III de 12-Factor: la configuración del gateway se versiona en un archivo declarativo y cada nodo la carga al arrancar, sin una base de datos central que aprovisionar. El precio es que la configuración es de solo lectura en caliente y que los cambios se aplican recargando el archivo o redesplegando el nodo.

## Decisión

Se adopta Kong Gateway en su distribución OSS, fijado en la versión 3.9.4, en modo DB-less con la configuración declarativa versionada en `pocs/kong-poc/kong.yml`.

La configuración del spike define:

- Dos upstreams con health checks activos y pasivos. Paperless usa /health/live para el chequeo activo; Búsqueda usa /health/ready. El chequeo pasivo considera fallos HTTP 429, 500 y 503.
- Ruta raíz hacia Paperless-ngx para la SPA y las operaciones de ingesta y gestión documental.
- Rutas /v1/search, /v1/suggest, /v1/events/ocr-completed y /v1/health hacia el Microservicio de Búsqueda, siguiendo [`../openapi-search-v1.yaml`](../openapi-search-v1.yaml).
- correlation-id global con cabecera X-Correlation-ID, generador uuid y eco al cliente. Si el cliente ya envía la cabecera, Kong la conserva y la propaga.
- request-size-limiting sobre el servicio de Paperless con 10 MiB, alineado con OCR_MAX_FILE_BYTES de la PoC.
- rate-limiting sobre el servicio de Búsqueda con policy local y 10 peticiones por minuto.
- cors global para el preflight de la SPA.
- Validación JWT RS256 en las rutas protegidas de Búsqueda, solo como evidencia del spike; el alcance aceptado no la conserva (ver el párrafo siguiente).

El gateway no transforma payloads, no conoce jobs, documentos, estados ni permisos de dominio y no participa en la subida directa al servicio OCR. Las únicas decisiones que toma son de enrutamiento y de política de borde.

Sobre la validación JWT que el spike verificó en el borde se decide, con fecha 2026-11-21, no incorporar validación de tokens al gateway. El plugin jwt de Kong OSS exige la clave pública embebida en la configuración del consumer y no descarga JWKS automáticamente, lo que obligaría a un procedimiento de rotación propio y añadiría un filtro redundante con un punto de fallo nuevo: cada servicio ya realiza la validación completa (firma, issuer, audience, expiración y scope) contra el JWKS del realm, con el mecanismo implementado en ACL y OCR según el [`modelo-autenticacion-ocr.md`](../modelo-autenticacion-ocr.md). El plugin openid-connect, que sí descubre JWKS, es de la edición Enterprise y queda descartado por licencia.

Kong actúa, por tanto, como router puro: enrutamiento por path entre la SPA/Paperless-ngx y el Microservicio de Búsqueda, health checks activos y pasivos, y las políticas de borde correlation-id, request-size-limiting, rate-limiting y cors. No hay plugin jwt ni consumidores Kong; todo token se valida dentro del servicio destino. Esta decisión no sustituye la emisión real de tokens por Keycloak ni el mapeo de identidades pendiente.

## Justificación

- Cubre la brecha B9 con una cabecera de correlación generada o propagada antes de llegar a los servicios, sin tocar el código de cada servicio.
- Rechaza en el borde los cuerpos que superan el límite antes de que consuman memoria o ancho de banda en Paperless.
- Aplica límites de tráfico y CORS de forma declarativa, sin lógica de dominio en el gateway.
- Permite versionar la configuración del gateway y reproducir el entorno con Docker Compose, en línea con 12-Factor.
- Los nueve casos exigidos por el spike se ejecutaron con resultados reales: ruteo, upstream no saludable, correlation-id, 413, 429, 401 sin token, 401 con token inválido y 200 con token válido, además de CORS y health checks activos y pasivos.

## Alternativas consideradas

- NGINX como proxy inverso: el equipo ya lo conoce del análisis del despliegue del legado, y con auth_request o un módulo de validación se puede cubrir la autenticación. Se descarta como gateway completo porque las funciones de borde evaluadas (límites por consumidor, plugins de correlación, rate limiting declarativo) habría que construirlas o integrarlas a mano, con más configuración propia que mantener.
- Traefik: ofrece descubrimiento por etiquetas de Docker y middlewares de rate limiting, cabeceras y reenvío de autenticación. Se descarta porque el equipo lo conoce menos y porque la validación JWT en el borde suele resolverse con un servicio externo de ForwardAuth; el conjunto de plugins es más limitado fuera de la edición empresarial.
- Envoy: su filtro JWT permite JWKS remoto y valida firma, issuer y audience, y dispone de filtros de rate limit, CORS y body size. Se descarta para esta fase por la complejidad operativa de xDS y porque el equipo ya había elegido Kong en la evaluación de la Fase 2; queda como referencia si en el futuro la validación JWKS automática en el borde pasa a ser un requisito bloqueante.
- Kong con el plugin openid-connect: resolvería el descubrimiento JWKS y la validación de issuer y audience, pero es una capacidad Enterprise. Se descarta en esta fase para no introducir una licencia; la limitación se registra como riesgo.
- No usar gateway: cada servicio tendría que implementar correlación, límites y CORS, y el reparto de tráfico entre monolito y Búsqueda quedaría en la SPA o en un proxy sin políticas comunes. Se descarta porque contradice el alcance de la Fase 2.
- Este ADR no incluye cifras de rendimiento. No se midieron latencia, throughput ni consumo de recursos, y no se comparan los candidatos con números no verificados.

## Consecuencias

Positivas:

- La configuración del borde queda versionada, revisable y reproducible; el compose y el script de pruebas se pueden ejecutar de nuevo con un solo comando.
- La correlación entre logs de los servicios deja de depender de que cada servicio invente su propio identificador.
- Los cuerpos demasiado grandes y los picos de tráfico se contienen antes de llegar a los servicios.
- El ruteo y los health checks se validaron sobre HTTP, no solo sobre la configuración declarada.

Compromisos:

- Se añade un componente nuevo que operar, observar y actualizar, con un salto de red adicional por petición.
- En DB-less, cambiar rutas, plugins o claves exige recargar la configuración y reiniciar o redesplegar; no hay cambios incrementales en caliente.
- El rate limiting local no comparte contadores entre réplicas; el límite real es aproximado en un despliegue multi-réplica.
- La rotación de claves públicas de Keycloak es manual con el plugin jwt de Kong OSS.
- El límite de 10 MiB queda duplicado entre `kong.yml` y OCR_MAX_FILE_BYTES; si uno cambia sin el otro, el borde y el servicio discrepan.

## Riesgos

- Rotación manual de claves JWT: riesgo eliminado por la delegación de la validación a los servicios, que consultan el JWKS del realm sin claves embebidas en el borde.
- Rate limiting inexacto con varias réplicas de Kong: la policy local cuenta por nodo. Mitigación propuesta: evaluar la policy redis o un balanceador con hashing consistente antes de escalar; no se midió en este spike.
- Punto único de fallo en el borde: si Kong cae, la SPA no llega ni al monolito ni a Búsqueda. Mitigación propuesta: réplicas y health checks en el despliegue; el spike solo probó un nodo.
- Admin API expuesta sin autenticación en la PoC: en el compose escucha solo en loopback, pero en producción debe quedar en una red privada y con control de acceso.
- CORS con origen comodín: es una configuración de prueba; en producción debe restringirse al origen real de la SPA.
- La ruta raíz hacia Paperless es un catch-all: cualquier ruta no declarada iría al monolito. En producción conviene un inventario explícito de rutas para no capturar servicios futuros.
- Deriva del límite de tamaño: el valor 10 MiB está duplicado. Mitigación propuesta: una única fuente de configuración por entorno y una prueba que compare ambos valores.
- Ausencia de TLS y de pruebas de carga: no se midió el comportamiento con tráfico real, cuerpos chunked, concurrencia ni latencia. Queda pendiente.
- El gateway podría acumular lógica de dominio con el tiempo: la revisión de arquitectura debe rechazar transformaciones de payload y reglas de negocio en plugins, igual que se hace con la ACL.

## Evidencia del spike

El spike está en [`../../pocs/kong-poc/`](../../pocs/kong-poc/README.md). Se ejecutó con Kong Gateway OSS 3.9.4, Node.js 22.23.5 en los mocks, Docker 29.1.3 y Docker Compose v5.5.1.

| Caso | Verificación | Resultado observado |
| --- | --- | --- |
| DB-less | Admin API de Kong | database = off y declarative_config apuntando a /etc/kong/declarative/kong.yml |
| Ruteo a Paperless | GET /api/documents/ | 200; el mock de Paperless recibió la petición |
| Ruteo a Búsqueda | GET /v1/search y /v1/suggest con JWT | 200; el mock de Búsqueda recibió la petición |
| Ruta pública de salud | GET /v1/health sin token | 200 |
| correlation-id propagado | X-Correlation-ID enviado por el cliente | La cabecera llegó al upstream y se devolvió como spike-corr-123 |
| correlation-id generado | Petición sin cabecera | Kong generó un UUID y el upstream lo recibió |
| 401 sin token | GET /v1/search | 401 |
| 401 con token inválido | GET /v1/search con firma alterada | 401 |
| 200 con token válido | GET /v1/search con JWT RS256 | 200 |
| 413 por tamaño | POST de 11 MiB con límite de 10 MiB | 413 con mensaje Request size limit exceeded |
| 429 por rate limit | Ráfaga sobre /v1/search | 429 con Retry-After y X-RateLimit-Limit-Minute 10 |
| CORS | OPTIONS con Origin | 200 con Access-Control-Allow-Origin * |
| Health check activo | Detener el mock de Búsqueda | search-upstream UNHEALTHY y /v1/search 503; al reiniciar, HEALTHY |
| Health check pasivo | Dos respuestas 503 forzadas de Paperless | paperless-upstream UNHEALTHY y /api/documents 503; se recuperó marcando el target healthy desde la Admin API |

El script `test.sh` reportó 30 comprobaciones correctas y 0 fallidas en dos ejecuciones consecutivas. Cada comprobación falla de forma independiente y el script termina con código distinto de cero si alguna falla.

No se verificaron con servicios reales: Keycloak, JWKS remoto, rotación de claves, TLS, múltiples réplicas de Kong, policy redis, cargas concurrentes, cuerpos chunked, validación de audience en el borde ni rendimiento. Esos puntos quedan marcados como pendientes y no se presentan como medidos.

## Aspectos pendientes / Fuera de alcance

- Rate limiting multi-réplica: la policy local cuenta por nodo, así que el límite real con varios Kong es aproximado. Follow-up: evaluar la policy redis o un balanceador con hashing consistente antes de escalar.
- TLS: el spike y la configuración operan sobre HTTP; la terminación TLS y la autenticación de la Admin API quedan pendientes junto con observabilidad y pruebas de carga.
- Integración con un Keycloak real: contrato de scopes y mapeo de identidades del legado.
- Reevaluar la edición Enterprise o un componente de autenticación externo solo si la validación en el borde pasa a ser un requisito bloqueante.
- Fuente única del límite de tamaño de archivo entre gateway y OCR_MAX_FILE_BYTES.
- Inventario explícito de rutas de la SPA y de la API de Paperless para eliminar el catch-all de la PoC.
- Restricción de CORS al origen real de la SPA.

## Referencias

- [API Gateway en el Capstone: papel, alcance y elección de Kong Gateway (Fase 2)](../api-gateway-fase2.md).
- [Registro de decisiones del capstone](../decisions.md).
- [Arquitectura C3 de la Fase 1, brecha B9](../arquitectura-c3-fase1.md).
- [Modelo de autenticación del servicio OCR](../modelo-autenticacion-ocr.md).
- [Contrato OpenAPI del servicio de Búsqueda](../openapi-search-v1.yaml).
- [ADR-0010: Elasticsearch como motor de base de datos del Microservicio de Búsqueda](0010-elasticsearch-motor-busqueda.md).
- [Spike ejecutable y evidencia](../../pocs/kong-poc/README.md).
- [Kong Gateway DB-less](https://docs.konghq.com/gateway/db-less-mode/).
- [Health checks y circuit breakers](https://docs.konghq.com/gateway/traffic-control/health-checks-circuit-breakers/).
- [Plugin correlation-id](https://docs.konghq.com/plugins/correlation-id/), [plugin request-size-limiting](https://docs.konghq.com/plugins/request-size-limiting/), [plugin rate-limiting](https://docs.konghq.com/plugins/rate-limiting/), [plugin cors](https://docs.konghq.com/plugins/cors/) y [plugin jwt](https://docs.konghq.com/plugins/jwt/).
- [Plugin openid-connect, edición Enterprise](https://docs.konghq.com/plugins/openid-connect/).
- [NGINX](https://nginx.org/en/docs/), [Traefik](https://doc.traefik.io/traefik/) y [Envoy JWT Authentication](https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/jwt_authn_filter).
