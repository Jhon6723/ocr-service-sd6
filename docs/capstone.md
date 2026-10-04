# Visión general: Paperless-ngx

## ¿Qué es Paperless-ngx?

- Características principales
- Carga de documentos, OCR, búsqueda, organización, autenticación
- Arquitectura actual: monolito en Django, base de datos única, IAM integrado
- Puntos críticos de migración: OCR, Búsqueda, IAM

---

# Proyecto Capstone

- Modernización de Paperless-ngx: DMS de código abierto (docs.paperless-ngx.com)
- Extracción de los módulos de OCR y Búsqueda como microservicios independientes
- Integración entre el monolito legado y los microservicios (Patrón Strangler, Capa Anticorrupción)
- Entregas incrementales, artefactos y documentación a lo largo del curso

---

# Proyecto Capstone

## Objetivos

- Practicar el análisis, la descomposición y la extracción de módulos críticos de un sistema monolítico real.
- Diseñar, implementar y documentar microservicios modernos, containerizados e independientes.
- Desarrollar soluciones de integración seguras y escalables, explorando patrones arquitectónicos actuales.
- Aplicar en la práctica los principios del SDLC, métodos ágiles, DevOps, CI/CD y observabilidad.
- Reflexionar sobre los impactos, beneficios y limitaciones del uso de la IA en el ciclo de desarrollo.
- Fortalecer habilidades humanas en liderazgo, colaboración, comunicación, negociación y toma de decisiones técnicas.

---

# Proyecto Capstone

## Visión General del Sistema Legado: Paperless-ngx

- Paperless-ngx es un sistema de gestión de documentos digitales utilizado para organizar, escanear, almacenar y buscar documentos electrónicos de manera eficiente.
- Características principales
- Arquitectura actual

---

# Proyecto Capstone

## Desafíos del Proyecto Capstone

- En lugar de migrar todo el sistema Paperless-ngx, este proyecto se enfoca en extraer y modernizar dos funcionalidades de alto valor: OCR y Búsqueda.
- Estos son módulos complejos con un valor significativo para el negocio.
- Ofrecen experiencia práctica en el análisis de fronteras, integración basada en APIs, uso de patrones como Strangler Fig y Capa Anticorrupción, desacoplamiento arquitectónico y desafíos reales de IAM.
- Permiten la experimentación con múltiples estrategias de integración (sincrónica/asíncrona), mensajería, monitoreo y pruebas en un entorno controlado.

---

# Proyecto Capstone

## Fases del Proyecto y Entregables – Fase 01

- Análisis del Sistema Legado y Migración de OCR
- Analizar el monolito existente de Paperless-ngx y extraer el subsistema de OCR como un microservicio independiente y containerizado.

---

# Proyecto Capstone

## Fases del Proyecto y Entregables – Fase 02

- Migración de Búsqueda e Integración Completa
- Extraer el subsistema de Búsqueda como un microservicio, completando la integración para que todas las operaciones de búsqueda se realicen externamente al monolito.

---

# Proyecto Capstone

## Reglas, Limitaciones y Criterios Técnicos

- Stack Tecnológico
- Entorno de Despliegue
- IAM (Gestión de Identidad y Acceso)
- Documentación

---

# Proyecto Capstone

## Patrones Arquitectónicos y Estrategias de Integración

- Patrón Strangler Fig
- Capa Anticorrupción
- Mensajería Asíncrona
- APIs Sincrónicas
- Aplicación 12-Factor y Arquitectura Limpia
- DevOps y Observabilidad

---

# Proyecto Capstone

## Uso de la Inteligencia Artificial en el Proyecto

- Las herramientas de IA deben ser exploradas para:
- Asistir en la generación/refactorización de código, creación de pruebas y documentación
- Proponer soluciones arquitectónicas y validar patrones de diseño
- Analizar críticamente los resultados generados por IA, discutiendo limitaciones, ajustes necesarios y adaptaciones

---

# Proyecto Capstone

## Organización del Equipo y Metodología de Trabajo

- Equipos de 4 a 5 integrantes
- Adopción de metodologías ágiles
- Entregas incrementales
- Documentación viva
- Apoyo institucional

---

# Proyecto Capstone

## Evaluación

- Calidad de los Entregables Técnicos (código, artefactos, scripts, diagramas, documentación)
- Claridad y justificación de las decisiones arquitectónicas tomadas por el equipo
- Adopción efectiva de prácticas Ágiles, DevOps, integración continua y observabilidad
- Capacidad para trabajar de forma colaborativa, distribuir tareas y rotar roles
- Profundidad en la reflexión crítica sobre el uso de la IA y la adaptación de los flujos de trabajo
- Calidad de las presentaciones, demostraciones y retrospectivas finales
