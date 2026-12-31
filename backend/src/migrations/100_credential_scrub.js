#!/usr/bin/env node
/**
 * Data migration 100: one-time scrub of legacy literal credentials stored in
 * repo profile and profile-validation rows (fg-39 D15 / fg-168 FR3/FR4).
 *
 * Read-time redaction already prevents members from seeing legacy secrets.
 * This migration rewrites stored JSONB/TEXT snapshots using the same
 * redaction utilities so secrets no longer remain at rest. It preserves
 * profile_hash, versions, statuses, timestamps and all non-secret fields so
 * existing validation evidence keeps its meaning.
 *
 * The scrub is idempotent and batched in per-batch transactions. A crash
 * leaves already-scrubbed rows valid; rerunning finishes the remaining rows.
 * Because raw secrets are intentionally destroyed, rollback is not possible
 * from the database alone; restore a pre-migration backup if the raw values
 * are required. Only counts are logged, never row content.
 */
const { Pool } = require('pg');
const { isDeepStrictEqual } = require('util');
const {
  redactProfile,
  redactResult,
  redactText,
} = require('../utils/repoProfileRedaction');

const DEFAULT_BATCH_SIZE = 100;

/**
 * Compute the scrubbed profile update for a repo_profiles row, or null when
 * the row is already clean.
 */
function scrubProfileRow(row) {
  if (!row || typeof row !== 'object') return null;
  const profile = redactProfile(row.profile);
  if (isDeepStrictEqual(profile, row.profile)) return null;
  return { profile };
}

/**
 * Compute the scrubbed validation update for a repo_profile_validations row,
 * or null when profile, result and error are already clean.
 */
function scrubValidationRow(row) {
  if (!row || typeof row !== 'object') return null;
  const updates = {};
  if (row.profile !== undefined) {
    const profile = redactProfile(row.profile);
    if (!isDeepStrictEqual(profile, row.profile)) updates.profile = profile;
  }
  if (row.result !== undefined) {
    const result = redactResult(row.result);
    if (!isDeepStrictEqual(result, row.result)) updates.result = result;
  }
  if (typeof row.error === 'string') {
    const error = redactText(row.error);
    if (error !== row.error) updates.error = error;
  }
  return Object.keys(updates).length > 0 ? updates : null;
}

const SCRUB_TARGETS = [
  {
    table: 'repo_profiles',
    columns: ['profile'],
    types: { profile: 'jsonb' },
    compute: scrubProfileRow,
  },
  {
    table: 'repo_profile_validations',
    columns: ['profile', 'result', 'error'],
    types: { profile: 'jsonb', result: 'jsonb', error: 'text' },
    compute: scrubValidationRow,
  },
];

function emptyStats() {
  const stats = {};
  for (const target of SCRUB_TARGETS) {
    stats[target.table] = { scanned: 0, scrubbed: 0 };
  }
  return stats;
}

function formatScrubStats(stats) {
  return Object.entries(stats)
    .map(([table, counts]) => `${table}: scanned=${counts.scanned} scrubbed=${counts.scrubbed}`)
    .join('; ');
}

async function scrubTarget(pool, target, { batchSize, log, stats }) {
  let lastId = null;
  for (;;) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const params = [];
      let where = '';
      if (lastId !== null) {
        params.push(lastId);
        where = 'WHERE id > $1';
      }
      params.push(batchSize);
      const selected = await client.query(
        `SELECT id, ${target.columns.join(', ')}
         FROM ${target.table}
         ${where}
         ORDER BY id
         LIMIT $${params.length}
         FOR UPDATE`,
        params
      );
      const rows = selected.rows || [];
      if (rows.length === 0) {
        await client.query('COMMIT');
        break;
      }

      let scrubbed = 0;
      for (const row of rows) {
        const updates = target.compute(row);
        if (!updates) continue;
        const keys = Object.keys(updates);
        const setClauses = keys.map((key, index) => {
          const cast = target.types[key] === 'jsonb' ? '::jsonb' : '';
          return `${key} = $${index + 1}${cast}`;
        });
        const values = keys.map((key) => (
          target.types[key] === 'jsonb' ? JSON.stringify(updates[key]) : updates[key]
        ));
        values.push(row.id);
        await client.query(
          `UPDATE ${target.table} SET ${setClauses.join(', ')}
           WHERE id = $${keys.length + 1}`,
          values
        );
        scrubbed += 1;
      }

      await client.query('COMMIT');
      stats[target.table].scanned += rows.length;
      stats[target.table].scrubbed += scrubbed;
      lastId = rows[rows.length - 1].id;
      if (scrubbed > 0) {
        log(`fg-168 credential scrub: ${target.table} batch scanned=${rows.length} scrubbed=${scrubbed}`);
      }
      if (rows.length < batchSize) break;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}

/**
 * Scrub every repo profile and validation row. Safe on empty/clean databases
 * and idempotent: a second run scrubs zero rows.
 */
async function scrubRepoProfileCredentials(pool, {
  batchSize = DEFAULT_BATCH_SIZE,
  log = console.log,
} = {}) {
  const size = Number(batchSize);
  if (!Number.isInteger(size) || size < 1) {
    throw new Error('batchSize must be a positive integer');
  }
  const stats = emptyStats();
  for (const target of SCRUB_TARGETS) {
    await scrubTarget(pool, target, { batchSize: size, log, stats });
  }
  return stats;
}

async function main() {
  require('dotenv').config();
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    family: 4,
  });
  try {
    const stats = await scrubRepoProfileCredentials(pool);
    console.log(`fg-168 credential scrub complete: ${formatScrubStats(stats)}`);
  } finally {
    await pool.end().catch(() => {});
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`fg-168 credential scrub failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  DEFAULT_BATCH_SIZE,
  SCRUB_TARGETS,
  scrubProfileRow,
  scrubValidationRow,
  scrubRepoProfileCredentials,
  formatScrubStats,
  main,
};
