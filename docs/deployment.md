# Despliegue, CI/CD y observabilidad (Laboratorio E.9)

Guía operativa del pipeline multi-repositorio, del entorno local reproducible y
del despliegue integrado sobre una VM de Azure (ADR-0018). Todo lo descrito
aquí se contrastó con los archivos versionados en los cinco repositorios y con
los scripts de `prototype/ci-cd/` y `prototype/observability/`.

- Alcance: `ocr-service`, `acl-service`, `search-service`, `search-front-end` y
  `paperless-legacy`.
- Decisiones de infraestructura: [ADR-0018](adr/0018-despliegue-azure-vm-docker-compose.md).
- Registro real del aprovisionamiento: [runbook de Azure](runbook-despliegue-azure-vm.md).
- Diagrama de referencia: [cicd-azure-deployment.png](diagrams/vigentes/cicd-azure-deployment.png).

## 1. Arquitectura del pipeline CI/CD en los cinco repositorios

Los cinco repositorios comparten el mismo archivo de tres etapas
(`build`, `test`, `deploy`) y el mismo modelo de promoción inmutable. La
construcción y las pruebas ocurren en runners de GitLab; la VM de Azure nunca
compila: solo descarga imágenes ya verificadas.

### 1.1 Flujo común

```text
commit / merge request
        |
        v
[build]  build_image
         docker build --platform linux/amd64 --provenance=false
         publica una etiqueta efimera .../ci:<pipeline>-<job>
         exporta candidate.env con la referencia @sha256:<64 hex>
        |
        v
[test]   jobs bloqueantes (sin allow_failure)
         typecheck / build / lint / pruebas unitarias
         contratos HTTP-JWT / smoke del contenedor
        |
        v
[deploy] publish_image -> ci/publish.sh
         valida que la referencia sea .../ci@sha256:<64 hex>
         docker buildx imagetools create (sin reconstruir)
         publica :<commit-sha> y, en rama protegida, :develop o :latest
         verifica que el digest publicado coincida con el candidato
```

Puntos verificados en el código:

- `build_image` usa `--provenance=false` para que el manifiesto sea el mismo
  que se promociona; `candidate.env` contiene `CANDIDATE_IMAGE` con el digest.
- `ci/publish.sh` rechaza cualquier referencia que no sea un digest SHA-256 de
  64 caracteres hexadecimales del repositorio `.../ci`.
- `docker buildx imagetools create --prefer-index=false` re-etiqueta el
  manifiesto existente; no vuelve a construir. Después compara el digest
  publicado con el candidato y falla si difieren.
- El alias `develop` se publica desde la rama `develop`; `latest` desde `main`.
  En pipelines de merge request no se publican alias.
- Ningún job de prueba declara `allow_failure`; además, GitLab no ejecuta la
  etapa `deploy` hasta que termina con éxito la etapa `test`.

### 1.2 Mapa por repositorio

| Repositorio | Jobs por etapa | Imagen publicada | Pruebas bloqueantes |
| --- | --- | --- | --- |
| `ocr-service` | `build_image` (build); `verify_code`, `smoke_image` (test); `publish_image` (deploy) | `registry.gitlab.com/jala-university1/cohort-3/es.cssd-365.ga.t2.26.m2/se/group-01/ocr-service` | `npm run typecheck`, `npm run build`, `npm run lint`, Jest con cobertura, `npm run test:e2e:api` y `ci/smoke.sh` |
| `acl-service` | `build_image` (build); `verify_code`, `smoke_image` (test); `publish_image` (deploy) | `.../group-01/acl-service` | `npm run build`, `npm run lint`, `npm run test:ci` (fronteras arquitectónicas), Jest con cobertura y `ci/smoke.sh` |
| `search-service` | `build_image` (build); `verify_code`, `smoke_image` (test); `publish_image` (deploy) | `.../group-01/search-service` | `npm run typecheck`, `npm run build`, `npm run lint`, Jest con cobertura y `ci/smoke.sh` |
| `search-front-end` | `build_image` (build); `verify_code`, `smoke_image` (test); `publish_image` (deploy) | `.../group-01/search-front-end` | `npm ci` y `npm run build` (Next.js standalone) y `ci/smoke.sh` |
| `paperless-legacy` | `build_image` (build); `unit_tests`, `smoke_image`, `http_integration` (test); `publish_image` (deploy) | `.../group-01/paperless-legacy` | `pytest` con JUnit, `ci/smoke_check.py` con `--network none` e integración HTTP real (`ci/http_integration.py`) |

