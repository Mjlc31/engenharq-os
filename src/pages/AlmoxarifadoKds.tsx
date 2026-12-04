import React, { useState, useEffect, useRef, useCallback } from 'react';
import { motion } from 'motion/react';
import { Modal } from '../components/ui/Modal';
import { ListItemSkeleton } from '../components/ui/Skeleton';
import { StatusFilter } from '../components/ui/StatusFilter';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { uploadSignature } from '../lib/storage';
import { AlmoxarifadoOrder, AlmoxarifadoOrderItem, ConstructionSite, Worker, EpiCatalog } from '../types';
import { useAuth } from '../components/AuthProvider';
import { useToast } from '../components/ui/Toast';
import SignatureCanvas from 'react-signature-canvas';
import { 
  Tv, ExternalLink, Volume2, VolumeX, Plus, CheckCircle2,
  Clock, HardHat, User, AlertCircle, RefreshCw, X, Search, 
  Bell, FileCheck, ArrowRight, ShieldCheck, Check, History,
  SlidersHorizontal, PackagePlus, Trash2, BarChart3, WifiOff
} from 'lucide-react';
import { cn } from '../lib/utils';
import { AlmoxarifadoHistoryTab } from '../components/features/almoxarifado/AlmoxarifadoHistoryTab';
import { AlmoxarifadoKardexTab } from '../components/features/almoxarifado/AlmoxarifadoKardexTab';
import { AlmoxarifadoMetricsTab } from '../components/features/almoxarifado/AlmoxarifadoMetricsTab';
import { AlmoxarifadoStockEntryModal } from '../components/features/almoxarifado/AlmoxarifadoStockEntryModal';
import { AlmoxarifadoCancelOrderModal } from '../components/features/almoxarifado/AlmoxarifadoCancelOrderModal';

import { KDS_TV_CALL_EVENT, KDS_TV_CHANNEL, playKdsChime, slaLevel } from '../lib/kdsTv';

// Filtro rápido da fila do balcão. "Urgentes" = esperando há mais de 5 min (mesmo SLA do telão).
type QueueFilter = 'ALL' | 'PREPARING' | 'URGENT';
const QUEUE_SKELETON_ROWS = 3;
// A contagem de urgentes só precisa andar a cada 15 s; o cronômetro de cada card continua por segundo.
const URGENT_TICK_MS = 15_000;
const MODAL_MOTION = {
  initial: { opacity: 0, scale: 0.98 },
  animate: { opacity: 1, scale: 1 },
  transition: { duration: 0.15, ease: 'easeOut' as const },
};
import { transfersService } from '../services/transfersService';
import { siteStockMap, requiresWorkerCompliance, complianceErrorMessage } from '../lib/compliance';
import { useDeliveryCompliance, recheckDeliveryBlock } from '../hooks/useDeliveryCompliance';
import { DeliveryBlockAlert } from '../components/ui/DeliveryBlockAlert';
import { usePermission } from '../hooks/usePermission';
import { SignedImage } from '../components/ui/SignedMedia';
import { LiveClock, useSecondsTick } from '../components/features/almoxarifado/LiveClock';

