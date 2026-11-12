import { BadRequestException } from '@nestjs/common';
import { parseCreateJobBody } from './create-job.dto';

describe('parseCreateJobBody', () => {
  it('parses a valid body', () => {
    expect(
      parseCreateJobBody({
        artifact_ref: ' documents/sample.pdf ',
        options: { language: 'spa' },
        external_reference: 'external-1',
        correlation_id: ' correlation-1 ',
      }),
    ).toEqual({
      artifactRef: 'documents/sample.pdf',
      options: { language: 'spa' },
      externalReference: 'external-1',
      correlationId: 'correlation-1',
    });
  });

  it('accepts null external_reference and omitted optional fields', () => {
    expect(
      parseCreateJobBody({
        artifact_ref: 'documents/sample.pdf',
        external_reference: null,
      }),
    ).toEqual({
      artifactRef: 'documents/sample.pdf',
      options: {},
      externalReference: null,
      correlationId: undefined,
    });
  });

  it.each([
    null,
    [],
    'text',
    1,
  ])('rejects a non-object body %p', (body) => {
    expect(() => parseCreateJobBody(body)).toThrow(BadRequestException);
  });

  it.each([
    {},
    { artifact_ref: '' },
    { artifact_ref: '   ' },
    { artifact_ref: 1 },
  ])('rejects an invalid artifact_ref %p', (body) => {
    expect(() => parseCreateJobBody(body)).toThrow(BadRequestException);
  });

  it('requires external_reference to be present', () => {
    expect(() =>
      parseCreateJobBody({ artifact_ref: 'documents/sample.pdf' }),
    ).toThrow(BadRequestException);
  });

  it.each(['', '   ', 1, false])(
    'rejects an invalid external_reference %p',
    (externalReference) => {
      expect(() =>
        parseCreateJobBody({
          artifact_ref: 'documents/sample.pdf',
          external_reference: externalReference,
        }),
      ).toThrow(BadRequestException);
    },
  );

  it.each(['', '   ', 1, false])(
    'rejects an invalid correlation_id %p',
    (correlationId) => {
      expect(() =>
        parseCreateJobBody({
          artifact_ref: 'documents/sample.pdf',
          external_reference: null,
          correlation_id: correlationId,
        }),
      ).toThrow(BadRequestException);
    },
  );

  it.each([null, [], 'text', 1])('rejects invalid options %p', (options) => {
    expect(() =>
      parseCreateJobBody({
        artifact_ref: 'documents/sample.pdf',
        external_reference: null,
        options,
      }),
    ).toThrow(BadRequestException);
  });
});
