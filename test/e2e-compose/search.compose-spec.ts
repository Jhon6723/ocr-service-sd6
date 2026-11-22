import { aclParse, legacyParseBody } from "./helpers/acl";
import { aclClient, gatewayUrl, searchUser } from "./helpers/env";
import { fixtureBase64 } from "./helpers/fixtures";
import { fetchPasswordToken, fetchToken, request } from "./helpers/http";
import { newCorrelationId } from "./helpers/jobs";
import { waitFor } from "./helpers/wait";

jest.setTimeout(300_000);

interface SearchResponse {
  engine?: string;
  mode?: string;
  total?: number;
  items?: Array<{
    document_id?: string;
    title?: string;
    score?: number;
  }>;
}

/**
 * Cadena completa de punta a punta: upload (ACL) -> OCR -> OcrCompleted ->
 * indexer -> Elasticsearch -> GET /v1/search via Kong con token de usuario.
 *
 * El tramo de busqueda vive en search-service, un stack hermano sobre la red
 * capstone-network. Si el stack de busqueda no esta levantado el escenario se
 * omite con una advertencia para no romper la suite base de ocr-service;
 * E2E_SEARCH_REQUIRED=1 convierte esa omision en fallo (p. ej. en CI donde el
 * despliegue integrado es obligatorio).
 */
describe("E2E Compose - upload a busqueda", () => {
  it("PDF -> OcrCompleted -> Elasticsearch -> /v1/search via Kong con permisos", async () => {
    const searchReady = await isSearchStackReady();
    if (!searchReady) {
      const message =
        "search-service no responde en Kong (/v1/health/ready); " +
        "se omite el escenario de busqueda. Levante el stack integrado o " +
        "exporte E2E_SEARCH_REQUIRED=1 para exigirlo.";
      if (process.env.E2E_SEARCH_REQUIRED === "1") {
        throw new Error(message);
      }
      console.warn(`SKIP: ${message}`);
      return;
    }

    const aclToken = await fetchToken(aclClient);
    const userToken = await fetchPasswordToken(searchUser);
    const externalReference = newCorrelationId("search");

    const response = await aclParse(aclToken, {
      ...legacyParseBody(fixtureBase64("text.pdf"), externalReference),
      metadata: {
        title: `E2E busqueda ${externalReference}`,
        permissions: { owner_user_id: 2 },
      },
    });

    expect(response.status).toBe(200);

    const hit = await waitFor(
      `documento ${externalReference} visible en /v1/search`,
      async () => {
        const search = await request(
          `${gatewayUrl}/v1/search?q=${encodeURIComponent("Hola OCR E2E")}&mode=fulltext`,
          { headers: { authorization: `Bearer ${userToken}` } },
        );
        if (search.status !== 200) {
          return null;
        }

        const body = search.json as SearchResponse;
        const found = body.items?.find(
          (item) => item.document_id === externalReference,
        );
        return found !== undefined ? { body, found } : null;
      },
      180_000,
      3_000,
    );

    expect(hit.body.engine).toBe("elasticsearch");
    expect(hit.body.mode).toBe("fulltext");
    expect(hit.found.document_id).toBe(externalReference);
    expect(hit.found.title).toBe(`E2E busqueda ${externalReference}`);
  });

  it("un token de servicio sin identidad de usuario no ve documentos con permisos", async () => {
    const searchReady = await isSearchStackReady();
    if (!searchReady) {
      if (process.env.E2E_SEARCH_REQUIRED === "1") {
        throw new Error("search-service no responde en Kong");
      }
      console.warn("SKIP: search-service no esta levantado");
      return;
    }

    const serviceToken = await fetchToken(aclClient);
    const search = await request(
      `${gatewayUrl}/v1/search?q=${encodeURIComponent("Hola OCR E2E")}&mode=fulltext`,
      { headers: { authorization: `Bearer ${serviceToken}` } },
    );

    // El token client_credentials del plugin no lleva scope search ni
    // identidad de usuario: la API debe rechazarlo o devolver cero items.
    if (search.status === 200) {
      const body = search.json as SearchResponse | undefined;
      expect(body?.total ?? 0).toBe(0);
    } else {
      expect([401, 403]).toContain(search.status);
    }
  });
});

async function isSearchStackReady(): Promise<boolean> {
  try {
    const health = await request(`${gatewayUrl}/v1/health/ready`, {}, 5_000);
    return health.status === 200;
  } catch {
    return false;
  }
}
