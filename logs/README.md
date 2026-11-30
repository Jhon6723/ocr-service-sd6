# logs/

Directorio de salida para registros operativos del despliegue y de la
verificación de salud. Su contenido no se versiona (ver `.gitignore` del
repositorio); solo se conservan este README y el `.gitkeep`.

## Qué va aquí

- Salida de `prototype/ci-cd/deploy.sh` y `deploy.sh --rollback`.
- Salida de `prototype/ci-cd/verify-stack-health.sh --mode local|prod`.
- Volcados de auditoría de Loki generados por
  `prototype/observability/scripts/export-logs.sh` (o su carpeta por defecto
  `prototype/observability/logs/`).
- Logs de jobs de CI/CD descargados manualmente para una incidencia.

## Convención

```text
logs/<fecha-UTC>-<accion>-<entorno>.log
```

Ejemplo: `2026-11-29T1800Z-verify-stack-health-prod.log`.

## Reglas

- Nunca incluir tokens, contraseñas, contenido de `.env`, documentos completos
  ni datos personales innecesarios.
- Rotar o borrar los archivos antiguos; no se versionan.
- Para la entrega, adjuntar solo la salida resumida que evidencie el resultado
  (por ejemplo, la línea final `TODOS LOS CHEQUEOS PASARON`).
