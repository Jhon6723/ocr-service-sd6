import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { validatePort } from './shared/config/env.validation';

async function bootstrap(): Promise<void> {
  const port = validatePort(process.env.PORT);
  const app = await NestFactory.create(AppModule);

  await app.listen(port);
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
