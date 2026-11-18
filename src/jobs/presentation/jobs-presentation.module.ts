import { Module } from '@nestjs/common';
import {
  AUTH_CONFIG,
  validateAuthConfig,
} from '../../shared/config/auth.config';
import { JobsModule } from '../jobs.module';
import { JwtScopeGuard } from './auth/jwt-scope.guard';
import { JobsController } from './jobs.controller';

@Module({
  imports: [JobsModule],
  controllers: [JobsController],
  providers: [
    JwtScopeGuard,
    {
      provide: AUTH_CONFIG,
      useFactory: () => validateAuthConfig(),
    },
  ],
})
export class JobsPresentationModule {}
