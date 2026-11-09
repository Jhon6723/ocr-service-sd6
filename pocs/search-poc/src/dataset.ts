import { OcrCompletedEvent, SearchDocumentRecord } from './types';

export const EMBEDDING_DIMS = 16;

const CONCEPT_LEXICON: Array<{ dimension: number; terms: string[]; weight: number }> = [
  {
    dimension: 0,
    terms: [
      'nube', 'cloud', 'aws', 'amazon', 'servidor', 'servidores', 'instancias',
      'ec2', 's3', 'alojamiento', 'infraestructura', 'hosting', 'computo', 'cluster',
    ],
    weight: 2.5,
  },
  {
    dimension: 1,
    terms: [
      'factura', 'facturacion', 'cobro', 'pago', 'iva', 'retencion', 'impuestos',
      'tributario', 'dian', 'mensual', 'tarifa', 'importe', 'total', 'gastos',
    ],
    weight: 2.2,
  },
  {
    dimension: 2,
    terms: [
      'contrato', 'arrendamiento', 'clausula', 'incumplimiento', 'penalidad',
      'canon', 'inmueble', 'oficina', 'prorroga', 'arrendatario', 'legal', 'rescision',
    ],
    weight: 2.4,
  },
  {
    dimension: 3,
    terms: [
      'seguridad', 'auditoria', 'vulnerabilidad', 'pentesting', 'cifrado',
      'keycloak', 'jwt', 'oauth2', 'firewall', 'incidente', 'ciberseguridad', 'acceso',
    ],
    weight: 2.4,
  },
  {
    dimension: 4,
    terms: [
      'universidad', 'matricula', 'semestre', 'academico', 'estudiante',
      'beca', 'creditos', 'ingenieria', 'software', 'jala', 'certificado', 'notas',
    ],
    weight: 2.4,
  },
  {
    dimension: 5,
    terms: [
      'poliza', 'seguro', 'cobertura', 'siniestro', 'prima', 'medico',
      'hospitalizacion', 'indemnizacion', 'beneficiario', 'riesgo', 'salud',
    ],
    weight: 2.4,
  },
  {
    dimension: 6,
    terms: ['ocr', 'scribe', 'paperless', 'escaneado', 'pdf', 'documento', 'archivo'],
    weight: 1.5,
  },
  {
    dimension: 7,
    terms: ['rabbitmq', 'cola', 'eventos', 'asincrono', 'quorum', 'dlq', 'mensajeria'],
    weight: 1.8,
  },
];

