import { BadRequestException } from '@nestjs/common';

export interface CreateJobDto {
  artifactRef: string;
  options: Readonly<Record<string, unknown>>;
  metadata: Readonly<Record<string, unknown>> | null;
  externalReference: string | null;
  correlationId?: string;
}

function invalid(message: string): never {
  throw new BadRequestException(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseCreateJobBody(body: unknown): CreateJobDto {
  if (!isRecord(body)) {
    invalid('Request body must be a JSON object');
  }

  const artifactRef = body.artifact_ref;

  if (typeof artifactRef !== 'string' || artifactRef.trim().length === 0) {
    invalid('artifact_ref must be a non-empty string');
  }

  if (!Object.prototype.hasOwnProperty.call(body, 'external_reference')) {
    invalid('external_reference is required and must be a string or null');
  }

  const rawExternalReference = body.external_reference;
  let externalReference: string | null;

  if (rawExternalReference === null) {
    externalReference = null;
  } else if (
    typeof rawExternalReference === 'string' &&
    rawExternalReference.trim().length > 0
  ) {
    externalReference = rawExternalReference.trim();
  } else {
    invalid('external_reference must be a non-empty string or null');
  }

  const rawCorrelationId = body.correlation_id;
  let correlationId: string | undefined;

  if (rawCorrelationId === undefined) {
    correlationId = undefined;
  } else if (
    typeof rawCorrelationId === 'string' &&
    rawCorrelationId.trim().length > 0
  ) {
    correlationId = rawCorrelationId.trim();
  } else {
    invalid('correlation_id must be a non-empty string when provided');
  }

  const rawOptions = body.options;
  let options: Readonly<Record<string, unknown>>;

  if (rawOptions === undefined) {
    options = {};
  } else if (isRecord(rawOptions)) {
    options = rawOptions;
  } else {
    invalid('options must be a JSON object');
  }

  const rawMetadata = body.metadata;
  let metadata: Readonly<Record<string, unknown>> | null = null;

  if (rawMetadata === undefined || rawMetadata === null) {
    metadata = null;
  } else if (isRecord(rawMetadata)) {
    metadata = rawMetadata;
  } else {
    invalid('metadata must be a JSON object when provided');
  }

  return {
    artifactRef: artifactRef.trim(),
    options,
    metadata,
    externalReference,
    correlationId,
  };
}
