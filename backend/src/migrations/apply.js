require('dotenv').config();
const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

const SQL_FILES = [
  path.join(__dirname, './001_create_tables.sql'),
  path.join(__dirname, './002_agents_schema.sql'),
  path.join(__dirname, './003_role_system.sql'),
  path.join(__dirname, './004_persistence_layer.sql'),
  path.join(__dirname, './005_permission_system.sql'),
  path.join(__dirname, './006_ticket_comments.sql'),
  path.join(__dirname, './007_project_repos.sql'),
  path.join(__dirname, './008_ticket_repo_fields.sql'),
  path.join(__dirname, './009_project_providers.sql'),
  path.join(__dirname, './010_project_credentials.sql'),
  path.join(__dirname, './013_usage_logs.sql'),
  path.join(__dirname, './014_project_billing.sql'),
  path.join(__dirname, './011_ticket_ownership.sql'),
  path.join(__dirname, './012_agent_users.sql'),
  path.join(__dirname, './015_shared_agent_memory.sql'),
  path.join(__dirname, './016_ticket_planning.sql'),
  path.join(__dirname, './017_agent_memory_fallback.sql'),
  path.join(__dirname, './018_ticket_phases.sql'),
  path.join(__dirname, './020_provider_configs.sql'),
  path.join(__dirname, './021_agent_heartbeats.sql'),
  path.join(__dirname, './022_review_diffs.sql'),
  path.join(__dirname, './023_environments.sql'),
  path.join(__dirname, './024_deployments.sql'),
  path.join(__dirname, './025_milestones.sql'),
  path.join(__dirname, './026_ticket_milestone_fields.sql'),
  path.join(__dirname, './027_compute_nodes.sql'),
  path.join(__dirname, './028_routing_rules.sql'),
  path.join(__dirname, './029_provider_config_api_key.sql'),
  path.join(__dirname, './030_uuid_to_bigint_fk.sql'),
  path.join(__dirname, './031_expand_credential_types.sql'),
  path.join(__dirname, './031_unify_providers.sql'),
  path.join(__dirname, './032_add_locked_until_to_users.sql'),
  path.join(__dirname, './033_add_api_key_expiry_to_agents.sql'),
  path.join(__dirname, './034_create_ip_whitelist_table.sql'),
  path.join(__dirname, './035_global_providers.sql'),
  path.join(__dirname, './036_fix_usage_logs_fk.sql'),
    path.join(__dirname, './038_planning_usage_columns.sql'),
    path.join(__dirname, './039_create_csp_violations.sql'),
    path.join(__dirname, './040_telemetry_events.sql'),
    path.join(__dirname, './041_add_project_id_to_providers.sql'),
    path.join(__dirname, './042_csp_permissions.sql'),
    path.join(__dirname, './043_make_access_token_nullable.sql'),
    path.join(__dirname, './044_allow_critical_priority.sql'),
    path.join(__dirname, './045_harness_runs.sql'),
  path.join(__dirname, './046_harness_run_reconciliation.sql'),
  path.join(__dirname, './047_harness_checkpoint_publish_evidence.sql'),
  path.join(__dirname, './048_ticket_assigned_agent_fk.sql'),
  path.join(__dirname, './049_project_github_installations.sql'),
  path.join(__dirname, './050_repo_profiles.sql'),
  path.join(__dirname, './051_harness_events.sql'),
  path.join(__dirname, './052_harness_budgets.sql'),
  path.join(__dirname, './053_harness_privacy.sql'),
  path.join(__dirname, './054_agent_revoke_project_admin.sql'),
  path.join(__dirname, './055_agent_enrollment.sql'),
  path.join(__dirname, './056_agent_fleet.sql'),
  path.join(__dirname, './058_provider_registry_events.sql'),
  path.join(__dirname, './059_harness_runtime_ownership.sql'),
  path.join(__dirname, './060_ticket_questions_notifications.sql'),
  path.join(__dirname, './061_ticket_readiness.sql'),
  path.join(__dirname, './062_ticket_review_attempts.sql'),
  path.join(__dirname, './063_git_provider.sql'),
  path.join(__dirname, './064_ticket_fix_requests.sql'),
  path.join(__dirname, './065_repo_profile_single_draft.sql'),
  path.join(__dirname, './066_harness_run_fix_purpose.sql'),
  path.join(__dirname, './067_repo_profile_events.sql'),
  path.join(__dirname, './068_project_base_branch.sql'),
  path.join(__dirname, './069_git_webhooks.sql'),
  path.join(__dirname, './070_merge_queue.sql'),
  path.join(__dirname, './071_git_webhook_ticket_lookup.sql'),
  path.join(__dirname, './072_post_merge_verify.sql'),
  path.join(__dirname, './073_merge_revert.sql'),
  path.join(__dirname, './074_git_webhook_delivery_retention.sql'),
  path.join(__dirname, './075_git_webhook_rotation_grace.sql'),
  path.join(__dirname, './076_merge_queue_retry.sql'),
  path.join(__dirname, './077_post_merge_deploy_environment.sql'),
  path.join(__dirname, './078_post_merge_smoke.sql'),
  path.join(__dirname, './079_ticket_requirement_trace.sql'),
  path.join(__dirname, './080_ticket_traceability_waiver.sql'),
  path.join(__dirname, './081_ticket_trace_events_no_ticket_fk.sql'),
  path.join(__dirname, './082_review_pass.sql'),
  path.join(__dirname, './083_review_pass_events.sql'),
  path.join(__dirname, './084_autonomy_policy.sql'),
  path.join(__dirname, './085_autonomy_canary.sql'),
  path.join(__dirname, './086_autonomy_allow_decision.sql'),
  path.join(__dirname, './087_eval_harness.sql'),
  path.join(__dirname, './088_ci_jenkins.sql'),
  path.join(__dirname, './089_free_model_pricing.sql'),
  path.join(__dirname, './090_review_attestation_gate.sql'),
  path.join(__dirname, './091_project_intake_proposals.sql'),
  path.join(__dirname, './092_pool_leases.sql'),
  path.join(__dirname, './093_autonomy_samples_cohorts.sql'),
  path.join(__dirname, './094_autonomy_merge_quota_reservations.sql'),
  path.join(__dirname, './095_user_api_tokens.sql'),
];

