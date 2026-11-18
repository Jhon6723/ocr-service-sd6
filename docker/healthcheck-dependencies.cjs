const { Client } = require('pg');
const amqp = require('amqplib');

const TIMEOUT_MS = 3000;

function withTimeout(promise, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${TIMEOUT_MS}ms`)), TIMEOUT_MS);
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function checkPostgres() {
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: TIMEOUT_MS,
  });

  try {
    await withTimeout(client.connect(), 'PostgreSQL connection');
    await withTimeout(client.query('SELECT 1'), 'PostgreSQL query');
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function checkRabbitMq() {
  let connection;

  try {
    connection = await withTimeout(amqp.connect(process.env.RABBITMQ_URL), 'RabbitMQ connection');
  } finally {
    if (connection) {
      await connection.close().catch(() => undefined);
    }
  }
}

Promise.all([checkPostgres(), checkRabbitMq()])
  .catch((error) => {
    console.error(`Dependency healthcheck failed: ${error.message}`);
    process.exitCode = 1;
  });
