import { useQuery } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { computeCompliance, isActiveWorker, ComplianceSummary } from '../lib/compliance';

export interface DashboardDeliveryItem {
  id: string;
  workerName: string;
  workerInitials: string;
  avatarColor: string;
  epiName: string;
  date: string;
  status: 'Em uso' | 'Devolvido';
}

export interface CategoryStat {
  category: string;
  count: number;
  color: string;
  barColor: string;
}

export interface MonthlyDeliveryStat {
  month: string;
  count: number;
}

export interface AlmoxarifadoDashboardStats {
  ordersToday: number;
  itemsExpeditedToday: number;
  pendingInQueue: number;
  avgSlaFormatted: string;
  signatureComplianceRate: number;
  topEpis: { name: string; count: number; percentage: number }[];
}

export interface DashboardStats {
  activeWorkers: number;
  inactiveWorkers: number;
  totalWorkers: number;
  inUse: number;
  totalStock: number;
  returnedMonth: number;
  lostCount: number;
  avgRetentionDays: number;
}

const AVATAR_COLORS = [
  'bg-amber-500 text-amber-950',
  'bg-emerald-500 text-emerald-950',
  'bg-blue-500 text-blue-950',
  'bg-purple-500 text-purple-950',
  'bg-rose-500 text-rose-950',
  'bg-cyan-500 text-cyan-950'
];

