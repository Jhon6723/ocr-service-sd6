import 'reflect-metadata';
import { join } from 'node:path';
import { DataSource } from 'typeorm';

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error('DATABASE_URL is required to run migrations');
}

export const AppDataSource = new DataSource({
  type: 'postgres',
  url: databaseUrl,
  entities: [],
  migrations: [join(__dirname, '..', '..', '..', 'migrations', '*.{ts,js}')],
  synchronize: false,
  migrationsRun: false,
});
