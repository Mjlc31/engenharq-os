// Autoteste do bloqueio de entrega por ASO/NR (#23). Rodar: node scripts/test_delivery_block.ts
import assert from 'node:assert/strict';
import { deliveryBlockReason, requiresWorkerCompliance, complianceErrorMessage, formatYmdBr } from '../src/lib/compliance.ts';

const today = new Date(2026, 11, 3); // 03/12/2026
const base = { fullName: 'João', asos: [{ valid_until: '2027-01-01' }], trainings: [] };

// Liberado
assert.equal(deliveryBlockReason(base, today), null);
// Sem ASO
assert.equal(deliveryBlockReason({ ...base, asos: [] }, today), 'Entrega bloqueada: João não tem ASO válido cadastrado.');
// ASO vence hoje ainda vale; ontem bloqueia
assert.equal(deliveryBlockReason({ ...base, asos: [{ valid_until: '2026-12-03' }] }, today), null);
assert.equal(deliveryBlockReason({ ...base, asos: [{ valid_until: '2026-12-02' }] }, today), 'Entrega bloqueada: ASO vencido em 02/12/2026.');
// Só o ASO mais recente vale
assert.equal(deliveryBlockReason({ ...base, asos: [{ valid_until: '2025-01-01' }, { valid_until: '2027-01-01' }] }, today), null);
// NR vencida bloqueia; renovada (mais recente) libera; a que venceu primeiro aparece
const nr35old = { training_id: 'nr35', nr_code: 'NR-35', valid_until: '2026-11-01', completed_at: '2024-11-01' };
const nr35new = { training_id: 'nr35', nr_code: 'NR-35', valid_until: '2028-11-01', completed_at: '2026-11-02' };
const nr10old = { training_id: 'nr10', nr_code: 'NR-10', valid_until: '2026-10-15', completed_at: '2024-10-15' };
assert.equal(deliveryBlockReason({ ...base, trainings: [nr35old] }, today), 'Entrega bloqueada: treinamento NR-35 vencido em 01/11/2026.');
assert.equal(deliveryBlockReason({ ...base, trainings: [nr35old, nr35new] }, today), null);
assert.equal(deliveryBlockReason({ ...base, trainings: [nr35old, nr10old] }, today), 'Entrega bloqueada: treinamento NR-10 vencido em 15/10/2026.');
// ASO é conferido antes da NR
assert.match(deliveryBlockReason({ ...base, asos: [], trainings: [nr35old] }, today) ?? '', /ASO/);
// Aptidão sem NR registrada
assert.equal(deliveryBlockReason({ ...base, aptForHeight: true }, today), 'Entrega bloqueada: colaborador apto para altura sem treinamento NR-35 registrado.');
assert.equal(deliveryBlockReason({ ...base, aptForHeight: true, trainings: [nr35new] }, today), null);
assert.equal(deliveryBlockReason({ ...base, aptForConfinedSpace: true, trainings: [nr35new] }, today), 'Entrega bloqueada: colaborador apto para espaço confinado sem treinamento NR-33 registrado.');
assert.equal(deliveryBlockReason({ ...base, aptForConfinedSpace: true, trainings: [{ training_id: 'x', nr_code: 'NR 33', valid_until: '2027-01-01' }] }, today), null);
// Tipo de item: só MATERIAL passa
assert.equal(requiresWorkerCompliance('MATERIAL'), false);
assert.equal(requiresWorkerCompliance('EPI'), true);
assert.equal(requiresWorkerCompliance('FERRAMENTA'), true);
assert.equal(requiresWorkerCompliance(null), true);
// Erro do banco
assert.equal(complianceErrorMessage({ message: 'Entrega bloqueada: ASO vencido em 02/12/2026.' }), 'Entrega bloqueada: ASO vencido em 02/12/2026.');
assert.equal(complianceErrorMessage({ message: 'Saldo insuficiente' }), null);
assert.equal(complianceErrorMessage(null), null);
assert.equal(formatYmdBr('2026-01-09T00:00:00Z'), '09/01/2026');

console.log('delivery block: ok');
