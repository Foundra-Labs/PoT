import {integer,sqliteTable,text,index,uniqueIndex} from 'drizzle-orm/sqlite-core';
export const evidenceLog=sqliteTable('evidence_log',{sequence:integer('sequence').primaryKey({autoIncrement:true}),eventId:text('event_id').notNull(),hash:text('hash').notNull(),previousHash:text('previous_hash').notNull(),kind:text('kind').notNull(),subject:text('subject').notNull(),body:text('body_json').notNull(),createdAt:text('created_at').notNull()},t=>[uniqueIndex('evidence_event_id').on(t.eventId),uniqueIndex('evidence_hash').on(t.hash),index('evidence_subject').on(t.subject)]);
export const reports=sqliteTable('reports',{id:text('id').primaryKey(),mint:text('mint').notNull(),body:text('body_json').notNull(),createdAt:text('created_at').notNull()},t=>[index('reports_mint_time').on(t.mint,t.createdAt)]);
export const launches=sqliteTable('launches',{mint:text('mint').primaryKey(),name:text('name').notNull(),symbol:text('symbol').notNull(),signature:text('signature').notNull(),payer:text('payer').notNull(),creator:text('creator').notNull(),launchedAt:text('launched_at'),firstSeen:text('first_seen').notNull()},t=>[index('launches_creator').on(t.creator),index('launches_payer').on(t.payer)]);
export const touches=sqliteTable('wallet_touches',{id:text('id').primaryKey(),mint:text('mint').notNull(),wallet:text('wallet').notNull(),role:text('role').notNull(),signature:text('signature').notNull(),relatedWallet:text('related_wallet'),amountLamports:text('amount_lamports'),at:text('at').notNull()},t=>[index('touches_wallet').on(t.wallet),index('touches_mint').on(t.mint)]);
export const targets=sqliteTable('scan_targets',{address:text('address').primaryKey(),input:text('input').notNull(),source:text('source').notNull(),enabled:integer('enabled').notNull().default(1),nextScan:integer('next_scan').notNull().default(0),lastScan:integer('last_scan'),failures:integer('failures').notNull().default(0),lastError:text('last_error')});
export const jobs=sqliteTable('index_jobs',{signature:text('signature').primaryKey(),slot:integer('slot').notNull(),status:text('status').notNull().default('pending'),attempts:integer('attempts').notNull().default(0),notBefore:integer('not_before').notNull().default(0),lastError:text('last_error'),source:text('source').notNull()},t=>[index('jobs_status_time').on(t.status,t.notBefore)]);
export const state=sqliteTable('system_state',{key:text('key').primaryKey(),value:text('value_json').notNull(),updatedAt:text('updated_at').notNull()});
export const leases=sqliteTable('leases',{name:text('name').primaryKey(),owner:text('owner').notNull(),expires:integer('expires').notNull()});
export const runs=sqliteTable('automation_runs',{id:text('id').primaryKey(),kind:text('kind').notNull(),startedAt:text('started_at').notNull(),finishedAt:text('finished_at'),status:text('status').notNull(),metrics:text('metrics_json').notNull()},t=>[index('runs_started').on(t.startedAt)]);
export const claims=sqliteTable('wallet_claims',{id:text('id').primaryKey(),wallet:text('wallet').notNull(),statement:text('statement').notNull(),signature:text('signature').notNull(),createdAt:text('created_at').notNull(),status:text('status').notNull()},t=>[index('claims_wallet').on(t.wallet)]);

export const arcadeRounds = sqliteTable('arcade_rounds', {
  id: text('id').primaryKey().notNull(),
  serverSeed: text('server_seed').notNull(),
  issuedAt: integer('issued_at').notNull(),
  playerSeed: text('player_seed'),
  pick: text('pick'),
  settledAt: integer('settled_at'),
}, table => [index('arcade_rounds_issued').on(table.issuedAt)]);

export const siteActivity = sqliteTable('site_activity', {
  id: text('id').primaryKey().notNull(),
  recordedAt: integer('recorded_at').notNull(),
  browser: text('browser').notNull(),
  visit: text('visit').notNull(),
  page: text('page').notNull(),
  kind: text('kind').notNull(),
  previous: text('previous'),
  source: text('source'),
}, table => [index('site_activity_time').on(table.recordedAt)]);

export const scanAttempts = sqliteTable('scan_attempts', {
  id: text('id').primaryKey().notNull(),
  tool: text('tool').notNull(),
  entry: text('entry').notNull(),
  observedAt: integer('observed_at').notNull(),
  startedAt: integer('started_at'),
  finishedAt: integer('finished_at'),
  outcome: text('outcome'),
  elapsed: integer('elapsed'),
}, table => [index('scan_attempts_start').on(table.startedAt), index('scan_attempts_retention').on(table.observedAt)]);
