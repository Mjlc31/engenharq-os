// Autoteste do bloqueio de entrega por ASO/NR (#23). Rodar: node scripts/test_delivery_block.ts
// A regra de ASO/NR fica no banco (private.assert_worker_compliance, #3); aqui só o que a tela decide.
import assert from 'node:assert/strict';
import { requiresWorkerCompliance, complianceErrorMessage } from '../src/lib/compliance.ts';

// Só MATERIAL sai sem conferir ASO/NR; item sem tipo conta como EPI
assert.equal(requiresWorkerCompliance('MATERIAL'), false);
assert.equal(requiresWorkerCompliance('EPI'), true);
assert.equal(requiresWorkerCompliance('FERRAMENTA'), true);
assert.equal(requiresWorkerCompliance(null), true);

// Erro do banco
assert.equal(complianceErrorMessage({ message: 'Entrega bloqueada: ASO vencido em 02/12/2026.' }), 'Entrega bloqueada: ASO vencido em 02/12/2026.');
assert.equal(complianceErrorMessage({ message: 'Saldo insuficiente' }), null);
assert.equal(complianceErrorMessage(null), null);

console.log('delivery block: ok');
