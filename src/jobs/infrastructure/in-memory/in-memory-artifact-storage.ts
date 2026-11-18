import type { ArtifactStorage } from '../../domain/ports/artifact-storage.port';

interface StoredArtifact {
  data: Uint8Array;
  contentType: string | undefined;
}

export class InMemoryArtifactStorage implements ArtifactStorage {
  private readonly artifacts = new Map<string, StoredArtifact>();
  private nextReference = 1;

  async put(
    data: Uint8Array,
    contentType?: string,
    key?: string,
  ): Promise<string> {
    const reference = key?.trim() || `artifact-${this.nextReference}`;
    this.nextReference += 1;
    this.artifacts.set(reference, {
      data: new Uint8Array(data),
      contentType,
    });

    return reference;
  }

  async get(reference: string): Promise<Uint8Array> {
    const artifact = this.artifacts.get(reference);

    if (artifact === undefined) {
      throw new Error(`Artifact not found: ${reference}`);
    }

    return new Uint8Array(artifact.data);
  }
}
