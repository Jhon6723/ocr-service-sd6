# Muestras anonimizadas de logs de incidentes

Evidencia de apoyo para docs/troubleshooting.md (issue ocr-service#65).

Los archivos .jsonl de esta carpeta son muestras representativas
reconstruidas a partir de los formatos reales de log del codigo de cada
servicio (JsonLogger de los servicios NestJS con timestamp, level, service,
correlation_id, job_id, trace_id y span_id; logging de Python del plugin y
del publicador legado). Los valores de correlation_id, job_id, trace_id,
message_id y direcciones IP son sinteticos y de prueba. No contienen tokens,
contrasenas ni contenido documental.

Para generar la evidencia real de cada simulacion se usa el volcado de
auditoria del stack de observabilidad y se anonimizan las lineas sobre estas
mismas muestras:

```bash
prototype/observability/scripts/export-logs.sh --range 1h --limit 5000
```

El contenido exportado cae en prototype/observability/logs/ (no versionado).
Segun la convencion del repositorio, los *.log de esta carpeta logs/ no se
ignoran en Git: son evidencia del entregable.

| Archivo | Incidente |
| --- | --- |
| escenario-1-worker-caido.jsonl | Worker OCR detenido: timeout 504 en ACL, fallback nativo, evento legado e indexacion; al restaurar, procesamiento tardio del job huerfano |
| escenario-2-search-es-caido.jsonl | Elasticsearch caido y reinicio de RabbitMQ: 503 de Search, reintentos escalonados 5s/30s/2m, DLQ y reconexion AMQP |
