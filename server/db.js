import { Pool } from 'pg';
import { scryptSync, randomBytes } from 'node:crypto';
import { schema } from './schema.js';

let pool;
let initialized;

export function getPool() {
  if (!process.env.DATABASE_URL) {
    const error = new Error('The hosted database is not configured. Add DATABASE_URL in Vercel project settings.');
    error.status = 503;
    throw error;
  }
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: true },
      max: 2,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000,
    });
  }
  return pool;
}

export async function initializeDatabase() {
  if (!initialized) {
    initialized = (async () => {
      const db = getPool();
      const client = await db.connect();
      const lockKey = 672030191;
      try {
        await client.query('SELECT pg_advisory_lock($1)', [lockKey]);
        try {
          await client.query(schema);
          const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
          const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
          if (!!email !== !!password) {
            throw new Error('Set both BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD, or remove both.');
          }
          if (email && password) {
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('BOOTSTRAP_ADMIN_EMAIL must be a valid email address.');
            const { rows } = await client.query('SELECT 1 FROM admins LIMIT 1');
            if (!rows.length) {
              if (password.length < 12 || password.length > 200) {
                throw new Error('BOOTSTRAP_ADMIN_PASSWORD must be 12–200 characters.');
              }
              const salt = randomBytes(16);
              const hash = scryptSync(password, salt, 64);
              const passwordHash = `${salt.toString('hex')}:${hash.toString('hex')}`;
              await client.query(
                'INSERT INTO admins (email, password_hash) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING',
                [email, passwordHash],
              );
            }
          }
        } finally {
          await client.query('SELECT pg_advisory_unlock($1)', [lockKey]);
        }
      } finally {
        client.release();
      }
    })().catch((error) => {
      initialized = undefined;
      throw error;
    });
  }
  await initialized;
  return getPool();
}
