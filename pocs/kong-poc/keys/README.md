# Claves JWT de prueba

Este directorio contiene un par de claves RSA generado únicamente para el spike del ADR-0011.

- test-only-jwt-private.pem: clave privada desechable para firmar tokens de prueba.
- test-only-jwt-public.pem: clave pública de prueba, embebida en el consumer declarativo de kong.yml.

No son credenciales reales, no pertenecen a ningún usuario ni servicio y no deben reutilizarse fuera de esta PoC. En un entorno real las claves se gestionan con Keycloak y nunca se versionan en el repositorio.
