import { computeSemanticEmbedding, EMBEDDING_DIMS, mapEventToSearchDocument } from './dataset';
import {
  OcrCompletedEvent,
  SearchHitItem,
  SearchMode,
  SearchQueryParams,
  SearchResponseDto,
  SuggestResponseDto,
} from './types';

export const ES_INDEX_NAME = 'paperless_documents_v1';

export class ElasticsearchSearchAdapter {
  constructor(private readonly baseUrl = process.env.ELASTICSEARCH_URL || 'http://127.0.0.1:9200') {}

  private async request<T = any>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers || {}),
      },
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Elasticsearch HTTP ${res.status} on ${path}: ${body}`);
    }
    return (await res.json()) as T;
  }

  async resetAndCreateIndex(): Promise<void> {
    await this.request('/_cluster/settings', {
      method: 'PUT',
      body: JSON.stringify({
        persistent: {
          'cluster.routing.allocation.disk.threshold_enabled': false,
        },
      }),
    });
    const headRes = await fetch(`${this.baseUrl}/${ES_INDEX_NAME}`, { method: 'HEAD' });
    if (headRes.ok) {
      await this.request(`/${ES_INDEX_NAME}`, { method: 'DELETE' });
    }

    await this.request(`/${ES_INDEX_NAME}`, {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          number_of_shards: 1,
          number_of_replicas: 0,
          refresh_interval: '1s',
          analysis: {
            analyzer: {
              spanish_custom: {
                type: 'spanish',
              },
            },
          },
        },
        mappings: {
          properties: {
            document_id: { type: 'keyword' },
            job_id: { type: 'keyword' },
            last_event_id: { type: 'keyword' },
            title: {
              type: 'text',
              analyzer: 'spanish_custom',
              fields: {
                raw: { type: 'keyword' },
              },
            },
            title_suggest: {
              type: 'completion',
              analyzer: 'simple',
            },
            content: {
              type: 'text',
              analyzer: 'spanish_custom',
            },
            correspondent: { type: 'keyword' },
            document_type: { type: 'keyword' },
            tags: { type: 'keyword' },
            language: { type: 'keyword' },
            page_count: { type: 'integer' },
            result_ref: { type: 'keyword', index: false },
            created_at: { type: 'date' },
            indexed_at: { type: 'date' },
            embedding: {
              type: 'dense_vector',
              dims: EMBEDDING_DIMS,
              index: true,
              similarity: 'cosine',
            },
          },
        },
      }),
    });
  }

  async indexEventIdempotent(event: OcrCompletedEvent, refresh = false): Promise<void> {
    const doc = mapEventToSearchDocument(event);
    const body = {
      ...doc,
      title_suggest: {
        input: [doc.title, `${doc.document_type} ${doc.correspondent}`],
        weight: Math.max(1, 20 - (doc.page_count % 10)),
      },
    };
    const qs = refresh ? '?refresh=true' : '';
    await this.request(`/${ES_INDEX_NAME}/_doc/${encodeURIComponent(doc.document_id)}${qs}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  async bulkIndexEvents(events: OcrCompletedEvent[], refresh = true): Promise<{ took_ms: number; count: number }> {
    const start = performance.now();
    const lines: string[] = [];
    for (const event of events) {
      const doc = mapEventToSearchDocument(event);
      lines.push(JSON.stringify({ index: { _index: ES_INDEX_NAME, _id: doc.document_id } }));
      lines.push(
        JSON.stringify({
          ...doc,
          title_suggest: {
            input: [doc.title, `${doc.document_type} ${doc.correspondent}`],
            weight: Math.max(1, 20 - (doc.page_count % 10)),
          },
        }),
      );
    }
    const qs = refresh ? '?refresh=true' : '';
    await fetch(`${this.baseUrl}/_bulk${qs}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-ndjson' },
      body: lines.join('\n') + '\n',
    });
    const took_ms = Number((performance.now() - start).toFixed(2));
    const count = await this.countDocuments();
    return { took_ms, count };
  }

  async countDocuments(): Promise<number> {
    const res = await this.request<{ count: number }>(`/${ES_INDEX_NAME}/_count`);
    return res.count;
  }

  async search(params: SearchQueryParams): Promise<SearchResponseDto> {
    const start = performance.now();
    const q = (params.q || '').trim();
    const mode: SearchMode = params.mode || 'fulltext';
    const page = Math.max(1, Number(params.page || 1));
    const page_size = Math.min(50, Math.max(1, Number(params.page_size || 10)));
    const from = (page - 1) * page_size;

    const filterClauses: any[] = [];
    if (params.document_type) {
      filterClauses.push({ term: { document_type: params.document_type } });
    }
    if (params.correspondent) {
      filterClauses.push({ term: { correspondent: params.correspondent } });
    }
    if (params.tag) {
      filterClauses.push({ term: { tags: params.tag } });
    }
    if (params.date_from || params.date_to) {
      const range: Record<string, string> = {};
      if (params.date_from) range.gte = params.date_from;
      if (params.date_to) range.lte = params.date_to;
      filterClauses.push({ range: { created_at: range } });
    }

    const esBody: Record<string, any> = {
      from,
      size: page_size,
      track_total_hits: true,
      highlight: {
        pre_tags: ['<mark>'],
        post_tags: ['</mark>'],
        fields: {
          title: { number_of_fragments: 1 },
          content: { fragment_size: 160, number_of_fragments: 2 },
        },
      },
    };

    if (mode === 'semantic' && q) {
      const queryVector = computeSemanticEmbedding(q);
      esBody.knn = {
        field: 'embedding',
        query_vector: queryVector,
        k: Math.max(10, page_size),
        num_candidates: 50,
        ...(filterClauses.length > 0 ? { filter: filterClauses } : {}),
      };
    } else if (mode === 'hybrid' && q) {
      const queryVector = computeSemanticEmbedding(q);
      esBody.query = {
        bool: {
          should: [
            {
              multi_match: {
                query: q,
                fields: ['title^3', 'content'],
                fuzziness: 'AUTO',
              },
            },
          ],
          filter: filterClauses,
        },
      };
      esBody.knn = {
        field: 'embedding',
        query_vector: queryVector,
        k: Math.max(10, page_size),
        num_candidates: 50,
        boost: 0.6,
        ...(filterClauses.length > 0 ? { filter: filterClauses } : {}),
      };
    } else {
      esBody.query = {
        bool: {
          must: q
            ? [
                {
                  multi_match: {
                    query: q,
                    fields: ['title^3', 'content'],
                    fuzziness: 'AUTO',
                  },
                },
              ]
            : [{ match_all: {} }],
          filter: filterClauses,
        },
      };
    }

    const res = await this.request<any>(`/${ES_INDEX_NAME}/_search`, {
      method: 'POST',
      body: JSON.stringify(esBody),
    });

    const took_ms = Number((performance.now() - start).toFixed(2));
    const hits: any[] = res.hits?.hits || [];
    const items: SearchHitItem[] = hits.map((h) => {
      const src = h._source;
      const highlights: string[] = [
        ...(h.highlight?.title || []),
        ...(h.highlight?.content || []),
      ];
      return {
        document_id: src.document_id,
        job_id: src.job_id,
        title: src.title,
        correspondent: src.correspondent,
        document_type: src.document_type,
        tags: src.tags,
        page_count: src.page_count,
        created_at: src.created_at,
        score: Number((h._score || 0).toFixed(4)),
        highlights: highlights.length > 0 ? highlights : [src.content.slice(0, 140) + '...'],
      };
    });

    return {
      engine: 'elasticsearch',
      mode,
      query: q,
      total: res.hits?.total?.value ?? items.length,
      page,
      page_size,
      took_ms,
      items,
    };
  }

  async suggest(prefix: string, limit = 5): Promise<SuggestResponseDto> {
    const start = performance.now();
    const cleanPrefix = prefix.trim();
    const res = await this.request<any>(`/${ES_INDEX_NAME}/_search`, {
      method: 'POST',
      body: JSON.stringify({
        size: 0,
        _source: ['document_id', 'title', 'document_type'],
        suggest: {
          title_suggester: {
            prefix: cleanPrefix,
            completion: {
              field: 'title_suggest',
              size: limit,
              skip_duplicates: true,
              fuzzy: {
                fuzziness: 1,
              },
            },
          },
        },
      }),
    });

    const took_ms = Number((performance.now() - start).toFixed(2));
    const options: any[] = res.suggest?.title_suggester?.[0]?.options || [];
    return {
      engine: 'elasticsearch',
      prefix: cleanPrefix,
      took_ms,
      suggestions: options.map((opt) => ({
        text: opt._source?.title || opt.text,
        document_id: opt._source?.document_id || '',
        document_type: opt._source?.document_type || '',
        score: Number((opt._score || 0).toFixed(2)),
      })),
    };
  }
}
