import React, { useMemo, useState } from 'react';
import { useEpiAssets } from '../hooks/useEpiAssets';
import { useToast } from '../components/ui/Toast';
import { Package, Users, FileText, CheckCircle, ArrowRightLeft, AlertTriangle } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { uploadSignature, uploadImage } from '../lib/storage';
import { ymdToLocalNoonIso } from '../lib/dateUtils';
import { siteStockMap, requiresWorkerCompliance, complianceErrorMessage } from '../lib/compliance';
import { useDeliveryCompliance, recheckDeliveryBlock } from '../hooks/useDeliveryCompliance';
import { DeliveryBlockAlert } from '../components/ui/DeliveryBlockAlert';
import { SignaturePadModal } from '../components/ui/SignaturePadModal';
import { ReturnForm } from '../components/features/operations/ReturnForm';
import { ReplacementForm } from '../components/features/operations/ReplacementForm';
import { LossForm } from '../components/features/operations/LossForm';
import { TransferTab } from '../components/features/operations/TransferTab';
import { Eye, Edit, Trash2, Camera, Download } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

export function Operations() {
  const { epis, catalogs, workers, siteInventories, loading } = useEpiAssets();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState('entregas');
  const [isSignatureModalOpen, setIsSignatureModalOpen] = useState(false);
  const [pendingReplacement, setPendingReplacement] = useState<{workerId: string, oldEpiId: string, newEpiId: string} | null>(null);
  const [pendingReturn, setPendingReturn] = useState<{workerId: string, assignmentId: string} | null>(null);
  const [pendingLoss, setPendingLoss] = useState<{workerId: string, assignmentId: string, reason: string, observations?: string, catalogName?: string, catalogId?: string} | null>(null);

  // Form states
  const [selectedWorkerId, setSelectedWorkerId] = useState('');
  const [selectedCatalogId, setSelectedCatalogId] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [deliveryDate, setDeliveryDate] = useState(new Date().toISOString().slice(0, 10));
  const [observations, setObservations] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const { data: activeAssignments = [] } = useQuery({
    queryKey: ['active-epi-assignments'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('epi_assignments')
        .select('id, catalog_id, quantity')
        .is('returned_at', null)
        .is('deleted_at', null);
      if (error) throw error;
      return data || [];
    }
  });

  const invalidateAllRelatedQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['epi-assets'] });
    queryClient.invalidateQueries({ queryKey: ['active-epi-assignments'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    queryClient.invalidateQueries({ queryKey: ['epi-tracking-assignments'] });
    queryClient.invalidateQueries({ queryKey: ['workers'] });
  };


  const uploadPhoto = async (photoFile?: File): Promise<string | null> => {
    if (!photoFile) return null;
    return await uploadImage(photoFile, 'epi-evidence');
  };

  const selectedWorker = workers.find(w => w.id === selectedWorkerId);
  const workerSiteId = selectedWorker?.current_site_id || null;
  const workerSiteStock = useMemo(() => {
    if (!workerSiteId) return {} as Record<string, number>;
    return siteStockMap(siteInventories || [], workerSiteId);
  }, [siteInventories, workerSiteId]);

  const selectedCatalog = catalogs.find(c => c.id === selectedCatalogId);
  const availableStock = selectedCatalogId && workerSiteId ? (workerSiteStock[selectedCatalogId] ?? 0) : 0;

  // ASO/NR (#23): só bloqueia EPI e ferramenta; MATERIAL sai mesmo com ASO/NR vencido.
  const compliance = useDeliveryCompliance([selectedWorkerId]);
  const workerBlockReason = selectedWorkerId ? compliance.blocks[selectedWorkerId] ?? null : null;
  const itemNeedsCompliance = !selectedCatalog || requiresWorkerCompliance(selectedCatalog.item_type);
  const deliveryBlockReason = itemNeedsCompliance ? workerBlockReason : null;
  const complianceChecking = Boolean(selectedWorkerId) && itemNeedsCompliance && compliance.isLoading;

  const handleEntrega = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedWorkerId || !selectedCatalogId || quantity < 1) return;

    if (!workerSiteId) {
      toast({ type: 'error', title: 'Obra não vinculada', message: 'Este colaborador não possui obra vinculada para baixa de estoque.' });
      return;
    }

    if (deliveryBlockReason) {
      toast({ type: 'error', title: 'Entrega bloqueada', message: deliveryBlockReason });
      return;
    }

    if (quantity > availableStock) {
      toast({ type: 'error', title: 'Estoque Insuficiente', message: `Você solicitou ${quantity}, mas há apenas ${availableStock} disponíveis na obra do colaborador.` });
      return;
    }
    
    // Abrir o modal de assinatura antes de processar
    setIsSignatureModalOpen(true);
  };

  const processEntrega = async (signatureDataUrl: string, photoFile?: File) => {
    setSubmitting(true);
    let delivered = false;
    try {
      // Reconfere ASO/NR antes de subir assinatura/foto: sem arquivo solto se a entrega vai ser recusada
      if (selectedWorkerId && itemNeedsCompliance) {
        const fresh = await recheckDeliveryBlock(selectedWorkerId);
        if (fresh) {
          compliance.refetch();
          toast({ type: 'error', title: 'Entrega bloqueada', message: fresh });
          return;
        }
      }
      const photoUrl = await uploadPhoto(photoFile);
      const signatureUrl = await uploadSignature(signatureDataUrl);
      
      const catalog = catalogs.find(c => c.id === selectedCatalogId);
      if (!catalog) throw new Error("Item não encontrado.");
      if (!workerSiteId) throw new Error("Colaborador sem obra vinculada.");
      if ((workerSiteStock[selectedCatalogId] ?? 0) < quantity) throw new Error("Estoque insuficiente na obra do colaborador.");

      const assignmentsToInsert = Array(quantity).fill(null).map(() => ({
        worker_id: selectedWorkerId,
        catalog_id: selectedCatalogId,
        assigned_at: ymdToLocalNoonIso(deliveryDate),
        unit_price_at_delivery: Number(catalog.unit_price ?? 0),
        condition_on_delivery: 'GOOD' as const,
        digital_signature_url: signatureUrl,
        audit_selfie_url: photoUrl
      }));

      // O banco debita a obra do colaborador e grava o Kardex (trigger trg_epi_assignment_stock)
      const { error: insertError } = await supabase.from('epi_assignments').insert(assignmentsToInsert);
      if (insertError) throw insertError;
      delivered = true;

      toast({ type: 'success', title: 'Sucesso', message: `${quantity} item(ns) entregues, assinados e registrados na ficha.` });
      setSelectedWorkerId('');
      setSelectedCatalogId('');
      setQuantity(1);
      setObservations('');
      invalidateAllRelatedQueries();
    } catch (err: any) {
      // Bloqueio de ASO/NR vindo do banco (#23): o formulário continua preenchido
      const blocked = complianceErrorMessage(err);
      if (blocked) compliance.refetch();
      toast({ type: 'error', title: blocked ? 'Entrega bloqueada' : 'Erro na Operação', message: blocked ?? err.message });
    } finally {
      setSubmitting(false);
      // Na recusa a janela fica aberta e a assinatura não precisa ser refeita
      if (delivered) setIsSignatureModalOpen(false);
    }
  };


  const processReturn = async (signatureDataUrl: string, _photoFile?: File) => {
    if (!pendingReturn) return;
    setSubmitting(true);
    try {
      const signatureUrl = await uploadSignature(signatureDataUrl);

      // Devolução atômica via RPC: valida permissão, exige assinatura, credita obra de origem e grava Kardex
      const { error } = await supabase.rpc('return_epi', {
        p_assignment_id: pendingReturn.assignmentId,
        p_condition: 'GOOD',
        p_return_signature_url: signatureUrl,
        p_return_notes: null
      });
      if (error) throw error;

      toast({ type: 'success', title: 'Sucesso', message: 'Devolução registrada com sucesso.' });
      setPendingReturn(null);
      invalidateAllRelatedQueries();
    } catch (err: any) {
      toast({ type: 'error', title: 'Erro', message: err.message });
    } finally {
      setSubmitting(false);
      setIsSignatureModalOpen(false);
    }
  };

  const processLoss = async (signatureDataUrl: string, photoFile?: File) => {
    if (!pendingLoss) return;
    setSubmitting(true);
    try {
      const photoUrl = await uploadPhoto(photoFile);
      const signatureUrl = await uploadSignature(signatureDataUrl);

      const { error } = await supabase.rpc('register_epi_loss_atomic', {
        p_assignment_id: pendingLoss.assignmentId,
        p_reason: pendingLoss.reason,
        p_observations: pendingLoss.observations || null,
        p_signature_url: signatureUrl,
        p_selfie_url: photoUrl || null
      });
      if (error) throw error;
      
      toast({ type: 'success', title: 'Sucesso', message: 'Extravio registrado com assinatura e documentado em Medidas Disciplinares.' });
      setPendingLoss(null);
      invalidateAllRelatedQueries();
    } catch (err: any) {
      toast({ type: 'error', title: 'Erro', message: err.message });
    } finally {
      setSubmitting(false);
      setIsSignatureModalOpen(false);
    }
  };

  const processReplacement = async (signatureDataUrl: string, photoFile?: File) => {
    if (!pendingReplacement) return;
    setSubmitting(true);
    try {
      const photoUrl = await uploadPhoto(photoFile);
      const signatureUrl = await uploadSignature(signatureDataUrl);

      const { error } = await supabase.rpc('replace_epi_atomic', {
        p_worker_id: pendingReplacement.workerId,
        p_old_assignment_id: pendingReplacement.oldEpiId,
        p_new_catalog_id: pendingReplacement.newEpiId,
        p_signature_url: signatureUrl,
        p_selfie_url: photoUrl || null
      });
      if (error) throw error;

      toast({ type: 'success', title: 'Sucesso', message: 'Substituição atômica concluída e assinada com sucesso.' });
      setPendingReplacement(null);
      invalidateAllRelatedQueries();
    } catch (err: any) {
      toast({ type: 'error', title: 'Erro', message: err.message });
    } finally {
      setSubmitting(false);
      setIsSignatureModalOpen(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-foreground">Operações</h1>
        <p className="text-muted mt-2">Central de Movimentações: Entregas, Devoluções e Extravios.</p>
      </div>

      <div className="flex gap-2 border-b border-border overflow-x-auto">
        {[
          { id: 'entregas', label: 'Entregas' },
          { id: 'transferencias', label: 'Transferências por Obra' },
          { id: 'devolucoes', label: 'Devoluções' },
          { id: 'substituicoes', label: 'Substituições' },
          { id: 'extravios', label: 'Extravios' },
          { id: 'estoque', label: 'Estoque' }
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`px-4 py-2 font-medium text-sm transition-colors whitespace-nowrap relative ${activeTab === tab.id ? 'text-primary' : 'text-muted hover:text-foreground'}`}
          >
            {tab.label}
            {activeTab === tab.id && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary-dark" />}
          </button>
        ))}
      </div>

      <div className="bg-surface border border-border rounded-xl p-6">
        {activeTab === 'transferencias' && <TransferTab catalogs={catalogs} />}

        {activeTab === 'entregas' && (
          <div className="max-w-3xl">
            <h2 className="text-xl font-bold mb-4 flex items-center gap-2"><ArrowRightLeft className="w-5 h-5" /> Nova Entrega de EPI</h2>
            <form onSubmit={handleEntrega} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">Funcionário</label>
                  <select aria-label="Funcionário" required value={selectedWorkerId} onChange={e => setSelectedWorkerId(e.target.value)} className="w-full px-4 py-2 bg-background border border-border rounded-md">
                    <option value="">Selecione o Trabalhador</option>
                    {workers.map(w => <option key={w.id} value={w.id}>{w.full_name} - Mat: {w.registration_number}</option>)}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">EPI (Modelo)</label>
                  <select aria-label="EPI (Modelo)" required value={selectedCatalogId} onChange={e => setSelectedCatalogId(e.target.value)} className="w-full px-4 py-2 bg-background border border-border rounded-md">
                    <option value="">Selecione o EPI</option>
                    {catalogs.filter(c => c.status !== 'INACTIVE').map(c => {
                      const siteQty = workerSiteId ? (workerSiteStock[c.id] ?? 0) : (c.current_stock ?? 0);
                      const disabledOption = Boolean(workerSiteId && siteQty <= 0);
                      return (
                        <option key={c.id} value={c.id} disabled={disabledOption}>
                          {c.name} (CA: {c.ca_number || 'N/A'}) — {siteQty} {c.unit || 'un'}
                        </option>
                      );
                    })}
                  </select>
                  {selectedWorkerId && !workerSiteId && (
                    <p className="text-xs text-amber-500">Atenção: colaborador sem obra vinculada.</p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">Quantidade</label>
                  <input aria-label="Quantidade" type="number" min="1" required value={quantity} onChange={e => setQuantity(Number(e.target.value))} className="w-full px-4 py-2 bg-background border border-border rounded-md" />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">Data da Entrega</label>
                  <input aria-label="Data da Entrega" 
                    type="date" 
                    required 
                    value={deliveryDate} 
                    onChange={e => setDeliveryDate(e.target.value)} 
                    className="w-full px-4 py-2 bg-background border border-border rounded-md" 
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">Estoque Disponível na Obra</label>
                  <div className="w-full px-4 py-2 bg-surface-hover border border-border rounded-md text-foreground font-medium flex items-center gap-2">
                    {!selectedWorkerId ? '-' : !workerSiteId ? <span className="text-amber-500 text-xs">Sem Obra</span> : selectedCatalogId ? (availableStock > 0 ? <span className="text-emerald-500">{availableStock} {selectedCatalog?.unit || 'un.'}</span> : <span className="text-red-500">Sem Estoque</span>) : '-'}
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-sm font-medium text-muted">Observações</label>
                <textarea aria-label="Observações" value={observations} onChange={e => setObservations(e.target.value)} rows={3} className="w-full px-4 py-2 bg-background border border-border rounded-md" placeholder="Detalhes adicionais..." />
              </div>

              {itemNeedsCompliance && (
                <DeliveryBlockAlert reason={workerBlockReason} checkFailed={compliance.isError} onRetry={compliance.refetch} />
              )}

              <div className="flex justify-end pt-4">
                <button type="submit" disabled={submitting || Boolean(deliveryBlockReason) || complianceChecking || !selectedWorkerId || !workerSiteId || !selectedCatalogId || availableStock < quantity} className="px-6 py-2 bg-primary-dark text-background font-medium rounded-md hover:bg-primary-darker disabled:opacity-50">
                  {submitting ? 'Registrando...' : 'Confirmar Entrega'}
                </button>
              </div>
            </form>
          </div>
        )}

        {activeTab === 'devolucoes' && <ReturnForm workers={workers} setIsSignatureModalOpen={setIsSignatureModalOpen} setPendingReturn={setPendingReturn} />}
        {activeTab === 'substituicoes' && <ReplacementForm workers={workers} catalogs={catalogs} epis={epis} siteInventories={siteInventories} setIsSignatureModalOpen={setIsSignatureModalOpen} setPendingReplacement={setPendingReplacement} />}
        {activeTab === 'extravios' && <LossForm workers={workers} setIsSignatureModalOpen={setIsSignatureModalOpen} setPendingLoss={setPendingLoss} />}

        {activeTab === 'estoque' && (
          <div className="space-y-4">
            <h2 className="text-xl font-bold mb-4">Posição de Estoque (Disponíveis vs Em Uso)</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {catalogs.map(cat => {
                const available = cat.current_stock;
                const inUse = (activeAssignments as any[])
                  .filter((a: any) => a.catalog_id === cat.id)
                  .reduce((sum: number, a: any) => sum + (a.quantity || 1), 0);
                return (
                  <div key={cat.id} className="p-4 border border-border rounded-lg bg-background">
                    <h3 className="font-bold text-foreground truncate">{cat.name}</h3>
                    <p className="text-sm text-muted mb-2">CA: {cat.ca_number || 'N/A'}</p>
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-emerald-500 font-medium">{available} Disponíveis</span>
                      <span className="text-blue-500 font-medium">{inUse} Em Uso</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

      </div>

            <SignaturePadModal
        isOpen={isSignatureModalOpen}
        onClose={() => { setIsSignatureModalOpen(false); setPendingReplacement(null); setPendingReturn(null); setPendingLoss(null); }}
        onSave={(dataUrl) => {
          if (pendingReplacement) return processReplacement(dataUrl);
          if (pendingReturn) return processReturn(dataUrl);
          if (pendingLoss) return processLoss(dataUrl);
          return processEntrega(dataUrl);
        }}
        title={pendingReturn ? "Assinatura de Devolução" : pendingLoss ? "Assinatura de Extravio" : "Assinatura da Nova Entrega"}
        description={pendingLoss ? "Declaro para os devidos fins que perdi/extraviei o Equipamento de Proteção Individual (EPI) sob minha responsabilidade, assumindo as consequências legais e administrativas conforme política da empresa." : undefined}
      />
    </div>
  );
}
