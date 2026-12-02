// Autoteste das pendências do Dashboard. Rodar: node scripts/test_compliance.ts
import assert from 'node:assert/strict';
import { computeCompliance, stockLevel, latestBy } from '../src/lib/compliance.ts';

const today = new Date(2026, 10, 6); // 06/11/2026

const result = computeCompliance({
  today,
  catalogs: [
    { name: 'Capacete', ca_number: '111', ca_validity: '2026-11-05', current_stock: 0, minimum_stock: 5 }, // CA vencido ontem, esgotado
    { name: 'Luva', ca_number: '222', ca_validity: '2026-11-06', current_stock: 3, minimum_stock: 5 },     // vence hoje, abaixo do mínimo
    { name: 'Bota', ca_number: '333', ca_validity: '2026-12-06', current_stock: 20, minimum_stock: 5 },    // vence em 30 dias
    { name: 'Óculos', ca_number: '444', ca_validity: '2026-12-07', current_stock: 20, min_stock: 5 },      // 31 dias: ok
    { name: 'Protetor', ca_number: '555', ca_validity: null, current_stock: 10 },                          // sem validade de CA (pendência missing), sem mínimo: estoque ok
    { name: 'Respirador', item_type: 'MATERIAL', ca_validity: null, current_stock: 2, min_stock: 4 },      // MATERIAL sem CA exigido, abaixo do mínimo
  ],
  workers: [
    { id: 'a', status: 'ACTIVE' },
    { id: 'b', status: null },      // sem status = ativo
    { id: 'c', status: 'ATIVO' },
    { id: 'd', status: 'INACTIVE' },
  ],
  asos: [
    { worker_id: 'a', valid_until: '2025-01-01' }, // antigo vencido...
    { worker_id: 'a', valid_until: '2027-01-01' }, // ...mas o mais recente é válido
    { worker_id: 'b', valid_until: '2026-11-20' }, // vencendo
    { worker_id: 'd', valid_until: '2020-01-01' }, // inativo: ignorado
    // 'c' sem ASO
  ],
  trainings: [
    { worker_id: 'a', training_id: 'nr35', valid_until: '2026-10-01' }, // vencido
    { worker_id: 'a', training_id: 'nr33', valid_until: '2026-11-30' }, // vencendo
    { worker_id: 'b', training_id: 'nr35', valid_until: '2026-01-01' },
    { worker_id: 'b', training_id: 'nr35', valid_until: '2027-06-01' }, // renovado: ok
    { worker_id: 'd', training_id: 'nr35', valid_until: '2020-01-01' }, // inativo: ignorado
  ],
});

assert.deepEqual(result.ca, { expired: 1, expiring: 2, missing: 1, names: ['Capacete', 'Luva', 'Bota', 'Protetor'] });
assert.deepEqual(result.aso, { expired: 0, expiring: 1, missing: 1 });
assert.deepEqual(result.trainings, { expired: 1, expiring: 1 });
assert.deepEqual(result.stock, { out: 1, low: 2, names: ['Capacete', 'Luva', 'Respirador'] });

assert.equal(stockLevel({ name: 'x', current_stock: 0 }), 'out');
assert.equal(stockLevel({ name: 'x', current_stock: 5, minimum_stock: 5 }), 'low');
assert.equal(stockLevel({ name: 'x', current_stock: 6, minimum_stock: 5 }), 'ok');
assert.equal(stockLevel({ name: 'x', current_stock: 1 }), 'ok');
assert.deepEqual(
  latestBy([{ k: 'a', valid_until: '2025-01-01' }, { k: 'a', valid_until: '2027-01-01' }, { k: 'b', valid_until: null }], r => r.k),
  [{ k: 'a', valid_until: '2027-01-01' }]
);

console.log('compliance: ok');
