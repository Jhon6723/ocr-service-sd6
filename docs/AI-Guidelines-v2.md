# Directrices de uso de IA en el Capstone

Proyecto Capstone, Desarrollo de Software 6 (Universidad Jala). Servicio de OCR extraído de Paperless-ngx.

- Versión: 1.0
- Fecha: 2026-10-14
- Estado: aceptado por el equipo del capstone el 2026-10-14. Pendiente registrarlo como ADR en el [registro de decisiones](decisions.md). Ninguna directriz implica aprobación del PO.
- Insumos: [visión del capstone](capstone.md), [ADR-0001](adr/0001-nestjs-node-typescript.md) a [ADR-0006](adr/0006-rabbitmq.md), laboratorio E.2 Actividad 1 (comparación Kilo Code, Devin CLI y trabajo manual) y material de la Semana 2.

## 1. Propósito y alcance

El capstone pide explorar la IA para generar y refactorizar código, crear pruebas y documentación, proponer soluciones de arquitectura y analizar críticamente sus resultados. Este documento define dónde y cómo se usa la IA en el equipo, qué está prohibido y cómo se valida todo lo que ella produce.

Aplica a todos los integrantes y a todos los artefactos del repositorio: código, pruebas, ADR, actas, diagramas, scripts, configuración y documentación.

Principio rector: la IA asiste, el equipo decide y responde. Se opera en el nivel de Augmentation (la IA propone, la decisión final es humana). Automation se permite solo en tareas mecánicas sin riesgo (formato, lint). Agency (la IA actuando de forma autónoma sobre ramas, despliegues o decisiones) no se permite.

## 2. Herramientas seleccionadas

| Herramienta | Tipo | Uso previsto | Estado |
| --- | --- | --- | --- |
| Kilo Code (extensión de VS Code) | IA en el editor | Generación y refactorización de código, pruebas unitarias | Probada en el laboratorio E.2 Actividad 1 |
| Devin CLI | IA en terminal | Tareas acotadas de varios archivos, ejecución de pruebas y verificación | Probada en el laboratorio E.2 Actividad 1; sustituyó a Gemini CLI, que no pudo usarse por requerir cuenta de Google |
| Valis (ai.valis.jala.university) | Agente de la universidad | Consultas conceptuales y de apoyo al curso | Provisto por la universidad |
| Asistentes de chat de propósito general | Consulta | Explicación de conceptos, revisión de redacción, lluvia de ideas | Permitido con las restricciones de la sección 6 |

Reglas de selección:

- Cualquier herramienta nueva debe acordarse en el equipo y agregarse a esta tabla antes de usarse con material del proyecto.
- Se prefieren herramientas con plan gratuito o provisto por la universidad, coherente con el criterio del equipo de no incurrir en costos.
- Se debe revisar la política de datos de cada herramienta (si entrena con lo que se le envía) antes de usarla sobre código del proyecto.

## 3. Mapa del flujo del Capstone

Leyenda de nivel: A = Automation, G = Augmentation (la IA sugiere, el humano decide). No se usa Agency.

### 3.1 Planificación

| Actividad | Uso de IA | Nivel | Riesgo principal | Validación humana |
| --- | --- | --- | --- | --- |
| Analizar el legado Paperless-ngx (flujo de ingesta y OCR) | Resumir módulos, localizar puntos de integración | G | Afirmaciones sobre el código que no son ciertas | Cada afirmación se contrasta con el código fuente y se cita archivo y línea, como en el [análisis de arquitectura](analisis-arquitectura-ocr.md) |
| Evaluar alternativas tecnológicas (motor OCR, broker, ACL) | Listar opciones y criterios, comparar | G | Datos de rendimiento o precisión inventados, información desactualizada | Contrastar con documentación oficial; lo no medido se marca como pendiente de spike |
| Redactar ADR y actas | Borrador y revisión de redacción | G | Decisiones atribuidas al equipo que nunca se tomaron | El equipo confirma el contenido; el estado y los decisores los define el equipo |
| Descomponer trabajo en issues del tablero Scrumban | Proponer títulos y criterios de aceptación | G | Alcance inflado o ítems duplicados | Refinamiento del equipo antes de entrar al tablero |

