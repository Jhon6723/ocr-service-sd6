# ADR-0018: Despliegue integrado del sistema en una máquina virtual Linux de Azure con Docker Compose

- Estado: Aceptado
- Fecha de registro: 2026-11-24
- Decisores: Equipo del capstone
- Alcance: entorno integrado de demostración y entrega funcional del capstone (Fases 1 y 2 más pila de observabilidad de la Semana 9)
- Relacionados: [ADR-0006](0006-rabbitmq.md) RabbitMQ; [ADR-0007](0007-acl-servicio-repositorio-independiente.md) fronteras de repositorios; [ADR-0009](0009-object-storage-s3.md) Object Storage S3; [ADR-0010](0010-elasticsearch-motor-busqueda.md) Elasticsearch; [ADR-0011](0011-kong-gateway.md) Kong Gateway DB-less; [ADR-0012](0012-keycloak-idp-autenticacion-servicios.md) Keycloak IdP; [ADR-0016](0016-modelo-embeddings-local.md) embeddings locales; [ADR-0017](0017-mini-ui-busqueda-read-only.md) mini UI de búsqueda.

## Contexto

El sistema modernizado está compuesto por cinco repositorios desplegables independientes (paperless-legacy junto con su publicador de eventos de compatibilidad, acl-service, ocr-service con procesos separados de API, relay y Worker, search-service con API e indexador, y search-front-end), además de sus servicios de respaldo (PostgreSQL del legado y de OCR, Valkey, RabbitMQ, Keycloak, almacenamiento de objetos S3-compatible, Elasticsearch y Kong Gateway) y de la pila de observabilidad exigida en la Semana 9 (Loki, recolector de logs, Prometheus, Grafana y trazado distribuido).

Los cinco repositorios ya cuentan con pipelines en GitLab CI que compilan imágenes Docker multi-etapa, ejecutan pruebas bloqueantes y promueven artefactos inmutables verificados por digest SHA-256 en GitLab Container Registry. Falta definir dónde y cómo ejecutar el primer despliegue integrado accesible fuera de las máquinas de desarrollo del equipo para cumplir el hito funcional del proyecto.

El equipo dispone de créditos académicos de Azure for Students (presupuesto acotado a 100 USD y límites estrictos de cuota de vCPU por región) y de un horizonte de entrega de dos semanas. Cualquier topología elegida debe además resolver una restricción técnica concreta del frontend y del IdP: en navegadores modernos, el flujo OIDC Authorization Code con PKCE S256 de search-front-end depende de WebCrypto, que los navegadores bloquean fuera de localhost si el origen no se sirve sobre HTTPS; del mismo modo, Keycloak en modo no local exige HTTPS público para emitir sesiones y tokens de forma segura.

## Decisión

Se adopta el despliegue integrado de todo el entorno del capstone sobre **una única máquina virtual Linux (Ubuntu Server 24.04 LTS) en Microsoft Azure**, financiada con créditos de Azure for Students y orquestada mediante Docker Engine y Docker Compose consumiendo exclusivamente imágenes precompiladas desde GitLab Container Registry.

Los pilares operativos de la decisión son:

1. **Dimensionamiento y control presupuestario en Azure for Students.**
   Se aprovisiona una VM de arquitectura x86_64 (coincidente con las imágenes linux/amd64 publicadas por CI) con objetivo recomendado de 4 vCPU y 16 GiB de RAM (por ejemplo Standard_B4ms o Standard_D4s_v5 según disponibilidad de cuota en la región seleccionada; como piso mínimo 8 GiB de RAM más archivo swap dedicado si la cuota estudiantil restringe familias de 16 GiB) y disco SSD administrado de al menos 64 GiB para alojar volúmenes de bases de datos, artefactos OCR, caché del modelo ONNX multilingual-e5-small, índice de Elasticsearch y retención corta de métricas y logs. Se configura apagado automático nocturno (Auto-shutdown en Azure) para evitar consumo ocioso de créditos fuera de las ventanas de pruebas y demostración.

