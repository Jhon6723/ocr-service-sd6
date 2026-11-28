import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddOutboxTraceContext1795291623000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "outbox_message" ADD COLUMN "trace_context" jsonb',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "outbox_message" DROP COLUMN "trace_context"',
    );
  }
}
