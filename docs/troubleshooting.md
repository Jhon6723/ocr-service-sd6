# Troubleshooting del despliegue y la observabilidad

Guía de diagnóstico para el pipeline, el entorno local y el despliegue en la VM
de Azure (ADR-0018). Cada entrada describe el síntoma, la causa verificada en
el código o en el runbook y la corrección aplicada o recomendada.

Documentos relacionados:

- [Guía de despliegue](deployment.md)
- [Runbook de Azure](runbook-despliegue-azure-vm.md)
- [Observabilidad](../../prototype/observability/README.md)
- [CI/CD](../../prototype/ci-cd/README.md)

## 1. Pipeline de CI/CD

### 1.1 `publish_image` falla con "Expected a candidate digest"

**Síntoma**: el job de promoción termina antes de publicar.

**Causa**: `ci/publish.sh` exige que `CANDIDATE_IMAGE` sea una referencia
`.../ci@sha256:<64 hex>`; un tag mutable se rechaza a propósito.

**Corrección**: no reutilice un tag. Revise que `build_image` haya exportado
`candidate.env` y que el job de test lo consuma con `dependencies`. Si el
digest no tiene 64 caracteres hexadecimales, el manifiesto está corrupto:
repita el pipeline desde `build_image`.

### 1.2 El digest publicado no coincide con el candidato

**Síntoma**: `Published digest differs from the verified candidate`.

**Causa**: entre la construcción y la promoción se reescribió el manifiesto o
se usó una etiqueta en lugar del digest.

**Corrección**: vuelva a ejecutar el pipeline completo. No promocione a mano
con `docker tag`/`docker push`; eso rompe la garantía de inmutabilidad.

### 1.3 Un job de test falla y no hay despliegue

**Comportamiento esperado**: ningún job de prueba tiene `allow_failure` y la
etapa `deploy` solo se ejecuta después de que `test` termine con éxito. Revise
el log del job que falló (typecheck, lint, Jest, pytest, smoke o integración
HTTP) y corríjalo en el repositorio correspondiente.

## 2. Entorno local

### 2.1 `capstone-network` no existe

**Síntoma**: la observabilidad no arranca o Promtail no ve contenedores.

**Causa**: `prototype/observability/docker-compose.yml` declara la red como
`external: true` y no la crea.

**Corrección**:

```bash
docker network create capstone-network
```

O levante primero el stack principal (`docker compose up -d` en
`ocr-service/`), que la crea con el nombre fijo `capstone-network`.

### 2.2 Contenedores huérfanos o puertos ocupados al reiniciar

**Síntoma**: `down` deja contenedores o el arranque falla por un puerto en uso.

**Corrección**: use el orquestador simétrico, que baja en orden inverso
(observabilidad, búsqueda, OCR) con `--remove-orphans`:

```bash
prototype/ci-cd/local-stack.sh down
```

Si un puerto sigue ocupado, revise `docker compose ps` y `ss -ltnp`. Los
puertos por defecto son 3001 (OCR API), 8000 (Kong), 8081 (Keycloak), 8001
(Paperless), 55432 (PostgreSQL), 15672 (RabbitMQ) y 3030/9090/3100
(observabilidad).

### 2.3 `verify-stack-health.sh` falla en Search

**Síntoma**: contenedores `sd6-search-*` no encontrados o sondas `/v1/health`
en error.

**Causa**: `search-service` no se levantó o Elasticsearch no está listo.

**Corrección**: levante `../search-service` con
`docker compose -f docker-compose.yml -f docker-compose.capstone.yml up -d
--wait elasticsearch search-api search-indexer`, o use `--skip-search` si no
lo necesita. Kong devuelve `429` cuando la ruta existe pero se supera el límite
de 10 req/min; el script lo acepta como evidencia de enrutamiento.

## 3. Azure, red y TLS

### 3.1 `PolicyDenied` al crear recursos

**Causa**: la suscripción de Azure for Students limita las regiones
permitidas (`chilecentral`, `francecentral`, `spaincentral`,
`mexicocentral`, `northcentralus`).

**Corrección**: cree los recursos en `mexicocentral` u otra región permitida.
No insista en `eastus`.

### 3.2 `SkuNotAvailable` o cuota de vCPU insuficiente

**Causa**: cuota regional de 6 vCPU y límites por familia; algunos SKU de
4 vCPU no están disponibles en todas las regiones.

**Corrección**: consulte `az vm list-usage --location <region>` y use
`Standard_B4s_v2` en `mexicocentral` (configuración verificada). Como piso,
8 GiB de RAM más swap.

### 3.3 El DNS del dominio no resuelve (`NXDOMAIN`)

