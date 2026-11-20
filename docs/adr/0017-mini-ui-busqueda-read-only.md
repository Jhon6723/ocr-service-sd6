# ADR-0017: Mini UI de búsqueda de solo lectura para el Microservicio de Búsqueda

- Estado: Aceptado
- Fecha de registro: 2026-11-20
- Decisores: Equipo del capstone
- Alcance: search-service y la superficie expuesta vía Kong Gateway.
- Relacionados: decisión del 2026-11-08 en decisions.md (sin UI nueva); ADR-0010 Elasticsearch; ADR-0011 Kong Gateway; openapi-search-v1.yaml.

## Contexto

La decisión del 2026-11-08 fijó que no se construiría UI nueva: la SPA existente de Paperless-ngx sería la única interfaz del sistema. Con esa decisión vigente, la caja de búsqueda de la SPA consulta siempre la API del monolito (índice Whoosh nativo) y el nuevo Microservicio de Búsqueda solo es ejercitable por API directa. El servicio quedaba técnicamente implementado pero invisible para cualquier demostración: su valor (búsqueda semántica, highlighting, autocompletado, resiliencia ante la caída del OCR) no se podía apreciar sin un cliente externo.

Además, el requisito de resiliencia de la fase — la búsqueda debe seguir funcionando por el camino del legado cuando el OCR muere — se demuestra mucho mejor en una pantalla que en un diagrama.

## Decisión

Se construye una **mini UI de búsqueda de solo lectura**: una página estática mínima (HTML + JavaScript sin framework ni paso de build) que consume GET /v1/search y GET /v1/suggest del Microservicio de Búsqueda a través de Kong Gateway.

Alcance acotado:

- Solo lectura: caja de búsqueda con autocompletado, lista de resultados con fragmentos resaltados y enlace al documento. Sin subida de documentos, sin gestión: la SPA de Paperless-ngx sigue siendo la interfaz del sistema documental.
- La página vive en el repositorio search-service como assets estáticos y la sirve el propio proceso del servicio (o un nginx mínimo dentro del mismo despliegue); no se crea un proyecto frontend independiente.
- Autenticación desde el navegador mediante OIDC Authorization Code + PKCE contra el realm paperless-ocr de Keycloak, con un cliente público nuevo search-ui. Para desarrollo y demo local se acepta como fallback documentado la inyección manual de un token; PKCE queda como camino definitivo.
- El tráfico del navegador entra por Kong (coherente con el rol del gateway como único punto de entrada externo).

Esta decisión **revisa y acota** la de 2026-11-08: la prohibición de UI nueva queda limitada a interfaces de gestión de documentos; se permite una interfaz mínima de solo lectura cuya única función es ejercitar el contrato del Microservicio de Búsqueda.

## Alternativas consideradas

- **A. Mini UI estática con PKCE (elegida).** Demuestra el servicio en pantalla, sin build de frontend, con auth estándar OIDC y coherente con el gateway como punto de entrada.
- **B. Token manual embebido.** Cero trabajo de auth pero inseguro y no demostrable como arquitectura; queda solo como fallback de desarrollo.
- **C. BFF dentro de search-service.** El servicio inyectaría tokens server-side: elimina el flujo OIDC del navegador pero mezcla gestión de sesión en el servicio de búsqueda y esconde el modelo de seguridad real.
- **D. Sin UI.** Mantiene la decisión original pero deja al microservicio invisible y debilita la demostración del requisito de resiliencia.
- **E. Traducir el contrato de búsqueda de Paperless en la ACL para que la SPA use Elasticsearch.** Reutilizaría la UI existente pero rompe el principio de SPA intocable, agrega un traductor de contratos complejo y convierte a la ACL en una capa de borde.

## Consecuencias

### Positivas

- El Microservicio de Búsqueda se vuelve demostrable: búsqueda full-text, semántica e híbrida, sugerencias y highlighting visibles en una pantalla.
- El escenario de resiliencia (documentos ingeridos por el camino legado con el OCR caído) se puede mostrar en vivo.
- Refuerza el rol de Kong como única puerta externa y el modelo OIDC completo del realm.

### Negativas / riesgos

- Trabajo adicional de frontend y de configuración del cliente público search-ui en Keycloak, en una fase con el tiempo acotado.
- La página debe mantenerse deliberadamente mínima para no competir con la SPA ni expandir el alcance.
