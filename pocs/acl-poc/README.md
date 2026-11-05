# PoC — Capa Anticorrupción (ACL) y motor Scribe.js para la extracción del OCR

Prueba de concepto correspondiente al Laboratorio E.3 (Actividad 2, spike 4) extendida con el motor real Scribe.js ([ADR-0005](../../docs/adr/0005-scribe-js-motor-ocr.md), spike 1 de `docs/evaluacion-tecnologias-pendientes.md`). Demuestra que la ACL aísla al monolito Paperless-ngx del modelo asíncrono del nuevo servicio de OCR, ejecuta reconocimiento real y generación de PDF buscable fuera del event loop principal detrás del puerto OcrEngine, mantiene el contrato ParserProtocol y permite rollback en caliente mediante el score del parser (patrón Strangler Fig).

## Estructura

- `acl-service/` — aplicación NestJS que expone dos superficies separadas por alcance de token:
  - `src/acl/` — superficie orientada al legado (POST /acl/v1/parse, síncrona). Traduce la petición al modelo de jobs, hace polling acotado y mapea códigos de error.
  - `src/ocr/` — superficie del modelo nuevo (POST /v1/ocr/jobs, GET /v1/ocr/jobs/:id, GET /v1/ocr/jobs/:id/result) con almacén en memoria y el puerto OcrEngine (`src/ocr/ocr.engine.ts`) implementado por ScribeOcrEngine (`src/ocr/scribe-runner.mjs`, proceso hijo Node ESM con scribe.js-ocr 0.16.1) y MockOcrEngine. La ACL la consume por HTTP real.
  - `src/auth/scope.guard.ts` — guard que exige un bearer token distinto por superficie (simulación de client credentials).
  - `test/acl.e2e-spec.ts` y `test/scribe.e2e-spec.ts` — pruebas extremo a extremo sobre HTTP real (9 de contrato/errores/timeout y 2 de OCR real con Scribe.js).
- `paperless-plugin/` — paquete Python instalable que registra la clase AclOcrParser en el entry point paperless_ngx.parsers:
  - `src/paperless_acl_parser/parser.py` — implementación delgada de ParserProtocol; delega parse() en un único POST a la ACL.
  - `src/paperless_acl_parser/config.py` — configuración por variables de entorno y palanca de rollback por score.
  - `demo/run_poc.py` — arnés standalone que reproduce el descubrimiento por entry points y la selección por score del monolito.
- `docker/` — composición opcional con la imagen oficial de Paperless-ngx + el plugin instalado + el contenedor de la ACL (`docker/docker-compose.poc.yml`).
- `samples/multi-page-digital.pdf` — PDF de muestra para las pruebas.

## 1. Pruebas automatizadas del servicio ACL

```bash
cd acl-service
npm install
npm test
npm run build
```

Las 9 pruebas e2e cubren el camino feliz, rechazo sin token, rechazo por alcance cruzado entre superficies, traducción de errores del job (ENCRYPTED_PDF, UNSUPPORTED_MEDIA_TYPE, INVALID_REQUEST) y vencimiento de timeout en el polling (OCR_TIMEOUT).

## 2. Demostración local (plugin + ACL, sin levantar el monolito)

Terminal 1 — iniciar el servicio ACL + mock OCR:

```bash
cd acl-service
npm run build && PORT=3010 npm start
```

Terminal 2 — instalar el plugin en un entorno virtual y ejecutar el arnés:

```bash
python3 -m venv .venv
.venv/bin/pip install -e ./paperless-plugin

# Camino feliz: el plugin gana por score (20 > 10) y devuelve el texto del mock
PAPERLESS_ACL_URL=http://localhost:3010 \
PAPERLESS_ACL_TOKEN=poc-acl-token \
  .venv/bin/python paperless-plugin/demo/run_poc.py samples/multi-page-digital.pdf
```

### Rollback (Strangler Fig)

Bajar el score a 0 o dejar vacía la URL hace que score() devuelva None; el registro descarta el plugin y vuelve a elegir el parser interno de Tesseract (score 10) sin desinstalar el paquete ni modificar el monolito:

```bash
PAPERLESS_ACL_URL=http://localhost:3010 \
PAPERLESS_ACL_SCORE=0 \
  .venv/bin/python paperless-plugin/demo/run_poc.py samples/multi-page-digital.pdf
```

### Traducción de errores a ParseError

Un nombre de archivo que contenga encrypted o fail (o la opción simulate_error) fuerza un fallo en el mock; la ACL responde con el código estable y el plugin lanza ParseError:

```bash
cp samples/multi-page-digital.pdf /tmp/encrypted-doc.pdf
PAPERLESS_ACL_URL=http://localhost:3010 \
PAPERLESS_ACL_TOKEN=poc-acl-token \
  .venv/bin/python paperless-plugin/demo/run_poc.py /tmp/encrypted-doc.pdf
```

## 3. Demostración opcional dentro de Paperless-ngx con Docker Compose

`docker/paperless.Dockerfile` instala `paperless-plugin/` sobre la imagen oficial de Paperless-ngx. `docker/docker-compose.poc.yml` levanta el broker, la ACL y el webserver con PAPERLESS_REMOTE_OCR_MODE=always para habilitar parsers con uses_remote_service=True:

```bash
cd docker
docker compose -f docker-compose.poc.yml up -d --build
cp ../samples/multi-page-digital.pdf consume/
docker compose -f docker-compose.poc.yml logs -f webserver acl
```

Para apagar el entorno:

```bash
docker compose -f docker-compose.poc.yml down -v
```

## Variables de entorno principales

Servicio ACL (`acl-service/src/config.ts`):

| Variable | Por defecto | Uso |
| --- | --- | --- |
| PORT | 3010 | Puerto HTTP del servicio |
| ACL_BEARER_TOKEN | poc-acl-token | Token exigido en POST /acl/v1/parse |
| OCR_BEARER_TOKEN | poc-ocr-token | Token exigido en /v1/ocr/jobs* |
| OCR_API_URL | http://127.0.0.1:3010 | URL base del servicio OCR que consume la ACL |
| OCR_ENGINE | scribe | Motor activo detrás del puerto OcrEngine: scribe (real con scribe.js-ocr) o mock |
| ACL_POLL_INTERVAL_MS | 250 | Intervalo entre consultas de estado |
| ACL_TIMEOUT_MS | 60000 | Tiempo máximo de espera antes de devolver OCR_TIMEOUT |
| OCR_MOCK_DELAY_MS | 800 | Duración simulada del procesamiento cuando OCR_ENGINE=mock |

Plugin del monolito (`paperless-plugin/src/paperless_acl_parser/config.py`):

| Variable | Por defecto | Uso |
| --- | --- | --- |
| PAPERLESS_ACL_URL | vacío (deshabilitado) | URL base de la ACL; si no se define, score() devuelve None |
| PAPERLESS_ACL_TOKEN | vacío | Bearer token enviado a la ACL |
| PAPERLESS_ACL_SCORE | 20 | Prioridad frente al parser interno (10); 0, off o none deshabilita el plugin |
| PAPERLESS_ACL_TIMEOUT | 60 | Timeout HTTP del cliente Python en segundos |
