import 'reflect-metadata';
import { join } from 'node:path';
import { DataSource } from 'typeorm';

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error('DATABASE_URL is required to run migrations');
}

const isCompiled = __filename.endsWith('.js');
const migrationsDirectory = isCompiled
  ? join(__dirname, '..', '..', 'migrations')
  : join(__dirname, '..', '..', '..', 'migrations');

export const AppDataSource = new DataSource({
  type: 'postgres',
  url: databaseUrl,
  entities: [],
  migrations: [join(migrationsDirectory, isCompiled ? '*.js' : '*.ts')],
  synchronize: false,
  migrationsRun: false,
});
