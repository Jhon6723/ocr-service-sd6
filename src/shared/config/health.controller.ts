import {
  Controller,
  Get,
  Inject,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ARTIFACT_STORAGE,
  type ArtifactStorage,
} from '../../jobs/domain/ports/artifact-storage.port';

export interface HealthResponse {
  status: 'ok';
}

@Controller('health')
export class HealthController {
  constructor(
    @Optional()
    @Inject(ARTIFACT_STORAGE)
    private readonly storage?: ArtifactStorage,
  ) {}

  @Get('live')
  live(): HealthResponse {
    return { status: 'ok' };
  }

  /**
   * Readiness probes backing dependencies that expose a ping — today the
   * object storage (ADR-0009). A store that cannot be reached makes the
   * service not-ready instead of failing lazily on the first job.
   */
  @Get('ready')
  async ready(): Promise<HealthResponse> {
    if (typeof this.storage?.ping === 'function') {
      try {
        await this.storage.ping();
      } catch (error) {
        throw new ServiceUnavailableException({
          status: 'error',
          dependency: 'artifact-storage',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return { status: 'ok' };
  }
}