### 1.3 Dockerfiles reales

| Repositorio | Construcción multi-etapa | Observación |
| --- | --- | --- |
| `ocr-service` | Sí (`builder` y `production`, Node 20 Alpine) | Runtime con `USER node` y healthcheck propio. |
| `acl-service` | Sí (`build`, `production-dependencies`, `runtime`, Node 22 Bookworm) | Runtime con `USER node` y healthcheck propio. |
| `search-service` | Sí (`builder` y `production`, Node 20 Bookworm) | Prepara la caché del modelo de embeddings (ADR-0016). |
| `search-front-end` | Sí (`build` y `runtime`, Next.js standalone) | Runtime con `USER node`, puerto 3000. |
| `paperless-legacy` | No | Parte de la imagen oficial de Paperless-ngx fijada por digest e instala el plugin ACL con `pip`; la inmutabilidad se conserva por el digest base y la promoción por digest. |

## 2. Despliegue local automatizado

El entorno local se compone con tres archivos:

- `docker-compose.yml`: núcleo de OCR, ACL, Paperless-ngx, Keycloak, Kong,
  MinIO, RabbitMQ, PostgreSQL y la mini UI de búsqueda.
- `docker-compose.override.yml`: lo carga Docker Compose v2 automáticamente.
  Añade el outbox del fallback, el publicador `paperless-ocr-events` y activa
  `search-ui` sin perfil manual.
- `prototype/observability/docker-compose.yml`: stack de observabilidad con
  proyecto Compose propio (`observability`) y red externa `capstone-network`.

Referencia visual: [observability-architecture.png](diagrams/vigentes/observability-architecture.png).

### 2.1 Variables requeridas

Tomadas de `.env.example` (local) y `.env.production.example` (VM). Los
ejemplos son ficticios y no son secretos reales.

| Variable | Descripción, ejemplo y obligatoriedad |
|:---------------------------------------|:------------------------------------------------------------|
| `PUBLIC_DOMAIN` | Dominio público HTTPS del despliegue. Ejemplo: `capstone-sd6-g1.mexicocentral.cloudapp.azure.com`. Obligatoria en producción. |
| `OCR_IMAGE` | Imagen OCR por tag o digest. Ejemplo: `ocr-service:develop`; la ruta completa del Registry está en §1.2. Obligatoria en producción. |
| `ACL_IMAGE` | Imagen ACL por tag o digest. Ejemplo: `acl-service:develop`. Obligatoria en producción. |
| `PAPERLESS_IMAGE` | Imagen Paperless con plugin ACL. Ejemplo: `paperless-legacy:develop`. Obligatoria en producción. |
| `SEARCH_IMAGE` | Imagen del microservicio de búsqueda. Ejemplo: `search-service:develop`. Obligatoria en producción. |
| `SEARCH_UI_IMAGE` | Imagen de la mini UI. Ejemplo: `search-front-end:develop`. Obligatoria en producción. |
| `DEPLOY_TOKEN_USER` | Usuario del Deploy Token `read_registry`. Ejemplo: `deploy-token-read`. Obligatoria en producción. |
| `DEPLOY_TOKEN` | Valor del Deploy Token; nunca en git. Ejemplo ficticio: `glpat-ejemplo-ficticio`. Obligatoria en producción. |
| `OCR_DB_NAME` / `OCR_DB_USER` | Base y usuario de PostgreSQL de OCR. Ejemplo: `ocr` / `ocr`. Opcionales (default). |
| `OCR_DB_PASSWORD` | Contraseña de PostgreSQL de OCR. Ejemplo: `cambiar-en-la-vm`. Obligatoria en producción. |
| `RABBITMQ_DEFAULT_USER` / `RABBITMQ_DEFAULT_PASS` | Credenciales del broker. Ejemplo: `ocr` / `cambiar-en-la-vm`. Usuario opcional; contraseña obligatoria. |
| `KEYCLOAK_ADMIN` / `KEYCLOAK_ADMIN_PASSWORD` | Administrador de Keycloak. Ejemplo: `admin` / `cambiar-en-la-vm`. Usuario opcional; contraseña obligatoria. |
| `PAPERLESS_SECRET_KEY` | Clave de Django. Ejemplo: `cambiar-en-la-vm`. Obligatoria en producción. |
| `PAPERLESS_DB_PASSWORD` | Contraseña de PostgreSQL de Paperless. Ejemplo: `cambiar-en-la-vm`. Obligatoria en producción. |
| `PAPERLESS_ADMIN_PASSWORD` | Contraseña del administrador de Paperless. Ejemplo: `cambiar-en-la-vm`. Obligatoria en producción. |
| `OCR_OAUTH_CLIENT_SECRET` | Secreto del cliente `acl-service`. Ejemplo: `cambiar-en-la-vm`. Obligatoria en producción. |
| `PAPERLESS_ACL_OAUTH_CLIENT_SECRET` | Secreto del cliente `paperless-plugin`. Ejemplo: `cambiar-en-la-vm`. Obligatoria en producción. |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | Credenciales de MinIO. Ejemplo: `minioadmin` (solo local). Obligatoria en producción. |
| `S3_BUCKET` | Bucket de artefactos OCR. Ejemplo: `ocr-artifacts`. Opcional (default). |
| `SEARCH_INDEX_NAME` | Índice de Elasticsearch. Ejemplo: `paperless_documents_v2`. Opcional (default). |
| `ES_JAVA_OPTS` | Memoria de la JVM de Elasticsearch. Ejemplo: `-Xms1g -Xmx1g`. Opcional (default). |
| `JWT_AUDIENCE` | Audience del token de búsqueda. Ejemplo: `search-api`. Opcional (default). |
| `GRAFANA_ADMIN_PASSWORD` | Contraseña de Grafana en la VM. Ejemplo: `cambiar-en-la-vm`. Obligatoria si se levanta observabilidad. |
| `GRAFANA_PORT` | Puerto local de Grafana. Ejemplo: `3030`. Opcional (default). |