### 3.2 Codificación

| Actividad | Uso de IA | Nivel | Riesgo principal | Validación humana |
| --- | --- | --- | --- | --- |
| Estructura NestJS (módulos, controladores, DTO) | Generar esqueleto y código repetitivo | G | Desviarse de la arquitectura limpia o de ADR-0001 | Revisión de PR contra los ADR |
| Integración con Scribe.js, RabbitMQ y PostgreSQL | Generar adaptadores y ejemplos de uso | G | Uso de APIs inexistentes o deprecadas, versiones antiguas o vulnerables | Ejecutar, leer la documentación oficial y verificar versiones con auditoría de dependencias |
| Capa anticorrupción y contratos con el legado | Proponer mapeos y esquemas | G | Contrato que no refleja el comportamiento real del legado | Probar contra el legado en el entorno local; decisión final del equipo |
| Refactorización y limpieza | Simplificar, renombrar, quitar código muerto | G | Cambios de comportamiento silenciosos | Las pruebas existentes deben pasar sin modificarse |
| Formato, lint, importaciones | Herramientas automáticas | A | Mínimo | Los hooks y la CI lo verifican |

### 3.3 Pruebas

| Actividad | Uso de IA | Nivel | Riesgo principal | Validación humana |
| --- | --- | --- | --- | --- |
| Pruebas unitarias | Generar casos válidos, inválidos y de borde | G | Pruebas que solo repiten la implementación o que siempre pasan | Revisar que cada prueba pueda fallar; comprobar con una mutación manual del código |
| Pruebas de integración (cola, base de datos) | Proponer escenarios y datos de prueba | G | Datos reales o sensibles en los fixtures | Usar solo documentos sintéticos o de dominio público |
| Escenarios de fallo (reintentos, DLQ, idempotencia) | Enumerar casos a cubrir | G | Cobertura aparente sin los casos críticos | Checklist de fallos acordada por el equipo |
| Análisis de resultados y logs | Resumir fallos y sugerir causas | G | Causa raíz presentada como confirmada sin evidencia | Reproducir el fallo antes de aceptar la causa |

### 3.4 Documentación

| Actividad | Uso de IA | Nivel | Riesgo principal | Validación humana |
| --- | --- | --- | --- | --- |
| README, guías de ejecución | Borrador a partir del código real | G | Instrucciones que no funcionan | Quien documenta ejecuta cada paso desde cero |
| Especificación OpenAPI | Generar a partir de los controladores | G | Especificación desalineada de la implementación | Validar contra el servicio en ejecución |
| ADR, actas, informes | Mejorar redacción y estructura | G | Texto convincente pero inexacto | Revisión por al menos otro integrante |
| Presentaciones y retrospectivas | Estructurar y resumir | G | Pérdida de la reflexión propia, que es parte de la evaluación | El contenido crítico lo escribe el equipo |

### 3.5 Usos no permitidos

- Decidir arquitectura sin discusión del equipo (por ejemplo, aceptar un ADR solo porque la IA lo recomienda).
- Hacer commits, merges o despliegues de forma autónoma por parte de una herramienta de IA.
- Redactar la reflexión crítica sobre el uso de la IA que exige la evaluación.
- Entregar material sin que un integrante lo haya leído, entendido y pueda defenderlo.

## 4. Casos de uso con ejemplos

Los prompts se escriben con stack, ubicación y criterio de aceptación explícitos. En el laboratorio E.2 Actividad 1, un prompt abierto hizo que Kilo Code deliberara sin producir código y se cortara la conexión; el mismo encargo con stack y herramientas de prueba definidos terminó en unos 3 minutos.

Plantilla base:

