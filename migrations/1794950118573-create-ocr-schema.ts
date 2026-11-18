import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateOcrSchema1794950118573 implements MigrationInterface {
  name = 'CreateOcrSchema1794950118573';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "ocr_job" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "artifact_ref" text NOT NULL,
        "result_ref" text,
        "status" text NOT NULL,
        "attempts" integer NOT NULL DEFAULT 0,
        "error_code" text,
        "options" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "external_reference" text,
        "correlation_id" text NOT NULL,
        "heartbeat_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ocr_job_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "ocr_job_status_check" CHECK (
          "status" IN ('PENDING', 'QUEUED', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'DEAD_LETTERED')
        )
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "outbox_message" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "aggregate_id" uuid NOT NULL,
        "event_type" text NOT NULL,
        "payload" jsonb NOT NULL,
        "status" text NOT NULL DEFAULT 'PENDING',
        "attempts" integer NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "published_at" timestamptz,
        CONSTRAINT "outbox_message_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "outbox_message_aggregate_id_fkey" FOREIGN KEY ("aggregate_id")
          REFERENCES "ocr_job" ("id"),
        CONSTRAINT "outbox_message_event_type_check" CHECK (
          "event_type" IN ('JobQueued', 'OcrCompleted')
        ),
        CONSTRAINT "outbox_message_status_check" CHECK (
          "status" IN ('PENDING', 'PUBLISHED', 'FAILED')
        )
      )
    `);

    await queryRunner.query(`
      CREATE INDEX "outbox_message_pending_created_at_idx"
        ON "outbox_message" ("created_at")
        WHERE "status" = 'PENDING'
    `);

    await queryRunner.query(`
      CREATE TABLE "processed_message" (
        "message_id" text NOT NULL,
        "job_id" uuid NOT NULL,
        "processed_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "processed_message_pkey" PRIMARY KEY ("message_id"),
        CONSTRAINT "processed_message_job_id_fkey" FOREIGN KEY ("job_id")
          REFERENCES "ocr_job" ("id")
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE "processed_message"');
    await queryRunner.query('DROP TABLE "outbox_message"');
    await queryRunner.query('DROP TABLE "ocr_job"');
  }
}
