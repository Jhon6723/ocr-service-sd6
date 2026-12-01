# logs/

Directorio de salida para registros operativos del despliegue y de la
verificación de salud, y de evidencia de incidentes anonimizada. Los logs
operativos generados localmente no se versionan; se conservan este README, el
`.gitkeep` y las muestras anonimizadas de incidentes descritas abajo.

## Qué va aquí

- Salida de `prototype/ci-cd/deploy.sh` y `deploy.sh --rollback`.
- Salida de `prototype/ci-cd/verify-stack-health.sh --mode local|prod`.
- Volcados de auditoría de Loki generados por
  `prototype/observability/scripts/export-logs.sh` (o su carpeta por defecto
  `prototype/observability/logs/`).
- Logs de jobs de CI/CD descargados manualmente para una incidencia.
- Muestras anonimizadas de logs de incidentes (`*.jsonl`), ver más abajo.

## Convención

```text
logs/<fecha-UTC>-<accion>-<entorno>.log
```

Ejemplo: `2026-11-29T1800Z-verify-stack-health-prod.log`.

## Reglas

- Nunca incluir tokens, contraseñas, contenido de `.env`, documentos completos
  ni datos personales innecesarios.
- Rotar o borrar los archivos operativos antiguos.
- Para la entrega, adjuntar solo la salida resumida que evidencie el resultado
  (por ejemplo, la línea final `TODOS LOS CHEQUEOS PASARON`).

## Muestras anonimizadas de logs de incidentes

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