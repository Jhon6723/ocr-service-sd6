export const ARTIFACT_STORAGE = Symbol('ARTIFACT_STORAGE');

export interface ArtifactStorage {
  put(data: Uint8Array, contentType?: string): Promise<string>;
  get(reference: string): Promise<Uint8Array>;
}
