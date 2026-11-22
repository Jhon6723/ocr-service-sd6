import { join, resolve } from 'node:path';

export const repositoryRoot = resolve(__dirname, '..', '..', '..');

export const composeFile = join(repositoryRoot, 'docker-compose.yml');
export const localBuildComposeFile = join(
  repositoryRoot,
  'docker-compose.local-build.yml',
);

export const composeFiles = [composeFile, localBuildComposeFile];

export interface ClientCredentials {
  id: string;
  secret: string;
  scope: string;
}

export interface UserCredentials {
  clientId: string;
  username: string;
  password: string;
  scope: string;
}

export const keycloakIssuer =
  process.env.KEYCLOAK_ISSUER?.trim() ||
  'http://localhost:8081/realms/paperless-ocr';

export const keycloakTokenUrl =
  process.env.KEYCLOAK_TOKEN_URL?.trim() ||
  `${keycloakIssuer}/protocol/openid-connect/token`;

export const apiUrl = process.env.OCR_API_URL?.trim() || 'http://localhost:3001';

export const rabbitmqManagementUrl =
  process.env.RABBITMQ_MANAGEMENT_URL?.trim() || 'http://localhost:15672';

export const rabbitmqUser =
  process.env.RABBITMQ_DEFAULT_USER?.trim() || 'ocr';
export const rabbitmqPassword =
  process.env.RABBITMQ_DEFAULT_PASS?.trim() || 'ocr_dev_pass';

export const ocrDbUser = process.env.OCR_DB_USER?.trim() || 'ocr';
export const ocrDbName = process.env.OCR_DB_NAME?.trim() || 'ocr';

export const ocrClient: ClientCredentials = {
  id: process.env.KEYCLOAK_OCR_CLIENT_ID?.trim() || 'acl-service',
  secret:
    process.env.KEYCLOAK_OCR_CLIENT_SECRET?.trim() || 'acl-service-dev-secret',
  scope: process.env.KEYCLOAK_OCR_SCOPE?.trim() || 'ocr',
};

export const aclClient: ClientCredentials = {
  id: process.env.KEYCLOAK_ACL_CLIENT_ID?.trim() || 'paperless-plugin',
  secret:
    process.env.KEYCLOAK_ACL_CLIENT_SECRET?.trim() ||
    'paperless-plugin-dev-secret',
  scope: process.env.KEYCLOAK_ACL_SCOPE?.trim() || 'acl',
};

export const gatewayUrl =
  process.env.E2E_GATEWAY_URL?.trim() || 'http://localhost:8000';

/**
 * Usuario final del realm paperless-ocr (atributos paperless_user_id=2 y
 * paperless_groups=1) usado para consultar /v1/search a traves de Kong.
 * El cliente search-ui es publico y tiene direct access grants habilitados.
 */
export const searchUser: UserCredentials = {
  clientId: process.env.KEYCLOAK_SEARCH_CLIENT_ID?.trim() || 'search-ui',
  username: process.env.E2E_SEARCH_USERNAME?.trim() || 'search-user',
  password: process.env.E2E_SEARCH_PASSWORD?.trim() || 'search-user-dev',
  scope: process.env.KEYCLOAK_SEARCH_SCOPE?.trim() || 'search',
};