// 057 is the destructive clean cut and runs after 059. The migration ledger
// (see migrate()) makes sure the legacy chain is never executed again once the
// cut is in place.
SQL_FILES.push(path.join(__dirname, './057_agent_fleet_clean_cut.sql'));
SQL_FILES.push(path.join(__dirname, './096_ticket_archive.sql'));
SQL_FILES.push(path.join(__dirname, './097_qa_verifications.sql'));
SQL_FILES.push(path.join(__dirname, './098_work_orchestration.sql'));
SQL_FILES.push(path.join(__dirname, './099_artifact_retention.sql'));
SQL_FILES.push(path.join(__dirname, './101_repo_profile_event_audit.sql'));
SQL_FILES.push(path.join(__dirname, './102_qa_signals.sql'));
SQL_FILES.push(path.join(__dirname, './107_portfolio_attention_state.sql'));
SQL_FILES.push(path.join(__dirname, './104_runtime_credentials.sql'));
SQL_FILES.push(path.join(__dirname, './109_provider_credential_versions.sql'));
SQL_FILES.push(path.join(__dirname, './108_planning_coauthoring.sql'));
SQL_FILES.push(path.join(__dirname, './103_user_api_token_rotation.sql'));

const DATA_MIGRATIONS = [
  path.join(__dirname, './migrate_provider_api_keys.js'),
  path.join(__dirname, './100_credential_scrub.js'),
];

const MIGRATIONS_TABLE = 'schema_migrations';
const CLEAN_CUT_MIGRATION = '057_agent_fleet_clean_cut.sql';

const { spawn } = require('child_process');

