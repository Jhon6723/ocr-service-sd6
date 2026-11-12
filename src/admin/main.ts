import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AdminModule } from './admin.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AdminModule, {
    logger: false,
  });
  const command = process.argv[2];

  try {
    if (!command) {
      console.error('Usage: npm run admin -- <command>');
      process.exitCode = 1;
      return;
    }

    console.error(`Administrative command "${command}" is not implemented in this scaffold.`);
    process.exitCode = 1;
  } finally {
    await app.close();
  }
}

void bootstrap();
