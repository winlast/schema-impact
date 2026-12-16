const seed = `CREATE TABLE orders (
  id integer PRIMARY KEY,
  amount integer NOT NULL CHECK (amount > 0),
  status text NOT NULL,
  shipped_on date NOT NULL
);
INSERT INTO orders VALUES
  (101, 100000, 'delivered', '2026-11-12'),
  (102,  40000, 'partial',   '2026-11-18'),
  (103,  60000, 'pending',   '2026-11-22'),
  (104,  90000, 'delivered', '2026-10-28');

CREATE VIEW delivery_feed AS
  SELECT id, amount, status, shipped_on FROM orders;`;

const november = "shipped_on >= DATE '2026-11-01' AND shipped_on < DATE '2026-12-01'";
const full = `SELECT coalesce(sum(amount), 0)::integer AS value
FROM delivery_feed
WHERE ${november}
  AND status = 'delivered'`;
const witness = `SELECT id, amount, status FROM delivery_feed
WHERE ${november}
  AND status = 'delivered'`;
const total = `SELECT sum(amount)::integer AS value
FROM orders WHERE ${november}`;
const totalWitness = `SELECT id, amount, status FROM orders WHERE ${november}`;
const count = "SELECT count(status)::integer AS value FROM delivery_feed";
const statusEvidence = "SELECT id, amount, status, shipped_on::text AS shipped_on FROM orders ORDER BY id";
const statusMigration = `ALTER TABLE orders ALTER COLUMN status SET DEFAULT 'pending';
UPDATE orders SET status = CASE status
  WHEN 'delivered' THEN 'delivered_full'
  WHEN 'partial' THEN 'delivered_partial'
  ELSE status END;
ALTER TABLE orders ADD CONSTRAINT accepted_status
  CHECK (status IN ('pending', 'delivered_full', 'delivered_partial'));`;
const replace = (sql, codes) => sql.replace("status = 'delivered'", codes);

export const scenarios = [
  {
    id: 'statuses',
    name: 'Статусы поставок',
    description: 'В справочнике появляются отдельные коды для полной и частичной поставки.',
    contract: 'В ноябрьский показатель входят только полностью поставленные заказы.',
    seed,
    migration: statusMigration,
    statusEvidence,
    column: 'status',
    reports: [
      {
        id: 'delivered', title: 'Полностью поставлено за ноябрь', unit: '₽',
        sql: full, witness, contract: 'same',
        candidates: [
          { title: 'Учитывать оба новых статуса', sql: replace(full, "status IN ('delivered_full', 'delivered_partial')"), witness: replace(witness, "status IN ('delivered_full', 'delivered_partial')") },
          { title: 'Учитывать только полную поставку', sql: replace(full, "status = 'delivered_full'"), witness: replace(witness, "status = 'delivered_full'") }
        ]
      },
      { id: 'total', title: 'Все заказы за ноябрь', unit: '₽', sql: total, witness: totalWitness, contract: 'same' }
    ]
  },
  {
    id: 'rename',
    name: 'Переименование столбца',
    description: 'Миграция переименовывает поле в представлении. Старый клиент обращается к прежнему имени.',
    contract: 'Переименование сохраняет количество записей в журнале поставок.',
    seed,
    migration: 'ALTER VIEW delivery_feed RENAME COLUMN status TO fulfillment_status;',
    statusEvidence,
    column: 'status',
    reports: [
      { id: 'count', title: 'Записей в журнале поставок', unit: 'зап.', sql: count, contract: 'same',
        candidates: [{ title: 'Обновить имя поля в запросе', sql: count.replace('count(status)', 'count(fulfillment_status)') }] },
      { id: 'total', title: 'Все заказы за ноябрь', unit: '₽', sql: total, witness: totalWitness, contract: 'same' }
    ]
  },
  {
    id: 'ambiguous',
    name: 'Неясное правило',
    description: 'Появляется статус частичной поставки. Владелец отчёта ещё не согласовал его учёт.',
    contract: 'Правило учёта частичных поставок неизвестно.',
    seed,
    migration: statusMigration,
    statusEvidence,
    column: 'status',
    reports: [{ id: 'delivered', title: 'Поставки за ноябрь', unit: '₽', sql: full, witness, contract: 'unknown' }]
  },
  {
    id: 'masked',
    name: 'Итог совпал',
    description: 'В показатель вместо полной поставки попал другой заказ с той же суммой.',
    contract: 'Сохраняются сумма и состав полностью поставленных заказов.',
    seed: seed + '\nUPDATE orders SET amount = 100000 WHERE id = 102;',
    migration: `UPDATE orders SET status = CASE id
  WHEN 101 THEN 'partial' WHEN 102 THEN 'delivered' ELSE status END;`,
    statusEvidence,
    column: 'status',
    reports: [{ id: 'delivered', title: 'Полностью поставлено за ноябрь', unit: '₽', sql: full, witness, contract: 'same' }]
  }
];