2. **Separación estricta entre construcción y ejecución (12-Factor V).**
   En la VM no se clonan los cinco repositorios de aplicación ni se ejecuta compilación de imágenes Docker. El host contiene únicamente un directorio operativo con los manifiestos declarativos de composición (`docker-compose.yml`, overrides de producción y observabilidad, `gateway/kong.yml`, configuraciones de Caddy y monitoreo) y un archivo `.env` local fuera de control de versiones con permisos 0600 y secretos exclusivos del entorno desplegado.

3. **Entrega controlada mediante script en la VM y Deploy Token de solo lectura.**
   Las actualizaciones se aplican ejecutando por SSH un script versionado e idempotente (`prototype/ci-cd/deploy.sh`). El script se autentica contra GitLab Container Registry usando un Deploy Token con alcance único read_registry, descarga las imágenes verificadas de los cinco repositorios (fijadas por tag de rama estable o por SHA/digest de release), ejecuta migraciones e inicializadores, aplica la reconciliación declarativa de contenedores sin build y comprueba las sondas de salud públicas, registrando las referencias previas para permitir rollback inmediato a un conjunto conocido de digests. No se almacenan llaves SSH privadas de la VM en GitLab CI ni se abre el puerto SSH a los rangos dinámicos de runners compartidos de GitLab SaaS.

4. **Terminación TLS gratuita con DNS de Azure y Caddy delante de Kong.**
   La IP pública estática de la VM se asocia a una etiqueta DNS gratuita provista por Azure (formato subdominio.region.cloudapp.azure.com). Un contenedor ligero de Caddy escucha en los puertos 80 y 443, gestiona de manera automática los certificados TLS gratuitos de Let's Encrypt y actúa exclusivamente como terminador TLS y multiplexor de borde hacia la red interna Docker:
   - Encamina el tráfico de identidad de Keycloak (bajo ruta dedicada /auth o puerto HTTPS acordado en la configuración del realm) hacia el contenedor interno de Keycloak.
   - Encamina todo el tráfico de aplicación y APIs (SPA y API de Paperless-ngx en /, mini UI en /search-ui y consultas en /v1/search, /v1/suggest y /v1/health) hacia Kong Gateway en el puerto 8000, que conserva íntegro su rol de API Gateway declarativo DB-less ([ADR-0011](0011-kong-gateway.md)).
   - Los microservicios validan el claim iss contra la URL HTTPS pública del realm, mientras descargan las claves públicas JWKS por la red privada de contenedores hacia el servicio interno keycloak en el puerto 8080, evitando latencia externa y fallos de hairpin NAT.

5. **Superficie de red mínima (NSG) y acceso seguro a observabilidad.**
   El Network Security Group (NSG) de la VM permite tráfico entrante únicamente en TCP 80 (redirección a HTTPS), TCP 443 (entrada TLS pública) y TCP 22 (administración SSH con clave pública). Los puertos de PostgreSQL, RabbitMQ, MinIO, Elasticsearch, APIs internas, Loki, Prometheus y Grafana se enlazan exclusivamente a la interfaz loopback local 127.0.0.1 del host o permanecen internos a la red Docker: los tableros de Grafana, Prometheus y la consola de RabbitMQ se inspeccionan de forma segura mediante túnel SSH local durante operación y diagnóstico.

6. **Almacenamiento de objetos en el entorno académico.**
   Aunque el [ADR-0009](0009-object-storage-s3.md) prevé un servicio S3 gestionado para producción a escala, en este hito sobre Azure for Students se mantiene el contenedor S3-compatible interno sobre disco SSD persistente de la VM para no añadir costos ni traducción de APIs propietarias (Azure Blob Storage no expone la API S3 de forma nativa sin pasarela). Gracias al puerto ArtifactStorage, cambiar a un endpoint S3 externo en el futuro sigue siendo un ajuste exclusivo de variables de entorno.

## Alternativas consideradas