function classifyStatement(sql) {
  let s = sql.trim();
  // Strip leading block comments
  while (s.startsWith('/*')) {
    const end = s.indexOf('*/');
    if (end === -1) { s = ''; break; }
    s = s.slice(end + 2).trim();
  }
  // Strip leading single-line comments
  while (s.startsWith('--')) {
    const nl = s.indexOf('\n');
    s = nl === -1 ? '' : s.slice(nl + 1).trim();
  }
  const upper = s.toUpperCase();
  if (upper.startsWith('CREATE')) return 'CREATE';
  if (upper.startsWith('ALTER')) return 'ALTER';
  if (upper.startsWith('DROP')) return 'DROP';
  if (upper.startsWith('TRUNCATE')) return 'TRUNCATE';
  if (upper.startsWith('INSERT')) return 'INSERT';
  if (upper.startsWith('UPDATE')) return 'UPDATE';
  if (upper.startsWith('DELETE')) return 'DELETE';
  if (upper.startsWith('COMMENT')) return 'COMMENT';
  if (upper.startsWith('GRANT')) return 'GRANT';
  if (upper.startsWith('REVOKE')) return 'REVOKE';
  return 'OTHER';
}

function splitSQLStatements(sql) {
  const statements = [];
  let current = '';
  let inSingleQuote = false;
  let inDollarQuote = false;
  let dollarTag = '';

  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    const remaining = sql.slice(i);

    if (inDollarQuote) {
      if (remaining.startsWith(dollarTag)) {
        current += dollarTag;
        i += dollarTag.length - 1;
        inDollarQuote = false;
        dollarTag = '';
      } else {
        current += char;
      }
      continue;
    }

    // Handle -- comments: skip to end of line so $$ in comments doesn't trigger dollar quotes
    if (remaining.startsWith('--')) {
      const newlineIdx = remaining.indexOf('\n');
      if (newlineIdx === -1) {
        current += remaining;
        i = sql.length - 1;
      } else {
        current += remaining.slice(0, newlineIdx + 1);
        i += newlineIdx;
      }
      continue;
    }

    // Handle /* */ block comments
    if (remaining.startsWith('/*')) {
      const endIdx = remaining.indexOf('*/');
      if (endIdx === -1) {
        current += remaining;
        i = sql.length - 1;
      } else {
        current += remaining.slice(0, endIdx + 2);
        i += endIdx + 1;
      }
      continue;
    }

    if (remaining.startsWith('$$')) {
      inDollarQuote = true;
      dollarTag = '$$';
      current += '$$';
      i += 1;
      continue;
    }

    const dollarMatch = remaining.match(/^\$[a-zA-Z_]\w*\$/);
    if (dollarMatch) {
      inDollarQuote = true;
      dollarTag = dollarMatch[0];
      current += dollarTag;
      i += dollarTag.length - 1;
      continue;
    }

    if (char === "'" && (i === 0 || sql[i - 1] !== '\\')) {
      inSingleQuote = !inSingleQuote;
    }

    if (char === ';' && !inSingleQuote && !inDollarQuote) {
      const trimmed = current.trim();
      if (trimmed.length > 0) {
        statements.push(trimmed);
      }
      current = '';
      continue;
    }

    current += char;
  }

  const trimmed = current.trim();
  if (trimmed.length > 0) {
    statements.push(trimmed);
  }

  return statements;
}

function stripComments(sql) {
  let result = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inDollarQuote = false;
  let dollarTag = '';

  for (let i = 0; i < sql.length; i++) {
    const rest = sql.slice(i);

    if (inDollarQuote) {
      if (rest.startsWith(dollarTag)) {
        result += dollarTag;
        i += dollarTag.length - 1;
        inDollarQuote = false;
        dollarTag = '';
      } else {
        result += sql[i];
      }
      continue;
    }

    if (inSingleQuote) {
      result += sql[i];
      if (sql[i] === "'" && sql[i - 1] !== '\\') inSingleQuote = false;
      continue;
    }

    if (inDoubleQuote) {
      result += sql[i];
      if (sql[i] === '"' && sql[i - 1] !== '\\') inDoubleQuote = false;
      continue;
    }

    if (rest.startsWith('--')) {
      const newline = rest.indexOf('\n');
      if (newline === -1) break;
      i += newline;
      result += '\n';
      continue;
    }

    if (rest.startsWith('/*')) {
      const end = rest.indexOf('*/');
      if (end === -1) break;
      i += end + 1;
      continue;
    }

    if (rest.startsWith('$$')) {
      inDollarQuote = true;
      dollarTag = '$$';
      result += '$$';
      i += 1;
      continue;
    }

    const dollarMatch = rest.match(/^\$[a-zA-Z_]\w*\$/);
    if (dollarMatch) {
      inDollarQuote = true;
      dollarTag = dollarMatch[0];
      result += dollarTag;
      i += dollarTag.length - 1;
      continue;
    }

    if (sql[i] === "'") inSingleQuote = true;
    if (sql[i] === '"') inDoubleQuote = true;
    result += sql[i];
  }

  return result;
}

