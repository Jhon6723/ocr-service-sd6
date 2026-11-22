# ADR-0017: Mini UI de búsqueda de solo lectura para el Microservicio de Búsqueda

- Estado: Aceptado (revisado 2026-11-22: repositorio frontend independiente)
- Fecha de registro: 2026-11-20
- Decisores: Equipo del capstone
- Alcance: search-front-end, search-service y la superficie expuesta vía Kong Gateway.
- Relacionados: decisión del 2026-11-08 en decisions.md (sin UI nueva); ADR-0010 Elasticsearch; ADR-0011 Kong Gateway; openapi-search-v1.yaml.

## Contexto

La decisión del 2026-11-08 fijó que no se construiría UI nueva: la SPA existente de Paperless-ngx sería la única interfaz del sistema. Con esa decisión vigente, la caja de búsqueda de la SPA consulta siempre la API del monolito (índice Whoosh nativo) y el nuevo Microservicio de Búsqueda solo es ejercitable por API directa. El servicio quedaba técnicamente implementado pero invisible para cualquier demostración: su valor (búsqueda semántica, highlighting, autocompletado, resiliencia ante la caída del OCR) no se podía apreciar sin un cliente externo.

Además, el requisito de resiliencia de la fase — la búsqueda debe seguir funcionando por el camino del legado cuando el OCR muere — se demuestra mucho mejor en una pantalla que en un diagrama.

## Decisión

Se construye una **mini UI de búsqueda de solo lectura**: una aplicación **Next.js con React** que consume GET /v1/search y GET /v1/suggest del Microservicio de Búsqueda a través de Kong Gateway.

Alcance acotado:

- Solo lectura: caja de búsqueda con autocompletado, lista de resultados con fragmentos resaltados, selector de modo (fulltext/semantic/hybrid) y enlace al documento. Sin subida de documentos, sin gestión: la SPA de Paperless-ngx sigue siendo la interfaz del sistema documental.
- La aplicación vive en un repositorio independiente, search-front-end (grupo-01), como paquete Next.js con su toolchain, pipeline y Dockerfile propios. Se despliega como un contenedor adicional en la capstone-network (build standalone de Next.js).
- Autenticación desde el navegador mediante OIDC Authorization Code + PKCE contra el realm paperless-ocr de Keycloak, con un cliente público nuevo search-ui. Para desarrollo y demo local se acepta como fallback documentado la inyección manual de un token; PKCE queda como camino definitivo.
- El tráfico del navegador entra por Kong (coherente con el rol del gateway como único punto de entrada externo).

Esta decisión **revisa y acota** la de 2026-11-08: la prohibición de UI nueva queda limitada a interfaces de gestión de documentos; se permite una interfaz mínima de solo lectura cuya única función es ejercitar el contrato del Microservicio de Búsqueda.

## Revisión 2026-11-22

En la versión original, la aplicación vivía como subdirectorio web/ dentro de search-service. El equipo revisó esa ubicación y la revirtió a favor de un repositorio independiente, aplicando el mismo criterio de frontera de ADR-0007: la UI es una unidad desplegable propia (contenedor standalone), con toolchain distinto (Next.js/React frente a NestJS) y un ciclo de vida atribuido a otro integrante; convivir en el mismo repositorio hubiera mezclado pipelines y lockfiles sin herramientas de monorepo. El costo aceptado es perder la co-versionación implícita: los cambios del contrato de búsqueda ahora requieren coordinación entre repositorios, al igual que ya ocurre con la ACL. La historia de usuario del trabajo vive en search-front-end#1; la issue original search-service#7 quedó cerrada con referencia.

## Alternativas consideradas

- **A. Aplicación Next.js/React (elegida).** Demuestra el servicio en pantalla con un stack frontend mantenible y familiar para el equipo; React permite crecer la UI si el alcance cambia sin reescribirla.
- **A2. Página estática HTML + JavaScript sin build.** Mínima ceremonia, pero el equipo prefiere React y una página vanilla crece mal si aparece un segundo flujo; descartada por decisión tecnológica del equipo.
- **B. Token manual embebido.** Cero trabajo de auth pero inseguro y no demostrable como arquitectura; queda solo como fallback de desarrollo.
- **C. BFF dentro de search-service.** El servicio inyectaría tokens server-side: elimina el flujo OIDC del navegador pero mezcla gestión de sesión en el servicio de búsqueda y esconde el modelo de seguridad real. (Nota: un BFF en la capa de Next.js para agregar el token server-side queda como variante admisible si el equipo lo prefiere al PKCE del navegador.)
- **D. Sin UI.** Mantiene la decisión original pero deja al microservicio invisible y debilita la demostración del requisito de resiliencia.
- **E. Traducir el contrato de búsqueda de Paperless en la ACL para que la SPA use Elasticsearch.** Reutilizaría la UI existente pero rompe el principio de SPA intocable, agrega un traductor de contratos complejo y convierte a la ACL en una capa de borde.

## Consecuencias

### Positivas

- El Microservicio de Búsqueda se vuelve demostrable: búsqueda full-text, semántica e híbrida, sugerencias y highlighting visibles en una pantalla.
- El escenario de resiliencia (documentos ingeridos por el camino legado con el OCR caído) se puede mostrar en vivo.
- Refuerza el rol de Kong como única puerta externa y el modelo OIDC completo del realm.
- Un frontend React real deja una base extensible si el producto crece.
- Repositorio propio (revisión 2026-11-22): pipeline, lockfile y releases de la UI quedan desacoplados del backend, coherente con la frontera de repositorios del proyecto.

### Negativas / riesgos

- Next.js añade toolchain de frontend (node_modules, build, imagen propia) sobre una fase con el tiempo acotado; trade-off aceptado por el equipo a cambio de mantenibilidad.
- Nuevo contenedor en el despliegue unificado y configuración del cliente público search-ui en Keycloak.
- Repositorio separado (revisión 2026-11-22): los cambios del contrato /v1/search* ya no viajan en el mismo merge request que su consumidor; requiere coordinación explícita entre search-service y search-front-end.
- La UI debe mantenerse deliberadamente mínima para no competir con la SPA ni expandir el alcance.
