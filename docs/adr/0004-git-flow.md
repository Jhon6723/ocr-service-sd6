# ADR-0004: Git Flow como estrategia de ramas

- Estado: Aceptado
- Fecha de registro: 2026-10-02
- Decisores: Equipo del capstone (confirmación vía usuario; no implica aprobación del PO)
- Alcance: repositorios de trabajo del equipo del capstone (código, pruebas, documentación e integración)

## Contexto

El proyecto requiere una convención de ramas que separe el código liberado del trabajo en curso y que soporte correcciones urgentes sin desordenar la línea principal. La estrategia se aplica a los repositorios del equipo. Este ADR documenta la estrategia de ramas; su creación no realiza cambios en el clon de Paperless-ngx ni en la infraestructura.

## Decisión

Se adopta Git Flow con las siguientes ramas convencionales:

| Rama | Rol | Origen | Destino de merge |
| --- | --- | --- | --- |
| main | Código liberado | — | Recibe merges de release y hotfix; se etiqueta la versión acordada |
| develop | Integración de la próxima entrega | main | Recibe merges de feature, release y hotfix |
| feature/<descripcion> | Trabajo nuevo | develop | Vuelve a develop |
| release/<version> | Estabilización de una entrega | develop | Va a main y de regreso a develop |
| hotfix/<descripcion> | Corrección urgente | main | Va a main y a develop (y a la release activa si existe) |

```text
feature: develop -> feature/<descripcion> -> develop

release: develop -> release/<version> -> main (etiqueta de version)
         release/<version> -> develop

hotfix:  main -> hotfix/<descripcion> -> main (etiqueta de version)
         hotfix/<descripcion> -> develop
         hotfix/<descripcion> -> release activa (si existe)
```

Reglas asociadas:

- Las correcciones previas a una entrega se trabajan en ramas feature o de tarea hacia develop.
- Las ramas release reciben estabilización, no funcionalidades nuevas.
- Las ramas temporales tienen un ciclo de vida definido; su eliminación se realizará cuando corresponda, este documento no ejecuta acciones de git.
- Se recomienda el flujo de pull request con revisión y la CI existente; no se modifica la protección de ramas ni se omiten hooks.

## Justificación

- Separa claramente el estado liberado del estado de integración, útil para entregas del curso.
- Permite estabilizar una entrega sin congelar el trabajo nuevo en develop.
- Ofrece un canal explícito para correcciones urgentes sobre lo liberado.
- Es compatible con el flujo pull de Scrumban (ADR-0003): las tareas fluyen por capacidad y las entregas siguen los hitos del curso, sin imponer sprints.

## Alternativas consideradas

Presentadas como opciones conceptuales:

- Trunk-based development: favorece integración frecuente y ramas de vida corta; puede usar feature flags cuando corresponda, pero no los exige. No se eligió frente a la separación explícita de integración y estabilización de Git Flow.
- GitHub Flow: más simple que Git Flow y podría soportar releases, pero no prescribe la ramificación develop/release adoptada aquí.

## Consecuencias

Positivas:

- Historial legible de qué está liberado, qué está en integración y qué está en desarrollo.
- Proceso claro para estabilización y hotfixes.
- Convención conocida y fácil de enseñar dentro del equipo.

Compromisos:

- Ramas de vida larga y mayor sobrecarga de merges.
- Los hotfixes requieren integración duplicada (main y develop, más la release activa si existe).
- Puede entrar en tensión con despliegue continuo frecuente; se respeta la estrategia elegida. La cadencia de releases sigue pendiente y puede alinearse con hitos del curso.
- Que main sea la rama de código liberado no significa que cada commit en main se despliegue automáticamente; develop puede mantenerse en estado liberable con CI.

## Aspectos pendientes / Fuera de alcance

- Estrategia de merge (merge commit, squash u otra), configuración de protección de ramas, sintaxis exacta de etiquetas, plataforma de hosting y frecuencia de releases.
- Número de revisores requeridos y controles de CI concretos; no se afirma que ya estén configurados.
- Este documento no crea ramas, tags ni ejecuta comandos de git; no se usan operaciones destructivas.

## Referencias

- [Registro de decisiones del capstone](../decisions.md).
- [ADR-0003: Scrumban como marco de trabajo del equipo](0003-scrumban.md).
- [Visión general del capstone](../capstone.md) — entregas incrementales y evaluación.
