import { JobStatus } from '../enums/job-status.enum';
import { OcrErrorCode } from '../enums/ocr-error-code.enum';
import { InvalidJobTransitionError } from '../errors/invalid-job-transition.error';
import { createOcrJobResult } from './ocr-job-result';
import type { OcrJobResult } from './ocr-job-result';

export interface CreateOcrJobInput {
  id: string;
  artifactRef?: string | null;
  options?: Readonly<Record<string, unknown>>;
  externalReference: string | null;
  correlationId: string;
  maxAttempts?: number;
  createdAt?: Date;
}

const DEFAULT_MAX_ATTEMPTS = 3;

export class OcrJob {
  private readonly _id: string;
  private _status: JobStatus;
  private _attempts: number;
  private _artifactRef: string | null;
  private _result: OcrJobResult | null;
  private _errorCode: OcrErrorCode | null;
  private _errorMessage: string | null;
  private readonly _options: Readonly<Record<string, unknown>>;
  private readonly _externalReference: string | null;
  private readonly _correlationId: string;
  private readonly _maxAttempts: number;
  private readonly _createdAt: Date;
  private _updatedAt: Date;

  private constructor(input: CreateOcrJobInput) {
    const id = input.id.trim();

    if (id.length === 0) {
      throw new Error('OcrJob id must not be empty');
    }

    const correlationId = input.correlationId.trim();

    if (correlationId.length === 0) {
      throw new Error('OcrJob correlationId must not be empty');
    }

    const externalReference =
      input.externalReference === null || input.externalReference === undefined
        ? null
        : input.externalReference.trim();

    if (externalReference !== null && externalReference.length === 0) {
      throw new Error('OcrJob externalReference must not be empty');
    }

    const maxAttempts = input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;

    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
      throw new Error('OcrJob maxAttempts must be a positive integer');
    }

    const createdAt = input.createdAt ?? new Date();

    this._id = id;
    this._status = JobStatus.Pending;
    this._attempts = 0;
    this._artifactRef = input.artifactRef ?? null;
    this._result = null;
    this._errorCode = null;
    this._errorMessage = null;
    this._options = input.options ?? {};
    this._externalReference = externalReference;
    this._correlationId = correlationId;
    this._maxAttempts = maxAttempts;
    this._createdAt = createdAt;
    this._updatedAt = createdAt;
  }

  static create(input: CreateOcrJobInput): OcrJob {
    return new OcrJob(input);
  }

  get id(): string {
    return this._id;
  }

  get status(): JobStatus {
    return this._status;
  }

  get attempts(): number {
    return this._attempts;
  }

  get artifactRef(): string | null {
    return this._artifactRef;
  }

  get result(): OcrJobResult | null {
    return this._result;
  }

  get resultRef(): string | null {
    return this._result?.resultRef ?? null;
  }

  get errorCode(): OcrErrorCode | null {
    return this._errorCode;
  }

  get errorMessage(): string | null {
    return this._errorMessage;
  }

  get options(): Readonly<Record<string, unknown>> {
    return this._options;
  }

  get externalReference(): string | null {
    return this._externalReference;
  }

  get correlationId(): string {
    return this._correlationId;
  }

  get maxAttempts(): number {
    return this._maxAttempts;
  }

  get createdAt(): Date {
    return this._createdAt;
  }

  get updatedAt(): Date {
    return this._updatedAt;
  }

  markQueued(): void {
    this.assertTransition(JobStatus.Pending, JobStatus.Queued, 'markQueued');

    this._status = JobStatus.Queued;
    this.clearError();
    this.touch();
  }

  markProcessing(): void {
    this.assertTransition(
      JobStatus.Queued,
      JobStatus.Processing,
      'markProcessing',
    );

    this._attempts += 1;
    this._status = JobStatus.Processing;
    this.clearError();
    this.touch();
  }

  markSucceeded(result: OcrJobResult): void {
    this.assertTransition(
      JobStatus.Processing,
      JobStatus.Succeeded,
      'markSucceeded',
    );

    this._result = createOcrJobResult(result);
    this._status = JobStatus.Succeeded;
    this.clearError();
    this.touch();
  }

  markFailedPermanently(
    errorCode: OcrErrorCode,
    errorMessage?: string,
  ): void {
    this.assertTransition(
      JobStatus.Processing,
      JobStatus.Failed,
      'markFailedPermanently',
    );

    this._result = null;
    this._status = JobStatus.Failed;
    this.setError(errorCode, errorMessage);
    this.touch();
  }

  markTransientFailure(
    errorCode: OcrErrorCode,
    errorMessage?: string,
  ): void {
    const targetStatus =
      this._attempts < this._maxAttempts
        ? JobStatus.Queued
        : JobStatus.DeadLettered;

    this.assertTransition(
      JobStatus.Processing,
      targetStatus,
      'markTransientFailure',
    );

    if (targetStatus === JobStatus.Queued) {
      this._status = JobStatus.Queued;
      this.clearError();
    } else {
      this._result = null;
      this._status = JobStatus.DeadLettered;
      this.setError(errorCode, errorMessage);
    }

    this.touch();
  }

  markDeadLetteredFromQueue(
    errorCode: OcrErrorCode,
    errorMessage?: string,
  ): void {
    this.assertTransition(
      JobStatus.Queued,
      JobStatus.DeadLettered,
      'markDeadLetteredFromQueue',
    );

    this._result = null;
    this._status = JobStatus.DeadLettered;
    this.setError(errorCode, errorMessage);
    this.touch();
  }

  private assertTransition(
    expectedStatus: JobStatus,
    targetStatus: JobStatus,
    method: string,
  ): void {
    if (this._status !== expectedStatus) {
      throw new InvalidJobTransitionError(
        this._status,
        targetStatus,
        method,
      );
    }
  }

  private setError(errorCode: OcrErrorCode, errorMessage?: string): void {
    this._errorCode = errorCode;
    this._errorMessage = errorMessage ?? null;
  }

  private clearError(): void {
    this._errorCode = null;
    this._errorMessage = null;
  }

  private touch(): void {
    this._updatedAt = new Date();
  }
}
