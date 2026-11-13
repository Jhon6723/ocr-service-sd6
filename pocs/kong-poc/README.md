# Spike de Kong Gateway DB-less

Prueba de concepto ejecutable del [ADR-0011](../../docs/adr/0011-kong-gateway.md). No es código de producción: los servicios aguas abajo son mocks y las claves JWT son desechables.

Objetivo: validar la configuración declarativa DB-less de Kong Gateway para la Fase 2, el ruteo por path hacia Paperless-ngx y el Microservicio de Búsqueda, los health checks de upstreams y los plugins de borde (correlation-id, request-size-limiting, rate-limiting, cors y validación JWT).

## Requisitos

- Docker y Docker Compose.
- curl.
- Node.js en el host es opcional: si falta, el script genera el JWT con la imagen Node del compose.

Versiones verificadas en la ejecución: Kong Gateway OSS 3.9.4, Node.js 22.23.5 en los mocks, Docker 29.1.3 y Docker Compose v5.5.1.

La imagen de Kong se fija explícitamente en la variable KONG_IMAGE_TAG de `.env.example` con el valor 3.9.4. Es la última release del repositorio OSS de Kong verificada en GitHub y Docker Hub el 2026-11-13. Las imágenes 3.13 a 3.16 del repositorio kong/kong-gateway corresponden a la distribución empresarial y no se usaron en este spike.

## Estructura

| Archivo | Contenido |
| --- | --- |
| docker-compose.yml | Kong en modo DB-less y dos mocks Node.js sin dependencias |
| kong.yml | Configuración declarativa versionada: upstreams, servicios, rutas, consumers y plugins |
| mocks/mock-server.js | Mock de Paperless-ngx y del servicio de Búsqueda con liveness, readiness y controles de prueba |
| scripts/make-test-jwt.js | Genera un JWT RS256 de prueba con la clave privada desechable |
| keys/ | Par RSA marcado como test-only; nunca debe usarse fuera de esta PoC |
| test.sh | Pruebas HTTP reproducibles con un solo comando |
| .env.example | Variables de entorno del compose, sin secretos reales |

## Ejecución

Desde `pocs/kong-poc`:

```bash
cp .env.example .env   # opcional, solo para cambiar puertos o etiquetas de imagen
./test.sh
```

El script recrea los contenedores, espera a Kong, ejecuta las pruebas y deja el entorno en ejecución. Cada caso imprime PASS o FAIL y el script termina con código distinto de cero si alguna prueba falla. Para dos ejecuciones consecutivas se obtuvo el mismo resultado: 30 correctas y 0 fallidas.

Para operar el entorno manualmente:

```bash
docker compose up -d
docker compose logs -f kong
docker compose down
```

Puertos publicados solo en loopback: 8000 para el proxy y 8001 para la Admin API.

## Rutas declaradas

| Ruta | Servicio | Upstream | Autenticación |
| --- | --- | --- | --- |
| / | Paperless-ngx (mock) | paperless-upstream | La del monolito; el gateway no la sustituye |
| /v1/search | Búsqueda (mock) | search-upstream | JWT |
| /v1/suggest | Búsqueda (mock) | search-upstream | JWT |
| /v1/events/ocr-completed | Búsqueda (mock) | search-upstream | JWT |
| /v1/health | Búsqueda (mock) | search-upstream | Pública, según el contrato OpenAPI |

La ruta raíz se mantiene para la SPA existente de Paperless-ngx. Las rutas de búsqueda son más específicas y ganan el matching por path. El gateway no transforma payloads ni conoce jobs, documentos o estados.

## Plugins y health checks

| Plugin | Alcance | Configuración observada |
| --- | --- | --- |
| correlation-id | Global | Cabecera X-Correlation-ID, generador uuid, eco al cliente. Si el cliente ya envía la cabecera, Kong la respeta y no la reemplaza |
| request-size-limiting | Servicio paperless | 10 MiB, alineado con OCR_MAX_FILE_BYTES de la PoC de ACL; responde 413 antes de llegar al upstream |
| rate-limiting | Servicio search | policy local, 10 peticiones por minuto, limit_by ip |
| cors | Global | Origen comodín de prueba, métodos y cabeceras explícitos, preflight sin autenticación |
| jwt | Rutas search-query, search-suggest y search-events | RS256, claim iss como identificador de credencial, verificación de exp, sin tokens por query string ni cookies |

Los dos upstreams tienen health checks activos y pasivos. Paperless usa /health/live para el chequeo activo; Búsqueda usa /health/ready. El chequeo pasivo marca el target como no saludable tras dos respuestas 500 o 503.

## JWT de prueba y limitación frente a Keycloak

El JWT se genera localmente con `scripts/make-test-jwt.js` y la clave privada de `keys/test-only-jwt-private.pem`. El claim iss vale kong-poc-test-issuer y la clave pública correspondiente está embebida en el consumer search-service de kong.yml.

La clave privada es un artefacto de prueba desechable. No es una credencial real, no debe reutilizarse y no debe copiarse a ningún entorno. En producción las claves se gestionan fuera del repositorio.

En Kong Gateway OSS el plugin jwt no obtiene JWKS automáticamente: exige la clave pública en la configuración del consumer. Por eso este spike usa una clave pública embebida y no un mock de Keycloak. Con Keycloak, el flujo sería exportar las claves públicas del endpoint JWKS del realm, incorporarlas al consumer declarativo y repetir el proceso cuando Keycloak rote las claves. Esa rotación es manual y obliga a recargar la configuración declarativa y reiniciar o redesplegar Kong. El plugin openid-connect, que sí descubre JWKS, es de la edición Enterprise y no se usó. Esta limitación queda registrada como riesgo en el ADR.

