# ADR-0003: Scrumban como marco de trabajo del equipo

- Estado: Aceptado
- Fecha de registro: 2026-10-02
- Decisores: Equipo del capstone (confirmación vía usuario; no implica aprobación del PO)
- Alcance: gestión del trabajo del equipo para código, pruebas, documentación e integración del capstone

## Contexto

El capstone pide adoptar metodologías ágiles con entregas incrementales y documentación viva. El trabajo de extracción del OCR combina exploración, migración, integración y diseño, con retroalimentación del PO a lo largo del curso. El equipo debía definir cómo organizar el flujo de trabajo y qué ceremonias adoptar.

## Decisión

Se acepta Scrumban como marco de trabajo: un flujo Kanban continuo de tipo pull, con tablero visible, límites de trabajo en curso (WIP) que el equipo definirá, y políticas explícitas de flujo, entrada y terminación que se acordarán.

Las únicas ceremonias confirmadas son:

- Planificación / refinamiento: priorizar con la retroalimentación del PO, preparar ítems listos y reponer el flujo según la capacidad disponible, sin compromiso de sprint.
- Review: demostración de entregables reales y recolección de retroalimentación del PO.

## Justificación

- Se adapta a un proyecto de exploración y migración donde el alcance se descubre progresivamente, sin imponer compromisos de sprint artificiales.
- Favorece la entrega continua e incremental y la retroalimentación periódica del PO, coherentes con las entregas del capstone.
- Evita la sobrecarga de ceremonias para un equipo pequeño con tiempo limitado.
- Las razones derivan de las características del capstone; no se asume un historial de velocidad o desempeño previo del equipo.

## Alternativas consideradas

Presentadas como opciones conceptuales del análisis, sin afirmar que se debatieran formalmente en reunión:

- Scrum completo: organiza el trabajo en sprints y prescribe eventos y responsabilidades. No exige puntos de historia ni velocidad. El equipo eligió un flujo continuo en lugar de adoptar ese marco completo.
- Kanban sin las ceremonias seleccionadas: permite gestionar flujo continuo y puede incluir cadencias propias; el equipo prefirió explicitar planificación/refinamiento y Review para la alineación y retroalimentación.

## Consecuencias

Positivas:

- Flujo continuo sin fronteras de sprint obligatorias; los ítems se toman por capacidad.
- Visualización del trabajo, bloqueos visibles y repriorización explícita.
- Dos momentos mínimos de alineación con el PO: refinamiento y review.

Compromisos y riesgos:

- Un híbrido sin políticas claras puede derivar en ceremonias difusas, WIP excesivo o tableros decorativos; el equipo debe explicitar políticas de flujo, entrada y terminación.
- Sin límites de WIP efectivos, el pull degenera en trabajo paralelo no gestionado.
- Los bloqueos deben hacerse visibles y repriorizarse de forma explícita; este ADR no impone un calendario más allá de las dos ceremonias confirmadas.

Aclaraciones de alcance:

- Esta decisión NO adopta la Daily ni retrospectivas rutinarias; podrían considerarse más adelante si el equipo lo estima.
- No exime de las retrospectivas y presentaciones finales que exige la evaluación del curso.
- No exige roles Scrum obligatorios ni métricas de puntos o velocidad.
- Las decisiones sobre ramas y lanzamientos se registran por separado en ADR-0004 y son independientes de las ceremonias aquí definidas.

## Aspectos pendientes / Fuera de alcance

- Frecuencia y timebox de planificación/refinamiento y de la review.
- Facilitadores o roles de cada ceremonia.
- Nombres de columnas del tablero, límites de WIP exactos y herramienta a usar.

## Referencias

- [Visión general del capstone](../capstone.md) — metodologías ágiles, entregas incrementales y evaluación.
- [Registro de decisiones del capstone](../decisions.md).
- [ADR-0004: Git Flow como estrategia de ramas](0004-git-flow.md).