/**
 * Structural validation for dry-run: catches empty statements, unbalanced
 * parentheses and unterminated quotes without connecting to a database.
 * This is not a full SQL grammar parser.
 */
function validateStatementStructure(statement) {
  const cleaned = stripComments(statement).trim();
  if (!cleaned) {
    // Comment-only chunks are harmless; splitSQLStatements may keep them
    // between real statements.
    return null;
  }

  let depth = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inDollarQuote = false;
  let dollarTag = '';

  for (let i = 0; i < cleaned.length; i++) {
    const rest = cleaned.slice(i);

    if (inDollarQuote) {
      if (rest.startsWith(dollarTag)) {
        i += dollarTag.length - 1;
        inDollarQuote = false;
        dollarTag = '';
      }
      continue;
    }

    if (inSingleQuote) {
      if (cleaned[i] === "'" && cleaned[i - 1] !== '\\') inSingleQuote = false;
      continue;
    }

    if (inDoubleQuote) {
      if (cleaned[i] === '"' && cleaned[i - 1] !== '\\') inDoubleQuote = false;
      continue;
    }

    if (rest.startsWith('$$')) {
      inDollarQuote = true;
      dollarTag = '$$';
      i += 1;
      continue;
    }

    const dollarMatch = rest.match(/^\$[a-zA-Z_]\w*\$/);
    if (dollarMatch) {
      inDollarQuote = true;
      dollarTag = dollarMatch[0];
      i += dollarTag.length - 1;
      continue;
    }

    if (cleaned[i] === "'") {
      inSingleQuote = true;
    } else if (cleaned[i] === '"') {
      inDoubleQuote = true;
    } else if (cleaned[i] === '(') {
      depth++;
    } else if (cleaned[i] === ')') {
      depth--;
      if (depth < 0) return 'unbalanced parentheses';
    }
  }

  if (inSingleQuote || inDoubleQuote || inDollarQuote) {
    return 'unterminated quoted string';
  }
  if (depth !== 0) {
    return 'unbalanced parentheses';
  }
  return null;
}

function migrationName(file) {
  return path.basename(file);
}

/**
 * A post-cut schema has the runtime tables but no legacy `agents` table. On
 * such a database the legacy migrations cannot be re-executed (002, 013, 036,
 * 040, 052, 055 and 059 reference columns or tables that 057 removed), so the
 * ledger baselines them as already applied instead.
 */
function isCleanCutBaselineRow(row) {
  return Boolean(row && row.has_runtimes && !row.has_agents);
}

/**
 * Files that existed when the clean cut was made. A legacy database without a
 * ledger is baselined for these only; additive migrations numbered above the
 * cut (060+, e.g. fg-55) still run, otherwise a baselined database would
 * silently miss every new table.
 */
const CLEAN_CUT_BASELINE_MAX_NUMBER = 59;

function isBaselineMigration(file) {
  const name = migrationName(file);
  if (name === CLEAN_CUT_MIGRATION) return true;
  const match = name.match(/^(\d{3})_/);
  return Boolean(match) && Number(match[1]) <= CLEAN_CUT_BASELINE_MAX_NUMBER;
}

/**
 * Legacy data migrations existed when the clean cut was made and must be
 * baselined on a ledger-less post-cut database. Numbered data migrations above
 * the cut (e.g. 100_credential_scrub.js) are additive and still run.
 */