El plugin jwt de Kong OSS valida firma y expiración, pero no valida audience ni scope por sí mismo. La autorización por alcance sigue en cada servicio, como ya establece el modelo de autenticación del OCR.

Para generar un token manualmente:

```bash
TOKEN="$(node scripts/make-test-jwt.js)"
curl -i -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:8000/v1/search?q=contrato"
```

## Evidencia de ejecución

Salida resumida de `./test.sh` (dos ejecuciones consecutivas):

```text
Kong: 3.9.4
Proxy: http://127.0.0.1:8000
Admin: http://127.0.0.1:8001
[PASS] Kong corre en modo DB-less (database=off)
[PASS] GET /api/documents llega al monolito (200)
[PASS] GET /v1/search llega al servicio de Busqueda (200)
[PASS] GET /v1/suggest llega al servicio de Busqueda (200)
[PASS] GET /v1/health es publico (200)
[PASS] Kong propaga el X-Correlation-ID enviado por el cliente
[PASS] Kong genera un X-Correlation-ID UUID cuando falta
[PASS] Sin token, /v1/search responde 401
[PASS] Con token invalido, /v1/search responde 401
[PASS] Con token valido, /v1/search responde 200
[PASS] El preflight OPTIONS responde 200
[PASS] El preflight devuelve Access-Control-Allow-Origin
[PASS] Un body de 11 MiB supera el limite de 10 MiB (413)
[PASS] El rechazo proviene de request-size-limiting
[PASS] Kong marca search-upstream como UNHEALTHY al detener el mock
[PASS] Con el upstream caido, /v1/search responde 503
[PASS] Kong recupera search-upstream como HEALTHY al reiniciar el mock
[PASS] El health check pasivo marca paperless-upstream como UNHEALTHY
[PASS] Con el upstream marcado por el circuito, /api/documents responde 503
[PASS] El target se puede marcar HEALTHY de nuevo desde la Admin API
[PASS] El limite de 10 req/min devuelve 429 al superarse
[PASS] El 429 proviene de rate-limiting

Resumen: 30 correctas, 0 fallidas
```

Evidencia puntual capturada con curl:

```text
== Kong version ==
3.9.4

== DB-less (Admin API / -> configuration) ==
database = off
declarative_config = /etc/kong/declarative/kong.yml

== Upstreams health ==
search-mock:8080 HEALTHY
paperless-mock:8080 HEALTHY

== Plugins activos ==
['correlation-id', 'cors', 'jwt', 'jwt', 'jwt', 'rate-limiting', 'request-size-limiting']

== Correlation ID propagado ==
X-Correlation-ID: spike-corr-123

== CORS preflight ==
HTTP/1.1 200 OK
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET,POST,PUT,PATCH,DELETE,OPTIONS

== 413 por tamano ==
HTTP 413
{"message":"Request size limit exceeded","request_id":"..."}

== 429 por rate limit ==
HTTP 429 tras 10 peticiones
Retry-After: 58
X-RateLimit-Remaining-Minute: 0
X-RateLimit-Limit-Minute: 10
{"message":"API rate limit exceeded","request_id":"..."}
```

## Limitaciones y pendientes

- No se probó con un Keycloak real ni con JWKS remoto. La rotación de claves públicas en Kong OSS es manual.
- El plugin jwt no valida audience; la autorización por scope permanece en los servicios. Falta conciliar el contrato de tokens de Keycloak.
- rate-limiting con policy local no comparte contadores entre réplicas de Kong. En un despliegue con varias réplicas el límite es aproximado. No se probó la policy redis ni un despliegue multi-réplica.
- Los health checks son locales a cada nodo de Kong; no se probó un clúster.
- request-size-limiting se probó con Content-Length. No se midió el comportamiento con cuerpos chunked ni con cargas concurrentes.
- El límite de 10 MiB está duplicado en kong.yml y en OCR_MAX_FILE_BYTES. Falta una fuente única de configuración para despliegue.
- CORS usa origen comodín solo para la prueba. En producción debe restringirse al origen de la SPA.
- No hay TLS, autenticación de la Admin API, Kong Manager, métricas ni pruebas de carga. Nada de eso se midió.
- La ruta raíz hacia Paperless es un catch-all de la PoC. En producción las rutas deben ser explícitas para no capturar servicios futuros.

## Referencias

- [ADR-0011](../../docs/adr/0011-kong-gateway.md).
- [Kong Gateway DB-less](https://docs.konghq.com/gateway/db-less-mode/).
- [Health checks y circuit breakers](https://docs.konghq.com/gateway/traffic-control/health-checks-circuit-breakers/).
- [Plugin correlation-id](https://docs.konghq.com/plugins/correlation-id/).
- [Plugin request-size-limiting](https://docs.konghq.com/plugins/request-size-limiting/).
- [Plugin rate-limiting](https://docs.konghq.com/plugins/rate-limiting/).
- [Plugin cors](https://docs.konghq.com/plugins/cors/).
- [Plugin jwt](https://docs.konghq.com/plugins/jwt/).
- [Plugin openid-connect, edición Enterprise](https://docs.konghq.com/plugins/openid-connect/).
