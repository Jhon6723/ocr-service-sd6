import { Provider } from '@nestjs/common';
import { loadConfig, PocConfig } from './config';

export const POC_CONFIG = 'POC_CONFIG';

export const configProvider: Provider = {
  provide: POC_CONFIG,
  useFactory: (): PocConfig => loadConfig(),
};
