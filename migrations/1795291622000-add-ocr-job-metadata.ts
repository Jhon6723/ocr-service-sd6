import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Persists the opaque document metadata block (ADR-0015) on ocr_job so the
 * Worker can emit it back in the enriched OcrCompleted event. The block is
 * transported opaquely from the legacy plugin through the ACL; nullable so
 * jobs created without metadata keep working.
 */
export class AddOcrJobMetadata1795291622000 implements MigrationInterface {
  name = 'AddOcrJobMetadata1795291622000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "ocr_job"
        ADD COLUMN "metadata" jsonb
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "ocr_job"
        DROP COLUMN "metadata"
    `);
  }
}
