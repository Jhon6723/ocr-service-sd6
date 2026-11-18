export const ARTIFACT_STORAGE = Symbol('ARTIFACT_STORAGE');

export interface ArtifactStorage {
  /**
   * Stores the artifact and returns its reference. When key is provided the
   * implementation must use it verbatim (ADR-0009 key convention, e.g.
   * outputs/{job_id}/archive.pdf); otherwise it generates the reference.
   */
  put(data: Uint8Array, contentType?: string, key?: string): Promise<string>;
  get(reference: string): Promise<Uint8Array>;
  /**
   * Optional connectivity probe used by the readiness check; adapters
   * without remote dependencies leave it undefined.
   */
  ping?(): Promise<void>;
}
