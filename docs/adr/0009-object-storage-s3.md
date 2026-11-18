# ADR-0009: Object storage S3-compatible para binarios y artefactos del servicio de OCR

- Estado: Aceptado
- Fecha de registro: 2026-11-03
- Fecha de aceptación: 2026-11-18
- Decisores: Equipo del capstone
- Alcance: almacenamiento de documentos de entrada y artefactos de resultado (PDF buscable) del microservicio de OCR en las fases 1 y 2

## Contexto

El servicio de OCR mueve binarios (documentos de entrada y PDFs buscables resultantes) entre la API y las réplicas del worker. Las decisiones y la evidencia que ya existían apuntaban a una forma de almacenamiento compartido, pero nunca se había registrado como decisión:

- El diagrama de la fase 1 del PO dibuja un pool de réplicas del microservicio detrás de un balanceador, sin especificar dónde viven los archivos.
- El riesgo R2 de la PoC ([poc-acl-registro-decisiones.md](../poc-acl-registro-decisiones.md)): transportar el documento en base64 dentro del cuerpo JSON satura memoria y red. La mitigación registrada fue subir el binario a object storage y transportar solo referencias.
- El compromiso del [ADR-0006](0006-rabbitmq.md) exige que los mensajes de RabbitMQ lleven solo ids de trabajo y referencias a artefactos, nunca binarios.
- La revisión 12FA de la Fase 1 ([arquitectura-c3-fase1.md](../arquitectura-c3-fase1.md)) requiere procesos sin estado (factor VI) y recursos adjuntos por URL (factor IV): los workers no pueden depender de un directorio local compartido cuando hay N réplicas.
- El diseño C3 ya dibuja los puertos ArtifactStorage con adaptador S3 (C3-2) y los campos artifact_ref / result_ref del agregado OcrJob (C3-4, db-schema).

El esquema de comunicación elegido para todo el sistema es el patrón claim check: el binario se guarda una vez y por las colas y los contratos viaja solo la referencia.

## Decisión

Se adopta un object storage S3-compatible como almacenamiento compartido de binarios y artefactos del servicio de OCR:

- MinIO en desarrollo y en los entornos locales (docker-compose); un servicio S3 gestionado en despliegue. Misma API en todos los entornos, configurada por variables de entorno (endpoint, bucket, credenciales).
- El acceso se hace siempre a través del puerto ArtifactStorage definido en la arquitectura limpia de C3-2; el dominio y los casos de uso no conocen el proveedor concreto.
- El contrato y los mensajes transportan únicamente artifact_ref y result_ref; ningún binario viaja por RabbitMQ, PostgreSQL ni el body de la API una vez adoptada la referencia.
- Resolución de la brecha B6: la ACL sube el binario de entrada a S3 y envía solo artifact_ref en el POST de jobs. La API OCR no recibe archivos; el worker descarga por referencia y sube el PDF buscable.
- Convención de claves: las entradas se guardan como inbox/{uuid}-{filename} (la ACL elige la clave antes de que exista el job) y las salidas como outputs/{job_id}/archive.pdf. El artifact_ref es la clave del objeto dentro del bucket compartido.

Esta decisión no implica:

- Mover el filesystem del legado (media/ y scratch/ siguen en el monolito; la ACL traduce entre rutas locales y referencias).
- Elegir el proveedor concreto de producción (AWS S3 u otro compatible) ni la política de retención de artefactos.

## Justificación

- Es la única alternativa que sostiene el pool de workers del diagrama del PO sin estado compartido implícito: cualquier réplica puede leer o escribir un artefacto sin importar en qué host corre.
- Resuelve R2 de raíz: los binarios dejan de inflar JSON, mensajes de cola y filas de la base de datos.
- Consistencia con el modelo de mensajería aceptado: jobs pequeños por la cola, artefactos por referencia (ADR-0006).
- Paridad dev/prod (factor X): la misma API S3 en MinIO local y en el servicio gestionado, sin cambios de código.
- Reutilizable en la fase 2: el microservicio de búsqueda puede leer los mismos artefactos por referencia (result_ref) al consumir los eventos del bus.

## Alternativas consideradas

- Volumen compartido entre contenedores: cumple en un solo host (útil para la demo del midterm), pero acopla a todas las réplicas al mismo filesystem, contradice el worker stateless del análisis 12FA y deja de servir en cuanto el despliegue tenga más de una máquina. Se descarta como solución de producción; no se descarta como atajo temporal documentado.
- Binarios como bytea en PostgreSQL: una dependencia menos, pero filas de megabytes encarecen backups, réplicas y consultas; contradice la decisión ya tomada de que la base guarda el job y las referencias.
- Binarios dentro del mensaje o del body base64: es la implementación actual de la PoC y su riesgo R2 medido; descartado como destino final.

## Consecuencias

Positivas:

- Réplicas de API y worker completamente sin estado en disco; el escalado horizontal del pool deja de tener afinidad de filesystem.
- Contratos y mensajes pequeños y versionables (artifact_ref, result_ref).
- La ACL traduce entre el filesystem del legado y las referencias sin que el monolito aprenda nada nuevo.

Compromisos:

- Un contenedor de infraestructura adicional (MinIO) en desarrollo y un servicio gestionado en producción.
- Hay que definir ciclo de vida de los objetos: prefijos por job, expiración de artefactos temporales y política de retención.
- Credenciales y buckets se suman a la configuración por entorno; los accesos entre servicios deben restringirse por rol.
- Dependencia de la API S3: mitigada por el puerto ArtifactStorage y por la compatibilidad S3 de varios proveedores.

## Aspectos pendientes / Fuera de alcance

- Proveedor concreto en producción, nombres de buckets, credenciales y política de retención/expiración de artefactos.
- Acceso del microservicio de búsqueda a los artefactos en la fase 2 (lectura directa por referencia o descarga a través del evento).

## Nota sobre la distribución de la imagen de MinIO

MinIO dejó de publicar imágenes de contenedor de Community Edition: los repositorios minio/minio y minio/mc fueron retirados de Docker Hub en septiembre de 2026, las copias en quay.io/minio exigen autenticación y el proyecto pasó a distribuirse solo como código fuente. Para los entornos locales el docker-compose usa ghcr.io/coollabsio/minio, una compilación comunitaria (Coollabs, el equipo detrás de Coolify) del último release de Community Edition, fijada a RELEASE.2025-10-15T17-29-55Z. La decisión arquitectónica no cambia: el contrato es la API S3 a través del puerto ArtifactStorage, no el proveedor de la imagen; si el equipo migra a RustFS, LocalStack u otro backend compatible solo cambia el servicio del compose, no el código.

## Referencias

- [Análisis de arquitectura de OCR](../analisis-arquitectura-ocr.md) — sección 6: los PDF e imágenes van a object storage S3-compatible; un volumen local solo sirve para un solo host.
- [Registro de la PoC de la ACL](../poc-acl-registro-decisiones.md) — riesgo R2 y paso siguiente de subir a object storage.
- [ADR-0006: RabbitMQ como broker de mensajería del servicio de OCR](0006-rabbitmq.md) — mensajes con ids y referencias, nunca binarios.
- [Arquitectura de la Fase 1](../arquitectura-c3-fase1.md) — C2 (recursos adjuntos, factores IV, VI, X), C3-2 (puerto ArtifactStorage), db-schema (artifact_ref, result_ref) y brecha B6.
- [MinIO](https://min.io/) — object storage S3-compatible autoalojado para desarrollo.
