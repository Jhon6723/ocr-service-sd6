# ADR-0015: Metadatos documentales y permisos propagados por el contrato de jobs hacia OcrCompleted

- Estado: Aceptado
- Fecha de registro: 2026-11-19
- Decisores: Equipo del capstone
- Alcance: contratos entre paperless-legacy (plugin), acl-service, ocr-service y search-service (Fase 2).

## Contexto

La Fase 2 introduce el Microservicio de Búsqueda, que se alimenta por coreografía del evento OcrCompleted publicado en el exchange `ocr.events`. El contrato real del evento emitido hoy por el Worker OCR transporta únicamente `job_id`, `artifact_ref`, `options`, `external_reference` y `correlation_id`.

El índice de Elasticsearch definido en la PoC de búsqueda requiere campos que el evento actual no transporta:

- El texto extraído (`text`) y la referencia al PDF buscable (`result_ref`), que el Worker sí conoce al completar el job.
- Los metadatos documentales (`title`, `correspondent`, `document_type`, `tags`, `language`), que no viven en ocr-service sino en el monolito Paperless-ngx.
- Los permisos de lectura del documento (propietario y usuarios/grupos con permiso de vista, modelo django-guardian de Paperless-ngx), para que la búsqueda filtre resultados por identidad del consultante en lugar de exponer todos los documentos a cualquier usuario autenticado.

Sin una decisión, el Microservicio de Búsqueda solo podría indexar texto plano referenciado por job_id, sin facetas ni control de acceso por documento.

## Decisión

Se propone propagar metadatos documentales y permisos de lectura **por el contrato de jobs**, desde el origen (el plugin del legado) hasta el consumidor (el indexador de búsqueda), usando el pipeline existente como canal. La alternativa de que search-service consulte la API de Paperless-ngx queda descartada por acoplamiento y por introducir una dependencia síncrona del legado en el servicio nuevo.

### 1. Payload del plugin hacia la ACL

El plugin extiende el cuerpo de `POST /acl/v1/parse` con un bloque `metadata` aditivo y opcional:

```json
{
  "filename": "factura.pdf",
  "mime_type": "application/pdf",
  "document_base64": "...",
  "external_reference": "doc-uuid",
  "metadata": {
    "title": "Factura FE-2026",
    "correspondent": "Suministros Andinos S.A.",
    "document_type": "factura",
    "tags": ["contabilidad"],
    "permissions": {
      "owner_user_id": 7,
      "viewer_user_ids": [7, 12],
      "viewer_group_ids": [3]
    }
  }
}
```

La fuente del bloque no es el registro Document del ORM: Paperless-ngx lo crea *después* de ejecutar `parse()` (la tarea `consume_file` materializa el Document solo cuando el contenido ya está procesado). Lo que sí existe en ese instante son los `DocumentMetadataOverrides` que la subida encola como kwargs de la tarea Celery (`consume_file` es una tarea enlazada, `bind=True`), así que el plugin los lee desde el contexto de la tarea en ejecución: `title`, `correspondent_id`, `document_type_id`, `tag_ids`, `owner_id` y, cuando la subida los trae, `view_users` y `view_groups`. Los identificadores de corresponsal, tipo documental y etiquetas se resuelven a sus nombres consultando el ORM (esos registros existen antes del consumo), con omisión del campo cuando la consulta no puede completarse. Los campos no disponibles en ese instante se omiten (el bloque es best-effort, nunca requisito para procesar el OCR); los metadatos asignados después del parse llegan por el enriquecimiento posterior documentado en las consecuencias.

### 2. Contrato ACL -> API OCR

La ACL reenvía el bloque `metadata` sin interpretarlo dentro del cuerpo de `POST /v1/ocr/jobs`. La ACL no gana lógica de dominio nueva: transporta el campo opaco igual que transporta `options`.

### 3. Persistencia en ocr-service

`ocr_job` gana una columna `metadata` de tipo JSONB (nullable, default null) que persiste el bloque tal como llega. La migración es aditiva y compatible con filas existentes.

### 4. Emisión en OcrCompleted

El evento publicado en `ocr.events` pasa a transportar el documento indexable completo, de forma aditiva respecto al contrato vigente:

```json
{
  "job_id": "...",
  "artifact_ref": "inbox/uuid-factura.pdf",
  "result_ref": "outputs/uuid/archive.pdf",
  "external_reference": "doc-uuid",
  "correlation_id": "...",
  "options": {},
  "text": "texto extraído por el motor OCR",
  "page_count": 1,
  "language": "spa",
  "metadata": { "title": "...", "correspondent": "...", "document_type": "...", "tags": [], "permissions": { "owner_user_id": 7, "viewer_user_ids": [], "viewer_group_ids": [] } }
}
```

Los campos nuevos son aditivos: un consumidor que ignore `text`, `page_count`, `language` y `metadata` sigue funcionando sin cambios. El `result_ref` se añade porque el indexador necesita referenciar el PDF buscable en MinIO.

### 5. Indexación y filtrado por permisos

El indexador de search-service persiste en `paperless_documents_v1` los campos de metadatos y un bloque `permissions` con arreglos keyword (`owner_user_id`, `viewer_user_ids`, `viewer_group_ids`). La consulta de búsqueda añade una cláusula filter que restringe los hits a documentos cuyo `viewer_user_ids`/`owner_user_id` contiene la identidad del consultante (o `viewer_group_ids` sus grupos). La identidad del consultante llega en el token validado en el borde y en el guard del servicio.

## Justificación

- **La fuente de verdad de metadatos y permisos es el monolito:** el único componente que conoce corresponsal, tipo, etiquetas y permisos en el momento de la subida es el propio Paperless-ngx. Propagarlos por el contrato evita que search-service dependa de la API del legado.
- **El canal ya existe:** plugin -> ACL -> job -> evento es el camino por el que ya viaja `external_reference`; los metadatos lo siguen sin infraestructura nueva.
- **Sin filtrado por permisos la búsqueda es una fuga de datos:** Paperless-ngx restringe documentos por propietario y permisos de vista; un índice abierto a cualquier usuario autenticado rompería el modelo de seguridad del producto.
- **Aditivo y compatible:** el bloque metadata es opcional en cada frontera; los documentos sin metadatos indexan solo el texto, y los consumidores antiguos del evento no se rompen.

## Alternativas consideradas

- **search-service consulta la API de Paperless-ngx por metadatos:** acopla el servicio nuevo al legado, exige autenticación adicional y añade una llamada síncrona por documento indexado o por consulta.
- **El monolito publica su propio evento de metadatos:** introduce una segunda fuente de eventos con problemas de ordenamiento (el evento de metadatos podría llegar antes que OcrCompleted) y responsabilidad nueva en el componente que el proyecto intenta estrangular.
- **Indexar solo el texto sin metadatos ni permisos:** deja la búsqueda sin facetas (funcionalidad central del contrato) y expone todos los documentos a cualquier usuario autenticado.

## Consecuencias

Positivas:

- El índice queda completo para búsqueda full-text, facetas y filtrado por permisos desde el primer despliegue.
- La cadena de responsabilidad es clara: el legado es dueño de los metadatos, el OCR los transporta, la búsqueda los proyecta.
- Los cambios de contrato son aditivos y no rompen consumidores ni emisores existentes.

Compromisos y seguimientos:

- **Los metadatos y permisos quedan desactualizados si cambian después del parse** (reasignación de corresponsal, etiquetas o permisos en Paperless-ngx). La convergencia queda a cargo del mecanismo de reconciliación del índice y de un posible evento posterior de actualización documental; se registra como follow-up.
- **Parte de los metadatos puede no existir aún en tiempo de parse** (matching de corresponsal/tipo en Paperless-ngx puede ocurrir durante o después del consumo). El bloque best-effort lo asume; los campos faltantes indexan vacíos y se corrigen en la reconciliación.
- **La identidad del consultante debe viajar en el token** para que el filtrado por permisos funcione; el mapeo entre el usuario de la SPA y su identidad de búsqueda queda acoplado a la decisión de validación en el borde (issue de Kong).
- Requiere cambios coordinados en tres repositorios (plugin, ACL, OCR) más el indexador; la versionación aditiva permite desplegarlos en orden sin ventana incompatible.

## Referencias

- [Contrato OpenAPI del servicio de búsqueda](../openapi-search-v1.yaml).
- [Evaluación CAP, mappings y pipeline de indexación](../poc-busqueda-cap-evaluacion.md).
- [Modelo de autenticación](../modelo-autenticacion-ocr.md) y brecha de autorización por job.
- [ADR-0006 RabbitMQ](0006-rabbitmq.md) (topología del exchange `ocr.events`).
- [ADR-0010 Elasticsearch](0010-elasticsearch-motor-busqueda.md).
- [Registro de decisiones](../decisions.md).
