import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audit as runAudit } from '../src/audit.js';
import { PGlite } from '@electric-sql/pglite';
import { scenarios } from '../src/scenarios.js';

const audit = scenario => runAudit(scenario, PGlite);

test('тихая регрессия, свидетельство и независимый контроль', async () => {
  const result = await audit(scenarios[0]);
  const [delivery, total] = result.reports;
  assert.equal(delivery.outcome, 'regression');
  assert.equal(delivery.before.value, 100000);
  assert.equal(delivery.after.value, 0);
  assert.deepEqual(delivery.difference.removed.map(row => row.id), [101]);
  assert.equal(result.statuses.before.find(row => row.id === 101).status, 'delivered');
  assert.equal(result.statuses.after.find(row => row.id === 101).status, 'delivered_full');
  assert.deepEqual(result.statuses.after.find(row => row.id === 101),
    { id: 101, status: 'delivered_full', amount: 100000, shipped_on: '2026-11-12' });
  assert.equal(result.statuses.after.length, 4);
  assert.deepEqual(delivery.after.rows, []);
  assert.deepEqual(delivery.candidates.map(item => [item.result.value, item.accepted]), [[140000, false], [100000, true]]);
  assert.equal(total.outcome, 'stable');
  assert.equal(total.after.value, 200000);
  assert(result.edges.some(e => e.dependent === 'delivery_feed' && e.relation === 'orders' && e.column === 'status'));
  assert(result.edges.some(e => e.dependent === 'schema_impact_report_0' && e.relation === 'delivery_feed' && e.column === 'status'));
});

test('явная ошибка PostgreSQL и проверка исправленного запроса', async () => {
  const { reports: [report] } = await audit(scenarios[1]);
  assert.equal(report.outcome, 'error');
  assert.equal(report.after.error.code, '42703');
  assert(report.candidates[0].accepted);
});

test('неизвестное правило передаётся человеку', async () => {
  const { reports: [report] } = await audit(scenarios[2]);
  assert.equal(report.outcome, 'decision');
  assert.equal(report.candidates.length, 0);
});

test('одинаковая сумма скрывает подмену записей', async () => {
  const { reports: [report] } = await audit(scenarios[3]);
  assert.equal(report.before.value, report.after.value);
  assert.equal(report.outcome, 'regression');
  assert.deepEqual(report.difference.removed.map(row => row.id), [101]);
  assert.deepEqual(report.difference.added.map(row => row.id), [102]);
});

test('ошибка миграции не создаёт ложных отчётов об успешной проверке', async () => {
  const result = await audit({ ...scenarios[0], migration: 'ALTER TABLE missing ADD COLUMN field integer' });
  assert.equal(result.migrationError.code, '42P01');
  assert.deepEqual(result.reports, []);
});
