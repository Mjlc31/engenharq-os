import React, { useEffect, useState } from 'react';
import { Modal } from '../components/ui/Modal';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { uploadSignature, uploadImage } from '../lib/storage';
import { SignedImage } from '../components/ui/SignedMedia';
import { parseDateLocal, formatDateBr, formatDateTimeBr, ymdToLocalNoonIso } from '../lib/dateUtils';
import { VoidRecordButton } from '../components/ui/VoidRecordButton';
import { Worker, WorkerRole, ConstructionSite, EpiAssignment, DisciplinaryType, AsoType } from '../types';
import { useToast } from '../components/ui/Toast';
import { ArrowLeft, Save, AlertCircle, Plus, Briefcase, Camera, UserCircle, Download, PenTool, Archive, HardHat, ShieldAlert, ShieldCheck, AlertTriangle, FileText, X, GraduationCap, HeartPulse, Clock } from 'lucide-react';
import { generateEpiRecordPdf, generateDisciplinaryPdf } from '../lib/pdfGenerator';
import { disciplinaryService } from '../services/disciplinaryService';
import { sstService } from '../services/sstService';
import { SignaturePadModal } from '../components/ui/SignaturePadModal';
import { format } from 'date-fns';
import { isValidCPF, applyCpfMask } from '../lib/validators';
import { Skeleton } from '../components/ui/Skeleton';

