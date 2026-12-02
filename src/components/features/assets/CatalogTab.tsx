import React, { useState, useMemo } from 'react';
import { Modal } from '../../ui/Modal';
import { 
  Plus, 
  Search, 
  Edit2, 
  Trash2, 
  Shield, 
  Image as ImageIcon, 
  AlertTriangle, 
  FileSpreadsheet, 
  History, 
  ArrowDownCircle, 
  X, 
  Building2, 
  MapPin, 
  SlidersHorizontal,
  CheckCircle2,
  PackageCheck,
  Loader2,
  Boxes,
  HardHat,
  Package,
  Wrench
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { EpiCatalog, ConstructionSite, SiteInventory, CatalogItemType, MATERIAL_CATEGORIES, COMMON_UNITS } from '../../../types';
import { useAuth } from '../../../components/AuthProvider';
import { uploadImage } from '../../../lib/storage';
import { supabase } from '../../../lib/supabase';
import { useToast } from '../../../components/ui/Toast';
import { ValidityBadge } from '../../../components/ui/ValidityBadge';
import { StatusFilter } from '../../ui/StatusFilter';
import { useSituacaoParam } from '../../../hooks/useSituacaoParam';
import { usePermission } from '../../../hooks/usePermission';
import { useDebounce } from '../../../hooks/useDebounce';
import { caPending as caPendingStatus, stockLevel } from '../../../lib/compliance';

const SITUACOES = ['todos', 'ca', 'estoque'] as const;
type Situacao = typeof SITUACOES[number];
import { inventoryService } from '../../../services/inventoryService';

interface CatalogTabProps {
  catalogs: EpiCatalog[];
  loading: boolean;
  saveCatalog: (payload: Partial<EpiCatalog>, id?: string, initialStock?: number, siteId?: string) => Promise<void>;
  deleteCatalog: (id: string) => Promise<void>;
  sites?: ConstructionSite[];
  siteInventories?: SiteInventory[];
  updateSiteStock?: (siteId: string, catalogId: string, quantity: number) => Promise<void>;
  onRefresh?: () => void;
}

const NR6_CATEGORIES = [
  'Proteção da Cabeça',
  'Proteção dos Olhos e Face',
  'Proteção Auditiva',
  'Proteção Respiratória',
  'Proteção do Tronco',
  'Proteção dos Membros Superiores',
  'Proteção dos Membros Inferiores',
  'Proteção do Corpo Inteiro',
  'Proteção contra Quedas'
];

export function CatalogTab({
  catalogs,
  loading,
  saveCatalog,
  deleteCatalog,
  sites = [],
  siteInventories = [],
  updateSiteStock,
  onRefresh
}: CatalogTabProps) {
  const { role } = useAuth();
  const { toast } = useToast();
  const canCreate = usePermission('estoque', 'create');
  const canEdit = usePermission('estoque', 'edit');
  const canDiscard = usePermission('estoque', 'descarte');
  
  // Search and Filters
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 250);
  const [catalogCategoryFilter, setCatalogCategoryFilter] = useState('Todas as categorias');
  const [itemTypeFilter, setItemTypeFilter] = useState<'ALL' | 'EPI' | 'MATERIAL' | 'FERRAMENTA'>('ALL');
  const [situacao, setSituacao] = useSituacaoParam<Situacao>(SITUACOES, 'todos');
  const [selectedSiteId, setSelectedSiteId] = useState<string>('ALL');
  const [onlyWithStockInSite, setOnlyWithStockInSite] = useState(false);
  const [catalogCurrentPage, setCatalogCurrentPage] = useState(1);
  const catalogItemsPerPage = 10;

  // Modal: Add / Edit Catalog
  const [isAddingCatalog, setIsAddingCatalog] = useState(false);
  const [editingCatalog, setEditingCatalog] = useState<EpiCatalog | null>(null);

  // Form State
  const [catItemType, setCatItemType] = useState<CatalogItemType>('EPI');
  const [catUnit, setCatUnit] = useState<string>('un');
  const [catCustomUnit, setCatCustomUnit] = useState<string>('');
  const [catName, setCatName] = useState('');
  const [catCategory, setCatCategory] = useState(NR6_CATEGORIES[0]);
  const [catModel, setCatModel] = useState('');
  const [catStatus, setCatStatus] = useState('ACTIVE');
  const [catDescription, setCatDescription] = useState('');
  const [catBrand, setCatBrand] = useState('');
  const [catCaNumber, setCatCaNumber] = useState('');
  const [catCaValidity, setCatCaValidity] = useState('');
  const [catLifespanDays, setCatLifespanDays] = useState<number | ''>('');
  const [catMinStock, setCatMinStock] = useState<number | ''>('');
  const [catInitialStock, setCatInitialStock] = useState<number | ''>('');
  const [catUnitPrice, setCatUnitPrice] = useState<number | ''>('');
  const [catImageUrl, setCatImageUrl] = useState('');
  const [catObservations, setCatObservations] = useState('');
  const [catSiteId, setCatSiteId] = useState<string>('');
  const [isSavingCatalog, setIsSavingCatalog] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [deleteConfirmCatalog, setDeleteConfirmCatalog] = useState<EpiCatalog | null>(null);
  const [isDeletingCatalog, setIsDeletingCatalog] = useState(false);

  // Modal: Add Stock / Entrada
  const [isAddingStock, setIsAddingStock] = useState(false);
  const [stockItem, setStockItem] = useState<EpiCatalog | null>(null);
  const [stockAmount, setStockAmount] = useState<number | ''>('');
  const [stockUnitPrice, setStockUnitPrice] = useState<number | ''>('');
  const [stockSupplier, setStockSupplier] = useState('');
  const [stockInvoice, setStockInvoice] = useState('');
  const [stockSiteId, setStockSiteId] = useState<string>('');
  const [isUpdatingStock, setIsUpdatingStock] = useState(false);

  // Modal: Quick Adjust Site Stock
  const [isAdjustingSiteStock, setIsAdjustingSiteStock] = useState(false);
  const [adjustingCatalog, setAdjustingCatalog] = useState<EpiCatalog | null>(null);
  const [adjustingSiteId, setAdjustingSiteId] = useState<string>('');
  const [adjustingQty, setAdjustingQty] = useState<number | ''>('');
  const [isSubmittingSiteStock, setIsSubmittingSiteStock] = useState(false);

  // Modal: Quick Add Obra
  const [isQuickAddingSite, setIsQuickAddingSite] = useState(false);
  const [quickSiteName, setQuickSiteName] = useState('');
  const [quickSiteCity, setQuickSiteCity] = useState('');
  const [isSubmittingQuickSite, setIsSubmittingQuickSite] = useState(false);

  // Discard state
  const [isDiscardModalOpen, setIsDiscardModalOpen] = useState(false);
  const [discardItem, setDiscardItem] = useState<EpiCatalog | null>(null);
  const [discardQty, setDiscardQty] = useState<number | ''>(1);
  const [discardSiteId, setDiscardSiteId] = useState<string>('');
  const [discardReason, setDiscardReason] = useState<'PAGO' | 'NAO_DEVOLVIDO' | 'PAGO_E_NAO_DEVOLVIDO' | 'DESGASTE_NATURAL' | 'DANIFICADO'>('DESGASTE_NATURAL');
  const [discardNotes, setDiscardNotes] = useState('');
  const [isSubmittingDiscard, setIsSubmittingDiscard] = useState(false);

  // Purchases History Drawer state
  const [isPurchasesDrawerOpen, setIsPurchasesDrawerOpen] = useState(false);
  const [purchases, setPurchases] = useState<any[]>([]);
  const [loadingPurchases, setLoadingPurchases] = useState(false);

  // Lookup Maps for Site Inventories
  const siteInventoryMap = useMemo(() => {
    const map = new Map<string, number>();
    (siteInventories || []).forEach(inv => {
      map.set(`${inv.site_id}_${inv.catalog_id}`, inv.quantity);
    });
    return map;
  }, [siteInventories]);

  const catalogDistributionMap = useMemo(() => {
    const map = new Map<string, Array<{ siteName: string; quantity: number; siteId: string }>>();
    (siteInventories || []).forEach(inv => {
      if (inv.quantity > 0) {
        const site = sites.find(s => s.id === inv.site_id);
        const list = map.get(inv.catalog_id) || [];
        list.push({ siteName: site?.name || 'Obra', quantity: inv.quantity, siteId: inv.site_id });
        map.set(inv.catalog_id, list);
      }
    });
    return map;
  }, [siteInventories, sites]);

  const catalogCategories = useMemo(() => {
    return ['Todas as categorias', ...Array.from(new Set(catalogs.map(c => c.category)))];
  }, [catalogs]);

  const selectedSite = useMemo(() => {
    if (selectedSiteId === 'ALL') return null;
    return sites.find(s => s.id === selectedSiteId) || null;
  }, [selectedSiteId, sites]);

  // Contagem por tipo de item
  const typeCounts = useMemo(() => {
    let materials = 0;
    let epis = 0;
    let ferramentas = 0;
    catalogs.forEach(c => {
      const t = c.item_type || (c.ca_number ? 'EPI' : 'MATERIAL');
      if (t === 'MATERIAL') materials++;
      else if (t === 'FERRAMENTA') ferramentas++;
      else epis++;
    });
    return { all: catalogs.length, materials, epis, ferramentas };
  }, [catalogs]);

  // Mesma regra do Dashboard (estoque central do catálogo, não o da obra).
  const situacaoMatch = useMemo(() => {
    const today = new Date();
    const caPending = (c: EpiCatalog) => caPendingStatus(c, today) !== null;
    const stockPending = (c: EpiCatalog) => stockLevel(c) !== 'ok';
    return {
      ca: caPending,
      estoque: stockPending,
      caCount: catalogs.filter(caPending).length,
      estoqueCount: catalogs.filter(stockPending).length,
    };
  }, [catalogs]);

  // Filtered Catalogs
  const filteredCatalogs = useMemo(() => {
    return catalogs.filter(c => {
      if (itemTypeFilter !== 'ALL') {
        const itemT = c.item_type || (c.ca_number ? 'EPI' : 'MATERIAL');
        if (itemT !== itemTypeFilter) return false;
      }
      if (situacao !== 'todos' && !situacaoMatch[situacao](c)) return false;
      const searchL = debouncedSearch.toLowerCase();
      const matchesSearch = !searchL || c.name.toLowerCase().includes(searchL) || 
                            (c.brand && c.brand.toLowerCase().includes(searchL)) ||
                            (c.model && c.model.toLowerCase().includes(searchL)) ||
                            (c.code && c.code.toLowerCase().includes(searchL)) ||
                            (c.ca_number && c.ca_number.toLowerCase().includes(searchL)) ||
                            (c.unit && c.unit.toLowerCase().includes(searchL));
      const matchesCategory = catalogCategoryFilter === 'Todas as categorias' || c.category === catalogCategoryFilter;

      let matchesSite = true;
      if (selectedSiteId !== 'ALL') {
        const qtyInSite = siteInventoryMap.get(`${selectedSiteId}_${c.id}`) || 0;
        if (onlyWithStockInSite) {
          matchesSite = qtyInSite > 0;
        }
      }

      return matchesSearch && matchesCategory && matchesSite;
    });
  }, [catalogs, itemTypeFilter, debouncedSearch, catalogCategoryFilter, selectedSiteId, onlyWithStockInSite, siteInventoryMap, situacao, situacaoMatch]);

  const catalogTotalPages = Math.max(1, Math.ceil(filteredCatalogs.length / catalogItemsPerPage));
  const paginatedCatalogs = filteredCatalogs.slice(
    (catalogCurrentPage - 1) * catalogItemsPerPage, 
    catalogCurrentPage * catalogItemsPerPage
  );

  const resetForm = () => {
    setIsAddingCatalog(false);
    setEditingCatalog(null);
    setCatItemType('EPI');
    setCatUnit('un');
    setCatCustomUnit('');
    setCatName('');
    setCatCategory(NR6_CATEGORIES[0]);
    setCatModel('');
    setCatStatus('ACTIVE');
    setCatDescription('');
    setCatBrand('');
    setCatCaNumber('');
    setCatCaValidity('');
    setCatLifespanDays('');
    setCatMinStock('');
    setCatInitialStock('');
    setCatUnitPrice('');
    setCatImageUrl('');
    setCatObservations('');
    setCatSiteId('');
  };

  const openNewCatalogModal = () => {
    resetForm();
    if (selectedSiteId !== 'ALL') {
      setCatSiteId(selectedSiteId);
    }
    setIsAddingCatalog(true);
  };

  const handleEdit = (cat: EpiCatalog) => {
    setEditingCatalog(cat);
    const itemT = cat.item_type || (cat.ca_number ? 'EPI' : 'MATERIAL');
    setCatItemType(itemT);
    const currentU = cat.unit || 'un';
    setCatUnit(currentU);
    setCatCustomUnit(COMMON_UNITS.some(u => u.value === currentU) ? '' : currentU);
    setCatName(cat.name);
    setCatCategory(cat.category);
    setCatModel(cat.model || '');
    setCatStatus(cat.status || 'ACTIVE');
    setCatDescription(cat.description || '');
    setCatBrand(cat.brand || '');
    setCatCaNumber(cat.ca_number || '');
    setCatCaValidity(cat.ca_validity || '');
    setCatLifespanDays(cat.lifespan_days || '');
    setCatMinStock(cat.minimum_stock ?? '');
    setCatInitialStock(cat.current_stock ?? 0);
    setCatUnitPrice(cat.unit_price || '');
    setCatImageUrl(cat.image_url || '');
    setCatObservations(cat.observations || '');
    if (selectedSiteId !== 'ALL') {
      setCatSiteId(selectedSiteId);
    } else {
      setCatSiteId('');
    }
    setIsAddingCatalog(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const finalUnit = catCustomUnit.trim() ? catCustomUnit.trim() : catUnit;

    if (catItemType === 'EPI') {
      // NR-6: EPI só pode ser fornecido com CA válido
      if (!catName.trim() || !catCategory || !catCaNumber.trim() || !catCaValidity) {
        toast({ type: 'error', title: 'Campos obrigatórios', message: 'Informe nome, categoria, número e validade do CA (NR-6).' });
        return;
      }
    } else {
      // Material de construção civil / insumo não possui CA
      if (!catName.trim() || !catCategory) {
        toast({ type: 'error', title: 'Campos obrigatórios', message: 'Informe o nome e a categoria do material.' });
        return;
      }
    }
    
    const payload: Partial<EpiCatalog> = {
      name: catName,
      category: catCategory,
      item_type: catItemType,
      unit: finalUnit || 'un',
      model: catModel || null,
      status: catStatus,
      description: catDescription || null,
      brand: catBrand || null,
      ca_number: catItemType === 'EPI' ? catCaNumber.trim() : null,
      ca_validity: catItemType === 'EPI' ? catCaValidity : null,
      lifespan_days: catItemType === 'EPI' && catLifespanDays !== '' ? Number(catLifespanDays) : null,
      minimum_stock: catMinStock !== '' ? Number(catMinStock) : null,
      unit_price: catUnitPrice !== '' ? Number(catUnitPrice) : 0,
      image_url: catImageUrl || null,
      observations: catObservations || null
    };

    const stockVal = catInitialStock !== '' ? Number(catInitialStock) : 0;
    const targetSiteId = catSiteId || (selectedSiteId !== 'ALL' ? selectedSiteId : '');
    if (!editingCatalog && stockVal > 0 && !targetSiteId) {
      toast({ type: 'error', title: 'Obra obrigatória', message: 'Selecione a obra que receberá o saldo inicial.' });
      return;
    }

    setIsSavingCatalog(true);
    try {
      await saveCatalog(
        payload, 
        editingCatalog?.id, 
        stockVal,
        targetSiteId || undefined
      );
      toast({ 
        type: 'success', 
        title: 'Sucesso', 
        message: editingCatalog 
          ? (catItemType === 'EPI' ? 'EPI e saldo atualizados com sucesso!' : 'Material e saldo atualizados com sucesso!')
          : (catItemType === 'EPI' ? 'EPI cadastrado com sucesso com estoque inicial!' : 'Material de construção cadastrado com sucesso!')
      });
      resetForm();
      if (onRefresh) onRefresh();
    } catch(err: any) {
      toast({ type: 'error', title: 'Erro', message: err.message || 'Falha ao salvar item no catálogo.' });
    } finally {
      setIsSavingCatalog(false);
    }
  };

  const handleAddStock = async () => {
    if (!stockItem || !stockAmount || stockAmount <= 0) return;
    const targetSiteId = stockSiteId || (selectedSiteId !== 'ALL' ? selectedSiteId : '');
    if (!targetSiteId) {
      toast({ type: 'error', title: 'Obra obrigatória', message: 'Selecione a obra de destino para a entrada.' });
      return;
    }
    setIsUpdatingStock(true);
    try {
      await inventoryService.registerPurchase({
        catalog_id: stockItem.id,
        site_id: targetSiteId,
        quantity: Number(stockAmount),
        unit_price: stockUnitPrice !== '' ? Number(stockUnitPrice) : (stockItem.unit_price || 0),
        supplier: stockSupplier || 'Compra de Reposição',
        invoice_number: stockInvoice || 'S/N'
      });

      toast({ 
        type: 'success', 
        title: 'Entrada Confirmada', 
        message: `+${stockAmount} unidades registradas com sucesso!` 
      });
      setIsAddingStock(false);
      setStockAmount('');
      setStockUnitPrice('');
      setStockSupplier('');
      setStockInvoice('');
      setStockSiteId('');
      if (onRefresh) onRefresh();
    } catch(err: any) {
      toast({ type: 'error', title: 'Erro', message: err.message || 'Falha ao registrar entrada.' });
    } finally {
      setIsUpdatingStock(false);
    }
  };

  const handleSaveAdjustSiteStock = async () => {
    if (!adjustingCatalog || !adjustingSiteId || adjustingQty === '' || !updateSiteStock) return;
    setIsSubmittingSiteStock(true);
    try {
      await updateSiteStock(adjustingSiteId, adjustingCatalog.id, Number(adjustingQty));
      toast({
        type: 'success',
        title: 'Estoque da Obra Atualizado',
        message: `Saldo do item "${adjustingCatalog.name}" atualizado para ${adjustingQty} un na obra.`
      });
      setIsAdjustingSiteStock(false);
      setAdjustingCatalog(null);
      setAdjustingQty('');
      if (onRefresh) onRefresh();
    } catch (err: any) {
      toast({ type: 'error', title: 'Erro', message: err.message || 'Falha ao atualizar estoque da obra.' });
    } finally {
      setIsSubmittingSiteStock(false);
    }
  };

  const handleCreateQuickSite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickSiteName.trim()) return;
    setIsSubmittingQuickSite(true);
    try {
      const { data, error } = await supabase.from('construction_sites').insert([{
        name: quickSiteName.trim(),
        city: quickSiteCity.trim() || null,
        status: 'ACTIVE'
      }]).select().single();

      if (error) throw error;
      toast({ type: 'success', title: 'Obra Cadastrada', message: `Obra "${data.name}" criada com sucesso.` });
      setIsQuickAddingSite(false);
      setQuickSiteName('');
      setQuickSiteCity('');
      if (data?.id) {
        setSelectedSiteId(data.id);
      }
      if (onRefresh) onRefresh();
    } catch (err: any) {
      toast({ type: 'error', title: 'Erro', message: err.message || 'Falha ao cadastrar obra.' });
    } finally {
      setIsSubmittingQuickSite(false);
    }
  };

  const handleConfirmDiscard = async () => {
    if (!discardItem || !discardQty || discardQty <= 0) return;
    if (!discardSiteId) {
      toast({ type: 'error', title: 'Obra obrigatória', message: 'Selecione a obra de origem do descarte.' });
      return;
    }
    setIsSubmittingDiscard(true);
    try {
      await inventoryService.discardStock({
        catalogId: discardItem.id,
        siteId: discardSiteId,
        quantity: Number(discardQty),
        reason: discardReason,
        notes: discardNotes
      });
      toast({ type: 'success', title: 'Sucesso', message: `${discardQty} unidade(s) descartadas e baixadas do estoque.` });
      setIsDiscardModalOpen(false);
      setDiscardItem(null);
      setDiscardQty(1);
      setDiscardSiteId('');
      setDiscardNotes('');
      if (onRefresh) onRefresh();
    } catch (err: any) {
      toast({ type: 'error', title: 'Erro no Descarte', message: err.message || 'Falha ao processar descarte.' });
    } finally {
      setIsSubmittingDiscard(false);
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;
    setUploadingImage(true);
    try {
      const url = await uploadImage(e.target.files[0], 'epi-images');
      if (url) setCatImageUrl(url);
    } catch (err: any) {
      toast({ type: 'error', title: 'Erro no upload', message: err.message || 'Não foi possível enviar a imagem.' });
    } finally {
      setUploadingImage(false);
    }
  };

  const loadPurchases = async () => {
    setLoadingPurchases(true);
    try {
      const data = await inventoryService.fetchPurchases();
      setPurchases(data);
    } catch (err: any) {
      toast({ type: 'error', title: 'Erro', message: 'Falha ao carregar histórico de compras.' });
    } finally {
      setLoadingPurchases(false);
    }
  };

  const handleOpenPurchases = () => {
    setIsPurchasesDrawerOpen(true);
    loadPurchases();
  };

  const handleDownloadTemplateXlsx = () => {
    const headers = [
      ['Tipo', 'Nome', 'Categoria', 'Unidade', 'Modelo', 'Marca', 'CA', 'Validade_CA', 'Vida_Util_Dias', 'Estoque_Inicial', 'Estoque_Minimo', 'Valor_Unitario'],
      ['MATERIAL', 'Cimento CP II-E-32 50kg', 'Cimento e Argamassas', 'sc', 'CP II-E-32', 'Votoran', '', '', '', 100, 20, 36.90],
      ['MATERIAL', 'Tinta Acrílica Fosca Branco Neve 18L', 'Tintas, Solventes e Vernizes', 'lata', 'Rende Muito', 'Coral', '', '', '', 25, 5, 289.00],
      ['MATERIAL', 'Telha Cerâmica Romana', 'Telhas, Calhas e Coberturas', 'mil', 'Romana Resinada', 'Cerâmica Real', '', '', '', 5, 1, 1950.00],
      ['EPI', 'Capacete com Carneira', 'Proteção da Cabeça', 'un', 'Classe B', 'Delta Plus', '8304', '2027-12-31', 180, 50, 10, 28.50],
      ['EPI', 'Óculos de Proteção Incolor', 'Proteção dos Olhos e Face', 'un', 'Spectra', '3M', '15640', '2028-05-15', 90, 100, 20, 12.00]
    ];

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(headers);
    XLSX.utils.book_append_sheet(wb, ws, 'Modelos_Estoque');
    XLSX.writeFile(wb, 'modelo_importacao_estoque_materiais.xlsx');
  };

  // Cálculo reativo do valor total do lote no modal
  const reactiveBatchTotal = useMemo(() => {
    const qty = Number(catInitialStock) || 0;
    const price = Number(catUnitPrice) || 0;
    return qty * price;
  }, [catInitialStock, catUnitPrice]);

  return (
    <div className="space-y-4">
      {/* Barra de Filtros e Seleção de Obra */}
      <div className="bg-surface border border-border rounded-xl p-4 shadow-sm space-y-3">
        <div className="flex flex-col lg:flex-row gap-3 justify-between items-stretch lg:items-center">
          
          {/* Seletor de Obra em Destaque */}
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <div className="flex items-center gap-2 bg-background border-2 border-primary/40 hover:border-primary rounded-lg px-3 py-1.5 transition-colors min-w-0 max-w-full">
              <Building2 className="w-5 h-5 text-primary shrink-0" />
              <div className="flex flex-col min-w-0">
                <span className="text-[11px] uppercase font-bold text-muted tracking-wider">Estoque por Obra:</span>
                <select aria-label="Estoque por obra"
                  value={selectedSiteId}
                  onChange={e => {
                    setSelectedSiteId(e.target.value);
                    setCatalogCurrentPage(1);
                  }}
                  className="min-w-0 max-w-full bg-transparent text-sm font-bold text-foreground focus:outline-none cursor-pointer pr-1"
                >
                  <option value="ALL">🏢 Visão Consolidada (Todas as Obras / Geral)</option>
                  {sites.map(s => (
                    <option key={s.id} value={s.id}>
                      🏗️ {s.name} {s.city ? `(${s.city})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {sites.length === 0 && (
              <button
                onClick={() => setIsQuickAddingSite(true)}
                className="text-xs bg-primary/10 hover:bg-primary/20 text-primary font-semibold px-3 py-2 rounded-lg flex items-center gap-1.5 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" /> Cadastrar Primeira Obra
              </button>
            )}

            {selectedSiteId !== 'ALL' && (
              <label className="flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer select-none bg-background px-3 py-2 rounded-lg border border-border">
                <input
                  type="checkbox"
                  checked={onlyWithStockInSite}
                  onChange={e => setOnlyWithStockInSite(e.target.checked)}
                  className="rounded border-border text-primary focus:ring-primary h-4 w-4"
                />
                <span>Apenas com saldo nesta obra</span>
              </label>
            )}
          </div>

          {/* Botões de Ação */}
          <div className="flex flex-wrap gap-2 justify-end items-center">
            <button
              onClick={handleDownloadTemplateXlsx}
              className="bg-background border border-border hover:bg-surface-hover text-foreground font-medium py-2 px-3 rounded-lg flex items-center gap-2 text-xs transition-colors"
              title="Baixar planilha padrão (.xlsx) para importação em lote"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-500" />
              <span>Modelo (.xlsx)</span>
            </button>

            <button
              onClick={handleOpenPurchases}
              className="bg-background border border-border hover:bg-surface-hover text-foreground font-medium py-2 px-3 rounded-lg flex items-center gap-2 text-xs transition-colors"
            >
              <History className="w-4 h-4 text-primary" />
              <span>Histórico de Compras</span>
            </button>

            {canCreate && (
              <button 
                onClick={openNewCatalogModal}
                className="bg-primary-dark text-primary-foreground font-semibold py-2 px-4 rounded-lg flex items-center gap-2 text-sm shadow-md hover:opacity-90 transition-opacity cursor-pointer"
              >
                <Plus className="w-4 h-4" /> + Novo Item
              </button>
            )}
          </div>
        </div>

        {/* Filtro Rápido por Tipo de Item: Todos | Materiais | EPIs | Ferramentas */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border/60">
          <span className="text-xs font-semibold text-muted uppercase tracking-wider mr-1">Tipo de Item:</span>
          <button
            type="button"
            onClick={() => { setItemTypeFilter('ALL'); setCatalogCurrentPage(1); }}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer border ${
              itemTypeFilter === 'ALL'
                ? 'bg-primary text-white border-primary shadow-xs'
                : 'bg-background border-border text-muted hover:text-foreground hover:bg-surface-hover'
            }`}
          >
            Todos os Itens ({typeCounts.all})
          </button>
          <button
            type="button"
            onClick={() => { setItemTypeFilter('MATERIAL'); setCatalogCurrentPage(1); }}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer border ${
              itemTypeFilter === 'MATERIAL'
                ? 'bg-primary text-white border-primary shadow-xs'
                : 'bg-background border-border text-muted hover:text-foreground hover:bg-surface-hover'
            }`}
          >
            <Boxes className="w-3.5 h-3.5" />
            <span>Materiais de Construção ({typeCounts.materials})</span>
          </button>
          <button
            type="button"
            onClick={() => { setItemTypeFilter('EPI'); setCatalogCurrentPage(1); }}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer border ${
              itemTypeFilter === 'EPI'
                ? 'bg-primary text-white border-primary shadow-xs'
                : 'bg-background border-border text-muted hover:text-foreground hover:bg-surface-hover'
            }`}
          >
            <HardHat className="w-3.5 h-3.5" />
            <span>EPIs - NR-6 ({typeCounts.epis})</span>
          </button>
          <button
            type="button"
            onClick={() => { setItemTypeFilter('FERRAMENTA'); setCatalogCurrentPage(1); }}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer border ${
              itemTypeFilter === 'FERRAMENTA'
                ? 'bg-primary text-white border-primary shadow-xs'
                : 'bg-background border-border text-muted hover:text-foreground hover:bg-surface-hover'
            }`}
          >
            <Wrench className="w-3.5 h-3.5" />
            <span>Ferramentas ({typeCounts.ferramentas})</span>
          </button>
        </div>

        <StatusFilter
          label="Filtrar por situação do item"
          value={situacao}
          onChange={value => { setSituacao(value); setCatalogCurrentPage(1); }}
          options={[
            { value: 'todos', label: 'Todas as situações', count: catalogs.length },
            { value: 'ca', label: 'CA vencido, a vencer ou faltando (EPIs)', count: situacaoMatch.caCount },
            { value: 'estoque', label: 'Esgotado ou abaixo do mínimo', count: situacaoMatch.estoqueCount },
          ]}
        />

        {/* Linha de Busca e Categoria */}
        <div className="flex flex-col sm:flex-row gap-3 pt-2 border-t border-border/60">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
            <input aria-label="Buscar por nome, marca, modelo, código ou CA" 
              type="text" 
              placeholder="Buscar por nome, marca, modelo, código ou CA..." 
              value={search}
              onChange={e => {
                setSearch(e.target.value);
                setCatalogCurrentPage(1);
              }}
              className="w-full pl-9 pr-3 py-2 bg-background border border-border rounded-lg text-sm text-foreground focus:outline-none focus:border-primary"
            />
          </div>

          <div className="w-full sm:w-64">
            <select aria-label="Filtrar por categoria" 
              value={catalogCategoryFilter}
              onChange={e => {
                setCatalogCategoryFilter(e.target.value);
                setCatalogCurrentPage(1);
              }}
              className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary"
            >
              {catalogCategories.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
        </div>

        {/* Banner Informativo quando Filtrado por Obra Específica */}
        {selectedSite && (
          <div className="flex items-center justify-between p-3 bg-primary/5 border border-primary/20 rounded-lg text-xs">
            <div className="flex items-center gap-2 text-foreground font-medium">
              <MapPin className="w-4 h-4 text-primary shrink-0" />
              <span>
                Visualizando estoque alocado para: <strong>{selectedSite.name}</strong> {selectedSite.city ? `(${selectedSite.city})` : ''}
              </span>
            </div>
            <button
              onClick={() => setSelectedSiteId('ALL')}
              className="text-primary hover:underline font-semibold"
            >
              Ver Todas as Obras
            </button>
          </div>
        )}
      </div>

      {/* Tabela de Estoque e Catálogo */}
      <div className="bg-surface border border-border rounded-xl overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full whitespace-nowrap text-left border-collapse">
            <thead>
              <tr className="border-b border-border bg-surface-hover/50 text-[11px] uppercase tracking-wider text-muted">
                <th className="p-4 font-semibold">Item / Modelo</th>
                <th className="p-4 font-semibold">Categoria</th>
                <th className="p-4 font-semibold">CA / Validade</th>
                <th className="p-4 font-semibold text-right">Valor Unitário</th>
                <th className="p-4 font-semibold text-center">
                  {selectedSite ? `Saldo em ${selectedSite.name}` : 'Estoque Geral (Total)'}
                </th>
                <th className="p-4 font-semibold text-right">
                  {selectedSite ? 'Valor na Obra' : 'Valor Total em Estoque'}
                </th>
                <th className="p-4 font-semibold text-right">Ações Rápidas</th>
              </tr>
            </thead>
            <tbody className="text-sm">
              {paginatedCatalogs.map(cat => (
                <CatalogTableRow
                  key={cat.id}
                  cat={cat}
                  selectedSiteId={selectedSiteId}
                  siteInventoryMap={siteInventoryMap}
                  distributions={catalogDistributionMap.get(cat.id) || []}
                  role={role}
                  canCreate={canCreate}
                  canEdit={canEdit}
                  canDiscard={canDiscard}
                  hasSites={sites.length > 0 && Boolean(updateSiteStock)}
                  onOpenStock={() => {
                    setStockItem(cat);
                    setStockUnitPrice(cat.unit_price || '');
                    setStockSiteId(selectedSiteId !== 'ALL' ? selectedSiteId : '');
                    setIsAddingStock(true);
                  }}
                  onOpenAdjust={() => {
                    setAdjustingCatalog(cat);
                    const targetSite = selectedSiteId !== 'ALL' ? selectedSiteId : (sites[0]?.id || '');
                    setAdjustingSiteId(targetSite);
                    const currentQty = siteInventoryMap.get(`${targetSite}_${cat.id}`) ?? 0;
                    setAdjustingQty(currentQty);
                    setIsAdjustingSiteStock(true);
                  }}
                  onOpenDiscard={() => {
                    setDiscardItem(cat);
                    setDiscardQty(1);
                    setDiscardSiteId(selectedSiteId !== 'ALL' ? selectedSiteId : (sites[0]?.id || ''));
                    setIsDiscardModalOpen(true);
                  }}
                  onEdit={() => handleEdit(cat)}
                  onDelete={() => setDeleteConfirmCatalog(cat)}
                />
              ))}

              {paginatedCatalogs.length === 0 && (
                <tr>
                  <td colSpan={7} className="p-12 text-center text-muted">
                    <div className="flex flex-col items-center justify-center space-y-3">
                      <Shield className="w-10 h-10 text-muted opacity-40" />
                      <p className="font-medium text-foreground">Nenhum item encontrado com os filtros atuais.</p>
                      <p className="text-xs text-muted max-w-sm">
                        {selectedSiteId !== 'ALL' 
                          ? `Não foram encontrados itens alocados na obra selecionada. Você pode cadastrar um novo item ou ajustar o saldo.`
                          : `Cadastre os equipamentos de proteção, materiais ou ferramentas para dar início ao controle de estoque.`}
                      </p>
                      {canCreate && (
                        <button
                          onClick={openNewCatalogModal}
                          className="mt-2 bg-primary-dark text-primary-foreground text-xs font-semibold px-4 py-2 rounded-lg flex items-center gap-1.5"
                        >
                          <Plus className="w-3.5 h-3.5" /> + Cadastrar Item Agora
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Paginação */}
        {catalogTotalPages > 1 && (
          <div className="flex items-center justify-between border-t border-border p-4 bg-surface">
            <span className="text-xs text-muted">
              Página {catalogCurrentPage} de {catalogTotalPages} ({filteredCatalogs.length} itens)
            </span>
            <div className="flex gap-2">
              <button
                disabled={catalogCurrentPage === 1}
                onClick={() => setCatalogCurrentPage(p => Math.max(1, p - 1))}
                className="px-3 py-1 bg-background border border-border text-xs rounded-md disabled:opacity-50 hover:bg-surface-hover"
              >
                Anterior
              </button>
              <button
                disabled={catalogCurrentPage === catalogTotalPages}
                onClick={() => setCatalogCurrentPage(p => Math.min(catalogTotalPages, p + 1))}
                className="px-3 py-1 bg-background border border-border text-xs rounded-md disabled:opacity-50 hover:bg-surface-hover"
              >
                Próxima
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Modal: + Novo Item / Editar Item com Estoque Inicial e Obra */}
      {isAddingCatalog && (
        <Modal onClose={resetForm} className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-surface border border-border rounded-xl w-full max-w-2xl shadow-2xl max-h-[90vh] flex flex-col">
            <div className="p-6 border-b border-border flex justify-between items-center">
              <div>
                <h2 className="text-xl font-bold text-foreground">
                  {editingCatalog 
                    ? (catItemType === 'EPI' ? 'Editar EPI' : catItemType === 'FERRAMENTA' ? 'Editar Ferramenta' : 'Editar Material de Construção') 
                    : 'Cadastrar Novo Item no Estoque'}
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Preencha os dados cadastrais, unidade de medida, valores e saldo em estoque.
                </p>
              </div>
              <button aria-label="Fechar" onClick={resetForm} className="text-muted hover:text-foreground cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <form onSubmit={handleSave} className="p-6 overflow-y-auto flex-1 space-y-4">
              {/* Seletor de Tipo de Item */}
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-muted mb-1.5">
                  Tipo de Cadastro
                </label>
                <div className="grid grid-cols-3 gap-2 p-1 bg-background border border-border rounded-xl">
                  <button
                    type="button"
                    onClick={() => {
                      setCatItemType('EPI');
                      if (MATERIAL_CATEGORIES.includes(catCategory)) {
                        setCatCategory(NR6_CATEGORIES[0]);
                      }
                      setCatUnit('un');
                    }}
                    className={`flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      catItemType === 'EPI'
                        ? 'bg-primary text-white shadow-xs'
                        : 'text-muted hover:text-foreground'
                    }`}
                  >
                    <HardHat className="w-4 h-4" />
                    <span>EPI (NR-6)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setCatItemType('MATERIAL');
                      if (NR6_CATEGORIES.includes(catCategory)) {
                        setCatCategory(MATERIAL_CATEGORIES[0]);
                      }
                      if (catUnit === 'un') setCatUnit('sc');
                    }}
                    className={`flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      catItemType === 'MATERIAL'
                        ? 'bg-primary text-white shadow-xs'
                        : 'text-muted hover:text-foreground'
                    }`}
                  >
                    <Boxes className="w-4 h-4" />
                    <span>Material</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setCatItemType('FERRAMENTA');
                      if (NR6_CATEGORIES.includes(catCategory)) {
                        setCatCategory('Ferramentas e Equipamentos');
                      }
                      setCatUnit('un');
                    }}
                    className={`flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      catItemType === 'FERRAMENTA'
                        ? 'bg-primary text-white shadow-xs'
                        : 'text-muted hover:text-foreground'
                    }`}
                  >
                    <Wrench className="w-4 h-4" />
                    <span>Ferramenta</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-muted mb-1">Nome / Descrição Curta *</label>
                  <input aria-label="Nome / Descrição Curta" 
                    required 
                    type="text" 
                    placeholder={catItemType === 'EPI' ? "Ex: Capacete de Segurança com Carneira" : "Ex: Cimento CP II-E-32 50kg, Tinta Acrílica"} 
                    value={catName} 
                    onChange={e => setCatName(e.target.value)} 
                    className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground focus:outline-none focus:border-primary text-sm" 
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-muted mb-1">
                    {catItemType === 'EPI' ? 'Categoria (NR-6) *' : 'Categoria do Material *'}
                  </label>
                  <select aria-label="Categoria" 
                    value={catCategory} 
                    onChange={e => setCatCategory(e.target.value)} 
                    className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground focus:outline-none focus:border-primary text-sm"
                  >
                    {catItemType === 'EPI' ? (
                      NR6_CATEGORIES.map(nr => <option key={nr} value={nr}>{nr}</option>)
                    ) : (
                      MATERIAL_CATEGORIES.map(mat => <option key={mat} value={mat}>{mat}</option>)
                    )}
                  </select>
                </div>
              </div>

              {/* Unidade de Medida (Destaque para Materiais e Ferramentas) */}
              {catItemType !== 'EPI' && (
                <div className="p-3 bg-surface-hover/30 border border-border rounded-lg space-y-2">
                  <label className="block text-xs font-semibold uppercase tracking-wider text-muted">
                    Unidade de Medida do Material *
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <select
                      aria-label="Unidade de medida"
                      value={catUnit}
                      onChange={e => {
                        setCatUnit(e.target.value);
                        if (e.target.value !== 'custom') setCatCustomUnit('');
                      }}
                      className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground focus:outline-none focus:border-primary text-sm"
                    >
                      {COMMON_UNITS.map(u => (
                        <option key={u.value} value={u.value}>{u.label}</option>
                      ))}
                      <option value="custom">Outra unidade...</option>
                    </select>

                    {catUnit === 'custom' && (
                      <input
                        aria-label="Unidade customizada"
                        type="text"
                        placeholder="Ex: par, rolo, pacote"
                        value={catCustomUnit}
                        onChange={e => setCatCustomUnit(e.target.value)}
                        className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground focus:outline-none focus:border-primary text-sm font-mono"
                      />
                    )}
                  </div>
                </div>
              )}
              
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-muted mb-1">Marca / Fabricante</label>
                  <input aria-label="Marca / Fabricante" 
                    type="text" 
                    placeholder={catItemType === 'EPI' ? "Ex: 3M, Volk, Delta Plus" : "Ex: Votoran, Coral, Tigre, Gerdau"} 
                    value={catBrand} 
                    onChange={e => setCatBrand(e.target.value)} 
                    className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground focus:outline-none focus:border-primary text-sm" 
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-muted mb-1">Modelo / Tipo</label>
                  <input aria-label="Modelo" 
                    type="text" 
                    placeholder={catItemType === 'EPI' ? "Ex: H-700, Cano Longo" : "Ex: CP II-32, Fosco, PVC Soldável"} 
                    value={catModel} 
                    onChange={e => setCatModel(e.target.value)} 
                    className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground focus:outline-none focus:border-primary text-sm" 
                  />
                </div>
              </div>

              {/* CA e Validade de CA (Exclusivo para EPIs) */}
              {catItemType === 'EPI' ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-muted mb-1">Número do CA *</label>
                    <input aria-label="Número do CA" 
                      type="text" 
                      required
                      placeholder="Ex: 12345" 
                      value={catCaNumber} 
                      onChange={e => setCatCaNumber(e.target.value)} 
                      className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground focus:outline-none focus:border-primary font-mono text-sm" 
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-muted mb-1">Validade do CA *</label>
                    <input aria-label="Validade do CA" 
                      type="date" 
                      required
                      value={catCaValidity} 
                      onChange={e => setCatCaValidity(e.target.value)} 
                      className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground focus:outline-none focus:border-primary text-sm" 
                    />
                  </div>
                </div>
              ) : (
                <div className="p-3 bg-surface-hover/30 border border-border rounded-lg flex items-center gap-2.5 text-xs text-muted">
                  <Boxes className="w-4 h-4 text-primary shrink-0" />
                  <span>Materiais de construção e insumos civis não possuem Certificado de Aprovação (CA) ou exigência de validade da NR-6.</span>
                </div>
              )}

              {/* Seção Financeira e Estoque (Sempre Visível) */}
              <div className="p-4 bg-surface-hover/40 border border-border rounded-lg space-y-4">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-primary">
                    Controle de Estoque e Valores
                  </h4>
                  <span className="text-[11px] text-muted">
                    {editingCatalog ? 'Edição de Saldo do Item' : 'Lote Inicial de Cadastro'}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {/* Valor Unitário */}
                  <div>
                    <label className="block text-sm font-medium text-muted mb-1">
                      Valor Unitário (R$ / {catCustomUnit.trim() || catUnit || 'un'})
                    </label>
                    <input aria-label="Valor Unitário (R$)" 
                      type="number" 
                      step="0.01" 
                      min="0"
                      placeholder="0.00" 
                      value={catUnitPrice} 
                      onChange={e => setCatUnitPrice(e.target.value !== '' ? Number(e.target.value) : '')} 
                      className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground focus:outline-none focus:border-primary font-mono text-sm" 
                    />
                  </div>

                  {/* Estoque Inicial / Saldo Atual (SEMPRE PRESENTE) */}
                  <div>
                    <label className="block text-sm font-medium text-foreground font-semibold mb-1">
                      {editingCatalog 
                        ? `Saldo em Estoque (${catCustomUnit.trim() || catUnit || 'Qtd'})` 
                        : `Estoque Inicial (${catCustomUnit.trim() || catUnit || 'Qtd'}) *`}
                    </label>
                    <input aria-label={editingCatalog ? 'Saldo em Estoque' : 'Estoque Inicial'} 
                      type="number" 
                      min="0"
                      placeholder="0" 
                      value={catInitialStock} 
                      onChange={e => setCatInitialStock(e.target.value !== '' ? Number(e.target.value) : '')} 
                      className="w-full bg-background border-2 border-primary/40 focus:border-primary rounded-md px-3 py-2 text-foreground focus:outline-none font-mono font-bold text-sm" 
                    />
                    <span className="text-[11px] text-muted mt-1 block">
                      {editingCatalog ? 'Quantidade física em inventário' : 'Saldo para entrada inicial'}
                    </span>
                  </div>

                  {/* Estoque Mínimo */}
                  <div>
                    <label className="block text-sm font-medium text-muted mb-1">
                      Estoque Mínimo ({catCustomUnit.trim() || catUnit || 'Alerta'})
                    </label>
                    <input aria-label="Estoque Mínimo (Alerta)" 
                      type="number" 
                      min="0"
                      placeholder="0" 
                      value={catMinStock} 
                      onChange={e => setCatMinStock(e.target.value !== '' ? Number(e.target.value) : '')} 
                      className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground focus:outline-none focus:border-primary font-mono text-sm" 
                    />
                  </div>
                </div>

                {/* Seleção de Obra para o Estoque Inicial */}
                {sites.length > 0 && (
                  <div>
                    <label className="block text-sm font-medium text-muted mb-1">
                      {editingCatalog ? 'Alocar / Vincular Saldo à Obra:' : 'Alocar Estoque Inicial na Obra:'}
                    </label>
                    <select aria-label={editingCatalog ? 'Alocar / Vincular Saldo à Obra' : 'Alocar Estoque Inicial na Obra'}
                      value={catSiteId}
                      onChange={e => setCatSiteId(e.target.value)}
                      className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground focus:outline-none focus:border-primary text-sm"
                    >
                      <option value="">Selecione a obra de destino...</option>
                      {sites.map(s => (
                        <option key={s.id} value={s.id}>
                          🏗️ {s.name} {s.city ? `(${s.city})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Valor Total Calculado */}
                <div className="flex items-center justify-between p-3 bg-primary/10 border border-primary/20 rounded-md">
                  <span className="text-xs font-semibold text-foreground">
                    {editingCatalog ? 'Valor Total do Estoque Atual:' : 'Valor Total do Lote Inicial:'}
                  </span>
                  <span className="font-mono font-bold text-primary text-base">
                    R$ {reactiveBatchTotal.toFixed(2)}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-muted mb-1">Vida Útil Estimada (Dias)</label>
                  <input aria-label="Vida Útil Estimada (Dias)" 
                    type="number" 
                    placeholder="180" 
                    value={catLifespanDays} 
                    onChange={e => setCatLifespanDays(e.target.value !== '' ? Number(e.target.value) : '')} 
                    className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground focus:outline-none focus:border-primary" 
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-muted mb-1">Status</label>
                  <select aria-label="Status" 
                    value={catStatus} 
                    onChange={e => setCatStatus(e.target.value)} 
                    className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground focus:outline-none focus:border-primary"
                  >
                    <option value="ACTIVE">Ativo</option>
                    <option value="INACTIVE">Inativo</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-muted mb-1">Imagem / Foto do EPI</label>
                <div className="flex items-center gap-4 mt-2">
                  <label className="cursor-pointer bg-surface border border-border px-4 py-2 rounded-md hover:bg-surface-hover flex items-center gap-2 text-sm text-foreground transition-colors">
                    <ImageIcon className="w-4 h-4 text-primary" />
                    {uploadingImage ? 'Enviando...' : 'Fazer Upload'}
                    <input type="file" accept="image/*" className="hidden" onChange={handleImageUpload} disabled={uploadingImage} />
                  </label>
                  {catImageUrl && <img src={catImageUrl} alt="Preview" className="h-10 w-10 object-cover rounded border border-border" />}
                </div>
              </div>
              
              <div>
                <label className="block text-sm font-medium text-muted mb-1">Descrição / Instruções de Uso</label>
                <textarea aria-label="Descrição / Instruções de Uso" 
                  rows={2} 
                  value={catDescription} 
                  onChange={e => setCatDescription(e.target.value)} 
                  className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground focus:outline-none focus:border-primary text-sm"
                />
              </div>

              <div className="pt-4 border-t border-border flex justify-end gap-3">
                <button type="button" onClick={resetForm} className="px-4 py-2 bg-surface hover:bg-surface-hover border border-border text-foreground rounded-md text-sm font-medium">
                  Cancelar
                </button>
                <button 
                  type="submit" 
                  disabled={!catName || !catCategory || isSavingCatalog} 
                  className="px-4 py-2 bg-primary-dark text-primary-foreground rounded-md text-sm font-semibold disabled:opacity-50 transition-opacity cursor-pointer"
                >
                  {isSavingCatalog 
                    ? 'Salvando...' 
                    : editingCatalog 
                      ? (catItemType === 'EPI' ? 'Atualizar EPI' : 'Atualizar Material') 
                      : (catItemType === 'EPI' ? 'Salvar EPI com Estoque' : 'Salvar Material com Estoque')}
                </button>
              </div>
            </form>
          </div>
        </Modal>
      )}
      
      {/* Modal: Adicionar Entrada / Compra Avulsa com Seleção de Obra */}
      {isAddingStock && stockItem && (
        <Modal onClose={() => { 
                  setIsAddingStock(false); 
                  setStockAmount(''); 
                  setStockSiteId('');
                }} className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-surface border border-border rounded-xl p-6 max-w-md w-full shadow-2xl">
            <h3 className="text-lg font-bold text-foreground mb-1">Registrar Chegada / Compra</h3>
            <p className="text-xs text-muted mb-4">
              {stockItem.name} • Estoque Atual da Empresa: <strong className="text-foreground">{stockItem.current_stock || 0} {stockItem.unit || 'un'}</strong>
            </p>
            
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted mb-1">
                    Quantidade ({stockItem.unit || 'un'}) *
                  </label>
                  <input aria-label="Quantidade" 
                    type="number" 
                    min="1" 
                    required 
                    value={stockAmount} 
                    onChange={e => setStockAmount(e.target.value !== '' ? Number(e.target.value) : '')} 
                    className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground font-mono text-sm" 
                    placeholder="Ex: 50" 
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted mb-1">Valor Unitário (R$)</label>
                  <input aria-label="Valor Unitário (R$)" 
                    type="number" 
                    step="0.01" 
                    min="0" 
                    value={stockUnitPrice} 
                    onChange={e => setStockUnitPrice(e.target.value !== '' ? Number(e.target.value) : '')} 
                    className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground font-mono text-sm" 
                    placeholder="R$ 0.00" 
                  />
                </div>
              </div>

              {/* Obra de Destino */}
              {sites.length > 0 && (
                <div>
                  <label className="block text-xs font-medium text-muted mb-1">Obra de Destino:</label>
                  <select aria-label="Obra de Destino"
                    value={stockSiteId}
                    onChange={e => setStockSiteId(e.target.value)}
                    className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground text-sm"
                  >
                    <option value="">Selecione a obra de destino...</option>
                    {sites.map(s => (
                      <option key={s.id} value={s.id}>
                        🏗️ {s.name} {s.city ? `(${s.city})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-muted mb-1">Fornecedor</label>
                <input aria-label="Fornecedor" 
                  type="text" 
                  value={stockSupplier} 
                  onChange={e => setStockSupplier(e.target.value)} 
                  className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground text-sm" 
                  placeholder="Nome da empresa fornecedora" 
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-muted mb-1">Número da Nota Fiscal (NF)</label>
                <input aria-label="Número da Nota Fiscal (NF)" 
                  type="text" 
                  value={stockInvoice} 
                  onChange={e => setStockInvoice(e.target.value)} 
                  className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground text-sm font-mono" 
                  placeholder="Ex: NF-e 12345" 
                />
              </div>

              {stockAmount && stockUnitPrice ? (
                <div className="p-2.5 bg-emerald-500/10 border border-emerald-500/20 rounded text-xs text-emerald-400 flex justify-between font-medium">
                  <span>Total desta Entrada:</span>
                  <span className="font-mono font-bold">R$ {(Number(stockAmount) * Number(stockUnitPrice)).toFixed(2)}</span>
                </div>
              ) : null}
            </div>

            <div className="flex gap-3 justify-end mt-6">
              <button 
                onClick={() => { 
                  setIsAddingStock(false); 
                  setStockAmount(''); 
                  setStockSiteId('');
                }} 
                className="px-4 py-2 text-sm text-muted hover:text-foreground"
              >
                Cancelar
              </button>
              <button 
                onClick={handleAddStock} 
                disabled={!stockAmount || stockAmount <= 0 || isUpdatingStock} 
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-medium rounded-md text-sm disabled:opacity-50 transition-colors"
              >
                {isUpdatingStock ? 'Salvando...' : 'Confirmar Entrada'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal: Ajustar Estoque Específico de uma Obra */}
      {isAdjustingSiteStock && adjustingCatalog && (
        <Modal onClose={() => {
                  setIsAdjustingSiteStock(false);
                  setAdjustingCatalog(null);
                  setAdjustingQty('');
                }} className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-surface border border-border rounded-xl p-6 max-w-md w-full shadow-2xl space-y-4">
            <div className="flex items-center gap-2 text-blue-500">
              <Building2 className="w-5 h-5" />
              <h3 className="text-lg font-bold text-foreground">Ajustar Saldo na Obra</h3>
            </div>
            <p className="text-xs text-muted">
              Item: <strong className="text-foreground">{adjustingCatalog.name}</strong> • Total da Empresa: {adjustingCatalog.current_stock || 0} {adjustingCatalog.unit || 'un'}
            </p>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-muted mb-1">Selecione a Obra *</label>
                <select aria-label="Selecione a Obra"
                  value={adjustingSiteId}
                  onChange={e => {
                    const newSiteId = e.target.value;
                    setAdjustingSiteId(newSiteId);
                    const currentQty = siteInventoryMap.get(`${newSiteId}_${adjustingCatalog.id}`) ?? 0;
                    setAdjustingQty(currentQty);
                  }}
                  className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground text-sm"
                >
                  {sites.map(s => (
                    <option key={s.id} value={s.id}>
                      🏗️ {s.name} {s.city ? `(${s.city})` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground font-semibold mb-1">
                  Novo Saldo na Obra ({adjustingCatalog.unit || 'un'}) *
                </label>
                <input aria-label="Novo Saldo na Obra (Quantidade Física)"
                  type="number"
                  min="0"
                  required
                  data-testid="adjust-site-qty-input"
                  value={adjustingQty}
                  onChange={e => setAdjustingQty(e.target.value !== '' ? Number(e.target.value) : '')}
                  className="w-full bg-background border-2 border-primary/40 focus:border-primary rounded-md px-3 py-2 text-foreground font-mono font-bold text-sm"
                  placeholder="0"
                />
                <span className="text-[11px] text-muted mt-1 block">
                  Informe a quantidade real contada nesta obra.
                </span>
              </div>
            </div>

            <div className="flex gap-3 justify-end pt-3 border-t border-border">
              <button
                type="button"
                onClick={() => {
                  setIsAdjustingSiteStock(false);
                  setAdjustingCatalog(null);
                  setAdjustingQty('');
                }}
                className="px-4 py-2 text-sm text-muted hover:text-foreground"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleSaveAdjustSiteStock}
                disabled={adjustingQty === '' || isSubmittingSiteStock}
                className="px-4 py-2 bg-primary-dark text-primary-foreground font-medium rounded-md text-sm disabled:opacity-50 transition-colors"
              >
                {isSubmittingSiteStock ? 'Salvando...' : 'Salvar Saldo da Obra'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal: Cadastro Rápido de Obra */}
      {isQuickAddingSite && (
        <Modal onClose={() => setIsQuickAddingSite(false)} className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-surface border border-border rounded-xl p-6 max-w-md w-full shadow-2xl space-y-4">
            <div className="flex items-center gap-2 text-primary">
              <Building2 className="w-5 h-5" />
              <h3 className="text-lg font-bold text-foreground">Cadastrar Nova Obra</h3>
            </div>
            <p className="text-xs text-muted">
              Crie o canteiro de obras para começar a controlar o estoque descentralizado de EPIs.
            </p>

            <form onSubmit={handleCreateQuickSite} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-muted mb-1">Nome da Obra *</label>
                <input aria-label="Nome da Obra"
                  type="text"
                  required
                  placeholder="Ex: Residencial Flores do Campo"
                  value={quickSiteName}
                  onChange={e => setQuickSiteName(e.target.value)}
                  className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-muted mb-1">Cidade / Estado</label>
                <input aria-label="Cidade / Estado"
                  type="text"
                  placeholder="Ex: Maceió - AL"
                  value={quickSiteCity}
                  onChange={e => setQuickSiteCity(e.target.value)}
                  className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground text-sm"
                />
              </div>

              <div className="flex gap-3 justify-end pt-3 border-t border-border">
                <button
                  type="button"
                  onClick={() => setIsQuickAddingSite(false)}
                  className="px-4 py-2 text-sm text-muted hover:text-foreground"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={!quickSiteName.trim() || isSubmittingQuickSite}
                  className="px-4 py-2 bg-primary-dark text-primary-foreground font-medium rounded-md text-sm disabled:opacity-50 transition-colors"
                >
                  {isSubmittingQuickSite ? 'Criando...' : 'Criar Obra'}
                </button>
              </div>
            </form>
          </div>
        </Modal>
      )}

      {/* Modal: Registrar Descarte de EPI */}
      {isDiscardModalOpen && discardItem && (
        <Modal onClose={() => { setIsDiscardModalOpen(false); setDiscardItem(null); }} className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-surface border border-border rounded-xl p-6 max-w-md w-full shadow-2xl">
            <div className="flex items-center gap-2 text-amber-500 mb-2">
              <AlertTriangle className="w-5 h-5" />
              <h3 className="text-lg font-bold text-foreground">Registrar Descarte de EPI</h3>
            </div>
            <p className="text-xs text-muted mb-4">
              {discardItem.name} • Saldo em Estoque: <strong className="text-foreground">{discardItem.current_stock || 0} un</strong>
            </p>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-muted mb-1">Obra de Origem do Descarte *</label>
                <select
                  aria-label="Obra de Origem do Descarte"
                  value={discardSiteId}
                  onChange={e => setDiscardSiteId(e.target.value)}
                  className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground text-sm"
                >
                  <option value="">Selecione a obra...</option>
                  {sites.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({siteInventoryMap.get(`${s.id}_${discardItem.id}`) || 0} {discardItem.unit || 'un'})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-muted mb-1">Quantidade a Descartar *</label>
                <input aria-label="Quantidade a Descartar" 
                  type="number" 
                  min="1" 
                  max={discardSiteId ? (siteInventoryMap.get(`${discardSiteId}_${discardItem.id}`) || 1) : (discardItem.current_stock || 1)}
                  required 
                  value={discardQty} 
                  onChange={e => setDiscardQty(e.target.value !== '' ? Number(e.target.value) : '')} 
                  className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground font-mono text-sm" 
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-muted mb-1">Motivo do Descarte *</label>
                <select aria-label="Motivo do Descarte" 
                  value={discardReason} 
                  onChange={e => setDiscardReason(e.target.value as any)}
                  className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground text-sm"
                >
                  <option value="DESGASTE_NATURAL">Desgaste Natural por Uso</option>
                  <option value="DANIFICADO">Danificado / Avariado</option>
                  <option value="PAGO">Pago pelo Colaborador</option>
                  <option value="NAO_DEVOLVIDO">Não Devolvido (Extravio)</option>
                  <option value="PAGO_E_NAO_DEVOLVIDO">Pago e Não Devolvido</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-muted mb-1">Observações do Descarte</label>
                <textarea aria-label="Observações do Descarte" 
                  rows={2} 
                  value={discardNotes} 
                  onChange={e => setDiscardNotes(e.target.value)} 
                  placeholder="Justificativa ou detalhes do descarte..."
                  className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground text-sm"
                />
              </div>
            </div>

            <div className="flex gap-3 justify-end mt-6">
              <button onClick={() => { setIsDiscardModalOpen(false); setDiscardItem(null); }} className="px-4 py-2 text-sm text-muted hover:text-foreground">
                Cancelar
              </button>
              <button 
                onClick={handleConfirmDiscard} 
                disabled={!discardQty || discardQty <= 0 || !discardSiteId || isSubmittingDiscard} 
                className="px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white font-medium rounded-md text-sm disabled:opacity-50 transition-colors"
              >
                {isSubmittingDiscard ? 'Processando...' : 'Confirmar Descarte'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal: Confirmar Exclusão de EPI do Catálogo */}
      {deleteConfirmCatalog && (
        <Modal onClose={() => setDeleteConfirmCatalog(null)} closeDisabled={isDeletingCatalog} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in">
          <div className="bg-surface border border-border rounded-xl p-6 max-w-sm w-full shadow-2xl">
            <h3 className="text-lg font-bold text-foreground mb-2 flex items-center gap-2">
              <Trash2 className="w-5 h-5 text-red-500" /> Confirmar Exclusão
            </h3>
            <p className="text-sm text-muted mb-6">
              Deseja realmente excluir o EPI <strong className="text-foreground">{deleteConfirmCatalog.name}</strong> do catálogo NR-6? Ele sai das listas, mas o histórico de entregas e o Kardex continuam guardados. Só é possível excluir sem saldo nas obras e sem cautelas ativas.
            </p>
            <div className="flex gap-3 justify-end">
              <button
                type="button"
                disabled={isDeletingCatalog}
                onClick={() => setDeleteConfirmCatalog(null)}
                className="px-4 py-2 text-sm font-medium text-muted hover:text-foreground hover:bg-surface-hover rounded-md transition-colors disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isDeletingCatalog}
                onClick={async () => {
                  setIsDeletingCatalog(true);
                  try {
                    await deleteCatalog(deleteConfirmCatalog.id);
                    toast({ type: 'success', title: 'Sucesso', message: 'EPI excluído do catálogo.' });
                    if (onRefresh) onRefresh();
                    setDeleteConfirmCatalog(null);
                  } catch (e: any) {
                    toast({ type: 'error', title: 'Erro', message: e.message || 'Falha ao excluir.' });
                  } finally {
                    setIsDeletingCatalog(false);
                  }
                }}
                className="flex items-center gap-2 px-4 py-2 text-sm font-medium bg-red-600 text-white rounded-md hover:bg-red-700 transition-colors shadow-sm disabled:opacity-50"
              >
                {isDeletingCatalog && <Loader2 className="w-4 h-4 animate-spin" />}
                {isDeletingCatalog ? 'Excluindo...' : 'Excluir EPI'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Drawer: Histórico de Compras e Entradas */}
      {isPurchasesDrawerOpen && (
        <Modal onClose={() => setIsPurchasesDrawerOpen(false)} className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex justify-end">
          <div className="bg-surface border-l border-border w-full max-w-xl h-full flex flex-col shadow-2xl p-6">
            <div className="flex justify-between items-center pb-4 border-b border-border">
              <div>
                <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                  <History className="w-5 h-5 text-primary" /> Histórico de Compras e Chegadas
                </h3>
                <p className="text-xs text-muted">Registro auditável de lotes e notas fiscais adquiridas.</p>
              </div>
              <button aria-label="Fechar" onClick={() => setIsPurchasesDrawerOpen(false)} className="text-muted hover:text-foreground p-1">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto py-4 space-y-3">
              {loadingPurchases ? (
                <div className="p-8 text-center text-sm text-muted">Carregando histórico...</div>
              ) : purchases.length === 0 ? (
                <div className="p-8 text-center text-sm text-muted">Nenhum registro de compra encontrado.</div>
              ) : (
                purchases.map(p => (
                  <div key={p.id} className="p-4 bg-background border border-border rounded-lg space-y-2">
                    <div className="flex justify-between items-start">
                      <div>
                        <div className="font-bold text-foreground text-sm">{p.catalog?.name || 'EPI'}</div>
                        <div className="text-xs text-muted font-mono">
                          {p.supplier || 'Fornecedor não informado'} • NF: {p.invoice_number || 'S/N'}
                          {p.site?.name && <span className="ml-2 text-primary font-sans font-medium">📍 {p.site.name}</span>}
                        </div>
                      </div>
                      <span className="font-mono text-xs font-bold bg-primary/10 text-primary px-2 py-0.5 rounded">
                        +{p.quantity} un
                      </span>
                    </div>

                    <div className="flex justify-between text-xs text-muted pt-1 border-t border-border/50">
                      <span>Unit: <strong className="text-foreground">R$ {(p.unit_price || 0).toFixed(2)}</strong></span>
                      <span>Total: <strong className="text-foreground">R$ {(p.total_price || (p.quantity * p.unit_price) || 0).toFixed(2)}</strong></span>
                      <span>{new Date(p.arrival_date || p.created_at).toLocaleDateString()}</span>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="pt-4 border-t border-border flex justify-end">
              <button onClick={() => setIsPurchasesDrawerOpen(false)} className="px-4 py-2 bg-surface hover:bg-surface-hover border border-border text-foreground rounded-md text-sm font-medium">
                Fechar
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

interface CatalogTableRowProps {
  cat: EpiCatalog;
  selectedSiteId: string;
  siteInventoryMap: Map<string, number>;
  distributions: Array<{ siteName: string; quantity: number; siteId: string }>;
  role: string | null;
  canCreate: boolean;
  canEdit: boolean;
  canDiscard: boolean;
  hasSites: boolean;
  onOpenStock: () => void;
  onOpenAdjust: () => void;
  onOpenDiscard: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

const CatalogTableRow = React.memo(function CatalogTableRow({
  cat,
  selectedSiteId,
  siteInventoryMap,
  distributions,
  role,
  canCreate,
  canEdit,
  canDiscard,
  hasSites,
  onOpenStock,
  onOpenAdjust,
  onOpenDiscard,
  onEdit,
  onDelete,
}: CatalogTableRowProps) {
  const unitPrice = cat.unit_price || 0;
  const generalStock = cat.current_stock || 0;
  const itemType = cat.item_type || (cat.ca_number ? 'EPI' : 'MATERIAL');
  const isMaterial = itemType === 'MATERIAL';
  const isTool = itemType === 'FERRAMENTA';

  const siteSpecificStock = selectedSiteId !== 'ALL'
    ? (siteInventoryMap.get(`${selectedSiteId}_${cat.id}`) || 0)
    : generalStock;

  const displayStock = selectedSiteId !== 'ALL' ? siteSpecificStock : generalStock;
  const displayTotalValue = unitPrice * displayStock;
  const isUnderMinimum = stockLevel({ ...cat, current_stock: displayStock }) !== 'ok';

  return (
    <tr className="border-b border-border hover:bg-surface-hover/30 transition-colors">
      <td className="p-4">
        <div className="flex items-center gap-3">
          {cat.image_url ? (
            <img src={cat.image_url} alt={cat.name} className="w-10 h-10 rounded-md object-cover border border-border" />
          ) : (
            <div className="w-10 h-10 rounded-md bg-surface-hover border border-border flex items-center justify-center">
              {isMaterial ? (
                <Boxes className="w-5 h-5 text-amber-400" />
              ) : isTool ? (
                <Wrench className="w-5 h-5 text-purple-400" />
              ) : (
                <HardHat className="w-5 h-5 text-muted" />
              )}
            </div>
          )}
          <div>
            <div className="flex items-center gap-2">
              <span className="font-bold text-foreground">{cat.name}</span>
              {isMaterial ? (
                <span className="px-1.5 py-0.2 rounded text-[10px] font-bold uppercase tracking-wider bg-amber-500/10 text-amber-400 border border-amber-500/20">
                  Material
                </span>
              ) : isTool ? (
                <span className="px-1.5 py-0.2 rounded text-[10px] font-bold uppercase tracking-wider bg-purple-500/10 text-purple-400 border border-purple-500/20">
                  Ferramenta
                </span>
              ) : (
                <span className="px-1.5 py-0.2 rounded text-[10px] font-bold uppercase tracking-wider bg-blue-500/10 text-blue-400 border border-blue-500/20">
                  EPI
                </span>
              )}
            </div>
            <div className="text-xs text-muted">
              {cat.brand || 'Sem marca'} {cat.model ? `• ${cat.model}` : ''}
              {cat.code && <span className="ml-2 font-mono text-[11px] bg-background px-1.5 py-0.5 rounded border border-border">{cat.code}</span>}
            </div>
            {selectedSiteId === 'ALL' && distributions.length > 0 && (
              <div className="flex flex-wrap gap-1 mt-1">
                {distributions.slice(0, 3).map(dist => (
                  <span key={dist.siteId} className="text-[11px] bg-primary/10 text-primary font-medium px-1.5 py-0.2 rounded border border-primary/20">
                    {dist.siteName}: <strong>{dist.quantity} {cat.unit || 'un'}</strong>
                  </span>
                ))}
                {distributions.length > 3 && (
                  <span className="text-[11px] text-muted">+{distributions.length - 3} obras</span>
                )}
              </div>
            )}
          </div>
        </div>
      </td>
      <td className="p-4 text-foreground text-xs">{cat.category}</td>
      <td className="p-4">
        {isMaterial || isTool ? (
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-surface-hover text-muted border border-border">
            <span>{isTool ? 'Ferramenta (Sem CA)' : 'Material (Sem CA)'}</span>
          </div>
        ) : (
          <>
            <div className="font-medium text-foreground">CA: {cat.ca_number || 'S/N'}</div>
            <div className="mt-1">
              <ValidityBadge date={cat.ca_validity} />
            </div>
          </>
        )}
      </td>
      <td className="p-4 text-right font-mono font-medium text-foreground">
        R$ {unitPrice.toFixed(2)}
      </td>
      <td className="p-4 text-center">
        <div className="flex flex-col items-center">
          <span className={`font-bold text-base font-mono ${isUnderMinimum ? 'text-red-500' : 'text-emerald-500'}`}>
            {displayStock} {cat.unit || 'un'}
          </span>
          {selectedSiteId !== 'ALL' ? (
            <span className="text-[11px] text-muted font-mono">
              Empresa: {generalStock} {cat.unit || 'un'}
            </span>
          ) : (
            cat.minimum_stock !== null && cat.minimum_stock !== undefined && (
              <span className="text-[11px] text-muted font-mono">Mín: {cat.minimum_stock} {cat.unit || 'un'}</span>
            )
          )}
        </div>
      </td>
      <td className="p-4 text-right font-mono font-bold text-primary">
        R$ {displayTotalValue.toFixed(2)}
      </td>
      <td className="p-4">
        <div className="flex justify-end gap-1.5 items-center">
          {(canCreate || canEdit) && (
            <button
              aria-label="Registrar entrada de estoque"
              onClick={onOpenStock}
              className="p-1.5 text-emerald-500 hover:bg-emerald-500/10 rounded-md transition-colors"
              title="Adicionar Entrada / Compra para este item"
            >
              <ArrowDownCircle className="w-4 h-4" />
            </button>
          )}

          {canEdit && hasSites && (
            <button
              aria-label="Ajustar saldo na obra"
              onClick={onOpenAdjust}
              className="p-1.5 text-blue-500 hover:bg-blue-500/10 rounded-md transition-colors"
              title="Ajustar saldo deste item na Obra"
            >
              <Building2 className="w-4 h-4" />
            </button>
          )}

          {canDiscard && (
            <button
              aria-label="Registrar descarte"
              onClick={onOpenDiscard}
              className="p-1.5 text-amber-500 hover:bg-amber-500/10 rounded-md transition-colors"
              title="Registrar Descarte"
            >
              <AlertTriangle className="w-4 h-4" />
            </button>
          )}

          {canEdit && (
            <button
              aria-label="Editar cadastro"
              onClick={onEdit}
              className="p-1.5 text-muted hover:text-foreground hover:bg-surface-hover rounded-md transition-colors"
              title="Editar Cadastro e Saldo"
            >
              <Edit2 className="w-4 h-4" />
            </button>
          )}

          {role && ['ADMIN', 'SAFETY_ENGINEER'].includes(role) && (
            <button
              aria-label="Excluir item do catálogo"
              onClick={onDelete}
              className="p-1.5 text-muted hover:text-red-500 hover:bg-red-500/10 rounded-md transition-colors"
              title="Excluir Item"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </td>
    </tr>
  );
});