Las URLs derivadas (`KEYCLOAK_HOSTNAME`, `JWT_ISSUER`, `PAPERLESS_URL`,
`PAPERLESS_CSRF_TRUSTED_ORIGINS`, `SEARCH_UI_KEYCLOAK_URL`) no se declaran en
el `.env` de producción: `deploy.sh` las calcula a partir de `PUBLIC_DOMAIN`.

### 2.2 Arranque local

```bash
cd ocr-service
cp .env.example .env

# Levanta OCR + legado + búsqueda + observabilidad y verifica al final
prototype/ci-cd/local-stack.sh up --with-observability
```

El script crea `.env` si falta, levanta `ocr-service` (con el override
automático), después `../search-service` con `docker-compose.capstone.yml` y,
si se pide, la observabilidad. El orden inverso se aplica en `down`:

```bash
prototype/ci-cd/local-stack.sh down
```

### 2.3 Verificación de salud

```bash
prototype/ci-cd/verify-stack-health.sh --mode local --require-observability
```

Salida esperada (resumida; cada línea `OK` corresponde a un chequeo real del
script):

```text
[health] INFO modo seleccionado: local
[health] OK   contenedor ocr/postgres activo (healthy)
[health] OK   contenedor ocr/ocr-api activo (healthy)
[health] OK   contenedor ocr/acl activo (healthy)
[health] OK   Keycloak realm OIDC -> HTTP 200 (http://127.0.0.1:8081/realms/paperless-ocr)
[health] OK   OCR API readiness -> HTTP 200 (http://127.0.0.1:3001/health/ready)
[health] OK   ACL readiness -> HTTP 200 interno (http://127.0.0.1:3000/health/ready)
[health] OK   Kong Admin status -> HTTP 200 (http://127.0.0.1:8003/status)
[health] OK   Paperless-ngx via Kong -> HTTP 200 (http://127.0.0.1:8000/)
[health] OK   Search API readiness -> HTTP 200 interno (http://127.0.0.1:3000/v1/health/ready)
[health] OK   contenedor observability/grafana activo (healthy)
[health] INFO RESULTADO: TODOS LOS CHEQUEOS PASARON
```

El script devuelve código 0 solo si todos los contenedores esperados están
`running`/`healthy` (o los jobs one-shot terminaron con código 0) y todas las
sondas HTTP responden dentro de `--timeout` (45 s por defecto). En modo local,
si `../search-service` no existe, use `--skip-search`.

## 3. Despliegue en la VM de Azure (ADR-0018)

### 3.1 Requisitos de red y NSG