function normalizeText(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Generates a deterministic 16-dimensional L2-normalized semantic vector
 * combining concept-cluster dimensions (0..7) and character n-gram hashing (8..15).
 * This allows testing real cosine-similarity vector search (kNN) offline without external API keys.
 */
export function computeSemanticEmbedding(text: string): number[] {
  const vec = new Array<number>(EMBEDDING_DIMS).fill(0);
  const normalized = normalizeText(text);
  const tokens = normalized.split(/[^a-z0-9]+/).filter(Boolean);

  for (const concept of CONCEPT_LEXICON) {
    for (const token of tokens) {
      if (concept.terms.some((term) => token === term || token.startsWith(term))) {
        vec[concept.dimension] += concept.weight;
      }
    }
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    let hash = 2166136261;
    for (let c = 0; c < token.length; c++) {
      hash ^= token.charCodeAt(c);
      hash = Math.imul(hash, 16777619);
    }
    const dim = 8 + (Math.abs(hash) % 8);
    vec[dim] += 0.35;
  }

  const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
  if (norm === 0) {
    vec[0] = 1;
    return vec;
  }
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

interface CategoryTemplate {
  document_type: 'factura' | 'contrato' | 'informe' | 'recibo' | 'poliza';
  correspondents: string[];
  tagsPool: string[][];
  buildTitle: (index: number, corr: string) => string;
  buildBody: (index: number, corr: string) => string;
}

const TEMPLATES: CategoryTemplate[] = [
  {
    document_type: 'factura',
    correspondents: ['Amazon Web Services', 'Cloudflare Inc', 'DigitalOcean LLC'],
    tagsPool: [
      ['finanzas', 'cloud', 'impuestos'],
      ['facturacion', 'infraestructura', 'iva'],
      ['contabilidad', 'servidores', 'retencion'],
    ],
    buildTitle: (idx, corr) =>
      `Factura electronica FE-${202600 + idx} de ${corr} por instancias EC2 y almacenamiento`,
    buildBody: (idx, corr) =>
      `Factura comercial emitida por ${corr}. Detalle del consumo mensual de instancias EC2, ` +
      `buckets de almacenamiento de objetos y transferencia de red del periodo 2026-${String((idx % 10) + 1).padStart(2, '0')}. ` +
      `Subtotal antes de tributos: USD ${120 + idx * 15}.00. Aplicacion de IVA del 19 por ciento y retencion en la fuente ` +
      `sobre servicios tecnologicos e impuestos nacionales. Pago procesado mediante transferencia bancaria corporativa.`,
  },
  {
    document_type: 'contrato',
    correspondents: ['Inmobiliaria Andina SAS', 'Grupo Juridico Bogotá', 'Consorcio Empresarial del Norte'],
    tagsPool: [
      ['legal', 'arrendamiento', 'bogota'],
      ['contratos', 'clausulas', 'inmuebles'],
      ['juridico', 'renovacion', 'comercial'],
    ],
    buildTitle: (idx, corr) =>
      `Contrato de arrendamiento de oficina comercial Nro ${500 + idx} con ${corr}`,
    buildBody: (idx, corr) =>
      `Contrato de arrendamiento de local y oficina comercial celebrado con ${corr} en la ciudad de Bogota. ` +
      `Clausula octava: el incumplimiento en el pago del canon mensual generara una penalidad equivalente a dos salarios ` +
      `y facultara la rescision anticipada sin requerimiento judicial. Clausula decima: prorroga automatica anual ` +
      `sujeta al reajuste del indice de precios al consumidor para el arrendatario.`,
  },
  {
    document_type: 'informe',
    correspondents: ['Consultoria CyberSec Latam', 'Equipo de Arquitectura SD6', 'RedHat Security Labs'],
    tagsPool: [
      ['seguridad', 'arquitectura', 'keycloak'],
      ['auditoria', 'microservicios', 'rabbitmq'],
      ['ciberseguridad', 'ocr', 'resiliencia'],
    ],
    buildTitle: (idx, corr) =>
      `Informe tecnico de auditoria de seguridad y resiliencia ${idx} — ${corr}`,
    buildBody: (idx, corr) =>
      `Informe ejecutivo elaborado por ${corr} sobre la modernizacion documental. Se evaluo la autenticacion ` +
      `servicio a servicio mediante OAuth2 Client Credentials y validacion de firma JWT por JWKS en Keycloak. ` +
      `El despacho asincrono utiliza quorum queues en RabbitMQ con Dead Letter Exchange y motor de reconocimiento ` +
      `optico Scribe.js aislado fuera del event loop principal para mitigar vulnerabilidades y caidas en cascada.`,
  },
  {
    document_type: 'recibo',
    correspondents: ['Jala University', 'Ministerio de Educacion', 'Instituto Tecnologico Colombiano'],
    tagsPool: [
      ['universidad', 'educacion', 'matricula'],
      ['academico', 'ingenieria', 'semestre'],
      ['certificado', 'beca', 'creditos'],
    ],
    buildTitle: (idx, corr) =>
      `Recibo oficial de matricula y creditos academicos semestre 2026-${(idx % 2) + 1} (${corr})`,
    buildBody: (idx, corr) =>
      `Comprobante oficial expedido por ${corr} para el programa de Ingenieria de Software. ` +
      `Constancia de inscripcion de creditos academicos del sexto semestre, incluyendo Desarrollo de Software 6 ` +
      `y laboratorios de arquitectura de microservicios. Beneficio de beca institucional aplicado al 100 por ciento ` +
      `sobre derechos de matricula universitaria y acceso a bibliotecas digitales.`,
  },
  {
    document_type: 'poliza',
    correspondents: ['Seguros Bolivar SA', 'Sura Seguros Corporativos', 'Allianz Colombia'],
    tagsPool: [
      ['seguros', 'salud', 'poliza'],
      ['cobertura', 'medica', 'corporativo'],
      ['riesgos', 'indemnizacion', 'siniestros'],
    ],
    buildTitle: (idx, corr) =>
      `Poliza colectiva de seguro medico y cobertura hospitalaria POL-${9000 + idx} (${corr})`,
    buildBody: (idx, corr) =>
      `Caratula de poliza de seguro medico corporativo emitida por ${corr}. Cobertura integral por hospitalizacion, ` +
      `cirugia ambulatoria y atencion de urgencias para el beneficiario titular. Condiciones de reclamacion de siniestro, ` +
      `tabla de deducibles anuales, prima mensual pactada e indemnizacion por incapacidad temporal.`,
  },
];

/**
 * Generates 75 realistic Spanish documents (15 per category) representing
 * OcrCompleted domain events emitted by the OCR Worker over RabbitMQ.
 */
export function generateSampleOcrEvents(count = 75): OcrCompletedEvent[] {
  const events: OcrCompletedEvent[] = [];
  for (let i = 1; i <= count; i++) {
    const template = TEMPLATES[(i - 1) % TEMPLATES.length];
    const correspondent = template.correspondents[(i - 1) % template.correspondents.length];
    const tags = template.tagsPool[(i - 1) % template.tagsPool.length];
    const docId = `doc-${String(i).padStart(3, '0')}`;
    const jobId = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const eventId = `evt-ocr-completed-${String(i).padStart(3, '0')}`;
    const month = String(((i - 1) % 10) + 1).padStart(2, '0');
    const day = String(((i * 3) % 28) + 1).padStart(2, '0');
    const createdAt = `2026-${month}-${day}T10:30:00.000Z`;
    const title = template.buildTitle(i, correspondent);
    const text = template.buildBody(i, correspondent);

    events.push({
      event_id: eventId,
      event_type: 'OcrCompleted',
      occurred_at: createdAt,
      correlation_id: `corr-poc-${String(i).padStart(3, '0')}`,
      payload: {
        job_id: jobId,
        external_reference: docId,
        title,
        text,
        correspondent,
        document_type: template.document_type,
        tags,
        language: 'spa',
        page_count: ((i * 2) % 12) + 1,
        result_ref: `s3://ocr-artifacts/outputs/${jobId}/archive.pdf`,
        created_at: createdAt,
      },
    });
  }
  return events;
}

export function mapEventToSearchDocument(event: OcrCompletedEvent): SearchDocumentRecord {
  const { payload } = event;
  const combinedText = `${payload.title} ${payload.text} ${payload.correspondent} ${payload.tags.join(' ')}`;
  return {
    document_id: payload.external_reference,
    job_id: payload.job_id,
    last_event_id: event.event_id,
    title: payload.title,
    content: payload.text,
    correspondent: payload.correspondent,
    document_type: payload.document_type,
    tags: payload.tags,
    language: payload.language,
    page_count: payload.page_count,
    result_ref: payload.result_ref,
    created_at: payload.created_at,
    indexed_at: new Date().toISOString(),
    embedding: computeSemanticEmbedding(combinedText),
  };
}
