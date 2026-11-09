import { generateSampleOcrEvents } from './dataset';
import { ElasticsearchSearchAdapter } from './elastic.adapter';
import { MongoSearchAdapter } from './mongo.adapter';

async function main() {
  const es = new ElasticsearchSearchAdapter();
  const mongo = new MongoSearchAdapter();

  console.log('=== PoC Lab E.6: Database per Service (Elasticsearch 8 vs MongoDB 7) ===\n');

  const events = generateSampleOcrEvents(75);
  console.log(`Generated ${events.length} OcrCompleted events across 5 Spanish document categories.`);

  await es.resetAndCreateIndex();
  await mongo.resetAndCreateIndexes();

  const esBulk = await es.bulkIndexEvents(events, true);
  const mongoBulk = await mongo.bulkIndexEvents(events);

  console.log(`\n[1] Bulk Indexing (75 documents):`);
  console.log(`  - Elasticsearch: ${esBulk.count} indexed in ${esBulk.took_ms} ms`);
  console.log(`  - MongoDB:       ${mongoBulk.count} indexed in ${mongoBulk.took_ms} ms`);

  // Idempotency check: re-send first 5 events (simulating RabbitMQ at-least-once redelivery)
  for (const duplicateEvent of events.slice(0, 5)) {
    await es.indexEventIdempotent(duplicateEvent, true);
    await mongo.indexEventIdempotent(duplicateEvent);
  }
  const esCountAfterDup = await es.countDocuments();
  const mongoCountAfterDup = await mongo.countDocuments();
  console.log(`\n[2] Idempotency Check (re-delivering 5 duplicate OcrCompleted events):`);
  console.log(`  - Elasticsearch document count: ${esCountAfterDup} (expected 75)`);
  console.log(`  - MongoDB document count:       ${mongoCountAfterDup} (expected 75)`);

  // Query 1: Full-text search in Spanish + Highlighting
  const q1 = 'retención impuestos instancias almacenamiento';
  const esQ1 = await es.search({ q: q1, mode: 'fulltext', page_size: 3 });
  const mongoQ1 = await mongo.search({ q: q1, mode: 'fulltext', page_size: 3 });

  console.log(`\n[3] Query 1 — Full-text + Highlighting ("${q1}"):`);
  console.log(
    `  - Elasticsearch (${esQ1.took_ms} ms, hits=${esQ1.total}): top="${esQ1.items[0]?.title}" (score=${esQ1.items[0]?.score})`,
  );
  console.log(`    Highlight ES: ${esQ1.items[0]?.highlights[0]}`);
  console.log(
    `  - MongoDB       (${mongoQ1.took_ms} ms, hits=${mongoQ1.total}): top="${mongoQ1.items[0]?.title}" (score=${mongoQ1.items[0]?.score})`,
  );
  console.log(`    Highlight Mongo (manual regex): ${mongoQ1.items[0]?.highlights[0]}`);

  // Query 2: Full-text + Metadata Filters (document_type + date_from)
  const q2 = {
    q: 'incumplimiento penalidad canon',
    mode: 'fulltext' as const,
    document_type: 'contrato',
    date_from: '2026-04-01T00:00:00.000Z',
    page_size: 5,
  };
  const esQ2 = await es.search(q2);
  const mongoQ2 = await mongo.search(q2);
  console.log(
    `\n[4] Query 2 — Full-text + Filters (document_type="contrato", date_from="2026-04-01"):`,
  );
  console.log(`  - Elasticsearch (${esQ2.took_ms} ms): ${esQ2.total} matching documents`);
  console.log(`  - MongoDB       (${mongoQ2.took_ms} ms): ${mongoQ2.total} matching documents`);

  // Query 3: Semantic Vector Search (kNN cosine similarity)
  const semanticQuery = 'gastos de servidores cloud y hosting en la nube';
  const esQ3 = await es.search({ q: semanticQuery, mode: 'semantic', page_size: 3 });
  const mongoQ3 = await mongo.search({ q: semanticQuery, mode: 'semantic', page_size: 3 });
  console.log(`\n[5] Query 3 — Semantic Vector Search (kNN cosine: "${semanticQuery}"):`);
  console.log(
    `  - Elasticsearch native HNSW kNN (${esQ3.took_ms} ms): top="${esQ3.items[0]?.title}" [type=${esQ3.items[0]?.document_type}, score=${esQ3.items[0]?.score}]`,
  );
  console.log(
    `  - MongoDB in-memory cosine scan (${mongoQ3.took_ms} ms): top="${mongoQ3.items[0]?.title}" [type=${mongoQ3.items[0]?.document_type}, score=${mongoQ3.items[0]?.score}]`,
  );

  // Query 4: Autocomplete / Suggest (/v1/suggest)
  const prefix = 'Poliza colectiva';
  const esSug = await es.suggest(prefix, 3);
  const mongoSug = await mongo.suggest(prefix, 3);
  console.log(`\n[6] Query 4 — Autocomplete Suggest (prefix="${prefix}"):`);
  console.log(
    `  - Elasticsearch Completion Suggester (${esSug.took_ms} ms): ${esSug.suggestions.length} suggestions -> "${esSug.suggestions[0]?.text}"`,
  );
  console.log(
    `  - MongoDB Regex Scan                 (${mongoSug.took_ms} ms): ${mongoSug.suggestions.length} suggestions -> "${mongoSug.suggestions[0]?.text}"`,
  );

  await mongo.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
