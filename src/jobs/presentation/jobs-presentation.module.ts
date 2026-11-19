import {
  MiddlewareConsumer,
  Module,
  NestModule,
} from '@nestjs/common';
import {
  AUTH_CONFIG,
  validateAuthConfig,
} from '../../shared/config/auth.config';
import { LoggingMiddleware } from '../../shared/logging/logging.middleware';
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
export class JobsPresentationModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(LoggingMiddleware).forRoutes(JobsController);
  }
}
