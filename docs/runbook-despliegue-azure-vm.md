# Runbook de aprovisionamiento y despliegue en Azure VM (issue #64)

Registro operativo del aprovisionamiento de la VM de Azure for Students y del
despliegue HTTPS del stack integrado para la entrega del Laboratorio E.9
(2026-11-29). Documenta los comandos ejecutados, las decisiones tomadas y las
restricciones encontradas, para que el despliegue sea reproducible y auditable.

## Restricciones de la suscripcion Azure for Students

La suscripcion impone dos restricciones relevantes que condicionaron el
aprovisionamiento:

1. **Politica de regiones permitidas.** Una politica de la suscripcion limita
   el despliegue de recursos a estas regiones: chilecentral, francecentral,
   spaincentral, mexicocentral y northcentralus. La primera tentativa en
   eastus fue rechazada con PolicyDenied en la creacion de la IP publica.
2. **Cuota de vCPU.** La suscripcion otorga 6 vCPU totales por region y un
   limite por familia de SKU (por ejemplo 10 en la familia Bsv2, 4 en DSv3).
   Un SKU de 4 vCPU cabe dentro de la cuota regional siempre que la familia
   tenga cupo.
3. **Auto-shutdown nativo no disponible en mexicocentral.** El recurso
   Microsoft.DevTestLab/schedules (auto-apagado programado del portal) no
   existe en mexicocentral y Azure exige que el schedule viva en la misma
   region que la VM. En northcentralus y francecentral, las unicas regiones
   permitidas que soportan el recurso, la suscripcion rechazo en
   prevalidacion todos los SKU de 4 vCPU probados (Standard_B4ms,
   Standard_B4s_v2, Standard_D4as_v4, Standard_D4s_v3, Standard_D4s_v4,
   Standard_D4_v3) con SkuNotAvailable.
4. **Decision:** la VM queda en mexicocentral sin auto-shutdown nativo. La
   demo es de un solo uso (semana del Lab E.9); el apagado se hara de forma
   manual con az vm deallocate al terminar. Un shutdown desde el sistema
   operativo deja la VM en estado Stopped, que sigue facturando; solo el
   estado deallocated detiene el cobro de computo. El disco administrado y la
   IP estatica facturan centavos igual estando apagada.

## Costos estimados (Standard_B4s_v2, mexicocentral)

| Componente | Tarifa aproximada | Por dia | Por semana |
| --- | --- | --- | --- |
| Computo VM (4 vCPU / 16 GiB burstable) | ~0.166 USD/hora | ~4.00 USD | ~28 USD |
| Disco Standard SSD 64 GiB | ~4.80 USD/mes | ~0.16 USD | ~1.10 USD |
| IP publica estatica Standard | ~3.65 USD/mes | ~0.12 USD | ~0.85 USD |
| Total | | ~4.30 USD/dia | ~30 USD/semana |

Para el escenario de la demo (VM encendida ~10 dias): ~30-40 USD del credito
de Azure for Students. Los precios son estimados de lista; el consumo real se
verifica en Cost Analysis de la suscripcion.

## Recursos aprovisionados

Todos los recursos viven en el grupo de recursos rg-capstone-sd6 en
mexicocentral:

| Recurso | Nombre | Detalle |
| --- | --- | --- |
| Grupo de recursos | rg-capstone-sd6 | Contenedor de todo el stack |
| IP publica | pip-capstone-sd6 | 68.155.155.165, estatica, SKU Standard |
| DNS label | capstone-sd6-g1 | capstone-sd6-g1.mexicocentral.cloudapp.azure.com |
| NSG | nsg-capstone-sd6 | Reglas entrantes 100-130 (ver tabla siguiente) |
| VM | vm-capstone-sd6 | Standard_B4s_v2, Ubuntu 24.04 LTS x86_64, disco Standard SSD 64 GiB |
| Identidad administrada | system-assigned | Habilitada; sin rol asignado aun (reservada por si se requiere) |

