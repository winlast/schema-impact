const catalog = `SELECT DISTINCT v.relname AS dependent, t.relname AS relation, a.attname AS column
FROM pg_depend d
JOIN pg_rewrite r ON d.classid = 'pg_rewrite'::regclass AND r.oid = d.objid
JOIN pg_class v ON v.oid = r.ev_class
JOIN pg_class t ON d.refclassid = 'pg_class'::regclass AND t.oid = d.refobjid
JOIN pg_namespace n ON n.oid = v.relnamespace
LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
WHERE v.oid <> t.oid AND n.nspname = 'public'
  AND (a.attname IS NOT NULL OR d.refobjsubid = 0)
ORDER BY 1, 2, 3`;

const errorInfo = error => ({ message: error.message, code: error.code ?? null });
const rowsEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function snapshot(db, sql, witness) {
  try {
    return await db.transaction(async tx => {
      await tx.exec('SET TRANSACTION READ ONLY');
      const data = await tx.query(sql);
      const value = data.rows[0]?.value;
      if (data.rows.length !== 1 || typeof value !== 'number' || !Number.isSafeInteger(value)) {
        return { error: { message: 'Отчёт должен вернуть одну целочисленную колонку value.', code: null } };
      }
      if (!witness) return { value, rows: null };
      const evidence = await tx.query(witness);
      const rows = evidence.rows.map(({ id, amount, status }) => ({ id, amount, status }));
      if (rows.some(row => !Number.isSafeInteger(row.id) || !Number.isSafeInteger(row.amount) || typeof row.status !== 'string')
        || new Set(rows.map(row => row.id)).size !== rows.length || rows.reduce((sum, row) => sum + row.amount, 0) !== value) {
        return { value, rows: null, witnessError: { message: 'Строки отчёта должны иметь уникальный id, а сумма amount должна совпадать с value.', code: null } };
      }
      return { value, rows: rows.sort((a, b) => a.id - b.id) };
    });
  } catch (error) {
    return { error: errorInfo(error) };
  }
}

function rowDifference(before, after) {
  if (!before?.rows || !after?.rows) return null;
  const left = new Map(before.rows.map(row => [row.id, row]));
  const right = new Map(after.rows.map(row => [row.id, row]));
  return {
    removed: before.rows.filter(row => !right.has(row.id)),
    added: after.rows.filter(row => !left.has(row.id)),
    changed: before.rows.flatMap(row => {
      const current = right.get(row.id);
      return current && !rowsEqual(row, current) ? [{ before: row, after: current }] : [];
    })
  };
}

function matches(baseline, next) {
  return !baseline.error && !next.error && !baseline.witnessError && !next.witnessError
    && baseline.value === next.value
    && rowsEqual(baseline.rows?.map(({ id, amount }) => [id, amount]), next.rows?.map(({ id, amount }) => [id, amount]));
}

function classify(report, before, after) {
  if (before.error) return 'unverified';
  if (after.error) return 'error';
  if (before.witnessError || after.witnessError) return 'unverified';
  if (report.contract === 'unknown') return 'decision';
  if (!matches(before, after)) return 'regression';
  return 'stable';
}

async function sourceStatuses(db, sql) {
  if (!sql) return null;
  try {
    return await db.transaction(async tx => {
      await tx.exec('SET TRANSACTION READ ONLY');
      const { rows } = await tx.query(sql);
      const ids = new Set(rows.map(({ id }) => id));
      if (ids.size !== rows.length || rows.some(({ id, status }) =>
        !Number.isSafeInteger(id) || typeof status !== 'string')) return null;
      return rows.map(({ id, status, amount, shipped_on }) => ({
        id,
        status,
        ...(Number.isSafeInteger(amount) && { amount }),
        ...(typeof shipped_on === 'string' && { shipped_on })
      }));
    });
  } catch {
    return null;
  }
}

export async function audit(scenario, PGlite) {
  const started = Date.now();
  const trace = [];
  const db = new PGlite();
  try {
    const { rows: [{ version }] } = await db.query('SELECT version()');
    await db.exec(scenario.seed);
    trace.push('Создана отдельная учебная база в памяти.');
    const temporary = [];
    const reportViews = {};
    for (const [index, report] of scenario.reports.entries()) {
      const name = `schema_impact_report_${index}`;
      try {
        await db.query(`CREATE VIEW "${name}" AS ${report.sql}`);
        temporary.push(name);
        reportViews[name] = report.title;
      } catch {
        // The baseline execution records the SQL error independently.
      }
    }
    const { rows: edges } = await db.query(catalog);
    for (const name of temporary.reverse()) await db.exec(`DROP VIEW "${name}"`);
    const before = [];
    for (const report of scenario.reports) before.push(await snapshot(db, report.sql, report.witness));
    const statusesBefore = await sourceStatuses(db, scenario.statusEvidence);
    trace.push(`Сняты зависимости pg_depend и результаты до миграции: ${scenario.reports.length} отч.`);

    try {
      await db.transaction(tx => tx.exec(scenario.migration));
    } catch (error) {
      trace.push('Миграция завершилась ошибкой. Сравнение после неё недоступно.');
      return { scenario: scenario.id, version, elapsedMs: Date.now() - started, trace,
        migrationError: errorInfo(error), reports: [], edges, reportViews };
    }
    trace.push('Миграция выполнена. Исходные SQL-запросы запущены повторно.');
    const statusesAfter = await sourceStatuses(db, scenario.statusEvidence);
    const reports = [];
    for (const [index, report] of scenario.reports.entries()) {
      const baseline = before[index];
      const after = await snapshot(db, report.sql, report.witness);
      const outcome = classify(report, baseline, after);
      const candidates = [];
      if (report.contract === 'same' && (outcome === 'regression' || outcome === 'error')) {
        for (const candidate of report.candidates ?? []) {
          const result = await snapshot(db, candidate.sql, candidate.witness);
          candidates.push({ ...candidate, result, accepted: matches(baseline, result) });
        }
      }
      reports.push({ id: report.id, title: report.title, unit: report.unit, sql: report.sql, before: baseline, after,
        outcome, difference: rowDifference(baseline, after), candidates });
    }
    const candidates = reports.flatMap(report => report.candidates);
    trace.push(candidates.length
      ? `Проверены варианты исправления: ${candidates.filter(candidate => candidate.accepted).length} из ${candidates.length} прошли проверку.`
      : 'Сформирован отчёт по выполненным проверкам.');
    const statuses = statusesBefore && statusesAfter ? { before: statusesBefore, after: statusesAfter } : null;
    return { scenario: scenario.id, version, elapsedMs: Date.now() - started, trace, reports, edges, reportViews, statuses };
  } finally {
    await db.close();
  }
}
