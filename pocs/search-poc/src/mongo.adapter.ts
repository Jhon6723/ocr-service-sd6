import { OnModuleDestroy } from '@nestjs/common';
import { Collection, Db, MongoClient } from 'mongodb';
import { computeSemanticEmbedding, cosineSimilarity, mapEventToSearchDocument } from './dataset';
import {
  OcrCompletedEvent,
  SearchDocumentRecord,
  SearchHitItem,
  SearchMode,
  SearchQueryParams,
  SearchResponseDto,
  SuggestResponseDto,
} from './types';

export class MongoSearchAdapter implements OnModuleDestroy {
  private client: MongoClient | null = null;
  private db: Db | null = null;
  private collection: Collection<SearchDocumentRecord> | null = null;

  constructor(
    private readonly uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27018',
    private readonly dbName = 'paperless_search_poc',
  ) {}

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  async connect(): Promise<void> {
    if (!this.client) {
      this.client = new MongoClient(this.uri);
      await this.client.connect();
      this.db = this.client.db(this.dbName);
      this.collection = this.db.collection<SearchDocumentRecord>('documents');
    }
  }

  async close(): Promise<void> {
    if (this.client) {
      await this.client.close();
      this.client = null;
      this.db = null;
      this.collection = null;
    }
  }

  private get col(): Collection<SearchDocumentRecord> {
    if (!this.collection) {
      throw new Error('MongoSearchAdapter not connected');
    }
    return this.collection;
  }

  async resetAndCreateIndexes(): Promise<void> {
    await this.connect();
    await this.col.deleteMany({});
    await this.col.dropIndexes().catch(() => undefined);

    await this.col.createIndex({ document_id: 1 }, { unique: true, name: 'idx_unique_document_id' });
    await this.col.createIndex(
      { title: 'text', content: 'text' },
      {
        default_language: 'spanish',
        language_override: 'mongo_text_lang',
        weights: { title: 3, content: 1 },
        name: 'idx_spanish_fulltext',
      },
    );
    await this.col.createIndex({ document_type: 1, created_at: -1 }, { name: 'idx_type_date' });
    await this.col.createIndex({ correspondent: 1 }, { name: 'idx_correspondent' });
    await this.col.createIndex({ tags: 1 }, { name: 'idx_tags' });
  }

  async indexEventIdempotent(event: OcrCompletedEvent): Promise<void> {
    await this.connect();
    const doc = mapEventToSearchDocument(event);
    await this.col.updateOne(
      { document_id: doc.document_id },
      { $set: doc },
      { upsert: true },
    );
  }

  async bulkIndexEvents(events: OcrCompletedEvent[]): Promise<{ took_ms: number; count: number }> {
    await this.connect();
    const start = performance.now();
    const ops = events.map((event) => {
      const doc = mapEventToSearchDocument(event);
      return {
        updateOne: {
          filter: { document_id: doc.document_id },
          update: { $set: doc },
          upsert: true,
        },
      };
    });
    await this.col.bulkWrite(ops, { ordered: false });
    const took_ms = Number((performance.now() - start).toFixed(2));
    const count = await this.countDocuments();
    return { took_ms, count };
  }

  async countDocuments(): Promise<number> {
    await this.connect();
    return this.col.countDocuments();
  }

  /**
   * MongoDB does not provide native search snippet highlighting in Community Edition.
   * The application must pull the full text and build <mark> snippets in CPU.
   */
  private buildManualHighlight(content: string, query: string): string[] {
    const terms = query
      .trim()
      .split(/\s+/)
      .filter((t) => t.length >= 3)
      .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (terms.length === 0) {
      return [content.slice(0, 140) + '...'];
    }
    const regex = new RegExp(`(${terms.join('|')})`, 'gi');
    const highlighted = content.replace(regex, '<mark>$1</mark>');
    return [highlighted.slice(0, 180) + '...'];
  }

  async search(params: SearchQueryParams): Promise<SearchResponseDto> {
    await this.connect();
    const start = performance.now();
    const q = (params.q || '').trim();
    const mode: SearchMode = params.mode || 'fulltext';
    const page = Math.max(1, Number(params.page || 1));
    const page_size = Math.min(50, Math.max(1, Number(params.page_size || 10)));
    const skip = (page - 1) * page_size;

    const filter: Record<string, any> = {};
    if (params.document_type) filter.document_type = params.document_type;
    if (params.correspondent) filter.correspondent = params.correspondent;
    if (params.tag) filter.tags = params.tag;
    if (params.date_from || params.date_to) {
      filter.created_at = {};
      if (params.date_from) filter.created_at.$gte = params.date_from;
      if (params.date_to) filter.created_at.$lte = params.date_to;
    }

    if ((mode === 'semantic' || mode === 'hybrid') && q) {
      const queryVec = computeSemanticEmbedding(q);
      const candidates = await this.col.find(filter).toArray();
      const scored = candidates
        .map((doc) => {
          const semScore = cosineSimilarity(queryVec, doc.embedding);
          return { doc, score: semScore };
        })
        .sort((a, b) => b.score - a.score);

      const pageSlice = scored.slice(skip, skip + page_size);
      const took_ms = Number((performance.now() - start).toFixed(2));
      return {
        engine: 'mongodb',
        mode,
        query: q,
        total: scored.length,
        page,
        page_size,
        took_ms,
        items: pageSlice.map(({ doc, score }) => ({
          document_id: doc.document_id,
          job_id: doc.job_id,
          title: doc.title,
          correspondent: doc.correspondent,
          document_type: doc.document_type,
          tags: doc.tags,
          page_count: doc.page_count,
          created_at: doc.created_at,
          score: Number(score.toFixed(4)),
          highlights: this.buildManualHighlight(doc.content, q),
        })),
      };
    }

    if (q) {
      filter.$text = { $search: q };
    }

    const total = await this.col.countDocuments(filter);
    const cursor = q
      ? this.col
          .find(filter, { projection: { score: { $meta: 'textScore' } } })
          .sort({ score: { $meta: 'textScore' } })
          .skip(skip)
          .limit(page_size)
      : this.col.find(filter).sort({ created_at: -1 }).skip(skip).limit(page_size);

    const docs = await cursor.toArray();
    const took_ms = Number((performance.now() - start).toFixed(2));

    const items: SearchHitItem[] = docs.map((d: any) => ({
      document_id: d.document_id,
      job_id: d.job_id,
      title: d.title,
      correspondent: d.correspondent,
      document_type: d.document_type,
      tags: d.tags,
      page_count: d.page_count,
      created_at: d.created_at,
      score: Number((d.score || 1).toFixed(4)),
      highlights: this.buildManualHighlight(d.content, q),
    }));

    return {
      engine: 'mongodb',
      mode,
      query: q,
      total,
      page,
      page_size,
      took_ms,
      items,
    };
  }

  async suggest(prefix: string, limit = 5): Promise<SuggestResponseDto> {
    await this.connect();
    const start = performance.now();
    const cleanPrefix = prefix.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const docs = await this.col
      .find({ title: { $regex: cleanPrefix, $options: 'i' } })
      .limit(limit)
      .toArray();
    const took_ms = Number((performance.now() - start).toFixed(2));

    return {
      engine: 'mongodb',
      prefix: prefix.trim(),
      took_ms,
      suggestions: docs.map((d) => ({
        text: d.title,
        document_id: d.document_id,
        document_type: d.document_type,
        score: 1.0,
      })),
    };
  }
}