### Reglas entrantes del NSG

| Prioridad | Nombre | Protocolo | Puerto | Proposito |
| --- | --- | --- | --- | --- |
| 100 | AllowSSH | Tcp | 22 | Administracion remota |
| 110 | AllowHTTP | Tcp | 80 | Challenge ACME y redirect a HTTPS (Caddy) |
| 120 | AllowHTTPS | Tcp | 443 | Trafico HTTPS (HTTP/2) |
| 130 | AllowHTTPS-QUIC | Udp | 443 | HTTP/3 (QUIC) de Caddy |

Todos los demas puertos quedan denegados por la regla implicita
DenyAllInbound: PostgreSQL, RabbitMQ, Elasticsearch, Keycloak y Grafana no
son alcanzables desde internet. La telemetria se consulta por tunel SSH.

## Comandos ejecutados

### 0. Preparacion local

```bash
# Instalacion de Azure CLI en Ubuntu 24.04 (repositorio oficial Microsoft)
curl -sLS https://packages.microsoft.com/keys/microsoft.asc | \
  sudo gpg --dearmor -o /usr/share/keyrings/microsoft.gpg
echo "deb [arch=amd64 signed-by=/usr/share/keyrings/microsoft.gpg] https://packages.microsoft.com/repos/azure-cli/ noble main" | \
  sudo tee /etc/apt/sources.list.d/azure-cli.list
sudo apt update && sudo apt install azure-cli

# Autenticacion por device code (cuenta Azure for Students)
az login --use-device-code
az account show --query "{name:name, state:state, id:id}" -o table
```

### 1. Registro de providers (la suscripcion nueva venia sin registrar)

```bash
for p in Microsoft.Compute Microsoft.Network Microsoft.Storage \
         Microsoft.DevTestLab; do
  az provider register --namespace $p
done
# Esperar hasta que az provider show reporte Registered
```

### 2. Cuota de vCPU por region

```bash
az vm list-usage --location mexicocentral \
  --query "[?contains(localName,'vCPU')]" -o table
```

### 3. Grupo de recursos, IP estatica y DNS

```bash
az group create --name rg-capstone-sd6 --location mexicocentral

az network public-ip create -g rg-capstone-sd6 -n pip-capstone-sd6 \
  --sku Standard --allocation-method Static --dns-name capstone-sd6-g1
```

### 4. NSG y reglas entrantes

```bash
az network nsg create -g rg-capstone-sd6 -n nsg-capstone-sd6

az network nsg rule create -g rg-capstone-sd6 --nsg-name nsg-capstone-sd6 \
  -n AllowSSH --priority 100 --access Allow --protocol Tcp \
  --destination-port-ranges 22
az network nsg rule create -g rg-capstone-sd6 --nsg-name nsg-capstone-sd6 \
  -n AllowHTTP --priority 110 --access Allow --protocol Tcp \
  --destination-port-ranges 80
az network nsg rule create -g rg-capstone-sd6 --nsg-name nsg-capstone-sd6 \
  -n AllowHTTPS --priority 120 --access Allow --protocol Tcp \
  --destination-port-ranges 443
az network nsg rule create -g rg-capstone-sd6 --nsg-name nsg-capstone-sd6 \
  -n AllowHTTPS-QUIC --priority 130 --access Allow --protocol Udp \
  --destination-port-ranges 443
```

Nota: la creacion de reglas mostro errores intermitentes ResourceNotFound por
lag de replicacion de ARM justo despues de crear el NSG; reintentar tras unos
segundos (o un loop con sleep) lo resuelve.

### 5. VM

```bash
az vm create -g rg-capstone-sd6 -n vm-capstone-sd6 \
  --image Ubuntu2404 --size Standard_B4s_v2 \
  --public-ip-address pip-capstone-sd6 --nsg nsg-capstone-sd6 \
  --os-disk-size-gb 64 --storage-sku StandardSSD_LRS \
  --admin-username azureuser --generate-ssh-keys \
  --location mexicocentral --assign-identity [system]
```

