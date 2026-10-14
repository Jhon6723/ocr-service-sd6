# ADR-0005: Scribe.js como motor de OCR del servicio

- Estado: Aceptado
- Fecha de registro: 2026-10-13
- Decisores: Equipo del capstone (confirmación vía usuario; no implica aprobación del PO)
- Alcance: motor de reconocimiento de texto y procesamiento de PDF del worker del servicio de OCR de la fase 1

## Contexto

El PO estableció dos restricciones para el motor de OCR del servicio nuevo:

- No puede ser el OCR nativo en Python, lo que excluye OCRmyPDF y los motores que se ejecutan en Python (PaddleOCR, EasyOCR, docTR, Kraken).
- No puede usar las mismas tecnologías que el legado, porque la extracción busca mejorar y optimizar el servicio. Quedan excluidos OCRmyPDF, Tesseract, Ghostscript, poppler-utils, unpaper, qpdf y Azure Document Intelligence.

La [evaluación de tecnologías](../evaluacion-tecnologias-pendientes.md) comparó opciones locales en JavaScript/TypeScript y APIs cloud. Los finalistas locales fueron Scribe.js (L1) y PaddleOCR en ONNX con pdfjs-dist y pdf-lib (L2).

## Decisión

Se acepta Scribe.js (paquete scribe.js-ocr) como motor de OCR del worker del servicio, ejecutado dentro del stack Node.js + TypeScript + NestJS de [ADR-0001](0001-nestjs-node-typescript.md).

Esta decisión no implica:

- Adoptar un proveedor cloud de OCR; Google Cloud Vision sigue siendo un adaptador secundario opcional no decidido.
- Generar PDF/A; queda fuera de la primera versión.
- Decidir la licencia del repositorio del servicio (ver compromisos).

## Justificación

- Cubre en una sola librería el pipeline completo que el legado reparte entre varias herramientas: extracción del texto embebido en PDF, rasterizado, reconocimiento, PDF mixtos y generación de PDF buscable insertando la capa de texto en el PDF original.
- No usa herramientas del pipeline del legado. Verificado en el paquete publicado 0.16.1: el motor PDF (parser, renderizado, descifrado y escritura) es código propio en JavaScript, con decodificadores de imagen adaptados de pdf.js (Apache-2.0); no incluye OCRmyPDF, Ghostscript, poppler, qpdf ni MuPDF.
- No requiere Python ni binarios de OCR del sistema: se instala con npm y se ejecuta en Node.
- Su modo por defecto combina los motores Legacy y LSTM de Tesseract con lógica propia de unión y corrección, lo que según sus autores mejora la precisión frente a Tesseract solo. Esta afirmación no está medida por el equipo.
- Reduce de forma importante el esfuerzo de integración frente a L2, que exigía construir a mano la lectura de PDF, el orden de lectura y la capa de texto.

## Alternativas consideradas

- L2: PaddleOCR en ONNX (ppu-paddle-ocr) + pdfjs-dist + pdf-lib. Cumple sin ambigüedad ambas restricciones y tiene licencias permisivas, pero exige construir la integración PDF. Queda como plan B si el PO no acepta Scribe.js.
- tesseract.js: mismo núcleo que Scribe.js sin soporte PDF; queda dominado por Scribe.js.
- APIs cloud (Google Cloud Vision, OCR.space, Gemini, Mistral OCR, Amazon Textract): descartadas como motor principal por límites de la capa gratuita, coste, privacidad o determinismo.
- Pipeline del legado (OCRmyPDF, Tesseract CLI, Ghostscript, poppler) y Azure Document Intelligence: excluidos por restricción del PO.

## Consecuencias

Positivas:

- Un solo componente para todo el procesamiento de documentos, sin orquestación de procesos externos.
- Imagen Docker del worker sin Python ni herramientas del legado, lo que permite demostrar el cumplimiento de las restricciones.
- PDF buscable que conserva el contenido original del PDF en lugar de reconstruirlo desde imágenes.

Compromisos:

- Licencia AGPL-3.0: al importarse en el mismo proceso, el código del servicio de OCR debe distribuirse bajo AGPL-3.0 o una licencia compatible, y como servicio en red debe ofrecer su código fuente a quienes interactúan con él. La alternativa es una licencia comercial de los autores.
- Núcleo de reconocimiento basado en Tesseract compilado a WebAssembly: es una zona gris respecto a la restricción de no reutilizar tecnologías del legado, pendiente de confirmación del PO.
- Proyecto joven (versión 0.x, un mantenedor principal): la API puede cambiar entre versiones menores.
- Solo ESM y sin tipos de TypeScript declarados en su package.json, mientras que NestJS compila a CommonJS por defecto.
- El OCR consume CPU dentro del proceso Node: debe ejecutarse fuera del event loop principal, con un trabajo a la vez por réplica y escalado horizontal del pool.
- El modo de mayor calidad es más lento; según su documentación, entre 40 y 90 por ciento más que el modo speed.

Mitigaciones acordadas:

- Aislar Scribe.js detrás de un puerto OcrEngine (interfaz TypeScript), de modo que sustituirlo por L2 o por un adaptador cloud no afecte al resto del worker.
- Fijar la versión exacta en package.json.
- Validar en un spike la carga ESM desde NestJS, el comportamiento con varios trabajos seguidos en el mismo proceso, la calidad en español y los tiempos por página, comparando contra el legado como línea base.

## Aspectos pendientes / Fuera de alcance

- Confirmación del PO de que Scribe.js no se considera la misma tecnología que el legado. Si el PO lo rechaza, esta decisión se sustituye mediante un ADR nuevo (previsiblemente L2).
- Decisión de licencia del repositorio del servicio (AGPL-3.0 o compatible): debe registrarse antes de publicar o desplegar el servicio.
- Modo de reconocimiento por defecto (quality o speed) e idiomas configurados.
- Estrategia de ejecución fuera del event loop (worker_threads o proceso hijo).
- PDF/A y formatos de entrada adicionales (WebP, HEIC).
- Adaptador cloud secundario y su política de fallback.

## Referencias

- [Evaluación de tecnologías pendientes](../evaluacion-tecnologias-pendientes.md) — sección 2, candidatos y matriz de evaluación.
- [ADR-0001: Node.js + TypeScript + NestJS para el servicio de OCR](0001-nestjs-node-typescript.md).
- [Scribe.js en npm](https://www.npmjs.com/package/scribe.js-ocr) y [comparación Scribe.js vs Tesseract.js](https://github.com/scribeocr/scribe.js/blob/master/docs/scribe_vs_tesseract.md).
- [Dockerfile del legado](../../../paperless-ngx/Dockerfile) — inventario de herramientas excluidas.
