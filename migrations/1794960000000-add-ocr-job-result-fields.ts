import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Persists the result payload and failure message of ocr_job so GET
 * /v1/ocr/jobs/{id}/result survives restarts and the ACL can translate a
 * succeeded job back to the legacy response. Complements the schema created
 * in #44, which stored only result_ref.
 */
export class AddOcrJobResultFields1794960000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "ocr_job"
        ADD COLUMN "result_text" text,
        ADD COLUMN "result_page_count" integer,
        ADD COLUMN "result_warnings" jsonb,
        ADD COLUMN "error_message" text
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "ocr_job"
        DROP COLUMN "result_text",
        DROP COLUMN "result_page_count",
        DROP COLUMN "result_warnings",
        DROP COLUMN "error_message"
    `);
  }
}
