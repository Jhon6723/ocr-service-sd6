# Modelo de autenticación del servicio OCR

Documento de aclaración para el equipo y el PO sobre cómo el microservicio
de OCR maneja (y no maneja) la autenticación. Resume lo que ya está
decidido en el análisis de arquitectura, lo validado en la PoC de la ACL
(decisión D4 del registro de decisiones) y lo que sigue pendiente.

## 1. Idea central: el servicio OCR no autentica usuarios

La pregunta frecuente es "¿cómo maneja el microservicio la autenticación?"
y la respuesta correcta empieza por separar dos planos que no deben
confundirse:

- Plano de usuario final: la persona que sube un documento se autentica
  contra el monolito Paperless-ngx como lo hace hoy (Django auth). El
  monolito sigue siendo el único punto de entrada público y es quien
  verifica permisos por objeto (django-guardian) antes de encolar el
  consumo.
- Plano de servicio a servicio: cuando el pipeline del monolito necesita
  OCR, la llamada entre componentes se autentica como servicio, con
  credenciales propias, no como usuario.

El servicio OCR nunca recibe requests de usuarios finales. No hay login,
no hay sesiones de usuario y no hay tokens de usuario llegando al OCR.

## 2. Flujo de autenticación servicio a servicio

```text
Worker Celery (plugin)            ACL (NestJS)                API OCR
       │                              │                          │
       │  POST /acl/v1/parse          │   POST /v1/ocr/jobs      │
       │  token scope: acl      ────> │   token scope: ocr ────> │
       │                              │                          │
       │   valida scope acl           │   valida scope ocr       │
       │   (firma vía JWKS localmente*)            │   (firma vía JWKS localmente*)        │
```

El [ADR-0011](adr/0011-keycloak-idp-autenticacion-servicios.md) propone usar Keycloak con OAuth 2.0 Client Credentials. El spike validó este flujo:

1. Keycloak emite los JWT de acceso desde el realm `paperless-ocr`.
2. El cliente confidencial `paperless-plugin` obtiene un token con scope `acl` y audience `acl-api` para llamar a `/acl/v1/parse`.
3. El cliente confidencial `acl-service` obtiene su propio token con scope `ocr` y audience `ocr-api` para llamar a `/v1/ocr/jobs`.
4. Cada servicio receptor valida la firma RS256 con las claves públicas del JWKS del realm. También verifica el issuer, su audience, la expiración y el scope de la ruta.

## 3. Por qué dos credenciales distintas

Es el principio de menor privilegio aplicado entre servicios:

- Una credencial válida para llamar a la ACL no autoriza llamadas
  directas a la API OCR. Si el token del monolito se compromete, el
  atacante puede llegar a la ACL pero no a la superficie interna.
- La ACL actúa como punto de control único entre el modelo legado y el
  modelo nuevo; ningún componente legado toca la API OCR sin pasar por
  la traducción.
- Cada superficie puede tener políticas distintas (audience, expiración,
  rate limiting) sin afectar a la otra.

## 4. Trazabilidad de la identidad del legado

Paperless-ngx autentica al usuario final y verifica sus permisos. El plugin y la ACL se autentican con sus propias credenciales OAuth. La ACL propaga el identificador del legado en `external_reference` dentro del job para trazabilidad.

El servicio receptor toma las decisiones de acceso con el JWT del servicio llamante. El flujo servicio a servicio funciona sin un mapeo entre usuarios de Paperless-ngx y usuarios de Keycloak. La autorización por job sobre los resultados queda pendiente de definición.

## 5. Estado actual: qué está validado y qué falta

| Aspecto | Estado | Evidencia |
| --- | --- | --- |
| Separación de credenciales por alcance | Validado en el PoC de ACL | `ScopeGuard` y pruebas e2e con tokens estáticos. |
| Emisión de JWT mediante Client Credentials | Validado en el spike de Keycloak | Ambos clientes emitieron tokens con su scope y audience esperados. |
| Validación de JWT en NestJS | Validado en el spike de Keycloak | Las rutas aceptaron los tokens correctos y rechazaron los casos de firma alterada, issuer incorrecto, audience incorrecta, expiración y scope faltante. |
| Exportación e importación del realm | Validado en una instancia limpia | El segundo contenedor importó `realm-export.json`. Ambos clientes emitieron tokens tras regenerar sus secretos locales. |
| Integración en el plugin, la ACL y la API OCR | Pendiente | Las pruebas HTTP se ejecutaron en rutas de prueba del PoC de NestJS. |
| Autorización por job sobre resultados | Pendiente | Falta definir qué servicios pueden consultar cada job y sus resultados. |

Los pasos y resultados se documentan en el [README del PoC de Keycloak](../pocs/keycloak-poc/README.md).

## 6. Respuesta corta para el PO

Paperless-ngx sigue autenticando a los usuarios finales. Para las llamadas internas, el plugin se autentica ante la ACL con el scope `acl` y la ACL se autentica ante OCR con el scope `ocr`. El spike comprobó que cada ruta acepta el token de su servicio y rechaza el token destinado al otro. El identificador del legado se conserva en `external_reference` para rastrear el job. La propuesta de adopción de Keycloak está documentada en el [ADR-0011](adr/0011-keycloak-idp-autenticacion-servicios.md).

## Referencias

- `docs/analisis-arquitectura-ocr.md` — sección Identidad.
- `docs/evaluacion-tecnologias-pendientes.md` — tabla de traducción de
  la ACL (fila Identidad) y flujo recomendado de la opción B.
- `docs/poc-acl-registro-decisiones.md` — decisión D4 (credenciales por
  alcance) y limitaciones de la PoC.
- [ADR-0011](adr/0011-keycloak-idp-autenticacion-servicios.md) — propuesta de adopción de Keycloak y diseño de autenticación entre servicios.
- [Registro de decisiones](decisions.md) — estado del ADR y pendientes de integración.
- `pocs/acl-poc/acl-service/src/auth/scope.guard.ts` — implementación de
  la separación por alcance.
- `pocs/acl-poc/acl-service/test/acl.e2e-spec.ts` — test que demuestra
  que el token de la ACL no autoriza la superficie OCR.
