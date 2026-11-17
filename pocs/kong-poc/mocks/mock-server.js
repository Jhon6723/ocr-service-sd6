const http = require("http");
const { URL } = require("url");

const service = process.env.MOCK_SERVICE || "mock";
const port = Number(process.env.MOCK_PORT || 8080);

let ready = true;
let forcedFailures = 0;

function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "x-mock-service": service,
    ...headers,
  });
  res.end(body);
}

function commonHeaders(correlationId) {
  return correlationId ? { "x-mock-received-correlation-id": correlationId } : {};
}

function searchResponse(url, correlationId) {
  return {
    engine: "elasticsearch",
    mode: "fulltext",
    query: url.searchParams.get("q") || "",
    total: 1,
    page: 1,
    page_size: 10,
    took_ms: 1.23,
    service,
    received_correlation_id: correlationId,
    items: [
      {
        document_id: "doc-poc-001",
        job_id: "00000000-0000-4000-8000-000000000001",
        title: "Contrato de prueba del spike Kong",
        correspondent: "Mock Paperless",
        document_type: "contrato",
        tags: ["spike", "kong"],
        page_count: 2,
        created_at: "2026-11-13T00:00:00.000Z",
        score: 1.0,
        highlights: ["Contrato de <mark>prueba</mark>"],
      },
    ],
  };
}

function suggestResponse(url, correlationId) {
  return {
    engine: "elasticsearch",
    prefix: url.searchParams.get("prefix") || "",
    took_ms: 0.5,
    service,
    received_correlation_id: correlationId,
    suggestions: [
      {
        text: "Contrato de prueba del spike Kong",
        document_id: "doc-poc-001",
        document_type: "contrato",
        score: 1.0,
      },
    ],
  };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const correlationId = req.headers["x-correlation-id"] || null;
  const headers = commonHeaders(correlationId);

  if (url.pathname === "/health/live") {
    return sendJson(res, 200, { status: "live", service }, headers);
  }

  if (url.pathname === "/health/ready") {
    const status = ready ? 200 : 503;
    return sendJson(
      res,
      status,
      { status: ready ? "ready" : "not_ready", service },
      headers,
    );
  }

  if (url.pathname === "/control/ready") {
    ready = url.searchParams.get("state") !== "down";
    return sendJson(res, 200, { ready, service }, headers);
  }

  if (url.pathname === "/control/fail") {
    forcedFailures = Number(url.searchParams.get("count") || 0);
    return sendJson(res, 200, { forced_failures: forcedFailures, service }, headers);
  }

  if (forcedFailures > 0) {
    forcedFailures -= 1;
    return sendJson(
      res,
      503,
      { error: "FORCED_FAILURE", remaining: forcedFailures, service },
      headers,
    );
  }

  if (service === "paperless") {
    return sendJson(
      res,
      200,
      {
        service,
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams.entries()),
        received_correlation_id: correlationId,
      },
      headers,
    );
  }

  if (service === "search") {
    if (url.pathname === "/v1/search" && req.method === "GET") {
      return sendJson(res, 200, searchResponse(url, correlationId), headers);
    }
    if (url.pathname === "/v1/suggest" && req.method === "GET") {
      return sendJson(res, 200, suggestResponse(url, correlationId), headers);
    }
    if (url.pathname === "/v1/events/ocr-completed" && req.method === "POST") {
      return sendJson(
        res,
        202,
        { status: "INDEXED", document_id: "doc-poc-001", event_id: "evt-poc-001" },
        headers,
      );
    }
    if (url.pathname === "/v1/health" && req.method === "GET") {
      return sendJson(
        res,
        200,
        {
          status: "ok",
          engines: {
            elasticsearch: { reachable: true, indexed_documents: 1 },
            mongodb: { reachable: false, indexed_documents: 0 },
          },
        },
        headers,
      );
    }
    return sendJson(res, 404, { error: "NOT_FOUND", path: url.pathname, service }, headers);
  }

  return sendJson(res, 404, { error: "NOT_FOUND", path: url.pathname, service }, headers);
});

server.listen(port, "0.0.0.0", () => {
  console.log(`[mock] ${service} escuchando en 0.0.0.0:${port}`);
});

function shutdown() {
  server.close(() => process.exit(0));
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