La VM se aprovisionó en `mexicocentral` con IP pública estática y DNS label de
Azure. El dominio verificado es
`capstone-sd6-g1.mexicocentral.cloudapp.azure.com`; para otro entorno use el
placeholder `<TU-DOMINIO>.<region>.cloudapp.azure.com`.

| Prioridad | Regla | Protocolo | Puerto | Propósito |
| --- | --- | --- | --- | --- |
| 100 | `AllowSSH` | TCP | 22 | Administración por SSH con clave |
| 110 | `AllowHTTP` | TCP | 80 | Challenge ACME y redirección a HTTPS |
| 120 | `AllowHTTPS` | TCP | 443 | Tráfico HTTPS (HTTP/2) |
| 130 | `AllowHTTPS-QUIC` | UDP | 443 | HTTP/3 (QUIC) de Caddy |
| implícita | `DenyAllInbound` | cualquiera | resto | PostgreSQL, RabbitMQ, Elasticsearch, Keycloak, Grafana y Prometheus no son públicos |

Los puertos `3000` (Grafana) y `9090` (Prometheus) **no** se exponen: se
publican solo en `127.0.0.1` y se consultan por túnel SSH. Kong, MinIO,
RabbitMQ management y Elasticsearch también quedan en loopback.

### 3.2 Caddy con TLS automático

`gateway/Caddyfile` recibe `PUBLIC_DOMAIN` por entorno y:

- atiende `:80` y `:443` (TCP y UDP);
- obtiene y renueva el certificado de Let's Encrypt automáticamente;
- envía `/auth*` a `keycloak:8080` sin recortar el prefijo;
- envía el resto a `kong:8000`.

El prefijo `/auth` es obligatorio porque Keycloak usa
`KC_HTTP_RELATIVE_PATH=/auth` y el issuer público debe ser
`https://<PUBLIC_DOMAIN>/auth/realms/paperless-ocr`.

### 3.3 Configuración segura del `.env`

En la VM, dentro del paquete de despliegue (sin clonar los repositorios):

```bash
cp .env.production.example .env
chmod 600 .env
# Editar .env y rellenar todos los valores marcados REQUERIDO.
```

Reglas:

- El `.env` real nunca se versiona; `.gitignore` excluye los `.env`.
- Permisos `600` y propietario `azureuser`.
- Los secretos del realm se generan en la VM con `openssl rand -hex 32` y se
  parchea la copia local de `keycloak/realm-export.json` (clientes
  `acl-service`, `paperless-plugin`, `search-service` y usuario `search-user`).
- Los valores de desarrollo del repositorio no se reutilizan en producción.

### 3.4 Deploy Token de solo lectura

1. En GitLab, vaya a **Settings > Repository > Deploy Tokens** (a nivel del
   grupo `group-01` o de cada proyecto).
2. Cree un token con nombre `deploy-vm`, alcance **`read_registry`**
   únicamente y sin fecha de caducidad o con la ventana de la entrega.
3. Copie usuario y token una sola vez y escríbalos en el `.env` de la VM:

   ```dotenv
   DEPLOY_TOKEN_USER=<usuario-del-token>
   DEPLOY_TOKEN=<valor-del-token>
   ```

4. No los pegue en tickets, capturas, git ni en la wiki. `deploy.sh` hace
   `docker login` con `--password-stdin`; si las variables no están, asume una
   sesión previa.

Verificación de que el Registry exige autenticación (sin credenciales debe
fallar):

```bash
# OCR_IMAGE contiene la ruta completa del Registry (ver .env).
docker pull "$OCR_IMAGE"
# expected: denied / access forbidden
```

### 3.5 Ejecución del despliegue

El paquete mínimo copiado a la VM contiene `docker-compose.prod.yml`, `.env`,
`gateway/{Caddyfile,kong.yml}`, `keycloak/realm-export.json` y
`prototype/{ci-cd,observability}/`.

```bash
cd ~/capstone-deploy
./prototype/ci-cd/deploy.sh
```

Qué hace el script, en orden:

1. Valida `.env` y `docker-compose.prod.yml`.
2. Deriva las URLs públicas desde `PUBLIC_DOMAIN`.
3. Renderiza `keycloak/realm-export.prod.json` y `gateway/kong.prod.yml`
   (redirect URIs HTTPS y CORS restringido).
4. Autentica contra el Registry si existen `DEPLOY_TOKEN_USER` y
   `DEPLOY_TOKEN`.