- **A. Máquina virtual única en Azure con Docker Compose, Caddy TLS y script de despliegue por pull (elegida).** Reutiliza sin fricción la orquestación y las imágenes ya verificadas del proyecto, mantiene la red compartida y el volumen común requeridos por el outbox de eventos del fallback legado, resuelve HTTPS real sin costo de dominio y cabe holgadamente en los 100 USD de Azure for Students.
- **B. Azure Kubernetes Service (AKS).** Descartado por costo y complejidad accidental: mantener un clúster con nodos suficientes para Elasticsearch, Keycloak, bases de datos y workers consume rápidamente el crédito estudiantil y obligaría a reescribir y validar manifiestos Kubernetes/Helm paralelos a pocos días del cierre, sin aportar disponibilidad real mientras las bases de datos sigan en instancia única.
- **C. Azure Container Apps o Azure App Service multi-contenedor.** Descartado porque complica la topología híbrida del sistema: comunicación AMQP persistente entre seis demonios, volumen compartido en disco entre el servidor web de Paperless y el publicador de eventos de compatibilidad para el patrón outbox de archivos del fallback, y recolección local de logs de contenedores hacia Loki.
- **D. Múltiples máquinas virtuales separadas por subsistema.** Descartado porque multiplica el consumo base de RAM/vCPU del sistema operativo, choca con los límites de cuota de vCPU de las suscripciones estudiantiles y añade administración de redes virtuales privadas sin eliminar los puntos únicos de fallo de datos.
- **E. Despliegue push automático por SSH desde runners de GitLab CI.** Descartado frente al script local con Deploy Token read_registry porque obligaría a aceptar conexiones SSH desde rangos IP abiertos de GitLab SaaS y a custodiar llaves privadas de acceso al servidor en variables externas; para un equipo de cuatro integrantes, ejecutar `prototype/ci-cd/deploy.sh` en la VM ofrece trazabilidad de digests sin exponer el host.
- **F. Exponer Kong directamente en HTTP plano por la IP pública.** Descartado porque los navegadores bloquean WebCrypto en orígenes HTTP no locales, impidiendo el login OIDC PKCE de search-front-end y degradando la demostración del modelo de seguridad real.

## Consecuencias

### Positivas

- Paridad directa entre el entorno local integrado y el entorno en la nube: exactamente las mismas imágenes inmutables probadas en CI corren en Azure.
- Costo de dominio cero y cumplimiento completo de HTTPS/PKCE y políticas de borde gracias a la combinación del subdominio gratuito cloudapp.azure.com, Caddy (Let's Encrypt) y Kong DB-less, cerrando el pendiente de TLS del [ADR-0011](0011-kong-gateway.md).
- Superficie de ataque reducida: NSG cerrado salvo 22/80/443, sin secretos ni código fuente en la VM, credenciales del Registry de solo lectura y herramientas internas (Grafana, Prometheus, RabbitMQ) accesibles por loopback vía túnel SSH.
- Presupuesto controlado dentro de Azure for Students mediante una sola instancia y apagado automático programado.

### Negativas / compromisos

- **Punto único de fallo de infraestructura:** toda la topología reside en una sola VM y un único disco administrado; una caída del host detiene simultáneamente el legado, los microservicios y la observabilidad. Es un compromiso explícito y proporcional a un entorno académico de demostración, no una arquitectura de alta disponibilidad multi-zona.
- **Contención de recursos en un solo host:** Elasticsearch, el modelo local ONNX de embeddings, Scribe.js (WebAssembly/Chromium/Tesseract), Keycloak y Paperless-ngx compiten por CPU y RAM. Exige acotar explícitamente la memoria de la JVM de Elasticsearch mediante ES_JAVA_OPTS, mantener concurrencia controlada en el Worker OCR con prefetch igual a 1 y configurar límites o monitoreo de recursos en Prometheus/Grafana.
- **Arranque en frío tras Auto-shutdown:** cuando la VM se apaga por ahorro nocturno, requiere encender la instancia y esperar aproximadamente dos minutos a que los healthchecks encadenados queden en verde antes de una demostración; además, la IP pública debe crearse como estática desde el inicio para que el registro DNS de Azure no cambie entre reinicios.
- **Estado persistente local:** perder el disco de la VM implicaría pérdida de las bases PostgreSQL, objetos S3 e índice; para mitigar riesgos antes de la entrega final se tomará un snapshot del disco administrado una vez sembrado y verificado el entorno.
