import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { SearchPocAppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(SearchPocAppModule);
  const port = Number(process.env.PORT || 3020);
  await app.listen(port);
  console.log(`Search PoC API listening on http://localhost:${port}`);
}

bootstrap();