function isBaselineDataMigration(file) {
  const name = migrationName(file);
  const match = name.match(/^(\d{3})_/);
  return !match || Number(match[1]) <= CLEAN_CUT_BASELINE_MAX_NUMBER;
}

/**
 * Pure planning helper: decide which files to execute. A baseline marks every
 * registered file as applied without running it.
 */
function planMigrationRun({ files, applied = [], baseline = false }) {
  const appliedSet = applied instanceof Set ? applied : new Set(applied);
  const names = files.map(migrationName);
  if (baseline) {
    return { baseline: true, toRun: [], skipped: names };
  }
  return {
    baseline: false,
    toRun: files.filter((file) => !appliedSet.has(migrationName(file))),
    skipped: names.filter((name) => appliedSet.has(name)),
  };
}

async function ensureMigrationsTable(pool) {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
       filename TEXT PRIMARY KEY,
       applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
     )`
  );
}

async function loadAppliedMigrations(pool) {
  const result = await pool.query(`SELECT filename FROM ${MIGRATIONS_TABLE}`);
  return new Set(result.rows.map((row) => row.filename));
}

async function detectCleanCutSchema(pool) {
  const result = await pool.query(
    `SELECT
       to_regclass('public.agent_runtimes') IS NOT NULL AS has_runtimes,
       to_regclass('public.agents') IS NOT NULL AS has_agents`
  );
  return isCleanCutBaselineRow(result.rows[0]);
}

async function markMigrationsApplied(pool, files) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const file of files) {
      await client.query(
        `INSERT INTO ${MIGRATIONS_TABLE} (filename) VALUES ($1)
         ON CONFLICT (filename) DO NOTHING`,
        [migrationName(file)]
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function runMigration(file, dryRun = false, pool = null, { record = false } = {}) {
  // Read and classify before any database connection. Dry-run must work with
  // no DATABASE_URL at all.
  const sql = fs.readFileSync(file, 'utf8');
  const statements = splitSQLStatements(sql);

  console.log(`\n--- ${path.basename(file)} (${statements.length} statements) ---`);

  if (dryRun) {
    const summary = {};
    let valid = true;

    for (let i = 0; i < statements.length; i++) {
      const stmt = statements[i];
      const trimmed = stmt.trim();

      if (!trimmed) continue;

      const structureError = validateStatementStructure(stmt);
      if (structureError) {
        valid = false;
        console.log(`  [INVALID] ${path.basename(file)} statement ${i + 1}: ${structureError}`);
        continue;
      }

      const type = classifyStatement(stmt);
      summary[type] = (summary[type] || 0) + 1;

      const preview = trimmed.length > 100 ? trimmed.substring(0, 100) + '...' : trimmed;
      console.log(`  [${type}] ${preview}`);
    }

    console.log('\nSummary:');
    for (const [type, count] of Object.entries(summary).sort()) {
      console.log(`  ${type}: ${count}`);
    }
    console.log(`\nTotal: ${Object.values(summary).reduce((a, b) => a + b, 0)} statements would be executed.`);
    return valid;
  }

  if (!pool) {
    throw new Error(`A database pool is required to run ${path.basename(file)}`);
  }

  // Strict and atomic: a failed statement rolls the file back and aborts the
  // run. Silently continuing after a destructive statement failure can leave
  // the schema half-migrated.
  const client = await pool.connect();
  let index = 0;
  try {
    await client.query('BEGIN');
    for (index = 0; index < statements.length; index += 1) {
      await client.query(statements[index]);
      console.log(`  ✓ Statement ${index + 1} executed`);
    }
    if (record) {
      await client.query(
        `INSERT INTO ${MIGRATIONS_TABLE} (filename) VALUES ($1)
         ON CONFLICT (filename) DO NOTHING`,
        [migrationName(file)]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(`  ✗ ${path.basename(file)} statement ${index + 1} failed: ${err.message}`);
    throw err;
  } finally {
    client.release();
  }
  return true;
}

function runDataMigration(file) {
  return new Promise((resolve) => {
    console.log(`\n--- Running data migration: ${path.basename(file)} ---`);
    const child = spawn(process.execPath, [file], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env },
      stdio: 'inherit',
    });
    child.on('error', (error) => {
      console.error(`Data migration ${path.basename(file)} failed to start: ${error.message}`);
      resolve(1);
    });
    child.on('close', (code) => {
      if (code !== 0) {
        console.error(`Data migration ${path.basename(file)} exited with code ${code}`);
      }
      resolve(code === null ? 1 : code);
    });
  });
}

async function migrate(dryRun = false) {
  if (dryRun) {
    let valid = true;
    for (const sqlFile of SQL_FILES) {
      const fileValid = await runMigration(sqlFile, true);
      valid = valid && fileValid;
    }

    for (const dataMigration of DATA_MIGRATIONS) {
      console.log(`\n[DRY-RUN] Would run data migration: ${path.basename(dataMigration)}`);
    }

    console.log('\n\n=== DRY-RUN COMPLETE: no changes were applied ===');
    if (!valid) {
      process.exitCode = 1;
    }
    return;
  }

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    family: 4,
  });

  try {
    // Verify the database once, before running any migration file. A failure
    // here is fatal; do not print one connection error per file and exit 0.
    await pool.query('SELECT NOW()');

    await ensureMigrationsTable(pool);
    const applied = await loadAppliedMigrations(pool);

    // A database that already carries 057 but has no ledger row for it was
    // migrated by an older runner. Baseline the whole chain instead of
    // re-executing migrations that reference the removed legacy schema.
    const baseline = !applied.has(CLEAN_CUT_MIGRATION)
      && await detectCleanCutSchema(pool);
    const baselineFiles = baseline
      ? SQL_FILES.filter(isBaselineMigration).map(migrationName)
      : null;
    const plan = planMigrationRun({
      files: SQL_FILES,
      applied: baseline ? new Set(baselineFiles) : applied,
    });

    const baselineDataMigrations = baseline
      ? DATA_MIGRATIONS.filter(isBaselineDataMigration).map(migrationName)
      : [];
    if (baseline) {
      console.log(
        `\nClean-cut schema detected without a migration ledger; `
        + `marking ${baselineFiles.length} legacy SQL and `
        + `${baselineDataMigrations.length} legacy data migration(s) as applied; `
        + `newer additive migrations still run.`
      );
      await markMigrationsApplied(pool, [...baselineFiles, ...baselineDataMigrations]);
    }

    for (const sqlFile of plan.toRun) {
      await runMigration(sqlFile, false, pool, { record: true });
    }

    for (const skipped of plan.skipped) {
      console.log(`\n--- ${skipped} (already applied) ---`);
    }

    for (const dataMigration of DATA_MIGRATIONS) {
      const name = migrationName(dataMigration);
      const baselined = baseline && isBaselineDataMigration(dataMigration);
      if (baselined || applied.has(name)) {
        console.log(`\n[SKIP] Data migration already applied: ${name}`);
        continue;
      }
      const code = await runDataMigration(dataMigration);
      if (code !== 0) {
        throw new Error(`Data migration ${name} exited with code ${code}`);
      }
      await pool.query(
        `INSERT INTO ${MIGRATIONS_TABLE} (filename) VALUES ($1)
         ON CONFLICT (filename) DO NOTHING`,
        [name]
      );
    }

    console.log('\n\n✓ Migrations completed successfully!');
  } catch (error) {
    console.error('Migration failed:', error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');

  if (dryRun) {
    console.log('=== DRY-RUN MODE: No changes will be applied ===\n');
    console.log('Validation is structural only (quotes, parentheses, empty statements).');
    console.log('It is not a SQL grammar parser and does not connect to the database.');
    console.log('Use a real database (or test:integration) to validate semantics.\n');
  }

  migrate(dryRun);
}

module.exports = {
  SQL_FILES,
  DATA_MIGRATIONS,
  MIGRATIONS_TABLE,
  CLEAN_CUT_MIGRATION,
  classifyStatement,
  splitSQLStatements,
  validateStatementStructure,
  isCleanCutBaselineRow,
  isBaselineMigration,
  isBaselineDataMigration,
  planMigrationRun,
  runMigration,
  runDataMigration,
  migrate,
};