```text
Contexto: servicio de OCR en Node.js + TypeScript + NestJS (ADR-0001), PostgreSQL (ADR-0002), RabbitMQ (ADR-0006).
Tarea: <una sola tarea acotada>
Ubicación: <ruta de archivos a crear o modificar>
Restricciones: sin dependencias nuevas sin avisar; sin secretos ni datos reales; respetar la estructura existente.
Criterios de aceptación: <comportamiento esperado y casos de prueba>
Antes de empezar, indica las dudas que tengas.
```

Ejemplo 1, código: generar un adaptador de publicación a RabbitMQ.

```text
Contexto: servicio NestJS del ADR-0006 (quorum queues, mensajes persistentes, DLX).
Tarea: crear un servicio que publique mensajes de trabajo de OCR con solo jobId y referencia al artefacto (sin binarios).
Ubicación: src/jobs/job-publisher.service.ts
Criterios: mensaje persistente; error claro si el broker no confirma; prueba unitaria con el cliente simulado.
```

Ejemplo 2, pruebas: pruebas de idempotencia.

```text
Dado este servicio de consumo de trabajos (se adjunta código), propone casos de prueba para: mensaje duplicado, reintento tras fallo, y mensaje a la DLQ tras agotar reintentos. Devuelve solo la lista de casos con entrada y resultado esperado, sin código.
```

Ejemplo 3, documentación: borrador de README.

```text
A partir del package.json y docker-compose.yml adjuntos, redacta un README de 5 a 10 líneas con cómo configurar el .env, levantar el servicio y ejecutar las pruebas. No inventes comandos que no estén en esos archivos.
```

Ejemplo 4, revisión: pedir a la IA que critique, no que decida.

```text
Revisa este diff buscando errores de seguridad, manejo de errores y desvíos de arquitectura limpia. Lista hallazgos con severidad y línea. No reescribas el código.
```

## 5. Validación y revisión humana

Regla general: nada generado por IA entra al repositorio sin que un integrante lo haya leído, ejecutado y pueda explicarlo.

Checklist del autor antes de abrir el PR:

- Entiendo cada línea que se incluye y puedo defenderla en la revisión.
- Ejecuté el código y las pruebas localmente.
- Las pruebas generadas pueden fallar (probé al menos un caso rompiendo el código a propósito).
- Verifiqué que las APIs y paquetes usados existen y están vigentes en la documentación oficial.
- Revisé versiones de dependencias y el reporte de vulnerabilidades; no acepté versiones antiguas por defecto.
- No hay secretos, credenciales, URLs internas ni datos reales en el código, los logs ni los prompts.
- Comprobé que el fragmento no es copia evidente de código con licencia incompatible.
- El cambio respeta los ADR vigentes; si los contradice, se abre discusión en lugar de aplicarlo.
- Declaré el uso de IA en el PR (sección 8).

Checklist del revisor:

- Verifica que el PR declara el uso de IA y que el autor puede explicar los cambios.
- Revisa con especial atención manejo de errores, validación de entradas, concurrencia, reintentos e idempotencia, que son los puntos donde la IA suele producir código que parece correcto.
- Rechaza cambios que el autor no pueda justificar.

Reglas de proceso:

- Todo cambio pasa por pull request con al menos un revisor distinto del autor, según la estrategia Git Flow del [ADR-0004](adr/0004-git-flow.md). La cantidad exacta de revisores y la CI siguen pendientes de definición en ese ADR.
- Los documentos de decisión (ADR, actas) requieren confirmación explícita del equipo, no solo de quien los redactó.
- Lo que la IA afirme sobre rendimiento, precisión o compatibilidad se trata como hipótesis hasta que un spike o una prueba lo respalde.

## 6. Seguridad, privacidad y ética

Datos y secretos:

- Nunca pegar en un prompt credenciales, tokens, claves, cadenas de conexión ni archivos .env.
- Nunca enviar documentos reales ni con datos personales a una herramienta de IA. El servicio procesa documentos, por lo que las pruebas usan solo documentos sintéticos o de dominio público.
- Si una herramienta de IA tiene acceso al sistema de archivos, restringirla al directorio del proyecto y mantener los archivos de secretos fuera de su alcance (por ejemplo, ignorados y no abiertos en el editor).
- Si por accidente se expone un secreto, rotarlo de inmediato y avisar al equipo.

