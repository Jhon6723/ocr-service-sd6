# Volcados de auditoria de logs

Este directorio recibe los volcados JSONL que genera
`prototype/observability/scripts/export-logs.sh` a partir de la API de Loki.

- Los archivos se nombran con fecha y hora UTC con nanosegundos, por ejemplo
  `audit-20261125T214500123456789Z.jsonl`.
- El contenido de este directorio no se versiona: el `.gitignore` local ignora
  todo salvo este README y el propio `.gitignore`.
- No se guardan secretos ni cabeceras de autenticacion en los volcados.
- Los logs de aplicacion no deben contener datos sensibles: tokens, passwords,
  documentos completos ni datos personales innecesarios. Esa regla viene del
  AGENTS.md del workspace y aplica antes de que el log llegue a Loki.
- La rotacion conserva los ultimos EXPORT_LOG_KEEP archivos (14 por defecto).