az vm create genera automaticamente la VNet, la subred y la NIC, y asocia la
NSG y la IP publica existentes. --generate-ssh-keys crea el par
~/.ssh/id_rsa en la maquina local si no existe y lo inyecta en el usuario
administrador.

### 6. Verificacion

```bash
az vm show -g rg-capstone-sd6 -n vm-capstone-sd6 -d \
  --query "{fqdn:fqdns, ip:publicIps, state:powerState}" -o table
az network public-ip show -g rg-capstone-sd6 -n pip-capstone-sd6 \
  --query "{fqdn:dnsSettings.fqdn, ip:ipAddress}" -o table
```

Resultado: VM corriendo en 68.155.155.165, FQDN
capstone-sd6-g1.mexicocentral.cloudapp.azure.com.

### 7. Preparacion del sistema operativo (por SSH)

```bash
ssh azureuser@68.155.155.165
```

```bash
# Docker Engine + plugin Compose (repositorio oficial de Docker)
sudo apt-get update
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | \
  sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu noble stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io \
  docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker azureuser

# Archivo de swap de 4 GiB (persistente via fstab)
sudo fallocate -l 4G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

Resultado verificado: Docker 29.10.1, Compose v5.8.1, swap de 4 GiB activo,
usuario azureuser con sudo sin contrasena y en el grupo docker. El acceso SSH
por FQDN tarda unos minutos en funcionar mientras propaga el registro del DNS
label; por IP funciona de inmediato.

## Paquete de despliegue (sin clonar el repositorio)

deploy.sh esta pensado para despliegue pull-based: la VM no compila nada, solo
descarga las cinco imagenes verificadas por los pipelines desde GitLab
Container Registry. Por eso se copia un paquete minimo de manifiestos con
tar + scp en vez de clonar el repo (menos superficie, sin credenciales Git en
la VM):

```bash
# Estructura del paquete en ~/capstone-deploy de la VM
capstone-deploy/
  docker-compose.prod.yml
  .env                      # generado en la VM, 0600
  .env.production.example
  gateway/{Caddyfile,kong.yml}
  keycloak/realm-export.json   # parcheado en la VM con secretos fuertes
  prototype/ci-cd/{deploy.sh,verify-stack-health.sh}
  prototype/observability/...  # stack Loki/Promtail/Prometheus/Tempo/Grafana
```

```bash
# Empaquetado local y copia (scp = copia segura sobre SSH)
tar -czf capstone-deploy.tar.gz capstone-deploy
scp capstone-deploy.tar.gz azureuser@68.155.155.165:~/
ssh azureuser@68.155.155.165 'tar -xzf capstone-deploy.tar.gz'
```

### Fix aplicado al paquete: nombre de red capstone-network

docker-compose.prod.yml definia la red interna capstone, que Docker nombra
capstone_capstone por el prefijo de proyecto. La pila de observabilidad se
une a capstone-network como external y Promtail solo recolecta contenedores
de esa red, por lo que la telemetria no veria nada. Se fijo el nombre literal
de la red en el compose productivo:

```yaml
networks:
  capstone:
    name: capstone-network
    driver: bridge