Propiedad intelectual y licencias:

- El código generado puede reproducir código con licencia. Para fragmentos no triviales, el autor verifica el origen y la compatibilidad de licencia.
- Las dependencias sugeridas se revisan con su licencia antes de adoptarlas, en línea con lo pendiente en el ADR-0005 sobre la licencia del servicio.

Calidad y honestidad:

- La IA puede inventar APIs, versiones, cifras y referencias. Toda referencia o dato citado se verifica en la fuente.
- No se presenta como medición lo que no se midió.
- Se mantiene el criterio propio: la herramienta es un apoyo, no una autoridad.

Política académica:

- El uso de IA se declara y se cumple la Política de Honestidad Académica y la Política de Uso de IA Generativa de la Universidad Jala.
- Cada integrante debe poder explicar y defender el trabajo entregado.
- Se evita el sesgo: los textos y decisiones apoyados por IA se revisan para garantizar neutralidad.

Autonomía de las herramientas:

- Las herramientas de agente (Kilo Code, Devin CLI) no ejecutan operaciones destructivas ni git de escritura sin aprobación explícita del integrante: nada de force push, reescritura de historial, borrado de ramas o bypass de hooks.
- No se otorga a ninguna herramienta permisos sobre ramas protegidas ni sobre infraestructura compartida.

## 7. Métricas y criterios de éxito

Las métricas se registran por integrante y se resumen al cierre de cada fase. Los valores meta son propuestas iniciales del equipo, no mediciones; se ajustan tras la primera fase.

| Métrica | Cómo se mide | Meta propuesta |
| --- | --- | --- |
| Tiempo por tarea con IA frente a una estimación manual | Registro en el issue: tiempo estimado sin IA y tiempo real | Ahorro en tareas repetitivas sin sacrificar calidad |
| Retrabajo del código con IA | Commits de corrección posteriores a la primera revisión, por PR | Tendencia a la baja entre fase 1 y fase 2 |
| Hallazgos en revisión de código generado | Número de comentarios de revisión sobre secciones con IA | Registrados y analizados en cada retrospectiva |
| Pruebas generadas que detectan un fallo inducido | Mutación manual en una muestra de pruebas | Todas las pruebas de caminos críticos pueden fallar |
| Dependencias con vulnerabilidades altas introducidas por IA | Reporte de auditoría de dependencias en el PR | Cero sin justificación documentada |
| Cumplimiento de la declaración de uso de IA | Porcentaje de PR con la sección de IA completa | 100 por ciento |
| Incidentes de seguridad (secretos o datos expuestos en prompts) | Registro de incidentes | Cero |

Criterios de éxito del uso de IA en el capstone:

- La IA reduce el tiempo de tareas repetitivas sin aumentar los defectos que llegan a develop.
- Ningún artefacto entra sin revisión humana.
- Cada decisión de arquitectura sigue siendo trazable a un ADR confirmado por el equipo.
- El equipo puede presentar una reflexión crítica con evidencia propia (prompts, correcciones y comparaciones) sobre beneficios y limitaciones.

## 8. Registro y trazabilidad

Declaración en cada PR (sección obligatoria en la descripción):

```text
Uso de IA: sí / no
Herramienta y modelo: <nombre>
Qué se generó: <código, pruebas, documentación, revisión>
Qué se modificó a mano: <resumen de correcciones>
Cómo se validó: <pruebas ejecutadas, documentación consultada>
```

Registro de hallazgos:

- Los fallos o limitaciones relevantes de la IA (alucinaciones, dependencias antiguas, rutas equivocadas, bucles de razonamiento) se anotan en un registro del equipo para alimentar las retrospectivas y la reflexión final.
- Los prompts que funcionaron bien se guardan como plantillas reutilizables.

Control de versiones:

- El historial de git se mantiene limpio e incluye los cambios hechos con IA para poder auditarlos o revertirlos.
- Los mensajes de commit describen el cambio; no se agregan atribuciones automáticas de herramientas.
