# ADR-0016: Generación local de embeddings con Transformers.js y multilingual-e5-small

- **Estado:** Aceptado
- **Fecha:** 2026-11-19
- **Relacionados:** ADR-0010 Elasticsearch; ADR-0015 Metadatos y permisos en OcrCompleted; openapi-search-v1.yaml; poc-busqueda-cap-evaluacion.md

## Contexto y problema

El contrato del servicio de Búsqueda expone los modos semantic y hybrid (búsqueda vectorial kNN y búsqueda combinada BM25 + kNN) y el índice paperless_documents_v1 reserva un campo dense_vector para ello. En la PoC ese vector se generaba de forma sintética (16 dimensiones, dataset.ts) únicamente para ejercitar el índice HNSW: en producción no existe ningún componente que convierta el texto OCR en un vector real.

Por diseño del pipeline documentado en poc-busqueda-cap-evaluacion.md sección 5.3, el cálculo del embedding es responsabilidad del indexador de search-service (paso entre el consumo del evento OcrCompleted y el upsert en Elasticsearch). El vector es un artefacto de la proyección de lectura: no viaja en el evento ni lo produce el OCR. La pregunta abierta es únicamente con qué modelo y dónde corre la inferencia.

Una restricción adicional pesa sobre la elección: el tipo dense_vector fija sus dimensiones al crear el índice (el mapping es inmutable en ese punto). Elegir un modelo de otra dimensionalidad después exige crear un índice nuevo y reindexar, así que el modelo debe quedar decidido antes de poblar paperless_documents_v1.

## Opciones consideradas

| Opción | Beneficios | Trade-offs |
| --- | --- | --- |
| A. Modelo local en-proceso vía Transformers.js | El modelo ONNX corre dentro del proceso Node del indexador: cero servicios nuevos, sin saltos de red, determinístico, gratuito, funciona offline. Encaja con el puerto EmbeddingProvider del dominio. | Cachear ~100-300 MB de modelo (una sola vez, en imagen o volumen). Inferencia en CPU del orden de 50-200 ms por documento y 10-50 ms por consulta, aceptable para el volumen del capstone. |
| B. Servicio de embeddings dedicado (TEI, Ollama) | Inferencia optimizada con batching y posibilidad de GPU; escala de forma independiente al indexador. | Otro contenedor que operar, latencia de red adicional, compose más pesado. Sobredimensionado para miles de documentos. |
| C. API externa (OpenAI, Cohere, ...) | Máxima calidad de embeddings sin operar infraestructura. | Costo por documento, dependencia de internet, latencia externa y envío del contenido documental a un tercero en un sistema de gestión documental. |
| D. Sin búsqueda semántica | Cero complejidad nueva; BM25 en español ya resuelve gran parte de las consultas. | Pierde el diferencial del capstone: encontrar documentos por significado cuando el usuario no usa las palabras exactas. |

## Decisión

Se adopta la opción A: un **modelo local ejecutado en-proceso dentro del indexador de search-service mediante Transformers.js** (runtime ONNX en Node.js), específicamente el modelo `multilingual-e5-small` de Hugging Face (384 dimensiones, buen rendimiento multilingüe con énfasis en español).

ONNX en sí no es un modelo sino el formato/runtime de inferencia; la elección concreta del modelo es multilingual-e5-small, preferido sobre all-MiniLM-L6-v2 (orientado a inglés) y comparable a paraphrase-multilingual-MiniLM-L12-v2 con mejor desempeño en español.

Implementación prevista:

- Puerto de dominio EmbeddingProvider en search-service con adaptador concreto sobre @huggingface/transformers, intercambiable si el proveedor cambia.
- El modelo se descarga una vez (imagen de Docker o volumen cacheado) y corre en CPU del proceso; sin servicios adicionales en el compose.
- El campo embedding del mapping se declara con dims fija en 384 antes de indexar el primer documento.
- Cambiar de modelo a futuro implica nuevo índice (paperless_documents_v2) y reindex vía el backfill de la issue correspondiente.

## Consecuencias

### Positivas

- Búsqueda semántica e híbrida reales sin agregar ningún servicio nuevo a la topología.
- Sin dependencias externas: funciona offline, sin costos por uso ni fuga de contenido documental.
- La elección queda encapsulada detrás del puerto EmbeddingProvider; migrar a un servicio dedicado (opción B) si el volumen lo exige solo reemplaza el adaptador.

### Negativas / riesgos

- La inferencia en CPU añade latencia al indexado y al embedding de la query; si el volumen crece, la opción B queda como ruta de escape.
- La dimensionalidad queda congelada en 384: un cambio de modelo exige reindex completo (mitigado por el mecanismo de backfill).
- El peso del modelo engorda la imagen del indexador en ~100-300 MB.

## Estado

Aceptado.