**Causa**: el DNS label se perdió al recrear la IP pública o Azure DNS aún no
propagó.

**Corrección**:

```bash
az network public-ip update -g rg-capstone-sd6 -n pip-capstone-sd6 \
  --dns-name capstone-sd6-g1
dig @8.8.8.8 capstone-sd6-g1.mexicocentral.cloudapp.azure.com
```

La propagación tarda entre 2 y 5 minutos. El acceso por IP funciona antes que
por FQDN.

### 3.4 Caddy no emite el certificado

**Síntoma**: error ACME o navegador sin candado.

**Causa**: el dominio no resuelve, el puerto 80 no está abierto o el label DNS
es incorrecto.

**Corrección**: confirme la regla `AllowHTTP` (prioridad 110), el registro DNS
y que `PUBLIC_DOMAIN` en `.env` no incluya `https://` ni barra final. Revise
`docker logs capstone-caddy-1`.

### 3.5 Keycloak no arranca (`unhealthy`) y bloquea a sus dependientes

**Síntoma**: `keycloak unhealthy`, 8 servicios dependientes sin arrancar.

**Causa verificada**: el healthcheck apuntaba a `/health/ready`, pero con
`KC_HTTP_RELATIVE_PATH=/auth` los endpoints del puerto de gestión quedan en
`/auth/health/ready`.

**Corrección**: el healthcheck de `docker-compose.prod.yml` ya usa
`/auth/health/ready`. Si editó el archivo, mantenga ese prefijo. Recuerde que
`docker compose config` no ejecuta healthchecks: valide con `up` real.

### 3.6 `verify-stack-health.sh --mode prod` dice "contenedor no encontrado"

**Causa**: las variables derivadas (`KEYCLOAK_HOSTNAME`, `JWT_ISSUER`,
`PAPERLESS_URL`, `SEARCH_UI_KEYCLOAK_URL`) son obligatorias (`:?`) en el
compose y solo las exporta `deploy.sh`.

**Corrección**: el script ya las deriva de `PUBLIC_DOMAIN` en modo prod. Si
las invoca a mano, asegúrese de que `.env` define `PUBLIC_DOMAIN` y de estar en
el directorio del paquete de despliegue.

### 3.7 El puerto 3000 o 9090 no responde desde Internet

**Comportamiento esperado**: no están expuestos. Grafana escucha en
`127.0.0.1:3030` y Prometheus en `127.0.0.1:9090`. Use túnel SSH:

```bash
ssh -L 3030:127.0.0.1:3030 -L 9090:127.0.0.1:9090 \
  azureuser@<IP-o-FQDN-de-la-VM>
```

## 4. Observabilidad

### 4.1 Grafana arranca pero el dashboard no aparece

**Causa**: el provider no encuentra el JSON o Grafana aún no recargó.

**Corrección**: verifique el montaje de
`prototype/observability/grafana/dashboards` en
`/var/lib/grafana/dashboards`, revise `docker logs
observability-grafana` y espere hasta 30 s (`updateIntervalSeconds: 30`). El
dashboard es de solo lectura (`allowUiUpdates: false`); los cambios se hacen en
el JSON versionado.

### 4.2 Loki, Tempo, Prometheus o Grafana no arrancan por permisos

**Causa**: los volúmenes nombrados se crean propiedad de `root`, pero los
procesos corren con UID no root.

**Corrección**: compruebe que `permissions-init` terminó con código 0 y
vuelva a ejecutarlo:

```bash
docker compose -f prototype/observability/docker-compose.yml up permissions-init
```

### 4.3 Promtail está `healthy` pero no hay logs en Loki

**Causa**: Promtail solo recolecta contenedores de `capstone-network` y
descarta los que empiezan por `observability-`. Además, el healthcheck de Loki
solo comprueba que el binario arranca (imagen distroless), no que acepte
escrituras.

**Corrección**: confirme que el servicio está en `capstone-network`, consulte
`docker logs observability-promtail` y pruebe una consulta LogQL en Grafana
Explore:

```logql
{service="ocr-api"}
```

Si no hay streams, revise que el contenedor no sea del propio stack de
observabilidad y que el archivo de posición de Promtail exista.

### 4.4 Logs sin `service`, `level`, `correlation_id`, `job_id` o `trace_id`

**Causa**: la línea no es JSON o el campo no se llama igual.

**Corrección**: Promtail extrae los campos del `JsonLogger`
(`timestamp`, `level`, `service`, `correlation_id`, `job_id`, `trace_id`).
Las líneas no JSON (Kong, Keycloak, PostgreSQL, RabbitMQ) siguen su curso sin
esos labels. Use `correlation_id`/`job_id` como structured metadata en LogQL:

```logql
{service=~".+"} | correlation_id=~".*corr-test.*" | job_id=~".*job-test.*"
```

### 4.5 Paneles de CPU y memoria vacíos aunque cAdvisor esté `UP`

**Causa**: con el image store de containerd, cAdvisor antiguo no resuelve la
capa de escritura de los contenedores y solo exporta el cgroup raíz.

**Corrección**: use cAdvisor v0.53 o superior (el stack usa v0.55.1). Además,
`max_housekeeping_interval` (15 s) debe ser menor o igual al `scrape_interval`
de Prometheus (15 s) para que existan al menos dos muestras en la ventana de
`rate`.

### 4.6 Paneles de RabbitMQ vacíos aunque el target esté `UP`

**Causa**: en RabbitMQ 3.13, `/metrics` devuelve totales globales sin la
etiqueta `queue`.

**Corrección**: el job `rabbitmq` de `prometheus.yml` ya consulta
`/metrics/per-object`. Mantenga esa ruta.

### 4.7 Paneles de aplicación muestran "No data"

**Comportamiento esperado**: `ocr-api`, `acl`, `search-api` y
`search-indexer` aún no publican `/metrics` (dependen de `ocr-service#62` y
`search-service#8`). Los targets están declarados a propósito para que la
brecha sea visible. No es un fallo del stack de observabilidad.

### 4.8 Tempo no muestra trazas

**Causa**: las aplicaciones deben exportar OTLP a `http://tempo:4318` dentro
de `capstone-network`; Tempo no publica puertos al host.

**Corrección**: compruebe `OTEL_EXPORTER_OTLP_ENDPOINT` en los servicios y
pruebe una traza sintética desde el contenedor de Grafana:

```bash
START_NS=$(date +%s%N)
END_NS=$((START_NS + 1000000000))
docker exec -i observability-grafana curl -s -X POST http://tempo:4318/v1/traces \
  -H 'Content-Type: application/json' \
  --data-binary @- <<EOF
{
  "resourceSpans": [{
    "resource": {"attributes": [{
      "key": "service.name",
      "value": {"stringValue": "observability-test"}
    }]},
    "scopeSpans": [{
      "scope": {"name": "manual"},
      "spans": [{
        "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
        "spanId": "00f067aa0ba902b7",
        "name": "test-span",
        "kind": 1,
        "startTimeUnixNano": "$START_NS",
        "endTimeUnixNano": "$END_NS",
        "status": {}
      }]
    }]
  }]
}
EOF
```

Busque el `trace_id` en Grafana Explore con el datasource Tempo.

## 5. Rollback y recuperación

### 5.1 No hay manifiesto previo para rollback

**Síntoma**: `deploy.sh --rollback` falla con "no hay manifiesto previo".

**Causa**: es el primer despliegue o se borró `deploys/`.

**Corrección**: haga rollback manual fijando el digest anterior en `.env`
(sección 3.7 de la [guía de despliegue](deployment.md)) y re-ejecute
`deploy.sh`. A partir de ese despliegue se generará `previous.env`.

### 5.2 Un servicio quedó en una versión incorrecta

**Corrección**:

```bash
cat deploys/current.env
cat deploys/previous.env
./prototype/ci-cd/deploy.sh --rollback
./prototype/ci-cd/verify-stack-health.sh --mode prod
```

Si el rollback automático tampoco es válido, fije manualmente el digest de
cada imagen en `.env` y repita el despliegue normal.

### 5.3 Pérdida de datos o del entorno

El entorno completo vive en una sola VM y un disco administrado. Antes de la
entrega se creó un snapshot incremental del disco del SO
(`snap-capstone-sd6-20261128`). Para restaurar, cree un disco desde el
snapshot y adjúntelo a una VM nueva. El procedimiento está en el
[runbook](runbook-despliegue-azure-vm.md).

## 6. Seguridad operativa

- No incluya tokens, contraseñas, `DEPLOY_TOKEN` ni contenido de `.env` en
  capturas, logs, tickets o commits.
- Los logs de aplicación no deben contener tokens, documentos completos ni
  datos personales innecesarios.
- Promtail monta `/var/run/docker.sock` en solo lectura; aun así permite
  inspeccionar todos los contenedores del host. Es un riesgo aceptado del
  prototipo; la alternativa es un socket-proxy con lista blanca.
- El NSG debe mantener `DenyAllInbound` para todo lo que no sea 22/80/443.
- Grafana no debe conservar `admin/admin` en la VM; defina
  `GRAFANA_ADMIN_PASSWORD` antes de levantar la observabilidad.
- Al terminar la demo, apague la VM con `az vm deallocate` (no solo
  `shutdown`), para detener el cobro de cómputo.
