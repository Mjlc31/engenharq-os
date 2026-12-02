import React, { useState } from 'react';
import { Modal } from '../../ui/Modal';
import { ConstructionSite } from '../../../types';
import { X, Upload, UserCircle2, Check, AlertCircle } from 'lucide-react';
import { uploadImage } from '../../../lib/storage';
import { useToast } from '../../ui/Toast';
import { isValidCPF, applyCpfMask } from '../../../lib/validators';
import { SignedImage } from '../../ui/SignedMedia';

interface WorkerFormProps {
  sites: ConstructionSite[];
  onClose: () => void;
  onSave: (workerData: any) => Promise<void>;
}

export function WorkerForm({ sites, onClose, onSave }: WorkerFormProps) {
  const { toast } = useToast();
  const [fullName, setFullName] = useState('');
  const [cpf, setCpf] = useState('');
  const [registration, setRegistration] = useState('');
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState('ACTIVE');
  const [terminationDate, setTerminationDate] = useState('');
  const [siteId, setSiteId] = useState('');
  const [initialRole, setInitialRole] = useState('');
  const [admissionDate, setAdmissionDate] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [asoDate, setAsoDate] = useState('');
  const [workSector, setWorkSector] = useState('');
  const [uniformSize, setUniformSize] = useState('');
  const [bootSize, setBootSize] = useState('');
  const [aptForHeight, setAptForHeight] = useState(false);
  const [phoneContact, setPhoneContact] = useState('');
  const [referencePhotoUrl, setReferencePhotoUrl] = useState('');
  
  const [uploading, setUploading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;
    setUploading(true);
    try {
      const url = await uploadImage(e.target.files[0], 'worker-photos');
      if (url) setReferencePhotoUrl(url);
    } catch (err: unknown) {
      console.error('Erro ao enviar foto:', err);
      toast({ type: 'error', title: 'Erro de Upload', message: 'Não foi possível carregar a foto do colaborador.' });
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!isValidCPF(cpf)) {
      toast({ type: 'error', title: 'CPF Inválido', message: 'Por favor verifique os números digitados do CPF.' });
      return;
    }

    setIsSubmitting(true);
    try {
      await onSave({
        full_name: fullName.trim(),
        cpf,
        registration_number: registration.trim(),
        email: email.trim() || null,
        status: status,
        termination_date: (status === 'INACTIVE' || status === 'DISMISSED') ? (terminationDate || null) : null,
        current_site_id: siteId || null,
        initial_role: initialRole.trim() || null,
        current_role: initialRole.trim() || null,
        admission_date: admissionDate || null,
        birth_date: birthDate || null,
        work_sector: workSector.trim() || null,
        uniform_size: uniformSize || null,
        boot_size: bootSize || null,
        apt_for_height_and_confined_space: aptForHeight,
        phone_contact: phoneContact.trim() || null,
        reference_photo_url: referencePhotoUrl || null,
        aso_date: asoDate || null
      });
      onClose();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Falha ao salvar colaborador.';
      toast({ type: 'error', title: 'Erro ao Salvar', message });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal onClose={onClose} className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-surface border border-border rounded-xl w-full max-w-3xl shadow-2xl max-h-[90vh] flex flex-col">
        <div className="p-6 border-b border-border flex justify-between items-center bg-surface-hover/20">
          <h2 className="text-xl font-bold text-foreground">Novo Funcionário</h2>
          <button aria-label="Fechar" onClick={onClose} className="text-muted hover:text-foreground"><X className="w-5 h-5" /></button>
        </div>
        
        <form onSubmit={handleSubmit} className="p-6 overflow-y-auto flex-1 space-y-6">
          <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4 sm:gap-6">
            <div className="w-24 h-24 rounded-full bg-surface-hover border border-border flex items-center justify-center overflow-hidden relative group shrink-0">
              {referencePhotoUrl ? (
                <SignedImage src={referencePhotoUrl} defaultBucket="worker-photos" alt="Foto" className="w-full h-full object-cover" />
              ) : (
                <UserCircle2 className="w-10 h-10 text-muted" />
              )}
              <label className="absolute inset-0 bg-black/50 flex flex-col items-center justify-center opacity-0 group-hover:opacity-100 cursor-pointer transition-opacity text-white text-xs">
                <Upload className="w-4 h-4 mb-1" />
                {uploading ? 'Enviando...' : 'Alterar'}
                <input type="file" accept="image/*" className="hidden" onChange={handlePhotoUpload} disabled={uploading} />
              </label>
            </div>
            <div className="flex-1 space-y-4">
              <div>
                <label className="block text-sm font-medium text-muted mb-1">Nome Completo *</label>
                <input aria-label="Nome Completo" required type="text" value={fullName} onChange={e => setFullName(e.target.value)} className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground" />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-sm font-medium text-muted">CPF *</label>
                {cpf.length === 14 && (
                  isValidCPF(cpf) ? (
                    <span className="text-[11px] font-medium text-emerald-500 flex items-center gap-1 animate-in fade-in">
                      <Check className="w-3 h-3" /> CPF válido
                    </span>
                  ) : (
                    <span className="text-[11px] font-medium text-red-500 flex items-center gap-1 animate-in fade-in">
                      <AlertCircle className="w-3 h-3" /> CPF inválido
                    </span>
                  )
                )}
              </div>
              <div className="relative">
                <input
                  aria-label="CPF"
                  required
                  type="text"
                  value={cpf}
                  onChange={e => setCpf(applyCpfMask(e.target.value))}
                  className={`w-full bg-background border rounded-md px-3 py-2 text-foreground transition-colors ${
                    cpf.length === 14
                      ? isValidCPF(cpf)
                        ? 'border-emerald-500/60 focus:border-emerald-500'
                        : 'border-red-500/60 focus:border-red-500'
                      : 'border-border focus:border-primary'
                  }`}
                  placeholder="000.000.000-00"
                />
              </div>
              {cpf.length === 14 && !isValidCPF(cpf) && (
                <p className="text-[11px] text-red-400 mt-1">Verifique os números digitados e os dígitos verificadores.</p>
              )}
            </div>
            <div>
              <label className="block text-sm font-medium text-muted mb-1">Matrícula *</label>
              <input aria-label="Matrícula" required type="text" value={registration} onChange={e => setRegistration(e.target.value)} className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground" />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-3 bg-surface border border-border rounded-lg">
            <div>
              <label className="block text-sm font-medium text-muted mb-1">Status do Colaborador *</label>
              <select aria-label="Status do Colaborador" 
                value={status} 
                onChange={e => setStatus(e.target.value)} 
                className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground font-semibold"
              >
                <option value="ACTIVE">Ativo (Em Atividade)</option>
                <option value="INACTIVE">Inativo (Demitido / Desligado)</option>
                <option value="DISMISSED">Desligado</option>
                <option value="VACATION">Férias</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-muted mb-1">
                {status === 'INACTIVE' || status === 'DISMISSED' ? 'Data de Demissão / Desligamento' : 'Situação Contratual'}
              </label>
              {status === 'INACTIVE' || status === 'DISMISSED' ? (
                <input aria-label="Data de Demissão / Desligamento" 
                  type="date" 
                  value={terminationDate} 
                  onChange={e => setTerminationDate(e.target.value)} 
                  className="w-full bg-background border border-red-500/50 rounded-md px-3 py-2 text-foreground" 
                />
              ) : (
                <div className="text-xs text-emerald-500 font-semibold px-3 py-2.5 bg-emerald-500/10 border border-emerald-500/20 rounded-md flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                  Colaborador com contrato ativo
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-sm font-medium text-muted mb-1">Data de Admissão</label>
              <input aria-label="Data de Admissão" type="date" value={admissionDate} onChange={e => setAdmissionDate(e.target.value)} className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground" />
            </div>
            <div>
              <label className="block text-sm font-medium text-muted mb-1">Data de Nascimento</label>
              <input aria-label="Data de Nascimento" type="date" value={birthDate} onChange={e => setBirthDate(e.target.value)} className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground" />
            </div>
            <div>
              <label className="block text-sm font-medium text-muted mb-1">Data do ASO</label>
              <input aria-label="Data do ASO" type="date" value={asoDate} onChange={e => setAsoDate(e.target.value)} className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground" />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-muted mb-1">Obra Vinculada</label>
              <select aria-label="Obra Vinculada" value={siteId} onChange={e => setSiteId(e.target.value)} className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground">
                <option value="">Selecione uma obra</option>
                {sites.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-muted mb-1">Setor</label>
              <input aria-label="Setor" type="text" value={workSector} onChange={e => setWorkSector(e.target.value)} className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground" />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-muted mb-1">Função Inicial</label>
              <input aria-label="Função Inicial" type="text" value={initialRole} onChange={e => setInitialRole(e.target.value)} className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground" placeholder="Ex: Eletricista" />
            </div>
            <div>
              <label className="block text-sm font-medium text-muted mb-1">Contato (Telefone)</label>
              <input aria-label="Contato (Telefone)" type="text" value={phoneContact} onChange={e => setPhoneContact(e.target.value)} className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground" />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-muted mb-1">Tamanho Fardamento</label>
              <select aria-label="Tamanho Fardamento" value={uniformSize} onChange={e => setUniformSize(e.target.value)} className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground">
                <option value="">Selecione</option>
                <option value="PP">PP</option><option value="P">P</option>
                <option value="M">M</option><option value="G">G</option>
                <option value="GG">GG</option><option value="XG">XG</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-muted mb-1">Número Bota</label>
              <select aria-label="Número Bota" value={bootSize} onChange={e => setBootSize(e.target.value)} className="w-full bg-background border border-border rounded-md px-3 py-2 text-foreground">
                <option value="">Selecione</option>
                {[35,36,37,38,39,40,41,42,43,44,45].map(n => <option key={n} value={n.toString()}>{n}</option>)}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-muted mb-2">Apto p/ Altura e Confinado?</label>
            <div className="flex gap-4">
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="radio" checked={aptForHeight} onChange={() => setAptForHeight(true)} className="accent-primary" />
                <span className="text-sm text-foreground">Sim</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="radio" checked={!aptForHeight} onChange={() => setAptForHeight(false)} className="accent-primary" />
                <span className="text-sm text-foreground">Não</span>
              </label>
            </div>
          </div>

          <div className="pt-4 border-t border-border flex flex-col sm:flex-row items-center justify-between gap-3">
            {(!fullName.trim() || !cpf || !registration.trim() || !isValidCPF(cpf)) ? (
              <div className="flex items-center gap-2 text-xs text-amber-500 bg-amber-500/10 border border-amber-500/20 px-3 py-1.5 rounded-md w-full sm:w-auto">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>
                  {!fullName.trim()
                    ? 'Preencha o Nome Completo'
                    : !registration.trim()
                    ? 'Informe a Matrícula'
                    : !cpf
                    ? 'Informe o CPF'
                    : 'Digite um CPF válido'}
                </span>
              </div>
            ) : (
              <div className="text-xs text-emerald-500 flex items-center gap-1.5 hidden sm:flex">
                <Check className="w-4 h-4" /> Dados obrigatórios preenchidos
              </div>
            )}
            <div className="flex gap-3 justify-end w-full sm:w-auto ml-auto">
              <button type="button" onClick={onClose} className="px-4 py-2 bg-surface hover:bg-surface-hover text-foreground rounded-md border border-border transition-colors">Cancelar</button>
              <button type="submit" disabled={isSubmitting || !fullName.trim() || !cpf || !registration.trim() || !isValidCPF(cpf)} className="px-6 py-2 bg-primary-dark text-primary-foreground rounded-md disabled:opacity-50 hover:opacity-90 font-medium transition-opacity">
                {isSubmitting ? 'Salvando...' : 'Salvar Funcionário'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </Modal>
  );
}