export function AlmoxarifadoKds() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { toast } = useToast();

  const canCancelOrders = usePermission('operacoes', 'entregas');

  // Tab State
  const [activeTab, setActiveTab] = useState<'tv' | 'history' | 'kardex' | 'metrics'>('tv');

  // Orders State
  const [orders, setOrders] = useState<AlmoxarifadoOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [sites, setSites] = useState<ConstructionSite[]>([]);
  const [selectedSiteId, setSelectedSiteId] = useState<string>('ALL');
  // 4G instável às 7h: a fila não pode parecer vazia quando na verdade a busca falhou.
  const [loadFailed, setLoadFailed] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('ALL');
  const [urgentNowMs, setUrgentNowMs] = useState(() => Date.now());

  // Cancel/Delete Order Modal State
  const [orderToDelete, setOrderToDelete] = useState<AlmoxarifadoOrder | null>(null);

  // TV Controls
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [callingOrderId, setCallingOrderId] = useState<string | null>(null);

  // Delivery Modal State
  const [deliveryModalOrder, setDeliveryModalOrder] = useState<AlmoxarifadoOrder | null>(null);
  const [delivering, setDelivering] = useState(false);
  const signatureRef = useRef<SignatureCanvas | null>(null);

  // New Order Modal State
  const [isNewOrderModalOpen, setIsNewOrderModalOpen] = useState(false);
  const [workersList, setWorkersList] = useState<Worker[]>([]);
  const [catalogList, setCatalogList] = useState<EpiCatalog[]>([]);
  const [workerSearch, setWorkerSearch] = useState('');
  const [selectedWorker, setSelectedWorker] = useState<Worker | null>(null);
  const [selectedItems, setSelectedItems] = useState<{ catalog: EpiCatalog; quantity: number; size: string }[]>([]);
  const [epiSearch, setEpiSearch] = useState('');
  const [creatingOrder, setCreatingOrder] = useState(false);

  // Stock Entry Modal State
  const [isStockEntryModalOpen, setIsStockEntryModalOpen] = useState(false);

  // Preview Signature Modal
  const [previewSignatureUrl, setPreviewSignatureUrl] = useState<string | null>(null);

  // Fetch Sites & Catalog
  useEffect(() => {
    async function fetchInitialData() {
      const [sRes, cRes] = await Promise.all([
        supabase.from('construction_sites').select('*').is('deleted_at', null).order('name'),
        supabase.from('epi_catalog').select('*').is('deleted_at', null).eq('status', 'ACTIVE').order('name')
      ]);
      if (sRes.data) setSites(sRes.data as ConstructionSite[]);
      if (cRes.data) setCatalogList(cRes.data as EpiCatalog[]);
    }
    fetchInitialData();
  }, []);

  // Fetch Workers for quick order modal
  useEffect(() => {
    if (isNewOrderModalOpen && workersList.length === 0) {
      async function loadWorkers() {
        const { data } = await supabase
          .from('workers')
          .select('*')
          .is('deleted_at', null)
          .order('full_name')
          .limit(100);
        if (data) setWorkersList(data as Worker[]);
      }
      loadWorkers();
    }
  }, [isNewOrderModalOpen, workersList.length]);

  // Load Orders
  // Cada busca tem um número: resposta atrasada de uma obra anterior não sobrescreve a atual.
  const loadSeqRef = useRef(0);
  const loadOrders = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      let query = supabase
        .from('almoxarifado_orders')
        .select('*, worker:workers(*), site:construction_sites(name)')
        .is('deleted_at', null)
        .order('requested_at', { ascending: false });

      if (selectedSiteId !== 'ALL') {
        query = query.eq('site_id', selectedSiteId);
      }

      const { data, error } = await query.limit(100);
      if (seq !== loadSeqRef.current) return;
      if (error) throw error;
      setOrders((data || []) as unknown as AlmoxarifadoOrder[]);
      setLoadFailed(false);
      setLastUpdatedAt(new Date());
    } catch (err: unknown) {
      if (seq !== loadSeqRef.current) return;
      // Mantém a última fila válida na tela e mostra o banner de falha com "Tentar novamente".
      console.error('Erro ao carregar pedidos KDS:', err);
      setLoadFailed(true);
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [selectedSiteId]);

  // Trocou a obra: a fila da obra anterior sai da tela até chegar a resposta da nova.
  useEffect(() => {
    setOrders([]);
    setLastUpdatedAt(null);
    setLoadFailed(false);
    setLoading(true);
    loadOrders();
  }, [loadOrders]);

  useEffect(() => {
    const goOnline = () => { setIsOnline(true); loadOrders(); };
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, [loadOrders]);

  useEffect(() => {
    const timer = setInterval(() => setUrgentNowMs(Date.now()), URGENT_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  // Supabase Realtime Listener
  useEffect(() => {
    const channel = supabase
      .channel('kds-orders-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'almoxarifado_orders' },
        (payload) => {
          if (payload.eventType === 'INSERT') {
            if (soundEnabled) playKdsChime();
            loadOrders();
          } else if (payload.eventType === 'UPDATE' || payload.eventType === 'DELETE') {
            loadOrders();
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [soundEnabled, loadOrders]);

  // Canal do telão (/kds/tv): o "Chamar" daqui destaca o pedido lá, em outra janela ou outro aparelho.
  const tvChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  useEffect(() => {
    const channel = supabase.channel(KDS_TV_CHANNEL).subscribe();
    tvChannelRef.current = channel;
    return () => {
      tvChannelRef.current = null;
      supabase.removeChannel(channel);
    };
  }, []);

  const openTv = () => {
    const url = selectedSiteId === 'ALL' ? '/kds/tv' : `/kds/tv?obra=${selectedSiteId}`;
    window.open(url, 'engenharq-telao');
  };

  // Chamar Trabalhador (Highlight + Audio + telão)
  const handleCallOrder = (order: AlmoxarifadoOrder) => {
    setCallingOrderId(order.id);
    tvChannelRef.current?.send({ type: 'broadcast', event: KDS_TV_CALL_EVENT, payload: { orderId: order.id } });
    if (soundEnabled) {
      playKdsChime();
    }
    toast({
      type: 'info',
      title: `Chamando Pedido #${order.order_number}`,
      message: `${order.worker?.full_name || 'Colaborador'} chamado no painel do balcão.`
    });
    setTimeout(() => {
      setCallingOrderId(null);
    }, 4000);
  };

  // Confirmar Entrega (com Stored Procedure ACID completa)
  const handleConfirmDelivery = async () => {
    if (!deliveryModalOrder) return;
    const blocked = orderBlockReason(deliveryModalOrder);
    if (blocked) {
      toast({ type: 'error', title: 'Entrega bloqueada', message: blocked });
      return;
    }
    // NR-6: sem assinatura do recebedor não há prova de entrega
    if (!signatureRef.current || signatureRef.current.isEmpty()) {
      toast({ type: 'error', title: 'Assinatura obrigatória', message: 'O colaborador precisa assinar antes de confirmar a entrega.' });
      return;
    }
    const signatureDataUrl = signatureRef.current.toDataURL('image/png');
    setDelivering(true);
    try {
      // Reconfere ASO/NR antes de subir a assinatura: sem arquivo solto se a entrega vai ser recusada
      if (deliveryModalOrder.worker_id && orderNeedsCompliance(deliveryModalOrder)) {
        const fresh = await recheckDeliveryBlock(deliveryModalOrder.worker_id);
        if (fresh) {
          compliance.refetch();
          toast({ type: 'error', title: 'Entrega bloqueada', message: fresh });
          return;
        }
      }
      const signatureUrl = await uploadSignature(signatureDataUrl);
      const deliveredBy = user?.email || 'Almoxarife';

      // Entrega atômica: cautelas, baixa na obra e Kardex numa transação. Sem fallback no cliente:
      // se o banco recusar (ex.: saldo insuficiente), a comanda continua na fila e o erro aparece no toast.
      const { error: rpcError } = await (supabase.rpc as any)('complete_almoxarifado_order', {
        p_order_id: deliveryModalOrder.id,
        p_delivered_by: deliveredBy,
        p_signature_url: signatureUrl,
        p_selfie_url: undefined
      });
      if (rpcError) throw rpcError;

      if (soundEnabled) playKdsChime();
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try { navigator.vibrate([50, 50, 100]); } catch { /* vibração é opcional */ }
      }
      toast({
        type: 'success',
        title: 'Entrega Concluída!',
        message: `Pedido #${deliveryModalOrder.order_number} entregue com sucesso.`
      });

      queryClient.invalidateQueries({ queryKey: ['epi-assets'] });
      queryClient.invalidateQueries({ queryKey: ['active-epi-assignments'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['epi-tracking-assignments'] });
      queryClient.invalidateQueries({ queryKey: ['workers'] });

      setDeliveryModalOrder(null);
      await loadOrders();
    } catch (err: any) {
      console.error('Erro ao finalizar entrega:', err);
      // Bloqueio de ASO/NR vindo do banco (#23): a comanda e a assinatura continuam na tela
      const blockedByDb = complianceErrorMessage(err);
      if (blockedByDb) compliance.refetch();
      toast({
        type: 'error',
        title: blockedByDb ? 'Entrega bloqueada' : 'Erro na Entrega',
        message: blockedByDb ?? (err.message || 'Falha ao confirmar entrega.')
      });
    } finally {
      setDelivering(false);
    }
  };

  // Criar Pedido Rápido no Balcão
  const handleCreateQuickOrder = async (deliverImmediately: boolean = false) => {
    if (!selectedWorker) {
      toast({ type: 'warning', title: 'Atenção', message: 'Selecione um colaborador.' });
      return;
    }
    if (selectedItems.length === 0) {
      toast({ type: 'warning', title: 'Atenção', message: 'Adicione pelo menos 1 EPI ao pedido.' });
      return;
    }

    // A baixa sai do estoque de uma obra: sem obra, o pedido não pode ser entregue depois
    const siteId = orderSiteId;
    if (!siteId) {
      toast({
        type: 'warning',
        title: 'Escolha a obra',
        message: 'Este colaborador não está alocado em nenhuma obra. Selecione a obra no campo "Obra" do topo ou aloque o colaborador numa obra no cadastro.'
      });
      return;
    }

    setCreatingOrder(true);
    try {
      const itemsPayload: AlmoxarifadoOrderItem[] = selectedItems.map(si => ({
        catalog_id: si.catalog.id,
        name: si.catalog.name,
        quantity: si.quantity,
        size: si.size || null,
        ca_number: si.catalog.ca_number || null,
        unit_price: si.catalog.unit_price || 0
      }));

      const now = new Date().toISOString();

      const { data, error } = await supabase
        .from('almoxarifado_orders')
        .insert({
          worker_id: selectedWorker.id,
          site_id: siteId,
          status: 'PREPARING',
          items: itemsPayload as any,
          requested_at: now
        })
        .select('*, worker:workers(*), site:construction_sites(name)')
        .single();

      if (error) throw error;

      if (soundEnabled) playKdsChime();
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try { navigator.vibrate([50, 50, 100]); } catch { /* vibração é opcional */ }
      }
      toast({
        type: 'success',
        title: 'Pedido Registrado',
        message: `Pedido #${data.order_number} adicionado à fila do Almoxarifado!`
      });

      setIsNewOrderModalOpen(false);
      setSelectedWorker(null);
      setSelectedItems([]);
      setWorkerSearch('');
      setEpiSearch('');
      await loadOrders();

      if (deliverImmediately && data) {
        setDeliveryModalOrder(data as unknown as AlmoxarifadoOrder);
      }
    } catch (err: any) {
      toast({
        type: 'error',
        title: 'Erro ao Criar Pedido',
        message: err.message || 'Falha ao salvar no banco.'
      });
    } finally {
      setCreatingOrder(false);
    }
  };

  // Filtragem dos pedidos para o KDS TV
  const preparingOrders = orders
    .filter(o => o.status === 'PREPARING' || o.status === 'READY')
    .sort((a, b) => new Date(a.requested_at).getTime() - new Date(b.requested_at).getTime());

  // ASO/NR de quem está na fila (#23). Comanda só de MATERIAL não bloqueia; item fora do catálogo ativo conta como EPI.
  const compliance = useDeliveryCompliance([...preparingOrders.map(o => o.worker_id), deliveryModalOrder?.worker_id]);
  const orderNeedsCompliance = (order: AlmoxarifadoOrder) => {
    const items = Array.isArray(order.items) ? order.items : [];
    return items.some(it => requiresWorkerCompliance(catalogList.find(c => c.id === it.catalog_id)?.item_type ?? 'EPI'));
  };
  function orderBlockReason(order: AlmoxarifadoOrder): string | null {
    if (!order.worker_id || !orderNeedsCompliance(order)) return null;
    return compliance.blocks[order.worker_id] ?? null;
  }
  const modalBlockReason = deliveryModalOrder ? orderBlockReason(deliveryModalOrder) : null;
  const modalComplianceChecking = Boolean(deliveryModalOrder?.worker_id) && compliance.isLoading;
  const isUrgent = (o: AlmoxarifadoOrder) => slaLevel((urgentNowMs - new Date(o.requested_at).getTime()) / 1000) === 'late';
  const urgentCount = preparingOrders.filter(isUrgent).length;
  const separatingCount = preparingOrders.filter(o => o.status === 'PREPARING').length;
  const visibleQueue = queueFilter === 'URGENT'
    ? preparingOrders.filter(isUrgent)
    : queueFilter === 'PREPARING'
      ? preparingOrders.filter(o => o.status === 'PREPARING')
      : preparingOrders;
  const firstLoad = loading && !lastUpdatedAt;
  // Nenhuma resposta válida ainda (ex.: rede caída às 7h): não dá para dizer que a fila está vazia.
  const noData = !lastUpdatedAt && !loading && loadFailed;
  const stale = loadFailed || !isOnline;
  const countText = (n: number) => (noData ? '—' : String(n));

  const deliveredOrders = orders
    .filter(o => o.status === 'DELIVERED')
    .sort((a, b) => new Date(b.delivered_at || b.updated_at).getTime() - new Date(a.delivered_at || a.updated_at).getTime());

  // Métricas do turno
  const todayDeliveredCount = deliveredOrders.filter(o => {
    if (!o.delivered_at) return false;
    const d = new Date(o.delivered_at);
    const today = new Date();
    return d.toDateString() === today.toDateString();
  }).length;

  // Formatador de Hora (HH:mm)
  const formatTime = useCallback((isoString?: string | null) => {
    if (!isoString) return '--:--';
    return new Date(isoString).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }, []);

  // Workers filtrados no modal
  const filteredWorkers = workersList.filter(w => {
    if (!workerSearch.trim()) return true;
    const q = workerSearch.toLowerCase();
    return (
      w.full_name.toLowerCase().includes(q) ||
      w.registration_number.toLowerCase().includes(q) ||
      (w.cpf && w.cpf.includes(q))
    );
  });

  // EPIs filtrados no modal
  // Obra do pedido (a mesma usada ao lançar): só itens com saldo nela podem entrar
  const orderSiteId = selectedWorker?.current_site_id || (selectedSiteId !== 'ALL' ? selectedSiteId : null);
  const [orderSiteStock, setOrderSiteStock] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!isNewOrderModalOpen || !orderSiteId) { setOrderSiteStock({}); return; }
    let active = true;
    transfersService.fetchSiteInventory(orderSiteId)
      .then(rows => { if (active) setOrderSiteStock(siteStockMap(rows)); })
      .catch(() => toast({ type: 'error', title: 'Erro', message: 'Falha ao carregar o saldo da obra do pedido.' }));
    return () => { active = false; };
  }, [isNewOrderModalOpen, orderSiteId, toast]);

  const filteredCatalog = catalogList.filter(c => {
    const stockAvailable = orderSiteId ? (orderSiteStock[c.id] ?? 0) : (c.current_stock ?? 0);
    if (stockAvailable <= 0) return false;
    if (!epiSearch.trim()) return true;
    const q = epiSearch.toLowerCase();
    return (
      c.name.toLowerCase().includes(q) ||
      c.category.toLowerCase().includes(q) ||
      (c.ca_number && c.ca_number.includes(q))
    );
  });

  return (
    <div className={cn(
      "flex flex-col flex-1 bg-background text-foreground font-sans transition-all selection:bg-primary/30 selection:text-foreground space-y-4"
    )}>
      
      {/* Top Header / TV Control Bar */}
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4 shrink-0 bg-surface/40 p-4 rounded-2xl border border-border shadow-xs">
        <div className="flex items-center gap-3">
          <div className="flex items-center justify-center w-11 h-11 rounded-xl bg-primary/10 border border-primary/25 text-primary shadow-xs shadow-primary/10">
            <Tv className="w-5 h-5 animate-pulse" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl md:text-2xl font-bold tracking-tight text-foreground uppercase">
                Painel Almoxarifado <span className="text-primary">EngenharQ</span>
              </h1>
              <span className="flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-bold uppercase rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/25">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                Ao Vivo
              </span>
            </div>
            <p className="text-xs text-muted font-mono tabular-nums">
              Central de Atendimento, Comandas Rápidas & Histórico Transacional
            </p>
          </div>
        </div>

        {/* Center: Live Clock & Obra Selector */}
        <div className="flex flex-wrap items-center gap-3 min-w-0 max-w-full">
          <div className="bg-surface border border-border rounded-xl px-3 py-1.5 flex items-center gap-2 shadow-xs min-w-0 max-w-full">
            <span className="text-xs text-muted font-medium">Obra:</span>
            <select aria-label="Filtrar por obra"
              value={selectedSiteId}
              onChange={e => setSelectedSiteId(e.target.value)}
              className="min-w-0 max-w-full bg-transparent text-xs font-semibold text-foreground focus:outline-none cursor-pointer"
            >
              <option value="ALL" className="bg-surface text-foreground">Todas as Obras (Geral)</option>
              {sites.map(s => (
                <option key={s.id} value={s.id} className="bg-surface text-foreground">{s.name}</option>
              ))}
            </select>
          </div>

          <LiveClock
            showDate
            className="bg-surface border border-border rounded-xl px-4 py-1.5 text-center font-mono tabular-nums shadow-xs"
            timeClassName="text-xl md:text-2xl font-bold text-primary tracking-wider"
            dateClassName="text-xs text-muted uppercase tracking-widest font-sans"
          />
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
          {/* Subir Estoque / Entrada NF */}
          <button
            aria-label="Subir Estoque / Entrada NF"
            onClick={() => setIsStockEntryModalOpen(true)}
            className="min-h-12 flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-surface hover:bg-surface-hover text-foreground border border-border font-semibold text-xs transition-all active:scale-95 cursor-pointer shadow-2xs"
            title="Registrar recebimento de carga / NF na obra"
          >
            <PackagePlus className="w-4 h-4 text-emerald-400" />
            <span className="hidden sm:inline">+ Subir Estoque</span>
          </button>

          {/* Nova Retirada no Balcão */}
          <button
            onClick={() => setIsNewOrderModalOpen(true)}
            className="min-h-12 flex items-center gap-2 px-4 py-2 rounded-xl bg-primary-dark hover:bg-primary-darker text-white font-semibold text-xs md:text-sm shadow-md shadow-primary/20 transition-all active:scale-95 cursor-pointer"
          >
            <Plus className="w-4 h-4 stroke-[2.5]" />
            <span>+ Nova Solicitação</span>
          </button>

          {/* Som / Bip */}
          <button
            aria-label={soundEnabled ? 'Silenciar alertas sonoros' : 'Ativar alertas sonoros'}
            onClick={() => setSoundEnabled(!soundEnabled)}
            className={cn(
              "min-h-12 min-w-12 flex items-center justify-center p-2.5 rounded-xl border transition-all cursor-pointer",
              soundEnabled ? "bg-primary/10 border-primary/30 text-primary" : "bg-surface border-border text-muted hover:text-foreground"
            )}
            title={soundEnabled ? "Som Ativado (Clique p/ silenciar)" : "Som Silenciado (Clique p/ ativar)"}
          >
            {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>

          {/* Telão do balcão: página só de leitura em janela própria, para arrastar até a TV */}
          <button
            onClick={openTv}
            className="min-h-12 flex items-center gap-2 px-3 py-2.5 rounded-xl bg-surface border border-border text-muted hover:text-foreground hover:bg-surface-hover transition-all cursor-pointer text-xs font-semibold"
            title="Abre o telão da fila em uma nova janela (arraste para a TV)"
          >
            <ExternalLink className="w-4 h-4" aria-hidden="true" />
            <span>Abrir telão</span>
          </button>

          {/* Recarregar */}
          <button
            aria-label="Atualizar dados da fila"
            onClick={loadOrders}
            className="min-h-12 min-w-12 flex items-center justify-center p-2.5 rounded-xl bg-surface border border-border text-muted hover:text-foreground hover:bg-surface-hover transition-all cursor-pointer"
            title="Atualizar Dados"
          >
            <RefreshCw className={cn("w-4 h-4", loading && "animate-spin")} />
          </button>
        </div>
      </header>

      {/* Tabs Navigation */}
        <div className="flex gap-2 border-b border-border overflow-x-auto shrink-0">
          <button
            onClick={() => setActiveTab('tv')}
            className={cn(
              "flex items-center gap-2 px-4 py-2.5 font-semibold text-xs uppercase tracking-wider transition-all relative cursor-pointer",
              activeTab === 'tv' ? "text-primary" : "text-muted hover:text-foreground"
            )}
          >
            <Tv className="w-4 h-4" />
            <span>1. Fila do Balcão (Ao Vivo)</span>
            {activeTab === 'tv' && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary-dark" />}
          </button>

          <button
            onClick={() => setActiveTab('history')}
            className={cn(
              "flex items-center gap-2 px-4 py-2.5 font-semibold text-xs uppercase tracking-wider transition-all relative cursor-pointer",
              activeTab === 'history' ? "text-primary" : "text-muted hover:text-foreground"
            )}
          >
            <History className="w-4 h-4" />
            <span>2. Histórico com Data e Hora</span>
            {orders.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-xs font-mono tabular-nums bg-surface border border-border text-muted">
                {orders.length}
              </span>
            )}
            {activeTab === 'history' && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary-dark" />}
          </button>

          <button
            onClick={() => setActiveTab('kardex')}
            className={cn(
              "flex items-center gap-2 px-4 py-2.5 font-semibold text-xs uppercase tracking-wider transition-all relative cursor-pointer",
              activeTab === 'kardex' ? "text-primary" : "text-muted hover:text-foreground"
            )}
          >
            <SlidersHorizontal className="w-4 h-4" />
            <span>3. Extrato & Movimentações de Estoque</span>
            {activeTab === 'kardex' && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary-dark" />}
          </button>

          <button
            onClick={() => setActiveTab('metrics')}
            className={cn(
              "flex items-center gap-2 px-4 py-2.5 font-semibold text-xs uppercase tracking-wider transition-all relative cursor-pointer",
              activeTab === 'metrics' ? "text-primary" : "text-muted hover:text-foreground"
            )}
          >
            <BarChart3 className="w-4 h-4" />
            <span>4. Indicadores & Desempenho</span>
            {activeTab === 'metrics' && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary-dark" />}
          </button>
        </div>

      {/* ================= TAB 1: FILA DO BALCÃO (AO VIVO) ================= */}
      {activeTab === 'tv' && (
        <div className="flex flex-col flex-1 min-h-0 space-y-4">
          {/* Stats Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 shrink-0">
            <div className="bg-surface border border-border rounded-xl p-3.5 flex items-center justify-between hover:border-primary/40 transition-all shadow-xs">
              <div className="space-y-0.5">
                <p className="text-xs text-muted uppercase tracking-wider font-semibold">Em Fila / Separação</p>
                <p className="text-2xl font-bold font-mono tabular-nums tracking-tight text-foreground">{countText(preparingOrders.length)}</p>
                <p className="text-xs text-muted">{noData ? 'Fila não carregada' : preparingOrders.length > 0 ? `${preparingOrders.length} aguardando separação` : 'Fila zerada'}</p>
              </div>
              <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 bg-primary/10 text-primary border border-primary/20">
                <Clock className="w-4 h-4" />
              </div>
            </div>

            <div className="bg-surface border border-border rounded-xl p-3.5 flex items-center justify-between hover:border-emerald-500/40 transition-all shadow-xs">
              <div className="space-y-0.5">
                <p className="text-xs text-muted uppercase tracking-wider font-semibold">Entregues Hoje</p>
                <p className="text-2xl font-bold font-mono tabular-nums tracking-tight text-emerald-400">{countText(todayDeliveredCount)}</p>
                <p className="text-xs text-muted">Expedidos no turno</p>
              </div>
              <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                <CheckCircle2 className="w-4 h-4" />
              </div>
            </div>

            <div className="bg-surface border border-border rounded-xl p-3.5 flex items-center justify-between hover:border-blue-500/40 transition-all shadow-xs">
              <div className="space-y-0.5">
                <p className="text-xs text-muted uppercase tracking-wider font-semibold">Total de Histórico</p>
                <p className="text-2xl font-bold font-mono tabular-nums tracking-tight text-foreground">{countText(orders.length)}</p>
                <p className="text-xs text-muted">Movimentações gerais</p>
              </div>
              <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 bg-blue-500/10 text-blue-400 border border-blue-500/20">
                <HardHat className="w-4 h-4" />
              </div>
            </div>

            <div className="bg-surface border border-border rounded-xl p-3.5 flex items-center justify-between hover:border-emerald-500/40 transition-all shadow-xs">
              <div className="space-y-0.5">
                <p className="text-xs text-muted uppercase tracking-wider font-semibold">Status Balcão</p>
                <p className={cn("text-sm font-bold flex items-center gap-1.5 mt-1 font-mono tabular-nums", stale ? "text-red-400" : "text-emerald-400")}>
                  <span className={cn("w-2 h-2 rounded-full", stale ? "bg-red-500" : "bg-emerald-500 animate-pulse")} />
                  {stale ? 'SEM SINCRONIA' : 'OPERANDO'}
                </p>
                <p className="text-xs text-muted">{stale ? 'Fila pode estar desatualizada' : 'Sincronização ativa'}</p>
              </div>
              <div className={cn("w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border", stale ? "bg-red-500/10 text-red-400 border-red-500/20" : "bg-emerald-500/10 text-emerald-400 border-emerald-500/20")}>
                {stale ? <WifiOff className="w-4 h-4" /> : <ShieldCheck className="w-4 h-4" />}
              </div>
            </div>
          </div>

          {/* Falha de rede / 4G instável: nunca deixar a fila "vazia" em silêncio */}
          {stale && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-red-400 shrink-0">
              <div className="flex items-start gap-2 min-w-0">
                <WifiOff className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-sm font-bold">
                    {!isOnline ? 'Sem internet: a fila pode estar desatualizada' : 'Falha ao carregar a fila do balcão'}
                  </p>
                  <p className="text-xs text-red-300">
                    {lastUpdatedAt
                      ? <>Última atualização às <span className="font-mono tabular-nums">{lastUpdatedAt.toLocaleTimeString('pt-BR')}</span>.</>
                      : 'Nenhuma atualização recebida ainda.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={loadOrders}
                className="min-h-12 flex items-center gap-2 px-4 rounded-xl border border-red-500/40 bg-red-500/15 hover:bg-red-500/25 text-red-300 font-semibold text-sm transition-colors cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" aria-hidden="true" />
                Tentar novamente
              </button>
            </div>
          )}

          {/* Main Split-Screen Display (Fast-Food KDS) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 flex-1 min-h-[500px]">
            
            {/* ================= COLUNA ESQUERDA: EM SEPARAÇÃO / FILA ================= */}
            <section className="flex flex-col bg-surface/50 border border-primary/30 rounded-2xl p-4 overflow-hidden shadow-lg">
              <div className="flex items-center justify-between border-b border-border pb-3 mb-3 shrink-0">
                <div className="flex items-center gap-2">
                  <span className="flex h-2.5 w-2.5 relative">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-primary-dark opacity-75" />
                    <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-primary-dark" />
                  </span>
                  <h2 className="text-base md:text-lg font-bold uppercase tracking-tight text-foreground">
                    1. Em Separação / Fila
                  </h2>
                </div>
                <span className="px-2.5 py-1 text-xs font-mono tabular-nums font-semibold rounded-full bg-primary/10 text-primary border border-primary/20">
                  {countText(preparingOrders.length)} aguardando
                </span>
              </div>

              <div className="shrink-0 mb-3">
                <StatusFilter<QueueFilter>
                  touch
                  label="Filtrar fila do balcão"
                  value={queueFilter}
                  onChange={setQueueFilter}
                  options={[
                    { value: 'ALL', label: 'Todos', count: preparingOrders.length },
                    { value: 'PREPARING', label: 'Em separação', count: separatingCount },
                    { value: 'URGENT', label: 'Urgentes >5min', count: urgentCount },
                  ]}
                />
              </div>

              <div className="flex-1 overflow-y-auto pr-1 space-y-3">
                {firstLoad ? (
                  <div aria-busy="true" aria-label="Carregando fila">
                    {Array.from({ length: QUEUE_SKELETON_ROWS }).map((_, i) => <ListItemSkeleton key={i} />)}
                  </div>
                ) : noData ? (
                  <QueueLoadError what="a fila" onRetry={loadOrders} />
                ) : preparingOrders.length > 0 && visibleQueue.length === 0 ? (
                  <p className="text-sm text-muted text-center py-8">Nenhum pedido neste filtro.</p>
                ) : preparingOrders.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center p-8 text-muted">
                    <div className="w-14 h-14 rounded-2xl bg-surface flex items-center justify-center mb-3 border border-border shadow-xs">
                      <CheckCircle2 className="w-7 h-7 text-muted" />
                    </div>
                    <h3 className="text-base font-semibold text-foreground">Nenhum Pedido na Fila</h3>
                    <p className="text-xs text-muted mt-1 max-w-xs">
                      O balcão de atendimento está livre. Novos pedidos registrados aparecerão aqui em tempo real.
                    </p>
                    <button
                      onClick={() => setIsNewOrderModalOpen(true)}
                      className="mt-4 min-h-12 px-4 py-2 text-sm font-semibold text-primary bg-primary/10 hover:bg-primary/20 border border-primary/25 rounded-xl transition-colors cursor-pointer"
                    >
                      + Lançar Pedido Balcão
                    </button>
                  </div>
                ) : (
                  visibleQueue.map(order => (
                    <KdsPreparingCard
                      key={order.id}
                      order={order}
                      isCalling={callingOrderId === order.id}
                      formatTime={formatTime}
                      blockReason={orderBlockReason(order)}
                      onCallOrder={handleCallOrder}
                      onDeliverOrder={setDeliveryModalOrder}
                      onCancelOrder={setOrderToDelete}
                    />
                  ))
                )}
              </div>
            </section>

            {/* ================= COLUNA DIREITA: ENTREGUES RECENTEMENTE ================= */}
            <section className="flex flex-col bg-surface/50 border border-emerald-500/30 rounded-2xl p-4 overflow-hidden shadow-lg">
              <div className="flex items-center justify-between border-b border-border pb-3 mb-3 shrink-0">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                  <h2 className="text-base md:text-lg font-bold uppercase tracking-tight text-foreground">
                    2. Entregues Recentemente / Prontos
                  </h2>
                </div>
                <span className="px-2.5 py-1 text-xs font-mono tabular-nums font-semibold rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                  {countText(deliveredOrders.length)} entregas
                </span>
              </div>

              <div className="flex-1 overflow-y-auto pr-1 space-y-3">
                {firstLoad ? (
                  <div aria-busy="true" aria-label="Carregando entregas">
                    {Array.from({ length: QUEUE_SKELETON_ROWS }).map((_, i) => <ListItemSkeleton key={i} />)}
                  </div>
                ) : noData ? (
                  <QueueLoadError what="as entregas" onRetry={loadOrders} />
                ) : deliveredOrders.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center p-8 text-muted">
                    <div className="w-14 h-14 rounded-2xl bg-surface flex items-center justify-center mb-3 border border-border shadow-xs">
                      <Clock className="w-7 h-7 text-muted" />
                    </div>
                    <h3 className="text-base font-semibold text-foreground">Nenhuma Entrega Registrada</h3>
                    <p className="text-xs text-muted mt-1 max-w-xs">
                      Assim que os EPIs forem conferidos e entregues, os comprovantes e horários de saída aparecerão aqui.
                    </p>
                  </div>
                ) : (
                  deliveredOrders.slice(0, 15).map(order => (
                    <div
                      key={order.id}
                      className="rounded-xl border border-border bg-surface p-4 transition-all hover:border-border/80 shadow-xs"
                    >
                      {/* Header Card Entregue */}
                      <div className="flex items-center justify-between gap-2 border-b border-border/80 pb-2 mb-2.5">
                        <div className="flex items-center gap-2">
                          <span className="text-base font-bold font-mono tabular-nums text-foreground">
                            #{order.order_number}
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/25 flex items-center gap-1 font-mono tabular-nums">
                            <Check className="w-3 h-3 stroke-[2.5]" />
                            Entregue às {formatTime(order.delivered_at)}
                          </span>
                        </div>

                        <span className="text-xs text-muted font-mono tabular-nums">
                          {order.delivered_at ? new Date(order.delivered_at).toLocaleDateString('pt-BR') : ''}
                        </span>
                      </div>

                      {/* Colaborador que retirou */}
                      <div className="flex items-center justify-between gap-3 mb-2.5">
                        <div className="min-w-0">
                          <h4 className="text-sm font-bold text-foreground truncate">
                            {order.worker?.full_name || 'Colaborador'}
                          </h4>
                          <p className="text-xs text-muted truncate">
                            {order.worker?.current_role || 'Função'} • Matrícula: <span className="font-mono tabular-nums text-foreground">{order.worker?.registration_number}</span>
                          </p>
                        </div>

                        {/* Comprovante / Assinatura Badge & Estorno */}
                        <div className="flex items-center gap-1.5">
                          {order.signature_url ? (
                            <button
                              onClick={() => setPreviewSignatureUrl(order.signature_url!)}
                              className="min-h-12 flex items-center gap-1.5 px-3 rounded-xl bg-surface-hover hover:bg-border border border-border text-emerald-400 text-xs font-medium transition-colors cursor-pointer shadow-2xs"
                              title="Clique para visualizar assinatura"
                            >
                              <FileCheck className="w-3.5 h-3.5" />
                              <span>Assinado [Ver]</span>
                            </button>
                          ) : (
                            <span className="px-2.5 py-0.5 rounded-full bg-surface-hover border border-border text-muted text-xs font-mono tabular-nums">
                              Confirmado
                            </span>
                          )}

                          {canCancelOrders && (
                            <button
                              aria-label="Estornar ou excluir entrega"
                              onClick={() => setOrderToDelete(order)}
                              className="min-h-12 min-w-12 flex items-center justify-center rounded-xl bg-surface-hover hover:bg-red-500/15 text-muted hover:text-red-400 border border-border hover:border-red-500/30 transition-colors cursor-pointer"
                              title="Estornar / Excluir Entrega"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Resumo dos Itens Entregues */}
                      <div className="bg-background/80 rounded-xl p-2.5 text-xs border border-border/80">
                        <div className="flex flex-wrap gap-2">
                          {(Array.isArray(order.items) ? order.items : []).map((it, idx) => (
                            <span key={idx} className="inline-flex items-center gap-1 bg-surface border border-border px-2 py-0.5 rounded-lg text-xs text-foreground">
                              <strong className="text-emerald-400 font-mono tabular-nums">{it.quantity}x</strong> {it.name}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>

          </div>
        </div>
      )}

      {/* ================= TAB 2: HISTÓRICO DETALHADO (DATA E HORA) ================= */}
      {activeTab === 'history' && (
        <AlmoxarifadoHistoryTab
          orders={orders}
          sites={sites}
          selectedSiteId={selectedSiteId}
          onSelectSiteId={setSelectedSiteId}
          loading={loading}
          onRefresh={loadOrders}
        />
      )}

      {/* ================= TAB 3: EXTRATO & MOVIMENTAÇÕES DE ESTOQUE ================= */}
      {activeTab === 'kardex' && (
        <AlmoxarifadoKardexTab
          sites={sites}
          selectedSiteId={selectedSiteId}
          onSelectSiteId={setSelectedSiteId}
        />
      )}

      {/* ================= TAB 4: INDICADORES & DESEMPENHO ================= */}
      {activeTab === 'metrics' && (
        <AlmoxarifadoMetricsTab
          orders={orders}
          sites={sites}
          selectedSiteId={selectedSiteId}
          onSelectSiteId={setSelectedSiteId}
        />
      )}

      {/* ================= MODAL: ENTREGAR & COLETAR ASSINATURA ================= */}
      {deliveryModalOrder && (
        <Modal onClose={() => setDeliveryModalOrder(null)} closeDisabled={delivering} className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4 overflow-y-auto">
          <motion.div {...MODAL_MOTION} className="bg-surface border border-border rounded-2xl w-full max-w-lg p-6 shadow-2xl relative text-foreground my-auto">
            <button aria-label="Fechar"
              disabled={delivering}
              onClick={() => setDeliveryModalOrder(null)}
              className="absolute top-2 right-2 min-h-12 min-w-12 flex items-center justify-center text-muted hover:text-foreground rounded-xl bg-surface-hover transition-colors disabled:opacity-50"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center text-emerald-400">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-foreground">
                  Confirmar Entrega • Pedido #{deliveryModalOrder.order_number}
                </h3>
                <p className="text-xs text-muted">
                  Colha a assinatura digital do colaborador no balcão para comprovação.
                </p>
              </div>
            </div>

            {/* Dados do Trabalhador e Itens */}
            <div className="bg-background rounded-xl p-3.5 border border-border mb-4 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted">Colaborador:</span>
                <span className="font-bold text-foreground">{deliveryModalOrder.worker?.full_name}</span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted">Matrícula:</span>
                <span className="font-mono tabular-nums text-foreground">{deliveryModalOrder.worker?.registration_number}</span>
              </div>
              <div className="border-t border-border/80 pt-2 text-xs">
                <span className="text-muted block mb-1">Itens entregues:</span>
                <div className="flex flex-wrap gap-1.5">
                  {deliveryModalOrder.items.map((it, idx) => (
                    <span key={idx} className="bg-surface border border-border px-2 py-0.5 rounded-lg text-xs text-foreground">
                      {it.quantity}x {it.name}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <DeliveryBlockAlert
              reason={modalBlockReason}
              checkFailed={compliance.isError}
              onRetry={compliance.refetch}
              className="mb-4"
            />

            {/* Canvas de Assinatura */}
            <div className="space-y-1.5 mb-5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-muted uppercase tracking-wider">
                  Assinatura do Recebedor (Touch / Mouse):
                </label>
                <button
                  type="button"
                  onClick={() => signatureRef.current?.clear()}
                  className="min-h-12 px-3 text-sm text-primary hover:underline cursor-pointer font-medium"
                >
                  Limpar Traço
                </button>
              </div>
              <div className="border-2 border-dashed border-border rounded-xl overflow-hidden bg-white shadow-inner">
                <SignatureCanvas
                  ref={signatureRef}
                  penColor="#000000"
                  canvasProps={{
                    className: "w-full h-36 cursor-crosshair"
                  }}
                />
              </div>
              <p className="text-xs text-muted text-center">
                O colaborador deve assinar na área acima confirmando o recebimento dos EPIs em perfeitas condições.
              </p>
            </div>

            {/* Botões do Modal */}
            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={delivering}
                onClick={() => setDeliveryModalOrder(null)}
                className="min-h-12 flex-1 py-2.5 rounded-xl bg-surface-hover hover:bg-border text-foreground font-semibold text-sm transition-colors cursor-pointer border border-border disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={delivering || Boolean(modalBlockReason) || modalComplianceChecking}
                onClick={handleConfirmDelivery}
                className="min-h-12 flex-2 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm shadow-md shadow-emerald-600/20 transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                {delivering ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Processando Baixa...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4 stroke-[2.5]" />
                    <span>Confirmar & Baixar Estoque</span>
                  </>
                )}
              </button>
            </div>
          </motion.div>
        </Modal>
      )}

      {/* ================= MODAL: NOVA SOLICITAÇÃO RÁPIDA (BALCÃO) ================= */}
      {isNewOrderModalOpen && (
        <Modal onClose={() => setIsNewOrderModalOpen(false)} closeDisabled={creatingOrder} className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <motion.div {...MODAL_MOTION} className="bg-surface border border-border rounded-2xl w-full max-w-2xl p-4 sm:p-6 shadow-2xl relative max-h-[90vh] flex flex-col text-foreground">
            <button aria-label="Fechar"
              disabled={creatingOrder}
              onClick={() => setIsNewOrderModalOpen(false)}
              className="absolute top-2 right-2 min-h-12 min-w-12 flex items-center justify-center text-muted hover:text-foreground rounded-xl bg-surface-hover transition-colors disabled:opacity-50"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 mb-4 shrink-0">
              <div className="w-10 h-10 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary">
                <Plus className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-foreground">Nova Solicitação • Balcão Almoxarifado</h3>
                <p className="text-xs text-muted">
                  Cadastre uma comanda rápida para separação na TV ou entrega imediata.
                </p>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto space-y-4 pr-1">
              {/* 1. Seleção de Trabalhador */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-muted uppercase tracking-wider">
                  1. Selecione o Colaborador:
                </label>
                {selectedWorker ? (
                  <div className="flex items-center justify-between p-3.5 bg-primary/5 rounded-xl border border-primary/30">
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-full bg-primary/20 text-primary flex items-center justify-center font-bold">
                        {selectedWorker.full_name[0]}
                      </div>
                      <div>
                        <p className="text-sm font-bold text-foreground">{selectedWorker.full_name}</p>
                        <p className="text-xs text-muted">
                          {selectedWorker.current_role || 'Função'} • Matrícula: <strong className="text-foreground font-mono tabular-nums">{selectedWorker.registration_number}</strong>
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedWorker(null)}
                      className="min-h-12 px-3 text-sm text-primary hover:underline cursor-pointer font-medium"
                    >
                      Trocar
                    </button>
                  </div>
                ) : (
                  <div>
                    <div className="relative mb-2">
                      <Search className="w-4 h-4 absolute left-3 top-3 text-muted" />
                      <input aria-label="Buscar colaborador por nome, matrícula ou CPF"
                        type="text"
                        placeholder="Buscar colaborador por nome, matrícula ou CPF..."
                        value={workerSearch}
                        onChange={e => setWorkerSearch(e.target.value)}
                        className="w-full bg-background border border-border rounded-xl pl-9 pr-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/40"
                      />
                    </div>
                    <div className="max-h-36 overflow-y-auto border border-border rounded-xl divide-y divide-border bg-background">
                      {filteredWorkers.slice(0, 15).map(w => (
                        <div
                          key={w.id}
                          onClick={() => {
                            setSelectedWorker(w);
                            setWorkerSearch('');
                          }}
                          className="min-h-12 p-2.5 hover:bg-surface-hover cursor-pointer flex items-center justify-between text-xs transition-colors"
                        >
                          <div>
                            <span className="font-semibold text-foreground block">{w.full_name}</span>
                            <span className="text-muted text-xs">{w.current_role} • Mat: <span className="font-mono tabular-nums">{w.registration_number}</span></span>
                          </div>
                          <span className="text-primary font-semibold">Selecionar →</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {selectedWorker && !orderSiteId && (
                  <div role="alert" className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-300">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      <strong>Colaborador sem obra definida.</strong> Escolha a obra no campo "Obra" do topo da tela ou aloque o colaborador numa obra no cadastro. Sem obra não há de onde dar baixa no estoque.
                    </span>
                  </div>
                )}
              </div>

              {/* 2. Seleção de Itens / EPIs */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-muted uppercase tracking-wider">
                  2. Adicionar Itens / EPIs ao Pedido:
                </label>
                <div className="relative mb-2">
                  <Search className="w-4 h-4 absolute left-3 top-3 text-muted" />
                  <input aria-label="Filtrar catálogo de itens e EPIs"
                    type="text"
                    placeholder="Filtrar catálogo (EPIs, cimento, tinta, etc.)..."
                    value={epiSearch}
                    onChange={e => setEpiSearch(e.target.value)}
                    className="w-full bg-background border border-border rounded-xl pl-9 pr-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/40"
                  />
                </div>

                <div className="max-h-36 overflow-y-auto border border-border rounded-xl divide-y divide-border bg-background">
                  {filteredCatalog.slice(0, 15).map(epi => (
                    <div
                      key={epi.id}
                      className="p-2.5 flex items-center justify-between text-xs hover:bg-surface-hover transition-colors"
                    >
                      <div className="min-w-0 pr-2">
                        <span className="font-semibold text-foreground block truncate">{epi.name}</span>
                        <span className="text-muted text-xs">
                          {epi.item_type === 'MATERIAL' ? 'Material de Construção' : `CA: ${epi.ca_number || 'S/N'}`} • Categoria: {epi.category}
                          {orderSiteId && <> • Saldo na obra: <strong className={(orderSiteStock[epi.id] ?? 0) > 0 ? 'text-emerald-400' : 'text-red-400'}>{orderSiteStock[epi.id] ?? 0}</strong></>}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={!orderSiteId || (orderSiteStock[epi.id] ?? 0) <= (selectedItems.find(p => p.catalog.id === epi.id)?.quantity ?? 0)}
                        title={!orderSiteId ? 'Escolha o colaborador ou a obra do pedido' : undefined}
                        onClick={() => {
                          setSelectedItems(prev => {
                            const exists = prev.find(p => p.catalog.id === epi.id);
                            if (exists) {
                              return prev.map(p => p.catalog.id === epi.id ? { ...p, quantity: p.quantity + 1 } : p);
                            }
                            return [...prev, { catalog: epi, quantity: 1, size: '' }];
                          });
                        }}
                        className="min-h-12 px-4 py-1 rounded-xl bg-primary/10 hover:bg-primary-dark hover:text-white text-primary font-semibold border border-primary/20 transition-all text-xs shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-primary/10 disabled:hover:text-primary"
                      >
                        + Adicionar
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Itens Selecionados no Carrinho */}
              {selectedItems.length > 0 && (
                <div className="bg-background border border-border rounded-xl p-3.5 space-y-2">
                  <span className="text-xs font-semibold text-primary uppercase tracking-wider block">
                    Itens no Pedido ({selectedItems.length}):
                  </span>
                  {selectedItems.map((item, idx) => (
                    <div key={idx} className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-surface border border-border text-xs">
                      <div className="truncate flex-1 min-w-[8rem]">
                        <span className="font-medium text-foreground">{item.catalog.name}</span>
                        <span className="text-muted text-xs ml-1.5 font-mono tabular-nums">({item.catalog.unit || 'un'})</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <input aria-label="Especificação ou tamanho"
                          type="text"
                          placeholder={item.catalog.item_type === 'MATERIAL' ? "Obs / Tipo" : "Tam (Ex: G, 42)"}
                          value={item.size}
                          onChange={e => {
                            const val = e.target.value;
                            setSelectedItems(prev => prev.map((p, i) => i === idx ? { ...p, size: val } : p));
                          }}
                          className="w-24 bg-background border border-border rounded-lg px-2 py-1 text-xs text-foreground focus:outline-none focus:border-primary"
                        />
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            aria-label="Diminuir quantidade"
                            onClick={() => {
                              setSelectedItems(prev => prev.map((p, i) => i === idx ? { ...p, quantity: Math.max(1, p.quantity - 1) } : p));
                            }}
                            className="w-12 h-12 rounded-xl bg-surface-hover text-muted hover:text-foreground flex items-center justify-center font-bold disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            -
                          </button>
                          <span className="w-6 text-center font-mono tabular-nums font-bold text-foreground">{item.quantity}</span>
                          <button
                            type="button"
                            aria-label="Aumentar quantidade"
                            disabled={item.quantity >= (orderSiteStock[item.catalog.id] ?? 0)}
                            title={item.quantity >= (orderSiteStock[item.catalog.id] ?? 0) ? `Saldo na obra: ${orderSiteStock[item.catalog.id] ?? 0}` : undefined}
                            onClick={() => {
                              setSelectedItems(prev => prev.map((p, i) => i === idx ? { ...p, quantity: Math.min(p.quantity + 1, orderSiteStock[p.catalog.id] ?? 0) } : p));
                            }}
                            className="w-12 h-12 rounded-xl bg-surface-hover text-muted hover:text-foreground flex items-center justify-center font-bold disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            +
                          </button>
                        </div>
                        <button aria-label="Remover item"
                          type="button"
                          onClick={() => setSelectedItems(prev => prev.filter((_, i) => i !== idx))}
                          className="min-h-12 min-w-12 flex items-center justify-center rounded-xl text-muted hover:text-red-400 hover:bg-red-500/10 transition-colors"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Ações do Modal */}
            <div className="flex items-center gap-3 pt-4 border-t border-border shrink-0">
              <button
                type="button"
                onClick={() => setIsNewOrderModalOpen(false)}
                className="min-h-12 py-2.5 px-4 rounded-xl bg-surface-hover hover:bg-border text-foreground font-semibold text-sm transition-colors cursor-pointer border border-border"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={creatingOrder || !selectedWorker || selectedItems.length === 0}
                onClick={() => handleCreateQuickOrder(false)}
                className="min-h-12 flex-1 py-2.5 rounded-xl bg-surface hover:bg-surface-hover text-foreground border border-border font-semibold text-sm transition-colors disabled:opacity-50 cursor-pointer"
              >
                Colocar na Fila (Separar)
              </button>
              <button
                type="button"
                disabled={creatingOrder || !selectedWorker || selectedItems.length === 0}
                onClick={() => handleCreateQuickOrder(true)}
                className="min-h-12 flex-1 py-2.5 rounded-xl bg-primary-dark hover:bg-primary-darker text-white font-bold text-sm shadow-md shadow-primary/20 transition-all disabled:opacity-50 cursor-pointer"
              >
                Entregar Agora →
              </button>
            </div>
          </motion.div>
        </Modal>
      )}

      {/* ================= MODAL: SUBIR ESTOQUE / ENTRADA NF ================= */}
      <AlmoxarifadoStockEntryModal
        isOpen={isStockEntryModalOpen}
        onClose={() => setIsStockEntryModalOpen(false)}
        sites={sites}
        catalogs={catalogList}
        defaultSiteId={selectedSiteId}
        onSuccess={() => {
          loadOrders();
        }}
      />

      {/* ================= MODAL: PREVIEW DE ASSINATURA ================= */}
      {previewSignatureUrl && (
        <Modal onClose={() => setPreviewSignatureUrl(null)} className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="bg-surface border border-border rounded-2xl w-full max-w-md p-6 shadow-2xl relative text-center text-foreground">
            <button aria-label="Fechar"
              onClick={() => setPreviewSignatureUrl(null)}
              className="absolute top-2 right-2 min-h-12 min-w-12 flex items-center justify-center text-muted hover:text-foreground rounded-xl bg-surface-hover transition-colors disabled:opacity-50"
            >
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-base font-bold text-foreground mb-2">Comprovante de Assinatura Digital</h3>
            <p className="text-xs text-muted mb-4">Assinatura capturada na entrega do EPI no balcão.</p>
            <div className="bg-white rounded-xl p-4 border border-border mb-4 inline-block max-w-full shadow-inner">
              <SignedImage src={previewSignatureUrl} defaultBucket="epi-receipts" alt="Assinatura" className="max-h-48 mx-auto" />
            </div>
            <div>
              <button
                onClick={() => setPreviewSignatureUrl(null)}
                className="min-h-12 px-6 py-2 rounded-xl bg-surface-hover hover:bg-border text-foreground font-semibold text-sm transition-colors border border-border cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* ================= MODAL: ESTORNO / EXCLUSÃO DE PEDIDO ================= */}
      {orderToDelete && (
        <AlmoxarifadoCancelOrderModal
          order={orderToDelete}
          isOpen={!!orderToDelete}
          onClose={() => setOrderToDelete(null)}
          onSuccess={() => {
            setOrderToDelete(null);
            queryClient.invalidateQueries({ queryKey: ['epi-assets'] });
            queryClient.invalidateQueries({ queryKey: ['active-epi-assignments'] });
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            queryClient.invalidateQueries({ queryKey: ['epi-tracking-assignments'] });
            queryClient.invalidateQueries({ queryKey: ['workers'] });
            queryClient.invalidateQueries({ queryKey: ['site-inventory'] });
            loadOrders();
          }}
        />
      )}
    </div>
  );
}

// Sem nenhuma resposta válida do banco: avisa que não carregou, sem zeros nem "fila livre".
function QueueLoadError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div role="alert" className="h-full flex flex-col items-center justify-center text-center p-8">
      <div className="w-14 h-14 rounded-2xl bg-red-500/10 flex items-center justify-center mb-3 border border-red-500/30">
        <WifiOff className="w-7 h-7 text-red-400" aria-hidden="true" />
      </div>
      <h3 className="text-base font-semibold text-red-400">Não foi possível carregar {what}</h3>
      <p className="text-xs text-muted mt-1 max-w-xs">
        Pode haver colaborador esperando no balcão. Confira a internet e tente de novo.
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-4 min-h-12 flex items-center gap-2 px-4 rounded-xl border border-red-500/40 bg-red-500/15 hover:bg-red-500/25 text-red-300 font-semibold text-sm transition-colors cursor-pointer"
      >
        <RefreshCw className="w-4 h-4" aria-hidden="true" />
        Tentar novamente
      </button>
    </div>
  );
}

const KdsPreparingCard = React.memo(function KdsPreparingCard({
  order,
  isCalling,
  blockReason,
  formatTime,
  onCallOrder,
  onDeliverOrder,
  onCancelOrder,
}: {
  order: AlmoxarifadoOrder;
  isCalling: boolean;
  blockReason: string | null;
  formatTime: (iso?: string | null) => string;
  onCallOrder: (order: AlmoxarifadoOrder) => void;
  onDeliverOrder: (order: AlmoxarifadoOrder) => void;
  onCancelOrder: (order: AlmoxarifadoOrder) => void;
}) {
  const nowMs = useSecondsTick();
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(order.requested_at).getTime()) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  const formatted = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  const isUrgent = diffSec > 300;
  const isModerate = diffSec > 180 && diffSec <= 300;
  const orderItems = Array.isArray(order.items) ? order.items : [];

  return (
    <div
      className={cn(
        "rounded-xl border p-4 bg-surface transition-all duration-150 relative shadow-sm",
        isCalling
          ? "border-primary bg-primary/10 ring-4 ring-primary/40 scale-[1.01]"
          : isUrgent
            ? "border-red-500/50 bg-red-950/15"
            : isModerate
              ? "border-amber-500/50 bg-amber-950/15"
              : "border-border hover:border-primary/40"
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/80 pb-2 mb-2.5">
        <div className="flex items-center gap-2">
          <span className="text-lg font-bold font-mono tabular-nums text-foreground tracking-tight">
            #{order.order_number}
          </span>
          <span className="text-xs text-muted flex items-center gap-1 font-mono tabular-nums">
            <Clock className="w-3.5 h-3.5" />
            {formatTime(order.requested_at)}
          </span>
        </div>

        <div className={cn(
          "px-2.5 py-0.5 rounded-full text-xs font-mono tabular-nums font-semibold border flex items-center gap-1.5",
          isUrgent
            ? "bg-red-500/15 text-red-400 border-red-500/30 animate-pulse"
            : isModerate
              ? "bg-amber-500/15 text-amber-400 border-amber-500/30"
              : "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
        )}>
          <span>⏱️</span>
          <span>{formatted}</span>
        </div>
      </div>

      <div className="flex items-center gap-3 mb-3">
        <div className="w-10 h-10 rounded-full bg-surface-hover border border-border flex items-center justify-center shrink-0 overflow-hidden">
          {order.worker?.reference_photo_url ? (
            <SignedImage
              src={order.worker.reference_photo_url}
              defaultBucket="worker-photos"
              alt={order.worker.full_name}
              className="w-full h-full object-cover"
            />
          ) : (
            <User className="w-5 h-5 text-muted" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h4 className="text-sm font-bold text-foreground truncate leading-tight">
            {order.worker?.full_name || 'Colaborador não identificado'}
          </h4>
          <p className="text-xs text-muted truncate">
            {order.worker?.current_role || 'Função não informada'} • Matrícula: <strong className="text-foreground font-mono tabular-nums">{order.worker?.registration_number || 'S/N'}</strong>
          </p>
        </div>
      </div>

      <div className="bg-background/80 rounded-xl p-2.5 border border-border/80 mb-3 space-y-1.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted block">
          Itens Solicitados ({orderItems.length}):
        </span>
        {orderItems.map((item, idx) => (
          <div key={idx} className="flex items-center justify-between text-xs">
            <div className="flex items-center gap-2 truncate pr-2">
              <span className="px-2 py-0.5 rounded bg-primary/10 text-primary border border-primary/20 font-mono tabular-nums font-bold text-xs shrink-0">
                {item.quantity}x
              </span>
              <span className="text-foreground font-medium truncate">
                {item.name}
              </span>
              {item.size && (
                <span className="text-xs text-muted font-mono tabular-nums">
                  ({item.size})
                </span>
              )}
            </div>
            {item.ca_number && (
              <span className="text-xs text-muted font-mono tabular-nums shrink-0">
                CA: {item.ca_number}
              </span>
            )}
          </div>
        ))}
      </div>

      {blockReason && <DeliveryBlockAlert reason={blockReason} compact className="mb-3" />}

      <div className="flex items-center gap-2 pt-1">
        <button
          onClick={() => onCallOrder(order)}
          className="min-h-12 flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-surface hover:bg-surface-hover text-foreground font-semibold text-xs border border-border transition-all active:scale-98 cursor-pointer shadow-2xs"
          title="Chamar no telão com alerta sonoro"
        >
          <Bell className="w-3.5 h-3.5 text-primary" />
          <span>Chamar</span>
        </button>

        <button
          onClick={() => onDeliverOrder(order)}
          disabled={Boolean(blockReason)}
          title={blockReason ?? undefined}
          className="min-h-12 flex-2 flex items-center justify-center gap-2 py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md shadow-emerald-600/20 transition-all active:scale-98 cursor-pointer disabled:bg-zinc-700 disabled:text-zinc-400 disabled:shadow-none disabled:cursor-not-allowed"
        >
          <Check className="w-4 h-4 stroke-[2.5]" />
          <span>{blockReason ? 'BLOQUEADO' : 'ENTREGAR AGORA'}</span>
        </button>

        <button
          aria-label="Cancelar solicitação"
          onClick={() => onCancelOrder(order)}
          className="min-h-12 min-w-12 flex items-center justify-center p-2 rounded-xl bg-surface hover:bg-red-500/15 hover:text-red-400 text-muted border border-border transition-colors cursor-pointer"
          title="Cancelar Solicitação"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
});