function getInitials(name: string): string {
  if (!name) return '??';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

import { formatDateBr } from '../lib/dateUtils';

export function useDashboard() {
  return useQuery({
    queryKey: ['dashboard'],
    queryFn: async () => {
      const now = new Date();
      const monthNames = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

      const [
        summaryReq,
        catalogsReq,
        workersReq,
        asosReq,
        trainingsReq
      ] = await Promise.allSettled([
        supabase.rpc('get_dashboard_summary'),
        supabase
          .from('epi_catalog')
          .select('id, name, category, current_stock, min_stock, minimum_stock, ca_number, ca_validity, status, item_type')
          .is('deleted_at', null),
        supabase
          .from('workers')
          .select('id, full_name, status, aso_date, admission_date')
          .is('deleted_at', null),
        supabase.from('worker_asos').select('worker_id, valid_until').is('voided_at', null),
        supabase.from('worker_trainings').select('worker_id, training_id, valid_until').is('voided_at', null)
      ]);

      const getData = (req: PromiseSettledResult<any>) => req.status === 'fulfilled' ? req.value.data || [] : [];
      const failed = (req: PromiseSettledResult<any>) => req.status === 'rejected' || !!req.value.error;
      const summaryData = summaryReq.status === 'fulfilled' && !summaryReq.value.error ? (summaryReq.value.data as any) : null;

      const complianceUnavailable = {
        catalog: failed(catalogsReq),
        aso: !summaryData && (failed(workersReq) || failed(asosReq)),
        trainings: failed(workersReq) || failed(trainingsReq)
      };

      const catalogs = getData(catalogsReq);
      const workers = getData(workersReq);
      const compliance: ComplianceSummary = computeCompliance({
        today: now,
        catalogs,
        workers,
        asos: getData(asosReq),
        trainings: getData(trainingsReq)
      });

      if (summaryData?.asoSummary && (failed(asosReq) || failed(workersReq))) {
        compliance.aso = {
          missing: Number(summaryData.asoSummary.withoutAso) || 0,
          expired: Number(summaryData.asoSummary.expiredAso) || 0,
          expiring: Number(summaryData.asoSummary.expiringAso) || 0
        };
      }

      // Distribuição completa por categoria NR-6 + Materiais e Ferramentas
      const categoryMap: Record<string, number> = {
        'Proteção da Cabeça': 0,
        'Proteção dos Olhos': 0,
        'Proteção Auditiva': 0,
        'Proteção Respiratória': 0,
        'Proteção do Tronco': 0,
        'Proteção das Mãos': 0,
        'Proteção dos Pés': 0,
        'Proteção do Corpo Inteiro': 0,
        'Proteção contra Quedas': 0,
        'Materiais de Construção': 0,
        'Ferramentas': 0,
      };

      catalogs.forEach((item: any) => {
        const cat = item.category || '';
        const itemType = item.item_type || 'EPI';
        const normalized =
          itemType === 'MATERIAL' ? 'Materiais de Construção' :
          itemType === 'FERRAMENTA' ? 'Ferramentas' :
          cat.includes('Cabeça') ? 'Proteção da Cabeça' :
          cat.includes('Olhos') || cat.includes('Face') ? 'Proteção dos Olhos' :
          cat.includes('Auditiva') || cat.includes('Ouvido') ? 'Proteção Auditiva' :
          cat.includes('Respiratória') ? 'Proteção Respiratória' :
          cat.includes('Tronco') ? 'Proteção do Tronco' :
          cat.includes('Mãos') || cat.includes('Membros Superiores') ? 'Proteção das Mãos' :
          cat.includes('Pés') || cat.includes('Membros Inferiores') ? 'Proteção dos Pés' :
          cat.includes('Corpo Inteiro') ? 'Proteção do Corpo Inteiro' :
          cat.includes('Quedas') ? 'Proteção contra Quedas' :
          'Proteção da Cabeça';
        categoryMap[normalized] = (categoryMap[normalized] || 0) + (Number(item.current_stock) || 0);
      });

      const categoryDistribution: CategoryStat[] = [
        { category: 'Proteção da Cabeça', count: categoryMap['Proteção da Cabeça'], color: '#3b82f6', barColor: 'bg-blue-500' },
        { category: 'Proteção dos Olhos', count: categoryMap['Proteção dos Olhos'], color: '#10b981', barColor: 'bg-emerald-500' },
        { category: 'Proteção Auditiva', count: categoryMap['Proteção Auditiva'], color: '#f59e0b', barColor: 'bg-amber-500' },
        { category: 'Proteção Respiratória', count: categoryMap['Proteção Respiratória'], color: '#a855f7', barColor: 'bg-purple-500' },
        { category: 'Proteção do Tronco', count: categoryMap['Proteção do Tronco'], color: '#6366f1', barColor: 'bg-indigo-500' },
        { category: 'Proteção das Mãos', count: categoryMap['Proteção das Mãos'], color: '#ef4444', barColor: 'bg-rose-500' },
        { category: 'Proteção dos Pés', count: categoryMap['Proteção dos Pés'], color: '#06b6d4', barColor: 'bg-cyan-500' },
        { category: 'Proteção do Corpo Inteiro', count: categoryMap['Proteção do Corpo Inteiro'], color: '#84cc16', barColor: 'bg-lime-500' },
        { category: 'Proteção contra Quedas', count: categoryMap['Proteção contra Quedas'], color: '#f97316', barColor: 'bg-orange-500' },
        { category: 'Materiais de Construção', count: categoryMap['Materiais de Construção'], color: '#eab308', barColor: 'bg-yellow-500' },
        { category: 'Ferramentas', count: categoryMap['Ferramentas'], color: '#94a3b8', barColor: 'bg-slate-400' },
      ].filter(c => c.count > 0 || !['Proteção do Tronco', 'Proteção do Corpo Inteiro', 'Proteção contra Quedas', 'Materiais de Construção', 'Ferramentas'].includes(c.category));

      const rawMonthly = Array.isArray(summaryData?.monthlyDeliveries) ? summaryData.monthlyDeliveries : [];
      const monthlyDeliveries: MonthlyDeliveryStat[] = rawMonthly.length > 0
        ? rawMonthly.map((m: any) => ({
            month: monthNames[Number(m.monthIndex) || 0] || 'Mês',
            count: Number(m.count) || 0
          }))
        : Array.from({ length: 6 }, (_, i) => {
            const targetDate = new Date(now.getFullYear(), now.getMonth() - (5 - i), 1);
            return { month: monthNames[targetDate.getMonth()], count: 0 };
          });

      const rawRecent = Array.isArray(summaryData?.recentDeliveries) ? summaryData.recentDeliveries : [];
      const recentDeliveries: DashboardDeliveryItem[] = rawRecent.map((a: any, idx: number) => {
        const workerName = a.worker_name || 'Colaborador';
        const epiName = a.epi_name || 'Equipamento de Proteção';
        return {
          id: a.id,
          workerName,
          workerInitials: getInitials(workerName),
          avatarColor: AVATAR_COLORS[idx % AVATAR_COLORS.length],
          epiName,
          date: formatDateBr(a.assigned_at),
          status: a.returned_at ? 'Devolvido' : 'Em uso'
        };
      });

      const s = summaryData?.stats;
      const stats: DashboardStats = s ? {
        activeWorkers: Number(s.activeWorkers) || 0,
        inactiveWorkers: Number(s.inactiveWorkers) || 0,
        totalWorkers: Number(s.totalWorkers) || 0,
        inUse: Number(s.inUse) || 0,
        totalStock: Number(s.totalStock) || 0,
        returnedMonth: Number(s.returnedMonth) || 0,
        lostCount: Number(s.lostCount) || 0,
        avgRetentionDays: Number(s.avgRetentionDays) || 0,
      } : {
        activeWorkers: workers.filter((w: any) => isActiveWorker(w.status)).length,
        inactiveWorkers: workers.filter((w: any) => {
          const st = (w.status || '').toUpperCase();
          return st === 'INACTIVE' || st === 'INATIVO' || st === 'DISMISSED' || st === 'DESLIGADO' || st === 'VACATION' || st === 'FÉRIAS' || st === 'FERIAS';
        }).length,
        totalWorkers: workers.length,
        inUse: 0,
        totalStock: catalogs.reduce((acc: number, item: any) => acc + (Number(item.current_stock) || 0), 0),
        returnedMonth: 0,
        lostCount: 0,
        avgRetentionDays: 0,
      };

      const aStats = summaryData?.almoxarifadoStats;
      const avgSlaSec = Number(aStats?.avgSlaSeconds) || 0;
      const avgSlaM = Math.floor(avgSlaSec / 60);
      const avgSlaS = Math.floor(avgSlaSec % 60);
      const avgSlaFormatted = `${avgSlaM}m ${String(avgSlaS).padStart(2, '0')}s`;

      const almoxarifadoStats: AlmoxarifadoDashboardStats = {
        ordersToday: Number(aStats?.ordersToday) || 0,
        itemsExpeditedToday: Number(aStats?.itemsExpeditedToday) || 0,
        pendingInQueue: Number(aStats?.pendingInQueue) || 0,
        avgSlaFormatted,
        signatureComplianceRate: aStats?.signatureComplianceRate ?? 100,
        topEpis: Array.isArray(aStats?.topEpis) ? aStats.topEpis : [],
      };

      return {
        stats,
        categoryDistribution,
        monthlyDeliveries,
        recentDeliveries,
        compliance,
        complianceUnavailable,
        almoxarifadoStats
      };
    }
  });
}
