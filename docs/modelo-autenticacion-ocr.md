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
       │   (contra el IdP)            │   (contra el IdP)        │
```

El patrón es OAuth2 client credentials:

1. Un proveedor de identidad (IdP) emite los tokens. El candidato
   documentado es Keycloak; sigue siendo candidato, no decisión aceptada.
2. El monolito obtiene un token con alcance acl y lo usa para llamar a
   la superficie legada de la ACL (/acl/v1/parse).
3. La ACL obtiene su propio token con alcance ocr y lo usa para llamar a
   la superficie nueva del servicio (/v1/ocr/jobs*).
4. Cada servicio valida de forma independiente el token que recibe:
   firma (JWKS), issuer, audience y expiración.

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

## 4. La identidad del usuario no viaja

El servicio OCR no necesita saber quién subió el documento, solo qué job
procesar. La ACL puede enviar el requester del legado como
external_reference dentro del job: es un dato de trazabilidad, no una
identidad autenticada del IdP.

Esto implica dos cosas:

- La autorización sobre resultados se hace a nivel de job (¿el servicio
  que consulta tiene acceso a este job?), no a nivel de usuario.
- Compartir un IdP no resuelve automáticamente la correspondencia entre
  usuarios del legado y subjects del IdP; ese mapeo es un tema pendiente
  registrado en decisions.md.

## 5. Estado actual: qué está validado y qué falta

| Aspecto | Estado | Evidencia |
| --- | --- | --- |
| Separación de superficies con credenciales propias (scope acl vs scope ocr) | Validado en PoC | Guard ScopeGuard y test e2e que rechaza el token de la ACL en la superficie OCR |
| Simulación de client credentials con bearer tokens estáticos | Validado en PoC | D4 del registro de decisiones de la PoC |
| Emisión de tokens por un IdP real | Pendiente | Keycloak es el candidato documentado; no hay ADR aceptado |
| Validación JWT/JWKS, issuer, audience y expiración | Pendiente | Los tokens estáticos de la PoC no tienen estructura JWT |
| Mapeo de usuarios del legado a subjects del IdP | Pendiente | Registrado como decisión abierta en decisions.md |
| Autorización por job sobre resultados | Pendiente | La PoC no modela ownership de jobs |

## 6. Respuesta corta para el PO

El microservicio de OCR no maneja autenticación de usuarios finales: el
monolito sigue siendo el único punto de entrada y verifica los permisos
del usuario antes de encolar el consumo. Entre servicios usamos OAuth2
client credentials con alcances separados — el monolito se autentica
contra la ACL con un token de alcance acl y la ACL se autentica contra
la API OCR con un token de alcance ocr — de modo que una credencial
comprometida solo alcanza la superficie para la que fue emitida. La
separación de credenciales ya está validada en la PoC con tokens
estáticos por alcance; la emisión real por un IdP (Keycloak es el
candidato) y la validación JWT/JWKS quedan como decisión pendiente para
Fase 1, porque implican además mapear identidades y permisos entre el
IdP y el legado.

## Referencias

- `docs/analisis-arquitectura-ocr.md` — sección Identidad.
- `docs/evaluacion-tecnologias-pendientes.md` — tabla de traducción de
  la ACL (fila Identidad) y flujo recomendado de la opción B.
- `docs/poc-acl-registro-decisiones.md` — decisión D4 (credenciales por
  alcance) y limitaciones de la PoC.
- `docs/decisions.md` — IdP y mapeo de identidades como tema pendiente.
- `pocs/acl-poc/acl-service/src/auth/scope.guard.ts` — implementación de
  la separación por alcance.
- `pocs/acl-poc/acl-service/test/acl.e2e-spec.ts` — test que demuestra
  que el token de la ACL no autoriza la superficie OCR.