5. `docker compose pull` y `up -d --wait --remove-orphans`.
6. Guarda `deploys/<UTC>.env` y actualiza `deploys/current.env` y
   `deploys/previous.env` con los digests efectivamente desplegados.
7. Ejecuta `prototype/ci-cd/verify-stack-health.sh` (o sondas integradas).

Después, levante la observabilidad (la red `capstone-network` ya existe):

```bash
docker compose -f prototype/observability/docker-compose.yml up -d --wait
```

Verificación productiva:

```bash
./prototype/ci-cd/verify-stack-health.sh --mode prod
```

Salida esperada: todos los contenedores `prod/*` y `observability/*` en
`healthy`, los jobs `ocr-migrate` y `minio-init` con código 0, Keycloak 200,
Paperless 200/301/302, Search API 200/429, Search UI 200/307/308 y la línea
final `[health] INFO RESULTADO: TODOS LOS CHEQUEOS PASARON`.

### 3.6 Acceso a Grafana, Prometheus y Loki por túnel SSH

Ninguno de esos puertos está abierto en el NSG. Use un túnel local:

```bash
ssh -L 3030:127.0.0.1:3030 \
    -L 9090:127.0.0.1:9090 \
    -L 3100:127.0.0.1:3100 \
    -L 15672:127.0.0.1:15672 \
    azureuser@<IP-o-FQDN-de-la-VM>
```

Luego abra `http://127.0.0.1:3030` (Grafana), `http://127.0.0.1:9090`
(Prometheus) o `http://127.0.0.1:3100` (Loki). La contraseña de Grafana es la
que se haya definido en `GRAFANA_ADMIN_PASSWORD`; no use la credencial por
defecto en la VM.

### 3.7 Rollback a un digest previo

`deploy.sh` conserva dos manifiestos:

- `deploys/current.env`: digests del último despliegue correcto.
- `deploys/previous.env`: digests del despliegue anterior.

Rollback automático al manifiesto anterior:

```bash
./prototype/ci-cd/deploy.sh --rollback
```

El script combina `.env` con `previous.env`, hace `pull` de esos digests,
`up -d --wait --remove-orphans`, actualiza `current.env` y verifica salud.

Rollback manual a un digest concreto:

1. Liste los digests publicados (elija el del commit o alias deseado):

   ```bash
   # OCR_IMAGE contiene la ruta completa del Registry (ver .env).
   docker buildx imagetools inspect "$OCR_IMAGE"
   # o revise publication.env / GitLab > Deploy > Container Registry
   ```

2. Fije el digest completo en `.env` (repetir por cada imagen que cambie):

   ```dotenv
   OCR_IMAGE="registry.gitlab.com/.../group-01/ocr-service@sha256:<64-hex>"
   ```

3. Re-ejecute el despliegue normal:

   ```bash
   ./prototype/ci-cd/deploy.sh
   ```

4. Verifique con `verify-stack-health.sh --mode prod` y revise
   `deploys/current.env` para confirmar el digest desplegado.

### 3.8 Pendientes de verificación en la VM

Estos pasos no se pudieron ejecutar en este workspace (no hay acceso a Azure
ni al entorno productivo). **Verificar en VM** antes de la entrega:

- [ ] Confirmar que el NSG mantiene solo 22/80/443 y `DenyAllInbound`.
- [ ] Confirmar emisión y vigencia del certificado Let's Encrypt para el
      dominio real.
- [ ] Ejecutar `deploy.sh` con el Deploy Token real y revisar `deploys/`.
- [ ] Ejecutar `verify-stack-health.sh --mode prod` y guardar la salida.
- [ ] Probar el túnel SSH a Grafana/Prometheus/Loki.
- [ ] Probar `deploy.sh --rollback` con un manifiesto previo.
- [ ] Revisar que `.env` tenga permisos `600` y no esté en git.

## 4. Verificación y troubleshooting

El detalle de síntomas, causas y correcciones está en
[troubleshooting.md](troubleshooting.md). Antes de escalar, ejecute:

```bash
prototype/ci-cd/verify-stack-health.sh --mode prod
docker compose -p capstone -f docker-compose.prod.yml ps
docker compose -f prototype/observability/docker-compose.yml ps
```

Para diagnóstico de observabilidad consulte también
`prototype/observability/README.md` (consultas LogQL, trazas OTLP y volcado de
logs de auditoría).
