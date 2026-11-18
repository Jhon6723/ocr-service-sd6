# ADR-0012: Keycloak como IdP para la autenticación entre servicios

- Estado: Propuesto (validado en el PoC de Keycloak, sujeto a revisión del equipo)
- Fecha de registro: 2026-11-15
- Decisores: Equipo del capstone
- Alcance: autenticación entre el plugin de Paperless-ngx, la ACL y la API OCR.

## Contexto

Paperless-ngx recibe los documentos mediante su SPA existente y autentica a los usuarios finales. El plugin del monolito llama a la ACL, y la ACL llama a la API OCR. Cada llamada necesita una identidad de servicio y permisos limitados a su destino.

El PoC de la ACL comprobó la separación de alcances mediante tokens estáticos. El spike de Keycloak puso a prueba la emisión de JWT mediante OAuth 2.0 Client Credentials, su validación en NestJS y la reproducción de la configuración del realm en una instancia limpia.

## Decisión

Se propone adoptar **Keycloak** como proveedor de identidad para la autenticación entre servicios mediante **OAuth 2.0 Client Credentials**. El realm `paperless-ocr` define dos clientes confidenciales con cuentas de servicio habilitadas.

| Cliente OAuth | Servicio receptor | Audience requerida | Scope requerido |
| --- | --- | --- | --- |
| `paperless-plugin` | ACL | `acl-api` | `acl` |
| `acl-service` | API OCR | `ocr-api` | `ocr` |

La propuesta establece que:

- Cada servicio receptor verifica la firma `RS256` con las claves públicas del JWKS del realm. También verifica el issuer, la audience, la expiración y el scope exacto requerido por la ruta. El PoC implementó estas verificaciones con `jose` en NestJS.
- Paperless-ngx conserva la autenticación del usuario final. La ACL propaga el identificador del legado en `external_reference` para rastrear el job. Las decisiones de acceso entre servicios se basan en el JWT del servicio llamante.
- El flujo de autenticación entre servicios puede operar sin un mapeo de usuarios de Paperless-ngx a cuentas de Keycloak.

## Justificación

- **Menor privilegio:** cada cliente solicita un token para su destino. En el PoC, las rutas de ACL y OCR aceptaron sus tokens correspondientes (`200`) y rechazaron los cruces de audience (`401`).
- **Validación local del JWT:** NestJS verificó los tokens con las claves públicas del JWKS, sin consultar un endpoint de introspección por cada petición. Las pruebas rechazaron firma alterada, issuer incorrecto y token expirado (`401`). Una audience válida con scope faltante devolvió `403`.
- **Configuración reproducible:** un segundo contenedor con Keycloak 26.8.2 importó `realm-export.json`. Después de regenerar los secretos locales, ambos clientes volvieron a emitir tokens con la audience y el scope esperados.

## Alternativas consideradas

- **Tokens estáticos por alcance:** sirvieron para comprobar la separación inicial en el PoC de ACL. Se propone sustituirlos en la integración definitiva por tokens de acceso con expiración emitidos por el IdP.
- **Una credencial compartida para ACL y OCR:** simplifica la configuración inicial, pero amplía el acceso de una sola credencial y debilita la separación entre ambas superficies.
- **Propagar la identidad del usuario final a OCR:** requeriría definir un mapeo de usuarios y permisos. El flujo actual concentra la autenticación del usuario en Paperless-ngx y conserva la trazabilidad del job mediante `external_reference`.

## Consecuencias

Positivas:

- Permisos separados para las llamadas del plugin a la ACL y de la ACL a OCR.
- Cada servicio puede validar los tokens que recibe de forma independiente.
- El realm exportado y los pasos del PoC permiten reproducir la configuración y las pruebas.

Compromisos:

- La adopción requiere operar Keycloak, gestionar los secretos de cada cliente y configurar el issuer y el JWKS por entorno.
- Los clientes necesitan acceso a Keycloak para obtener tokens nuevos. Los servicios receptores necesitan acceso al JWKS para obtener o actualizar las claves de verificación.
- La integración con el plugin, la ACL y la API OCR queda pendiente de la revisión del ADR. También queda por definir la autorización por job para consultar resultados.

## Referencias

- [Modelo de autenticación de OCR](../modelo-autenticacion-ocr.md).
- [PoC de Keycloak: configuración, comandos y evidencia](../../pocs/keycloak-poc/README.md).
- [Realm exportado de Keycloak](../../pocs/keycloak-poc/realm-export.json).
- [Registro de decisiones del capstone](../decisions.md).