```

La pila de observabilidad declara la red como external, asi que el orden es
primero levantar el stack productivo (que la crea) y despues la
observabilidad.

### Endurecimiento de secretos en la VM

realm-export.json del repo trae secretos de desarrollo en los clientes
confidenciales y una contrasena de desarrollo para search-user. En la VM se
generaron secretos exclusivos con openssl rand -hex 32 y se parcheo la copia
local del realm (clientes acl-service, paperless-plugin y search-service, y
la credencial de search-user) para que coincidan con el .env. Los secretos
reales solo existen en la VM, con permisos 0600; el repo conserva los valores
de desarrollo.

El .env se genero desde .env.production.example rellenando todos los
REQUERIDO con valores aleatorios unicos (PUBLIC_DOMAIN apuntando al DNS
label), con chmod 0600. El registro se protege con Deploy Token read_registry
creado en GitLab (Settings > Repository > Deploy Tokens a nivel de grupo);
las variables DEPLOY_TOKEN_USER/DEPLOY_TOKEN se completan cuando el token
este disponible. Se verifico que el registry exige autenticacion: un
docker pull anonimo devuelve access forbidden.

## Despliegue ejecutado (2026-11-27)

deploy.sh completo: pull de las 13 imagenes, up de los 18 contenedores del
stack y la pila de observabilidad (7 contenedores mas) levantada despues con
docker compose up -d en prototype/observability. Resultado final de
verify-stack-health.sh --mode prod: TODOS LOS CHEQUEOS PASARON.

### Incidencias del primer despliegue y sus fixes

| Incidencia | Causa | Fix |
| --- | --- | --- |
| keycloak unhealthy, 8 dependientes sin arrancar | El healthcheck usaba /health/ready pero con KC_HTTP_RELATIVE_PATH=/auth los endpoints de salud del puerto 9000 quedan bajo /auth/health/ready | Healthcheck corregido a /auth/health/ready en docker-compose.prod.yml (bug latente de #63: solo se habia validado con compose config, que no corre healthchecks) |
| Certificado no emitido, NXDOMAIN | El DNS label se perdio al recrear la IP publica en la segunda pasada por mexicocentral | az network public-ip update -g rg-capstone-sd6 -n pip-capstone-sd6 --dns-name capstone-sd6-g1 |
| verify-stack-health.sh --mode prod reportaba contenedores no encontrados al correrlo a mano | Las URLs derivadas (KEYCLOAK_HOSTNAME, JWT_ISSUER, PAPERLESS_URL, SEARCH_UI_KEYCLOAK_URL) son variables :? del compose y solo las exportaba deploy.sh | El script ahora las deriva de PUBLIC_DOMAIN en modo prod |
| DNS tarda en propagar tras fijar el label | Propagacion de Azure DNS | ~2-5 min; verificar con dig @8.8.8.8 |

### Estado final verificado

- Certificado Let's Encrypt de produccion (emisor YE2) valido para
  capstone-sd6-g1.mexicocentral.cloudapp.azure.com.
- HTTPS extremo a extremo: /auth/realms/paperless-ocr 200, / 302 (Paperless),
  /v1/health 200, /v1/health/ready 200, /search-ui 200.
- 18 contenedores del stack productivo + 7 de observabilidad, todos healthy.
- Manifiesto de digests en deploys/ para rollback (deploy.sh --rollback).

## Incidencias resueltas durante el aprovisionamiento

| Incidencia | Causa | Resolucion |
| --- | --- | --- |
| list-usage devolvia vacio | Providers Microsoft.Compute/Network/Storage sin registrar | az provider register |
| PolicyDenied en eastus | Politica de regiones permitidas de Students | Migrar a mexicocentral |
| ResourceNotFound creando reglas NSG | Lag de replicacion de ARM | Reintentos con sleep |
| SkuNotAvailable B4ms en mexicocentral | Sin capacidad fisica del SKU | Standard_B4s_v2 |
| SkuNotAvailable de todos los SKU 4vCPU en northcentralus y francecentral | Restriccion de la suscripcion, no solo capacidad | Volver a mexicocentral |
| Auto-shutdown nativo no existe en mexicocentral | Microsoft.DevTestLab/schedules no soportado en la region | Se omite; apagado manual con az vm deallocate |
| NetworkWatcherRG huerfano en mexicocentral | Recurso auto-creado por el primer intento regional | Eliminado |
| SSH por FQDN falla al inicio | Propagacion del DNS label | Usar la IP; el FQDN resuelve minutos despues |

## Snapshot de respaldo (criterio de la issue)

```bash
az snapshot create -g rg-capstone-sd6 -n snap-capstone-sd6-20261128 \
  --source vm-capstone-sd6_OsDisk_1_d76c3f00d5314168bc4b0834977fb978 \
  --location mexicocentral --sku Standard_LRS --incremental true
