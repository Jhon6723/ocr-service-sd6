# PoC Laboratorio E.6 — Database per Service con Búsqueda Semántica (Elasticsearch vs. MongoDB)

Prueba de concepto correspondiente al Laboratorio E.6 (Semana 6) que evalúa **Elasticsearch 8.15** frente a **MongoDB 7.0** como base de datos especializada para el Microservicio de Búsqueda bajo el patrón Database per Service.

Incluye:

- Generador determinista de **75 documentos en español** distribuidos en 5 categorías documentales (facturas, contratos, informes técnicos, recibos académicos y pólizas de seguro) simulando eventos de dominio OcrCompleted emitidos por el Worker OCR (`src/dataset.ts`).
- Adaptador para **Elasticsearch 8.15** con analizador lingüístico español, índice invertido BM25, resaltado nativo (<mark>), sugeridor de autocompletado FST (completion) e índice vectorial HNSW (dense_vector con similitud coseno para búsqueda semántica kNN) (`src/elastic.adapter.ts`).
- Adaptador para **MongoDB 7.0** con índice compuesto de texto en español ($text), índices B-Tree de metadatos, resaltado manual por expresiones regulares y cálculo de similitud coseno (`src/mongo.adapter.ts`).
- Servicio HTTP en **NestJS** que implementa la especificación API-first (`../../docs/openapi-search-v1.yaml`): GET /v1/search, GET /v1/suggest, POST /v1/events/ocr-completed (idempotente) y GET /v1/health, protegidos por SearchJwtGuard (`src/app.module.ts`).
- Script comparativo (`src/run-poc.ts`) y suite de pruebas automatizadas E2E (`test/search.e2e-spec.ts`).

## 1. Levantar las bases de datos en Docker Compose

```bash
cd pocs/search-poc
docker compose -f docker-compose.poc.yml up -d --wait
```

## 2. Instalar dependencias y ejecutar la comparativa (75 documentos + 4 escenarios de consulta)

```bash
npm install
npm run poc
```

## 3. Ejecutar la suite de pruebas automatizadas E2E

```bash
npm test
```

## 4. Iniciar la API HTTP del Microservicio de Búsqueda (puerto 3020)

```bash
npm run build
PORT=3020 SEARCH_BEARER_TOKEN=poc-search-jwt-token npm start
```

Ejemplos de peticiones con curl:

```bash
# 1. Búsqueda full-text + filtros + resaltado en Elasticsearch
curl -s "http://localhost:3020/v1/search?q=incumplimiento+penalidad&mode=fulltext&document_type=contrato&page=1&page_size=3" \
  -H "Authorization: Bearer poc-search-jwt-token" | jq

# 2. Búsqueda semántica por vectores (kNN coseno)
curl -s "http://localhost:3020/v1/search?q=gastos+de+servidores+cloud+y+hosting+en+la+nube&mode=semantic&page_size=3" \
  -H "Authorization: Bearer poc-search-jwt-token" | jq

# 3. Autocompletado (/v1/suggest)
curl -s "http://localhost:3020/v1/suggest?prefix=Poliza+colectiva&limit=3" \
  -H "Authorization: Bearer poc-search-jwt-token" | jq
```
