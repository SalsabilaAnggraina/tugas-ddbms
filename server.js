const express = require('express');
const { Pool } = require('pg');
const app = express();
app.use(express.json());
app.use(express.static('public'));

const allShards = [
  new Pool({ host: 'shard1', port: 5432, user: 'admin', password: 'secret', database: 'shopdb', connectionTimeoutMillis: 1500 }),
  new Pool({ host: 'shard2', port: 5432, user: 'admin', password: 'secret', database: 'shopdb', connectionTimeoutMillis: 1500 }),
  new Pool({ host: 'shard3', port: 5432, user: 'admin', password: 'secret', database: 'shopdb', connectionTimeoutMillis: 1500 })
];
const replica1 = new Pool({ host: 'replica1', port: 5432, user: 'admin', password: 'secret', database: 'shopdb', connectionTimeoutMillis: 1500 });

const ACTIVE_SHARDS = parseInt(process.env.ACTIVE_SHARDS || '3', 10);
const shards = allShards.slice(0, ACTIVE_SHARDS);

function getShardIndex(customerId) {
  return Math.abs(parseInt(customerId, 10)) % ACTIVE_SHARDS;
}

app.post('/seed', async (req, res) => {
  try {
    for (let i = 1; i <= 30; i++) {
      const idx = getShardIndex(i);
      await shards[idx].query(
        'INSERT INTO customers (id, name, email, balance) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING',
        [i, `Customer ${i}`, `user${i}@mail.com`, 5000000]
      );
      if (idx === 0) {
        await replica1.query(
          'INSERT INTO customers (id, name, email, balance) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING',
          [i, `Customer ${i}`, `user${i}@mail.com`, 5000000]
        );
      }
    }
    res.json({ status: 'Seeded 30 customers across ' + ACTIVE_SHARDS + ' shard(s)' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/customers/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const idx = getShardIndex(id);
  try {
    const result = await shards[idx].query('SELECT * FROM customers WHERE id = $1', [id]);
    if (result.rows.length === 0) return res.status(404).json({ message: 'Customer not found' });
    res.json({ source: `shard-${idx + 1}`, data: result.rows[0] });
  } catch (err) {
    if (idx === 0) {
      try {
        const repRes = await replica1.query('SELECT * FROM customers WHERE id = $1', [id]);
        if (repRes.rows.length === 0) return res.status(404).json({ message: 'Customer not found in replica' });
        return res.json({ source: 'replica-1 (FAILOVER)', data: repRes.rows[0] });
      } catch (repErr) {
        return res.status(503).json({ error: 'Shard-1 dan Replica-1 tidak tersedia' });
      }
    }
    res.status(503).json({ error: `Shard-${idx + 1} sedang down (Gagal membaca data)` });
  }
});

app.get('/customers', async (req, res) => {
  const promises = shards.map((pool, idx) =>
    pool.query('SELECT *, $1::text AS shard FROM customers', [`shard-${idx + 1}`])
      .then(r => r.rows)
      .catch(() => [])
  );
  const results = await Promise.all(promises);
  const merged = results.flat().sort((a, b) => a.id - b.id);
  res.json({ total: merged.length, active_shards: ACTIVE_SHARDS, data: merged });
});

app.get('/products', async (req, res) => {
  const candidates = [...shards, replica1];
  for (let i = 0; i < candidates.length; i++) {
    try {
      const result = await candidates[i].query('SELECT * FROM products ORDER BY id ASC');
      return res.json({ data: result.rows });
    } catch (e) {
      continue;
    }
  }
  res.status(503).json({ error: 'Seluruh node produk tidak dapat diakses' });
});

app.get('/analytics/summary', async (req, res) => {
  const queries = shards.map((pool, idx) =>
    pool.query(`
      SELECT 
        (SELECT COUNT(*) FROM customers) AS total_customers,
        (SELECT COALESCE(SUM(balance), 0) FROM customers) AS total_balance,
        (SELECT COUNT(*) FROM orders) AS total_orders,
        (SELECT COALESCE(SUM(total_price), 0) FROM orders) AS total_revenue
    `).then(r => ({ shard: `shard-${idx + 1}`, status: 'UP', ...r.rows[0] }))
      .catch(() => ({ shard: `shard-${idx + 1}`, status: 'DOWN', total_customers: 0, total_balance: 0, total_orders: 0, total_revenue: 0 }))
  );

  const perShard = await Promise.all(queries);
  const globalSummary = perShard.reduce((acc, cur) => {
    acc.total_customers += parseInt(cur.total_customers, 10);
    acc.total_balance += parseFloat(cur.total_balance);
    acc.total_orders += parseInt(cur.total_orders, 10);
    acc.total_revenue += parseFloat(cur.total_revenue);
    return acc;
  }, { total_customers: 0, total_balance: 0, total_orders: 0, total_revenue: 0 });

  res.json({ global: globalSummary, breakdown_per_shard: perShard });
});

app.post('/transfer', async (req, res) => {
  const { fromId, toId, amount } = req.body;
  const val = parseFloat(amount);
  const srcIdx = getShardIndex(fromId);
  const dstIdx = getShardIndex(toId);

  try {
    const debit = await shards[srcIdx].query(
      'UPDATE customers SET balance = balance - $1 WHERE id = $2 AND balance >= $1 RETURNING *',
      [val, fromId]
    );
    if (debit.rowCount === 0) {
      return res.status(400).json({ status: 'FAILED', step: 'DEBIT', reason: 'Saldo tidak cukup atau pengirim tidak ditemukan' });
    }

    try {
      const credit = await shards[dstIdx].query(
        'UPDATE customers SET balance = balance + $1 WHERE id = $2 RETURNING *',
        [val, toId]
      );
      if (credit.rowCount === 0) throw new Error('Customer penerima tidak ditemukan');

      if (srcIdx === 0) await replica1.query('UPDATE customers SET balance = balance - $1 WHERE id = $2', [val, fromId]);
      if (dstIdx === 0) await replica1.query('UPDATE customers SET balance = balance + $1 WHERE id = $2', [val, toId]);

      return res.json({
        status: 'COMMITTED',
        saga_route: `shard-${srcIdx + 1} -> shard-${dstIdx + 1}`,
        transferred: val
      });
    } catch (creditErr) {
      await shards[srcIdx].query('UPDATE customers SET balance = balance + $1 WHERE id = $2', [val, fromId]);
      return res.status(500).json({
        status: 'ROLLED_BACK (SAGA COMPENSATION)',
        reason: creditErr.message,
        detail: `Saldo Rp${val} telah dikembalikan ke Customer ${fromId} di shard-${srcIdx + 1}`
      });
    }
  } catch (err) {
    res.status(503).json({ status: 'ABORTED', error: err.message });
  }
});

app.listen(3000, () => console.log(`Coordinator running on port 3000 with ${ACTIVE_SHARDS} active shard(s)`));