```

Snapshot incremental creado sobre el disco del SO con la VM en ejecucion
(estado crash-consistent). Los snapshots incrementales solo cobran los deltas
(~centavos por semana); si luego se siembran mas documentos de demo puede
crearse un segundo snapshot incremental barato. Para restaurar: az disk
create --source <snapshot> y se adjunta a una VM nueva o al OS disk.

## Acceso operativo a la observabilidad (tunel SSH)

Las herramientas de observabilidad no pasan por Kong ni por el NSG: Grafana,
Prometheus y Loki escuchan solo en la interfaz loopback de la VM (127.0.0.1) y
Tempo no publica puerto alguno (vive dentro de capstone-network recibiendo
OTLP en 4317/4318). El acceso del operador es por tunel SSH sobre el puerto 22,
el unico junto con 80/443 que el NSG permite. Un solo comando habilita los
tres puertos:

```bash
ssh -L 3030:127.0.0.1:3030 \
    -L 9090:127.0.0.1:9090 \
    -L 3100:127.0.0.1:3100 \
    azureuser@capstone-sd6-g1.mexicocentral.cloudapp.azure.com
```

Con el tunel abierto, desde el navegador local:

| Herramienta | URL local | Credenciales |
| --- | --- | --- |
| Grafana | http://localhost:3030 | admin / admin por defecto |
| Prometheus | http://localhost:9090 | sin autenticacion |
| Loki | http://localhost:3100 | sin autenticacion (API; normalmente se consulta via Grafana Explore) |

Notas operativas:

- Tempo no es accesible por tunel (no publica puerto): las trazas se consultan
  desde Grafana Explore con el datasource Tempo, que lo alcanza por la red
  interna.
- El tunel muere al cerrar la terminal; para dejarlo en segundo plano usar
  ssh -fN con los mismos -L.
- Cada integrante puede abrir su propio tunel simultaneo una vez su llave
  publica este en el authorized_keys de azureuser. Las claves SSH se agregan
  con: ssh azureuser@<host> "echo '<pubkey>' >> ~/.ssh/authorized_keys".
- Verificar que los puertos locales 3030/9090/3100 esten libres antes de abrir
  el tunel (un stack local en esos puertos produce colision silenciosa).

## Pendiente (siguientes pasos del despliegue)

1. Crear el Deploy Token de GitLab con alcance read_registry (nivel grupo o
   los cinco proyectos) y completar DEPLOY_TOKEN_USER/DEPLOY_TOKEN en el
   .env de la VM.
2. docker login contra el registry de GitLab con el Deploy Token.
3. Ejecutar prototype/ci-cd/deploy.sh (renderiza los manifiestos prod, hace
   pull de las cinco imagenes, levanta el stack y verifica salud con
   verify-stack-health.sh).
4. Levantar la pila de observabilidad (docker compose -f
   prototype/observability/docker-compose.yml up -d) una vez exista la red
   capstone-network.
5. Verificar el certificado Let's Encrypt y la validacion E2E por HTTPS:
   ingestas PDF/PNG, OcrCompleted, consultas /v1/search y /v1/suggest, login
   OIDC PKCE en /search-ui y telemetria en Grafana por tunel SSH (ver la
   seccion "Acceso operativo a la observabilidad" para el comando completo).
6. Capturar evidencias para el entregable del Lab E.9.
7. Al terminar la semana: az vm deallocate -g rg-capstone-sd6 -n vm-capstone-sd6
   (o eliminar el grupo de recursos completo) para detener la facturacion.
