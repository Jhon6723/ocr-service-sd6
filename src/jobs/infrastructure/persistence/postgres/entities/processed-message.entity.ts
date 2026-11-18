import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'processed_message' })
export class ProcessedMessageEntity {
  @PrimaryColumn({ name: 'message_id', type: 'text' })
  messageId!: string;

  @Column({ name: 'job_id', type: 'uuid' })
  jobId!: string;

  @Column({ name: 'processed_at', type: 'timestamptz' })
  processedAt!: Date;
}