export function WorkerProfile() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [worker, setWorker] = useState<Worker | null>(null);
  const [roles, setRoles] = useState<WorkerRole[]>([]);
  const [sites, setSites] = useState<ConstructionSite[]>([]);
  const [epiAssignments, setEpiAssignments] = useState<EpiAssignment[]>([]);
  const [disciplinaryRecords, setDisciplinaryRecords] = useState<any[]>([]);
  const [trainings, setTrainings] = useState<any[]>([]);
  const [trainingCatalog, setTrainingCatalog] = useState<any[]>([]);
  const [asos, setAsos] = useState<any[]>([]);
  
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Edit states
  const [formData, setFormData] = useState<Partial<Worker>>({});
  
  // New Role states
  const [isAddingRole, setIsAddingRole] = useState(false);
  const [newRoleName, setNewRoleName] = useState('');
  const [newRoleStartDate, setNewRoleStartDate] = useState('');

  // Tabs state
  const initialTab = searchParams.get('tab');
  const [activeTab, setActiveTab] = useState<'profile' | 'epi' | 'disciplinary' | 'trainings' | 'aso'>(
    initialTab === 'epi' ? 'epi' : initialTab === 'disciplinary' ? 'disciplinary' : initialTab === 'trainings' ? 'trainings' : initialTab === 'aso' ? 'aso' : 'profile'
  );

  // Disciplinary Modal state
  const [isDisciplinaryModalOpen, setIsDisciplinaryModalOpen] = useState(false);
  const [disciplinaryType, setDisciplinaryType] = useState<DisciplinaryType>('ORIENTACAO_SEGURANCA');
  const [disciplinaryTitle, setDisciplinaryTitle] = useState('');
  const [disciplinaryContent, setDisciplinaryContent] = useState('');
  const [appliedByName, setAppliedByName] = useState('Engenharia de Segurança');
  const [savingDisciplinary, setSavingDisciplinary] = useState(false);

  // SST Modal states (Trainings & ASO)
  const [isTrainingModalOpen, setIsTrainingModalOpen] = useState(false);
  const [trainingCatalogId, setTrainingCatalogId] = useState('');
  const [trainingInstructor, setTrainingInstructor] = useState('Instrutor SST Credenciado');
  const [trainingCompletedAt, setTrainingCompletedAt] = useState(new Date().toISOString().slice(0, 10));
  const [trainingNotes, setTrainingNotes] = useState('');
  const [savingTraining, setSavingTraining] = useState(false);

  const [isAsoModalOpen, setIsAsoModalOpen] = useState(false);
  const [asoType, setAsoType] = useState<AsoType>('PERIODICO');
  const [asoIssuedAt, setAsoIssuedAt] = useState(new Date().toISOString().slice(0, 10));
  const [asoValidityYears, setAsoValidityYears] = useState(1);
  const [asoFitHeight, setAsoFitHeight] = useState(false);
  const [asoFitConfined, setAsoFitConfined] = useState(false);
  const [asoDoctorName, setAsoDoctorName] = useState('Médico do Trabalho Coordenador');
  const [savingAso, setSavingAso] = useState(false);

  // Signature state
  const [isSignatureModalOpen, setIsSignatureModalOpen] = useState(false);
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string | null>(null);
  const photoInputRef = React.useRef<HTMLInputElement>(null);

  const loadData = async () => {
    setLoading(true);
    try {
      if (!id) return;

      const [workerRes, rolesRes, sitesRes, epiRes, discRes, trainingsRes, asosRes, catalogRes] = await Promise.all([
        supabase.from('workers').select('*, site:construction_sites(*)').eq('id', id).is('deleted_at', null).single(),
        supabase.from('worker_roles_history').select('*').eq('worker_id', id).order('start_date', { ascending: false }),
        supabase.from('construction_sites').select('*').is('deleted_at', null).order('name'),
        supabase.from('epi_assignments').select('*, catalog:epi_catalog!catalog_id(*)').eq('worker_id', id).is('deleted_at', null).order('assigned_at', { ascending: false }),
        disciplinaryService.fetchRecords(id).catch(() => []),
        sstService.fetchWorkerTrainings(id).catch(() => []),
        sstService.fetchWorkerAsos(id).catch(() => []),
        sstService.fetchTrainingCatalog().catch(() => [])
      ]);

      if (workerRes.error) throw workerRes.error;
      if (rolesRes.error) throw rolesRes.error;
      if (sitesRes.error) throw sitesRes.error;

      setWorker(workerRes.data as Worker);
      setFormData(workerRes.data as Worker);
      setRoles(rolesRes.data as WorkerRole[]);
      setSites(sitesRes.data as ConstructionSite[]);
      setEpiAssignments((epiRes.data as unknown as EpiAssignment[]) || []);
      setDisciplinaryRecords(discRes || []);
      setTrainings(trainingsRes || []);
      setAsos(asosRes || []);
      setTrainingCatalog(catalogRes || []);
    } catch (err: unknown) {
      console.error('Erro ao buscar perfil:', err);
      toast({ type: 'error', title: 'Erro', message: 'Erro Supabase: ' + (err instanceof Error ? err.message : JSON.stringify(err)) });
    } finally {
      setLoading(false);
    }
  };

  const getValidityStatus = (validUntil?: string) => {
    if (!validUntil) return { label: 'Sem Data', color: 'bg-zinc-500/10 text-zinc-400 border border-zinc-500/20' };
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const expiry = parseDateLocal(validUntil);
    if (!expiry) return { label: 'Sem Data', color: 'bg-zinc-500/10 text-zinc-400 border border-zinc-500/20' };
    const diffDays = Math.ceil((expiry.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
    
    if (diffDays < 0) {
      return { label: `Vencido (${Math.abs(diffDays)}d)`, color: 'bg-red-500/10 text-red-400 border border-red-500/20' };
    }
    if (diffDays <= 30) {
      return { label: `A Vencer (${diffDays}d)`, color: 'bg-amber-500/10 text-amber-400 border border-amber-500/20' };
    }
    return { label: 'Válido', color: 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' };
  };

  const handleSaveTraining = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!worker || !trainingCatalogId) return;
    setSavingTraining(true);
    try {
      const selectedCat = trainingCatalog.find(c => c.id === trainingCatalogId);
      const validityMonths = selectedCat?.default_validity_months || 12;
      
      const compDate = parseDateLocal(trainingCompletedAt) || new Date();
      const validUntilDate = new Date(compDate);
      validUntilDate.setMonth(validUntilDate.getMonth() + validityMonths);
      const validUntil = format(validUntilDate, 'yyyy-MM-dd');

      await sstService.recordWorkerTraining({
        worker_id: worker.id,
        training_id: trainingCatalogId,
        instructor_name: trainingInstructor,
        completed_at: ymdToLocalNoonIso(trainingCompletedAt),
        valid_until: validUntil,
        notes: trainingNotes || undefined
      });

      toast({ type: 'success', title: 'Sucesso', message: 'Treinamento registrado com sucesso!' });
      setIsTrainingModalOpen(false);
      setTrainingCatalogId('');
      setTrainingNotes('');
      const updatedTrainings = await sstService.fetchWorkerTrainings(worker.id);
      setTrainings(updatedTrainings);
    } catch (err: any) {
      toast({ type: 'error', title: 'Erro', message: err.message || 'Falha ao registrar treinamento.' });
    } finally {
      setSavingTraining(false);
    }
  };

  const handleSaveAso = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!worker) return;
    setSavingAso(true);
    try {
      await sstService.recordWorkerAso({
        worker_id: worker.id,
        type: asoType,
        issued_at: asoIssuedAt,
        validity_years: asoValidityYears,
        fit_for_height: asoFitHeight,
        fit_for_confined_space: asoFitConfined,
        doctor_name: asoDoctorName || undefined
      });

      // Atualizar aso_date persistente na tabela workers
      await supabase
        .from('workers')
        .update({ aso_date: asoIssuedAt })
        .eq('id', worker.id);

      setWorker(prev => prev ? ({
        ...prev,
        apt_for_height: asoFitHeight,
        apt_for_confined_space: asoFitConfined,
        apt_for_height_and_confined_space: asoFitHeight && asoFitConfined,
        aso_date: asoIssuedAt
      }) : null);

      toast({ type: 'success', title: 'Sucesso', message: 'ASO registrado e aptidões atualizadas!' });
      setIsAsoModalOpen(false);
      const updatedAsos = await sstService.fetchWorkerAsos(worker.id);
      setAsos(updatedAsos);
    } catch (err: any) {
      toast({ type: 'error', title: 'Erro', message: err.message || 'Falha ao registrar ASO.' });
    } finally {
      setSavingAso(false);
    }
  };

  const openDisciplinaryModal = (type: DisciplinaryType) => {
    if (!worker) return;
    const today = format(new Date(), 'dd/MM/yyyy');
    const nome = worker.full_name || '';
    const cpf = worker.cpf || '';
    const mat = worker.registration_number || '';
    const funcao = worker.current_role || worker.initial_role || '';
    const obra = worker.site?.name || 'Obra Geral';

    let title = '';
    let content = '';

    if (type === 'ORIENTACAO_SEGURANCA') {
      title = 'Termo de Orientação e Conscientização de Segurança do Trabalho';
      content = `Em ${today}, o(a) colaborador(a) ${nome}, portador(a) do CPF nº ${cpf}, matrícula nº ${mat}, ocupante da função de ${funcao}, foi devidamente orientado(a) e instruído(a) sobre as normas de segurança do trabalho e a obrigatoriedade do uso correto e contínuo dos Equipamentos de Proteção Individual (EPIs), em atendimento à NR-06 e NR-18 do Ministério do Trabalho e Emprego.\n\nO(a) colaborador(a) declara estar ciente das diretrizes e compromete-se a zelar por sua integridade física e a de seus colegas de trabalho.`;
    } else if (type === 'ADVERTENCIA_VERBAL') {
      title = 'Registro Formal de Advertência Verbal';
      content = `Fica advertido(a) verbalmente em ${today} o(a) colaborador(a) ${nome}, portador(a) do CPF nº ${cpf}, matrícula nº ${mat}, ocupante da função de ${funcao}, lotado(a) na ${obra}, pelo descumprimento dos procedimentos e normas de segurança do trabalho da empresa (ex: ausência ou uso incorreto de EPI no canteiro de obras).\n\nFica o(a) mesmo(a) ciente de que a reincidência nesta ou em outras condutas imprudentes ensejará a aplicação de sanções disciplinares mais severas, tais como advertência escrita, suspensão disciplinar e até rescisão do contrato de trabalho por justa causa com fundamento no Artigo 482 da CLT.`;
    } else if (type === 'ADVERTENCIA_ESCRITA') {
      title = 'Comunicado Formal de Advertência Disciplinar Escrita';
      content = `Vimos pela presente aplicar-lhe formalmente ADVERTÊNCIA DISCIPLINAR ESCRITA em ${today}, em virtude do não cumprimento do dever legal e contratual de utilizar e conservar adequadamente os Equipamentos de Proteção Individual (EPIs) fornecidos pela empresa, em inobservância ao Artigo 158, inciso II da Consolidação das Leis do Trabalho (CLT) e item 6.6.2 da NR-06.\n\nReiteramos que a persistência em condutas semelhantes será considerada ato de indisciplina ou insubordinação, ensejando a rescisão motivada do contrato de trabalho por justa causa, nos termos do Artigo 482, alínea 'h' da CLT.`;
    } else {
      title = 'Relatório de Ocorrência Disciplinar';
      content = `Em ${today}, na unidade/obra ${obra}, registra-se a seguinte ocorrência disciplinar envolvendo o(a) colaborador(a) ${nome}, CPF nº ${cpf}, matrícula nº ${mat}, função ${funcao}:\n\n[Descreva detalhadamente a ocorrência, local, circunstâncias e medidas adotadas]`;
    }

    setDisciplinaryType(type);
    setDisciplinaryTitle(title);
    setDisciplinaryContent(content);
    setIsDisciplinaryModalOpen(true);
  };

  const handleSaveDisciplinary = async () => {
    if (!worker) return;
    setSavingDisciplinary(true);
    try {
      await disciplinaryService.createRecord({
        worker_id: worker.id,
        type: disciplinaryType,
        title: disciplinaryTitle,
        content_html: disciplinaryContent,
        applied_by: appliedByName || undefined
      });

      toast({ type: 'success', title: 'Sucesso', message: 'Medida disciplinar salva e PDF gerado!' });
      
      await generateDisciplinaryPdf({
        worker,
        type: disciplinaryType,
        title: disciplinaryTitle,
        content_html: disciplinaryContent,
        applied_by_name: appliedByName || 'Engenharia de Segurança',
        site_name: worker.site?.name
      }, 'download');

      setIsDisciplinaryModalOpen(false);
      const updated = await disciplinaryService.fetchRecords(worker.id);
      setDisciplinaryRecords(updated);
    } catch (err: any) {
      toast({ type: 'error', title: 'Erro', message: err.message || 'Falha ao salvar medida disciplinar.' });
    } finally {
      setSavingDisciplinary(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [id]);

  const handleChange = (field: keyof Worker, value: Worker[keyof Worker]) => {
    setFormData(prev => ({ ...prev, [field]: value }));
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();

    if (formData.cpf && !isValidCPF(formData.cpf)) {
      toast({ type: 'error', title: 'CPF Inválido', message: 'Por favor verifique os números digitados do CPF.' });
      return;
    }

    setSaving(true);

    try {
      // Fora do update: relações, campos de leitura e os que o banco calcula (department é coluna gerada e recusa qualquer valor)
      const { site, roles, created_at, updated_at, department, ...updateData } = formData as Omit<Worker, 'id'> & { id?: string; updated_at?: string; department?: string | null };
      
      const { error: updateError } = await supabase
        .from('workers')
        .update(updateData)
        .eq('id', id);

      if (updateError) throw updateError;
      
      toast({ type: 'success', title: 'Sucesso', message: 'Perfil atualizado com sucesso!' });
      await loadData();
    } catch (err: unknown) {
      console.error('Erro ao atualizar perfil:', err);
      const reason = (err as { message?: string })?.message;
      toast({ type: 'error', title: 'Erro', message: reason ? `Falha ao atualizar perfil: ${reason}` : 'Falha ao atualizar perfil.' });
    } finally {
      setSaving(false);
    }
  };

  const handleAddRole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!worker || !newRoleName || !newRoleStartDate) return;
    
    // Close current role if it exists
    if (roles.length > 0) {
      const currentRole = roles[0];
      await supabase
        .from('worker_roles_history')
        .update({ end_date: newRoleStartDate })
        .eq('id', currentRole.id);
    }
    
    // Insert new role
    const { error: insertError } = await supabase
      .from('worker_roles_history')
      .insert({
        worker_id: worker.id,
        role_name: newRoleName,
        start_date: newRoleStartDate
      });
      
    if (insertError) {
      toast({ type: 'error', title: 'Erro', message: insertError.message });
      return;
    }
    
    // Update worker's current role
    await supabase
      .from('workers')
      .update({ current_role: newRoleName })
      .eq('id', worker.id);
      
    toast({ type: 'success', title: 'Sucesso', message: 'Função atualizada com sucesso.' });
    setIsAddingRole(false);
    setNewRoleName('');
    setNewRoleStartDate('');
    await loadData();
  };

  const handleSaveSignature = async (dataUrl: string) => {
    if (!selectedAssignmentId) return;
    try {
      const signatureUrl = await uploadSignature(dataUrl);
      const { error: sigError } = await supabase
        .from('epi_assignments')
        .update({ digital_signature_url: signatureUrl })
        .eq('id', selectedAssignmentId);

      if (sigError) throw sigError;
      
      toast({ type: 'success', title: 'Sucesso', message: 'Assinatura salva com sucesso!' });
      await loadData();
    } catch (err) {
      console.error('Erro ao salvar assinatura:', err);
      toast({ type: 'error', title: 'Erro', message: 'Erro ao salvar assinatura digital.' });
    }
  };

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <Skeleton className="w-10 h-10 rounded-md" />
            <div className="space-y-2">
              <Skeleton className="h-6 w-64" />
              <Skeleton className="h-4 w-40" />
            </div>
          </div>
          <div className="flex gap-2">
            <Skeleton className="h-9 w-24 rounded-lg" />
            <Skeleton className="h-9 w-24 rounded-lg" />
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="bg-surface border border-border rounded-xl p-6 space-y-4">
            <Skeleton className="w-24 h-24 rounded-full mx-auto" />
            <Skeleton className="h-4 w-3/4 mx-auto" />
            <Skeleton className="h-3 w-1/2 mx-auto" />
          </div>
          <div className="md:col-span-2 bg-surface border border-border rounded-xl p-6 space-y-4">
            <Skeleton className="h-5 w-48" />
            <div className="grid grid-cols-2 gap-4">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!worker) {
    return (
      <div className="p-8 text-center text-muted">
        <p>Trabalhador não encontrado.</p>
        <button onClick={() => navigate('/workers')} className="mt-4 text-primary underline">Voltar para a lista</button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <button 
            onClick={() => navigate('/workers')}
            className="bg-surface border border-border hover:bg-surface-hover text-foreground p-2 rounded-md transition-colors"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          
          {worker.reference_photo_url && (
            <div className="w-16 h-16 rounded-full overflow-hidden border-2 border-border bg-surface-hover shrink-0">
              <SignedImage src={worker.reference_photo_url} defaultBucket="worker-photos" alt={worker.full_name} className="w-full h-full object-cover" />
            </div>
          )}

          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-bold tracking-tight text-foreground">{worker.full_name}</h1>
              <span className={`px-2.5 py-0.5 text-xs font-bold uppercase tracking-wider rounded-full ${
                (worker.status || 'ACTIVE') === 'ACTIVE' 
                  ? 'bg-emerald-500/10 text-emerald-500 border border-emerald-500/20' 
                  : worker.status === 'VACATION'
                  ? 'bg-blue-500/10 text-blue-400 border border-blue-500/20'
                  : 'bg-red-500/10 text-red-400 border border-red-500/20'
              }`}>
                {(worker.status || 'ACTIVE') === 'ACTIVE' ? 'Ativo' : worker.status === 'INACTIVE' ? 'Inativo / Demitido' : worker.status === 'DISMISSED' ? 'Desligado' : worker.status === 'VACATION' ? 'Férias' : worker.status}
              </span>
            </div>
            <p className="text-muted mt-1">
              Matrícula: {worker.registration_number} • CPF: {worker.cpf}
            </p>
          </div>
        </div>
        
        {/* Conformidade */}
        <div className="flex flex-wrap gap-2">
           <div className={`flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs font-semibold ${worker.apt_for_height ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400' : 'bg-surface border-border text-muted'}`}>
             <ShieldCheck className="w-3.5 h-3.5" />
             {worker.apt_for_height ? 'Apto Altura (NR-35)' : 'Não Apto Altura'}
           </div>
           <div className={`flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs font-semibold ${worker.apt_for_confined_space ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400' : 'bg-surface border-border text-muted'}`}>
             <ShieldCheck className="w-3.5 h-3.5" />
             {worker.apt_for_confined_space ? 'Apto Confinado (NR-33)' : 'Não Apto Confinado'}
           </div>
        </div>
      </div>

      {/* Barra de Ações Disciplinares */}
      <div className="bg-surface border border-border rounded-xl p-4 flex flex-col md:flex-row items-start md:items-center justify-between gap-3 shadow-sm">
        <div className="flex items-center gap-2 text-foreground font-semibold text-sm">
          <ShieldAlert className="w-5 h-5 text-amber-500" />
          <span>Medidas Disciplinares & Segurança:</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => openDisciplinaryModal('ORIENTACAO_SEGURANCA')}
            className="px-3 py-1.5 text-xs font-semibold rounded-md border border-blue-500/30 bg-blue-500/10 text-blue-400 hover:bg-blue-500/20 transition-colors flex items-center gap-1.5 cursor-pointer"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Orientação de Segurança
          </button>
          <button
            onClick={() => openDisciplinaryModal('ADVERTENCIA_VERBAL')}
            className="px-3 py-1.5 text-xs font-semibold rounded-md border border-amber-500/30 bg-amber-500/10 text-amber-400 hover:bg-amber-500/20 transition-colors flex items-center gap-1.5 cursor-pointer"
          >
            <AlertCircle className="w-3.5 h-3.5" />
            Advertência Verbal
          </button>
          <button
            onClick={() => openDisciplinaryModal('ADVERTENCIA_ESCRITA')}
            className="px-3 py-1.5 text-xs font-semibold rounded-md border border-red-500/30 bg-red-500/10 text-red-400 hover:bg-red-500/20 transition-colors flex items-center gap-1.5 cursor-pointer"
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            Advertência Escrita
          </button>
          <button
            onClick={() => openDisciplinaryModal('PERSONALIZADO')}
            className="px-3 py-1.5 text-xs font-semibold rounded-md border border-border bg-surface-hover text-foreground hover:bg-zinc-700 transition-colors flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-primary" />
            Personalizar Relatório
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-4 border-b border-border overflow-x-auto">
        <button
          onClick={() => setActiveTab('profile')}
          className={`pb-3 font-medium text-sm transition-colors relative cursor-pointer whitespace-nowrap ${activeTab === 'profile' ? 'text-primary' : 'text-muted hover:text-foreground'}`}
        >
          Dados e Cargos
          {activeTab === 'profile' && <div className="absolute bottom-0 left-0 w-full h-0.5 bg-primary-dark rounded-t-full"></div>}
        </button>
        <button
          onClick={() => setActiveTab('epi')}
          className={`pb-3 font-medium text-sm transition-colors relative cursor-pointer whitespace-nowrap ${activeTab === 'epi' ? 'text-primary' : 'text-muted hover:text-foreground'}`}
        >
          Ficha de EPI
          {activeTab === 'epi' && <div className="absolute bottom-0 left-0 w-full h-0.5 bg-primary-dark rounded-t-full"></div>}
        </button>
        <button
          onClick={() => setActiveTab('disciplinary')}
          className={`pb-3 font-medium text-sm transition-colors relative cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${activeTab === 'disciplinary' ? 'text-primary' : 'text-muted hover:text-foreground'}`}
        >
          Medidas Disciplinares
          {disciplinaryRecords.length > 0 && (
            <span className="px-1.5 py-0.2 bg-amber-500/20 text-amber-400 text-[11px] font-bold rounded-full">
              {disciplinaryRecords.length}
            </span>
          )}
          {activeTab === 'disciplinary' && <div className="absolute bottom-0 left-0 w-full h-0.5 bg-primary-dark rounded-t-full"></div>}
        </button>
        <button
          onClick={() => setActiveTab('trainings')}
          className={`pb-3 font-medium text-sm transition-colors relative cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${activeTab === 'trainings' ? 'text-primary' : 'text-muted hover:text-foreground'}`}
        >
          Treinamentos (NR)
          {trainings.length > 0 && (
            <span className="px-1.5 py-0.2 bg-emerald-500/20 text-emerald-400 text-[11px] font-bold rounded-full">
              {trainings.length}
            </span>
          )}
          {activeTab === 'trainings' && <div className="absolute bottom-0 left-0 w-full h-0.5 bg-primary-dark rounded-t-full"></div>}
        </button>
        <button
          onClick={() => setActiveTab('aso')}
          className={`pb-3 font-medium text-sm transition-colors relative cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${activeTab === 'aso' ? 'text-primary' : 'text-muted hover:text-foreground'}`}
        >
          Controle de ASO
          {asos.length > 0 && (
            <span className="px-1.5 py-0.2 bg-teal-500/20 text-teal-400 text-[11px] font-bold rounded-full">
              {asos.length}
            </span>
          )}
          {activeTab === 'aso' && <div className="absolute bottom-0 left-0 w-full h-0.5 bg-primary-dark rounded-t-full"></div>}
        </button>
      </div>

      {activeTab === 'profile' ? (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          {/* Profile Info Form */}
          <div className="xl:col-span-2 bg-surface border border-border rounded-xl p-6">
            <h3 className="text-lg font-medium mb-6 flex items-center gap-2">
              <UserCircle className="w-5 h-5 text-primary" /> Dados Pessoais e Profissionais
            </h3>
            
            <form onSubmit={handleSaveProfile} className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">Nome Completo</label>
                  <input aria-label="Nome Completo"
                    type="text"
                    required
                    value={formData.full_name || ''}
                    onChange={e => handleChange('full_name', e.target.value)}
                    className="w-full bg-background border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:border-primary"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">CPF</label>
                  <input aria-label="CPF"
                    type="text"
                    required
                    maxLength={14}
                    value={formData.cpf || ''}
                    onChange={e => handleChange('cpf', applyCpfMask(e.target.value))}
                    className="w-full bg-background border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:border-primary"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">Matrícula</label>
                  <input aria-label="Matrícula"
                    type="text"
                    required
                    value={formData.registration_number || ''}
                    onChange={e => handleChange('registration_number', e.target.value)}
                    className="w-full bg-background border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:border-primary"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">Status do Colaborador *</label>
                  <select aria-label="Status do Colaborador"
                    value={formData.status || 'ACTIVE'}
                    onChange={e => handleChange('status', e.target.value)}
                    className="w-full bg-background border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:border-primary font-semibold"
                  >
                    <option value="ACTIVE">Ativo (Em Atividade)</option>
                    <option value="INACTIVE">Inativo / Demitido</option>
                    <option value="DISMISSED">Desligado</option>
                    <option value="VACATION">Férias</option>
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">Obra Atual</label>
                  <select aria-label="Obra Atual"
                    value={formData.current_site_id || ''}
                    onChange={e => handleChange('current_site_id', e.target.value)}
                    className="w-full bg-background border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:border-primary"
                  >
                    <option value="">Não alocado</option>
                    {sites.map(site => (
                      <option key={site.id} value={site.id}>{site.name}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">Cargo Inicial</label>
                  <input aria-label="Cargo Inicial"
                    type="text"
                    value={formData.initial_role || ''}
                    onChange={e => handleChange('initial_role', e.target.value)}
                    className="w-full bg-background border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:border-primary"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">Data de Admissão</label>
                  <input aria-label="Data de Admissão"
                    type="date"
                    value={formData.admission_date ? formData.admission_date.split('T')[0] : ''}
                    onChange={e => handleChange('admission_date', e.target.value)}
                    className="w-full bg-background border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:border-primary"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">Data de Nascimento</label>
                  <input aria-label="Data de Nascimento"
                    type="date"
                    value={formData.birth_date ? formData.birth_date.split('T')[0] : ''}
                    onChange={e => handleChange('birth_date', e.target.value)}
                    className="w-full bg-background border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:border-primary"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">Setor de Trabalho</label>
                  <input aria-label="Setor de Trabalho"
                    type="text"
                    value={formData.work_sector || ''}
                    onChange={e => handleChange('work_sector', e.target.value)}
                    className="w-full bg-background border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:border-primary"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">Tamanho Uniforme</label>
                  <input aria-label="Tamanho Uniforme"
                    type="text"
                    value={formData.uniform_size || ''}
                    onChange={e => handleChange('uniform_size', e.target.value)}
                    className="w-full bg-background border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:border-primary"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">Tamanho Bota</label>
                  <input aria-label="Tamanho Bota"
                    type="text"
                    value={formData.boot_size || ''}
                    onChange={e => handleChange('boot_size', e.target.value)}
                    className="w-full bg-background border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:border-primary"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-muted">Contato (Telefone)</label>
                  <input aria-label="Contato (Telefone)"
                    type="text"
                    value={formData.phone_contact || ''}
                    onChange={e => handleChange('phone_contact', e.target.value)}
                    className="w-full bg-background border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:border-primary"
                  />
                </div>
                <div className="space-y-2 col-span-1 md:col-span-2 pt-2">
                  <span className="text-xs font-semibold text-muted uppercase tracking-wider block mb-2">Aptidões Ocupacionais (ASO)</span>
                  <div className="flex flex-wrap gap-4">
                    <label className="flex items-center gap-2 cursor-pointer text-sm font-medium text-foreground">
                      <input
                        type="checkbox"
                        checked={formData.apt_for_height || false}
                        onChange={e => {
                          const val = e.target.checked;
                          handleChange('apt_for_height', val);
                          handleChange('apt_for_height_and_confined_space', val && Boolean(formData.apt_for_confined_space));
                        }}
                        className="w-4 h-4 rounded border-border bg-background text-primary focus:ring-primary focus:ring-offset-background"
                      />
                      Apto para Trabalho em Altura (NR-35)
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-sm font-medium text-foreground">
                      <input
                        type="checkbox"
                        checked={formData.apt_for_confined_space || false}
                        onChange={e => {
                          const val = e.target.checked;
                          handleChange('apt_for_confined_space', val);
                          handleChange('apt_for_height_and_confined_space', val && Boolean(formData.apt_for_height));
                        }}
                        className="w-4 h-4 rounded border-border bg-background text-primary focus:ring-primary focus:ring-offset-background"
                      />
                      Apto para Espaço Confinado (NR-33)
                    </label>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-sm font-medium text-muted">URL da Foto de Referência</label>
                <div className="flex gap-2">
                  <input aria-label="URL da Foto de Referência"
                    type="text"
                    value={formData.reference_photo_url || ''}
                    onChange={e => handleChange('reference_photo_url', e.target.value)}
                    className="flex-1 bg-background border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:border-primary"
                    placeholder="https://..."
                  />
                  <input
                    ref={photoInputRef}
                    type="file"
                    accept="image/*"
                    capture="user"
                    className="hidden"
                    onChange={async (ev) => {
                      const file = ev.target.files?.[0];
                      if (!file) return;
                      try {
                        const url = await uploadImage(file, 'worker-photos');
                        handleChange('reference_photo_url', url);
                        toast({ type: 'success', title: 'Foto enviada', message: 'Salve o cadastro para confirmar a alteração.' });
                      } catch (err: any) {
                        toast({ type: 'error', title: 'Erro no upload', message: err.message || 'Falha ao enviar foto de referência.' });
                      }
                      ev.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => photoInputRef.current?.click()}
                    className="bg-surface-hover border border-border p-2 rounded-md hover:bg-zinc-800 transition-colors cursor-pointer"
                    title="Capturar foto de referência"
                  >
                    <Camera className="w-5 h-5 text-muted" />
                  </button>
                </div>
              </div>

              <div className="flex justify-end pt-4 border-t border-border">
                <button
                  type="submit"
                  disabled={saving}
                  className="bg-primary-dark hover:bg-primary-darker text-background font-medium py-2 px-6 rounded-md transition-colors flex items-center gap-2 disabled:opacity-50"
                >
                  {saving ? (
                    <div className="w-4 h-4 rounded-full border-2 border-background border-t-transparent animate-spin"></div>
                  ) : (
                    <Save className="w-4 h-4" />
                  )}
                  Salvar Alterações
                </button>
              </div>
            </form>
          </div>

          {/* Roles History */}
          <div className="bg-surface border border-border rounded-xl flex flex-col h-fit max-h-[800px]">
            <div className="p-4 border-b border-border flex justify-between items-center">
              <h3 className="text-lg font-medium flex items-center gap-2">
                <Briefcase className="w-5 h-5 text-primary" /> Histórico de Cargos
              </h3>
              <button
                onClick={() => setIsAddingRole(!isAddingRole)}
                className="bg-surface-hover border border-border text-foreground px-3 py-1.5 text-sm rounded-md hover:bg-zinc-800 transition-colors"
              >
                Promover / Mudar Função
              </button>
            </div>

            <div className="p-4 overflow-y-auto flex-1">
              {isAddingRole && (
                <form onSubmit={handleAddRole} className="bg-background border border-border p-4 rounded-lg mb-6 space-y-4">
                  <h4 className="text-sm font-bold text-foreground">Novo Cargo</h4>
                  <div className="space-y-2">
                    <label className="text-xs font-medium text-muted">Nome do Cargo</label>
                    <input aria-label="Nome do Cargo"
                      type="text"
                      required
                      value={newRoleName}
                      onChange={e => setNewRoleName(e.target.value)}
                      className="w-full bg-surface border border-border rounded px-3 py-1.5 text-sm text-foreground focus:outline-none focus:border-primary"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-xs font-medium text-muted">Data de Início</label>
                    <input aria-label="Data de Início"
                      type="date"
                      required
                      value={newRoleStartDate}
                      onChange={e => setNewRoleStartDate(e.target.value)}
                      className="w-full bg-surface border border-border rounded px-3 py-1.5 text-sm text-foreground focus:outline-none focus:border-primary"
                    />
                  </div>
                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setIsAddingRole(false)}
                      className="text-xs text-muted hover:text-foreground px-3 py-1.5 transition-colors"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      className="bg-primary-dark hover:bg-primary-darker text-background text-xs font-bold py-1.5 px-4 rounded transition-colors"
                    >
                      Adicionar
                    </button>
                  </div>
                </form>
              )}

              {roles.length === 0 ? (
                <div className="text-center text-muted py-8 text-sm">
                  Nenhum histórico de cargos registrado.
                </div>
              ) : (
                <div className="space-y-4 relative before:absolute before:inset-0 before:ml-2 before:-translate-x-px md:before:ml-[9px] md:before:translate-x-0 before:h-full before:w-0.5 before:bg-gradient-to-b before:from-transparent before:via-border before:to-transparent">
                  {roles.map((role, idx) => (
                    <div key={role.id} className="relative flex items-center justify-between md:justify-normal md:odd:flex-row-reverse group is-active">
                      <div className="flex items-center justify-center w-5 h-5 rounded-full border border-primary bg-background text-primary shrink-0 md:order-1 md:group-odd:-translate-x-1/2 md:group-even:translate-x-1/2 shadow">
                        <div className="w-2 h-2 bg-primary-dark rounded-full"></div>
                      </div>
                      <div className="w-[calc(100%-2rem)] md:w-[calc(50%-1.5rem)] bg-background p-3 rounded border border-border shadow-sm">
                        <div className="flex items-center justify-between space-x-2 mb-1">
                          <div className="font-bold text-foreground text-sm">{role.role_name}</div>
                          <time className="font-mono text-xs text-primary">{role.start_date}</time>
                        </div>
                        <div className="text-xs text-muted">
                          Registrado em {new Date(role.created_at).toLocaleDateString()}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : activeTab === 'epi' ? (
        <div className="space-y-6">
          <div className="flex justify-between items-center">
            <div>
              <h3 className="text-lg font-medium text-foreground">Ficha de Entrega de EPIs</h3>
              <p className="text-sm text-muted">Visualize os equipamentos sob posse do funcionário e exporte o recibo oficial em PDF.</p>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => navigate('/scanner')}
                className="bg-surface hover:bg-surface-hover text-foreground font-medium py-2 px-4 rounded-md transition-colors flex items-center gap-2 border border-border text-sm"
              >
                <Plus className="w-4 h-4" />
                Vincular EPI
              </button>
              <button 
                onClick={() => generateEpiRecordPdf(worker, epiAssignments.filter(a => a.catalog?.item_type !== 'MATERIAL'))}
                className="bg-zinc-800 hover:bg-zinc-700 text-primary font-medium py-2 px-4 rounded-md transition-colors flex items-center gap-2 border border-primary/20 text-sm"
              >
                <Download className="w-4 h-4" />
                Imprimir Ficha (PDF)
              </button>
            </div>
          </div>

          <div className="bg-surface border border-border rounded-xl overflow-x-auto">
            {epiAssignments.filter(a => a.catalog?.item_type !== 'MATERIAL').length === 0 ? (
              <div className="p-12 text-center text-muted">
                Este trabalhador ainda não possui EPIs designados.
              </div>
            ) : (
              <div className="overflow-x-auto">
              <table className="w-full text-left text-sm whitespace-nowrap">
                <thead className="bg-surface-hover text-muted uppercase text-xs font-semibold">
                  <tr>
                    <th className="px-6 py-3">EPI / CA</th>
                    <th className="px-6 py-3">Data de Entrega</th>
                    <th className="px-6 py-3">Status</th>
                    <th className="px-6 py-3 text-right">Assinatura</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {epiAssignments.filter(a => a.catalog?.item_type !== 'MATERIAL').map(assignment => (
                    <tr key={assignment.id} className="hover:bg-surface-hover/30 transition-colors">
                      <td className="px-6 py-4">
                        <div className="font-medium text-foreground">{assignment.catalog?.name || 'EPI Desconhecido'}</div>
                        <div className="text-xs text-muted">CA: {assignment.catalog?.ca_number} • Cód: {assignment.catalog?.code}</div>
                      </td>
                      <td className="px-6 py-4">
                        {formatDateBr(assignment.assigned_at)}
                      </td>
                      <td className="px-6 py-4">
                        {assignment.returned_at ? (
                          <span className="bg-blue-500/10 border border-blue-500/20 text-blue-500 px-2 py-1 rounded text-xs font-medium">Devolvido</span>
                        ) : (
                          <span className="bg-green-500/10 border border-green-500/20 text-green-500 px-2 py-1 rounded text-xs font-medium">Em Uso</span>
                        )}
                      </td>
                      <td className="px-6 py-4 text-right">
                        {assignment.digital_signature_url ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-500 bg-emerald-500/10 px-2 py-1 rounded-md border border-emerald-500/20">
                            Assinado
                          </span>
                        ) : (
                          <button
                            onClick={() => {
                              setSelectedAssignmentId(assignment.id);
                              setIsSignatureModalOpen(true);
                            }}
                            className="inline-flex items-center gap-2 text-xs font-medium text-primary hover:text-primary-dark transition-colors px-3 py-1.5 rounded-md border border-primary bg-primary/10 hover:bg-primary/20"
                          >
                            <PenTool className="w-3.5 h-3.5" />
                            Assinar
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
          </div>
        </div>
      ) : activeTab === 'disciplinary' ? (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div>
              <h3 className="text-lg font-medium text-foreground">Histórico Disciplinar e Termos Formais</h3>
              <p className="text-sm text-muted">Acompanhe as advertências, orientações de segurança e termos legais registrados.</p>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => openDisciplinaryModal('ORIENTACAO_SEGURANCA')}
                className="bg-blue-500/10 text-blue-400 border border-blue-500/30 hover:bg-blue-500/20 text-xs font-bold py-2 px-3 rounded-md transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Orientação
              </button>
              <button
                onClick={() => openDisciplinaryModal('ADVERTENCIA_ESCRITA')}
                className="bg-red-500/10 text-red-400 border border-red-500/30 hover:bg-red-500/20 text-xs font-bold py-2 px-3 rounded-md transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <AlertTriangle className="w-3.5 h-3.5" /> Advertência
              </button>
            </div>
          </div>

          <div className="bg-surface border border-border rounded-xl overflow-hidden">
            {disciplinaryRecords.length === 0 ? (
              <div className="p-12 text-center text-muted">
                <ShieldCheck className="w-12 h-12 text-emerald-500/40 mx-auto mb-3" />
                <p className="text-foreground font-medium">Nenhum registro disciplinar para este colaborador.</p>
                <p className="text-xs text-muted mt-1">Utilize a barra de ferramentas acima para registrar orientações ou advertências se necessário.</p>
              </div>
            ) : (
              <div className="divide-y divide-border">
                {disciplinaryRecords.map((record) => {
                  const isOrientacao = record.type === 'ORIENTACAO_SEGURANCA';
                  const isVerbal = record.type === 'ADVERTENCIA_VERBAL';
                  const isEscrita = record.type === 'ADVERTENCIA_ESCRITA';

                  return (
                    <div key={record.id} className="p-4 hover:bg-surface-hover/30 transition-colors flex flex-col md:flex-row md:items-center justify-between gap-4">
                      <div className="space-y-1 flex-1">
                        <div className="flex items-center gap-2">
                          <span className={`px-2 py-0.5 rounded text-[11px] font-bold uppercase tracking-wider ${
                            isOrientacao
                              ? 'bg-blue-500/10 text-blue-400 border border-blue-500/20'
                              : isVerbal
                              ? 'bg-amber-500/10 text-amber-400 border border-amber-500/20'
                              : isEscrita
                              ? 'bg-red-500/10 text-red-400 border border-red-500/20'
                              : 'bg-zinc-500/10 text-zinc-400 border border-zinc-500/20'
                          }`}>
                            {isOrientacao ? 'Orientação' : isVerbal ? 'Advertência Verbal' : isEscrita ? 'Advertência Escrita' : 'Personalizado'}
                          </span>
                          <span className="text-xs text-muted">
                            {formatDateTimeBr(record.applied_at)}
                          </span>
                        </div>
                        <h4 className="text-sm font-bold text-foreground">{record.title}</h4>
                        <p className="text-xs text-muted line-clamp-2 max-w-2xl">
                          {(record.content_html || '').replace(/<[^>]+>/g, '')}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={() => generateDisciplinaryPdf({
                            worker,
                            type: record.type,
                            title: record.title,
                            content_html: record.content_html,
                            applied_by_name: record.applied_by || 'Engenharia de Segurança',
                            site_name: worker.site?.name
                          }, 'download')}
                          className="bg-surface hover:bg-surface-hover text-primary border border-primary/30 text-xs font-semibold py-1.5 px-3 rounded-md transition-colors flex items-center gap-1.5 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" /> Baixar Termo (PDF)
                        </button>
                        <VoidRecordButton
                          table="disciplinary_records"
                          id={record.id}
                          description={`"${record.title}" de ${worker.full_name}`}
                          onVoided={loadData}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : null}

      {activeTab === 'trainings' && (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-surface border border-border rounded-xl p-4">
            <div>
              <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                <GraduationCap className="w-5 h-5 text-emerald-500" />
                Treinamentos de Normas Regulamentadoras (NR)
              </h3>
              <p className="text-xs text-muted mt-0.5">Certificados e capacitações de segurança obrigatórias deste colaborador.</p>
            </div>
            <button
              onClick={() => setIsTrainingModalOpen(true)}
              className="bg-primary-dark hover:bg-primary-darker text-background text-xs font-bold py-2 px-4 rounded-md transition-colors flex items-center gap-1.5 cursor-pointer self-start sm:self-auto"
            >
              <Plus className="w-4 h-4" /> Novo Treinamento
            </button>
          </div>

          <div className="bg-surface border border-border rounded-xl overflow-hidden">
            {trainings.length === 0 ? (
              <div className="p-12 text-center text-muted">
                <GraduationCap className="w-12 h-12 text-zinc-600 mx-auto mb-3" />
                <p className="text-foreground font-medium">Nenhum treinamento registrado para este colaborador.</p>
                <p className="text-xs text-muted mt-1">Clique no botão acima para registrar a conclusão de um curso ou NR.</p>
              </div>
            ) : (
              <div className="divide-y divide-border">
                {trainings.map((t) => {
                  const valStatus = getValidityStatus(t.valid_until);
                  const trainingTitle = t.training?.title || t.training_title || 'Treinamento de Segurança';
                  const nrCode = t.training?.nr_code || 'NR';
                  const workload = t.training?.workload_hours || 8;

                  return (
                    <div key={t.id} className="p-5 hover:bg-surface-hover/30 transition-colors flex flex-col md:flex-row md:items-center justify-between gap-4">
                      <div className="space-y-1.5 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-2 py-0.5 rounded text-xs font-black bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                            {nrCode}
                          </span>
                          <span className={`px-2 py-0.5 rounded text-[11px] font-bold uppercase tracking-wider ${valStatus.color}`}>
                            {valStatus.label}
                          </span>
                          <span className="text-xs text-muted flex items-center gap-1">
                            <Clock className="w-3.5 h-3.5" /> {workload}h
                          </span>
                        </div>
                        <h4 className="text-sm font-bold text-foreground">{trainingTitle}</h4>
                        <div className="text-xs text-muted flex flex-wrap items-center gap-4">
                          <span><strong>Instrutor:</strong> {t.instructor_name || 'Não informado'}</span>
                          <span><strong>Realizado em:</strong> {formatDateBr(t.completed_at)}</span>
                          <span><strong>Válido até:</strong> {formatDateBr(t.valid_until)}</span>
                        </div>
                        {t.notes && <p className="text-xs text-zinc-400 italic mt-1">Obs: {t.notes}</p>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'aso' && (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-surface border border-border rounded-xl p-4">
            <div>
              <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                <HeartPulse className="w-5 h-5 text-teal-500" />
                Atestados de Saúde Ocupacional (ASO)
              </h3>
              <p className="text-xs text-muted mt-0.5">Histórico médico ocupacional e controle de aptidão física para altura e espaço confinado.</p>
            </div>
            <button
              onClick={() => setIsAsoModalOpen(true)}
              className="bg-primary-dark hover:bg-primary-darker text-background text-xs font-bold py-2 px-4 rounded-md transition-colors flex items-center gap-1.5 cursor-pointer self-start sm:self-auto"
            >
              <Plus className="w-4 h-4" /> Novo ASO
            </button>
          </div>

          <div className="bg-surface border border-border rounded-xl overflow-hidden">
            {asos.length === 0 ? (
              <div className="p-12 text-center text-muted">
                <HeartPulse className="w-12 h-12 text-zinc-600 mx-auto mb-3" />
                <p className="text-foreground font-medium">Nenhum ASO registrado para este colaborador.</p>
                <p className="text-xs text-muted mt-1">Cadastre o atestado admissional, periódico ou demissional para manter a conformidade.</p>
              </div>
            ) : (
              <div className="divide-y divide-border">
                {asos.map((a) => {
                  const valStatus = getValidityStatus(a.valid_until);

                  return (
                    <div key={a.id} className="p-5 hover:bg-surface-hover/30 transition-colors flex flex-col md:flex-row md:items-center justify-between gap-4">
                      <div className="space-y-1.5 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-2.5 py-0.5 rounded text-xs font-black bg-teal-500/10 text-teal-400 border border-teal-500/20">
                            {a.type}
                          </span>
                          <span className={`px-2 py-0.5 rounded text-[11px] font-bold uppercase tracking-wider ${valStatus.color}`}>
                            {valStatus.label}
                          </span>
                          <span className="text-xs text-muted">
                            Validade: {a.validity_years} {a.validity_years > 1 ? 'anos' : 'ano'}
                          </span>
                        </div>
                        <h4 className="text-sm font-bold text-foreground">
                          Médico Emitente: {a.doctor_name || 'Médico do Trabalho / Coordenador'}
                        </h4>
                        <div className="text-xs text-muted flex flex-wrap items-center gap-4">
                          <span><strong>Emissão:</strong> {formatDateBr(a.issued_at)}</span>
                          <span><strong>Vencimento:</strong> {formatDateBr(a.valid_until)}</span>
                        </div>

                        {/* Aptidões específicas */}
                        <div className="flex flex-wrap items-center gap-2 mt-2 pt-1 border-t border-border/50">
                          <span className={`px-2 py-0.5 rounded text-[11px] font-semibold flex items-center gap-1 ${
                            a.fit_for_height
                              ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                              : 'bg-red-500/10 text-red-400 border border-red-500/20'
                          }`}>
                            <HardHat className="w-3.5 h-3.5" />
                            {a.fit_for_height ? 'Apto Altura (NR-35)' : 'Inapto Altura (NR-35)'}
                          </span>
                          <span className={`px-2 py-0.5 rounded text-[11px] font-semibold flex items-center gap-1 ${
                            a.fit_for_confined_space
                              ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                              : 'bg-red-500/10 text-red-400 border border-red-500/20'
                          }`}>
                            <ShieldCheck className="w-3.5 h-3.5" />
                            {a.fit_for_confined_space ? 'Apto Espaço Confinado (NR-33)' : 'Inapto Espaço Confinado (NR-33)'}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal de Registro Disciplinar */}
      {isDisciplinaryModalOpen && (
        <Modal onClose={() => setIsDisciplinaryModalOpen(false)} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="bg-surface border border-border rounded-xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto flex flex-col">
            <div className="p-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-amber-500" />
                <h3 className="font-bold text-foreground text-base">Registrar Medida Disciplinar / Segurança</h3>
              </div>
              <button aria-label="Fechar"
                onClick={() => setIsDisciplinaryModalOpen(false)}
                className="text-muted hover:text-foreground p-1 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 flex-1">
              <div className="bg-background border border-border rounded-lg p-3 text-xs grid grid-cols-2 gap-2">
                <div><span className="text-muted">Colaborador:</span> <strong className="text-foreground">{worker.full_name}</strong></div>
                <div><span className="text-muted">CPF:</span> <strong className="text-foreground">{worker.cpf}</strong></div>
                <div><span className="text-muted">Matrícula:</span> <strong className="text-foreground">{worker.registration_number}</strong></div>
                <div><span className="text-muted">Função:</span> <strong className="text-foreground">{worker.current_role || worker.initial_role || 'Geral'}</strong></div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-muted">Título do Documento</label>
                <input aria-label="Título do Documento"
                  type="text"
                  value={disciplinaryTitle}
                  onChange={e => setDisciplinaryTitle(e.target.value)}
                  className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary font-medium"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-muted">Texto Formal / Fatos / Fundamentação Jurídica</label>
                <textarea aria-label="Texto Formal / Fatos / Fundamentação Jurídica"
                  rows={8}
                  value={disciplinaryContent}
                  onChange={e => setDisciplinaryContent(e.target.value)}
                  className="w-full bg-background border border-border rounded p-3 text-sm text-foreground focus:outline-none focus:border-primary font-mono text-xs leading-relaxed"
                />
                <p className="text-[11px] text-muted">Você pode personalizar os fatos e circunstâncias acima antes de salvar e emitir.</p>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-muted">Responsável Técnico / Aplicador</label>
                <input aria-label="Responsável Técnico / Aplicador"
                  type="text"
                  value={appliedByName}
                  onChange={e => setAppliedByName(e.target.value)}
                  className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary"
                  placeholder="Nome do Técnico de Segurança ou Engenheiro"
                />
              </div>
            </div>

            <div className="p-4 border-t border-border flex items-center justify-end gap-3 bg-surface-hover/20">
              <button
                type="button"
                onClick={() => setIsDisciplinaryModalOpen(false)}
                className="px-4 py-2 text-sm text-muted hover:text-foreground transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={savingDisciplinary || !disciplinaryTitle || !disciplinaryContent}
                onClick={handleSaveDisciplinary}
                className="px-5 py-2 bg-primary-dark text-background text-sm font-bold rounded-md hover:bg-primary-darker disabled:opacity-50 transition-colors flex items-center gap-2 cursor-pointer shadow"
              >
                {savingDisciplinary ? (
                  <div className="w-4 h-4 rounded-full border-2 border-background border-t-transparent animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                Salvar & Gerar Termo (PDF)
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal de Registro de Treinamento */}
      {isTrainingModalOpen && (
        <Modal onClose={() => setIsTrainingModalOpen(false)} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="bg-surface border border-border rounded-xl shadow-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto flex flex-col">
            <div className="p-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <GraduationCap className="w-5 h-5 text-emerald-500" />
                <h3 className="font-bold text-foreground text-base">Registrar Treinamento (NR)</h3>
              </div>
              <button aria-label="Fechar"
                onClick={() => setIsTrainingModalOpen(false)}
                className="text-muted hover:text-foreground p-1 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveTraining} className="p-5 space-y-4 flex-1">
              <div className="bg-background border border-border rounded-lg p-3 text-xs grid grid-cols-2 gap-2">
                <div><span className="text-muted">Colaborador:</span> <strong className="text-foreground">{worker.full_name}</strong></div>
                <div><span className="text-muted">CPF:</span> <strong className="text-foreground">{worker.cpf}</strong></div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-muted">Selecionar Treinamento (NR)</label>
                <select aria-label="Selecionar Treinamento (NR)"
                  required
                  value={trainingCatalogId}
                  onChange={e => setTrainingCatalogId(e.target.value)}
                  className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary"
                >
                  <option value="">-- Escolha um treinamento --</option>
                  {trainingCatalog.map(cat => (
                    <option key={cat.id} value={cat.id}>
                      {cat.nr_code} - {cat.title} ({cat.workload_hours}h)
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-muted">Instrutor / Responsável Técnico</label>
                <input aria-label="Instrutor / Responsável Técnico"
                  type="text"
                  required
                  value={trainingInstructor}
                  onChange={e => setTrainingInstructor(e.target.value)}
                  className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary"
                  placeholder="Nome do Instrutor ou Empresa"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-muted">Data de Realização</label>
                <input aria-label="Data de Realização"
                  type="date"
                  required
                  value={trainingCompletedAt}
                  onChange={e => setTrainingCompletedAt(e.target.value)}
                  className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-muted">Observações</label>
                <textarea aria-label="Observações"
                  rows={3}
                  value={trainingNotes}
                  onChange={e => setTrainingNotes(e.target.value)}
                  className="w-full bg-background border border-border rounded p-3 text-sm text-foreground focus:outline-none focus:border-primary"
                  placeholder="Número de registro, certificadora ou observações adicionais..."
                />
              </div>

              <div className="pt-4 border-t border-border flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsTrainingModalOpen(false)}
                  className="px-4 py-2 text-sm text-muted hover:text-foreground transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingTraining || !trainingCatalogId}
                  className="px-5 py-2 bg-primary-dark text-background text-sm font-bold rounded-md hover:bg-primary-darker disabled:opacity-50 transition-colors flex items-center gap-2 cursor-pointer shadow"
                >
                  {savingTraining ? 'Salvando...' : 'Registrar Treinamento'}
                </button>
              </div>
            </form>
          </div>
        </Modal>
      )}

      {/* Modal de Registro de ASO */}
      {isAsoModalOpen && (
        <Modal onClose={() => setIsAsoModalOpen(false)} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="bg-surface border border-border rounded-xl shadow-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto flex flex-col">
            <div className="p-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <HeartPulse className="w-5 h-5 text-teal-500" />
                <h3 className="font-bold text-foreground text-base">Registrar ASO (Saúde Ocupacional)</h3>
              </div>
              <button aria-label="Fechar"
                onClick={() => setIsAsoModalOpen(false)}
                className="text-muted hover:text-foreground p-1 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveAso} className="p-5 space-y-4 flex-1">
              <div className="bg-background border border-border rounded-lg p-3 text-xs grid grid-cols-2 gap-2">
                <div><span className="text-muted">Colaborador:</span> <strong className="text-foreground">{worker.full_name}</strong></div>
                <div><span className="text-muted">CPF:</span> <strong className="text-foreground">{worker.cpf}</strong></div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted">Tipo de ASO</label>
                  <select aria-label="Tipo de ASO"
                    value={asoType}
                    onChange={e => setAsoType(e.target.value as AsoType)}
                    className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary"
                  >
                    <option value="ADMISSIONAL">Admissional</option>
                    <option value="PERIODICO">Periódico</option>
                    <option value="RETORNO_TRABALHO">Retorno ao Trabalho</option>
                    <option value="MUDANCA_FUNCAO">Mudança de Função</option>
                    <option value="DEMISSIONAL">Demissional</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted">Validade (Anos)</label>
                  <select aria-label="Validade (Anos)"
                    value={asoValidityYears}
                    onChange={e => setAsoValidityYears(Number(e.target.value))}
                    className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary"
                  >
                    <option value={1}>1 Ano (Padrão Obras)</option>
                    <option value={2}>2 Anos</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-muted">Data de Emissão do Exame</label>
                <input aria-label="Data de Emissão do Exame"
                  type="date"
                  required
                  value={asoIssuedAt}
                  onChange={e => setAsoIssuedAt(e.target.value)}
                  className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-muted">Médico Coordenador / Emitente</label>
                <input aria-label="Médico Coordenador / Emitente"
                  type="text"
                  value={asoDoctorName}
                  onChange={e => setAsoDoctorName(e.target.value)}
                  className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary"
                  placeholder="Nome do Médico e CRM"
                />
              </div>

              <div className="bg-background border border-border rounded-lg p-3 space-y-2">
                <p className="text-xs font-bold text-foreground mb-1">Aptidões Específicas:</p>
                <label className="flex items-center gap-2 cursor-pointer text-xs text-foreground">
                  <input
                    type="checkbox"
                    checked={asoFitHeight}
                    onChange={e => setAsoFitHeight(e.target.checked)}
                    className="rounded text-primary focus:ring-primary w-4 h-4"
                  />
                  <span>Apto para Trabalho em Altura (NR-35)</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-xs text-foreground">
                  <input
                    type="checkbox"
                    checked={asoFitConfined}
                    onChange={e => setAsoFitConfined(e.target.checked)}
                    className="rounded text-primary focus:ring-primary w-4 h-4"
                  />
                  <span>Apto para Espaço Confinado (NR-33)</span>
                </label>
              </div>

              <div className="pt-4 border-t border-border flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsAsoModalOpen(false)}
                  className="px-4 py-2 text-sm text-muted hover:text-foreground transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingAso}
                  className="px-5 py-2 bg-primary-dark text-background text-sm font-bold rounded-md hover:bg-primary-darker disabled:opacity-50 transition-colors flex items-center gap-2 cursor-pointer shadow"
                >
                  {savingAso ? 'Salvando...' : 'Salvar ASO & Atualizar'}
                </button>
              </div>
            </form>
          </div>
        </Modal>
      )}

      <SignaturePadModal
        isOpen={isSignatureModalOpen}
        onClose={() => {
          setIsSignatureModalOpen(false);
          setSelectedAssignmentId(null);
        }}
        onSave={handleSaveSignature}
        title="Assinatura do Recebimento"
      />
    </div>
  );
}
