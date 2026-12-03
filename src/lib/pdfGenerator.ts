import { PDFDocument, rgb } from 'pdf-lib';
import { format } from 'date-fns';
import { supabase } from './supabase';
import { imageFormat } from './utils';
import { resolveSignedUrl, SIGNED_URL_TTL_SECONDS } from './storage';
import { parseDateLocal, formatDateBr } from './dateUtils';
import jsPDF from 'jspdf';
import { Worker, EpiAssignment } from '../types';

interface PdfSystemSettings {
  companyName: string;
  logoUrl: string | null;
  declarationText: string;
  termsText: string;
  legalBaseText: string;
}

const DEFAULT_PDF_SETTINGS: PdfSystemSettings = {
  companyName: 'EngenharQ OS',
  logoUrl: null,
  declarationText:
    'Declaro ter recebido da empresa os EPIs acima descritos, novos e em perfeitas condições de uso, comprometendo-me a utilizá-los estritamente para a finalidade a que se destinam no desempenho de minhas funções, mantendo-os higienizados e sob minha guarda. Estou ciente de que o não uso dos mesmos constitui ato faltoso passível de punição disciplinar conforme o Artigo 158 da CLT e item 6.6.2 da NR-06. Em caso de extravio ou dano doloso, autorizo o devido ressarcimento conforme legislação vigente.',
  termsText: '3. TERMO DE RESPONSABILIDADE E COMPROMISSO (NR-06)',
  legalBaseText:
    'Declaro que retirei sob minha responsabilidade os Equipamentos de Proteção Individual listados acima. Comprometo-me a zelar pela sua guarda e conservação, comunicando imediatamente qualquer alteração que os torne impróprios para uso. Em caso de extravio, perda culposa, dano por negligência ou não devolução dos mesmos ao término do contrato de trabalho, autorizo expressamente a empresa a descontar em minha folha de pagamento ou rescisão contratual o valor total acima apurado, com fundamento no Artigo 462, § 1º da CLT e Item 6.6.1 da Norma Regulamentadora NR-06 do Ministério do Trabalho e Emprego.',
};

async function fetchPdfSystemSettings(): Promise<PdfSystemSettings> {
  try {
    const { data } = await supabase
      .from('system_settings')
      .select('company_name, logo_url, epi_declaration_text, epi_terms_text, epi_legal_base_text')
      .limit(1)
      .maybeSingle();
    if (!data) return DEFAULT_PDF_SETTINGS;
    return {
      companyName: (data.company_name || DEFAULT_PDF_SETTINGS.companyName).trim(),
      logoUrl: data.logo_url || null,
      declarationText: (data.epi_declaration_text || DEFAULT_PDF_SETTINGS.declarationText).trim(),
      termsText: (data.epi_terms_text || DEFAULT_PDF_SETTINGS.termsText).trim(),
      legalBaseText: (data.epi_legal_base_text || DEFAULT_PDF_SETTINGS.legalBaseText).trim(),
    };
  } catch {
    return DEFAULT_PDF_SETTINGS;
  }
}

export const generateEpiReceiptPDF = async (
  arg1: any,
  arg2?: any,
  arg3?: any,
  arg4?: any,
  arg5?: string
): Promise<Blob> => {
  const doc = new jsPDF();
  const settings = await fetchPdfSystemSettings();
  
  // Detect call signature:
  let worker: any = {};
  let items: any[] = [];
  let evidenceUrl: string | undefined = undefined;

  if (Array.isArray(arg2)) {
    worker = arg1 || {};
    items = arg2;
    evidenceUrl = typeof arg3 === 'string' ? arg3 : undefined;
  } else {
    // Legacy: assignment, worker, epi, company, deliveryPhotoUrl
    worker = arg2 || {};
    items = arg3 ? [arg3] : [];
    evidenceUrl = arg5;
  }

  // Header / Branding
  doc.setFillColor(15, 23, 42); // slate-900
  doc.rect(0, 0, 210, 30, 'F');
  
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(16);
  doc.setFont('helvetica', 'bold');
  doc.text('COMPROVANTE DE ENTREGA DE EPI', 105, 16, { align: 'center' });
  doc.setFontSize(9);
  doc.setFont('helvetica', 'normal');
  doc.text(`${settings.companyName.toUpperCase()} • SISTEMA DE GESTÃO DE SEGURANÇA DO TRABALHO (NR-06)`, 105, 23, { align: 'center' });

  // Worker Info Box
  doc.setTextColor(30, 41, 59);
  doc.setFontSize(11);
  doc.setFont('helvetica', 'bold');
  doc.text('1. DADOS DO COLABORADOR', 15, 40);

  doc.setDrawColor(226, 232, 240);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(15, 44, 180, 26, 2, 2, 'FD');

  doc.setFontSize(9);
  doc.setFont('helvetica', 'normal');
  const wName = worker.full_name || worker.name || 'Colaborador não identificado';
  const wCpf = worker.cpf || 'Não informado';
  const wMat = worker.registration_number || worker.mat || worker.id?.slice(0, 8) || 'N/A';
  const wRole = worker.current_role || worker.initial_role || worker.role || 'Geral';
  const wSite = worker.site?.name || 'Obra Geral';

  doc.text(`Nome: ${wName.toUpperCase()}`, 20, 52);
  doc.text(`CPF: ${wCpf}`, 20, 58);
  doc.text(`Função: ${wRole}`, 20, 64);

  doc.text(`Matrícula: ${wMat}`, 110, 52);
  doc.text(`Unidade / Obra: ${wSite}`, 110, 58);
  doc.text(`Data da Entrega: ${format(new Date(), 'dd/MM/yyyy HH:mm')}`, 110, 64);

  // Items Table Header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('2. EQUIPAMENTOS FORNECIDOS', 15, 80);

  doc.setFillColor(241, 245, 249);
  doc.rect(15, 84, 180, 8, 'F');
  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold');
  doc.text('ITEM / MODELO', 18, 89);
  doc.text('CÓDIGO', 90, 89);
  doc.text('C.A.', 125, 89);
  doc.text('QTD', 155, 89);
  doc.text('CONDIÇÃO', 170, 89);

  let curY = 98;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);

  items.forEach((item, idx) => {
    const itemName = item.name || item.category || 'EPI';
    const itemCode = item.code || item.tracking_code || '-';
    const itemCa = item.ca_number || 'N/A';
    const itemQty = item.quantity || 1;

    doc.text(`${idx + 1}. ${itemName}`, 18, curY);
    doc.text(String(itemCode), 90, curY);
    doc.text(String(itemCa), 125, curY);
    doc.text(String(itemQty), 158, curY);
    doc.text('NOVO / BOM', 170, curY);

    doc.setDrawColor(241, 245, 249);
    doc.line(15, curY + 3, 195, curY + 3);
    curY += 8;
  });

  // Terms and conditions
  curY = Math.max(curY + 4, 150);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text(settings.termsText || '3. TERMO DE RESPONSABILIDADE E COMPROMISSO (NR-06)', 15, curY);

  curY += 6;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  const legalText = settings.declarationText;
  
  const splitLegal = doc.splitTextToSize(legalText, 180);
  doc.text(splitLegal, 15, curY);

  // Evidence / Signatures Box
  curY += splitLegal.length * 4 + 10;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('4. COMPROVAÇÃO DE ENTREGA (EVIDÊNCIA DIGITAL)', 15, curY);

  curY += 6;
  doc.setDrawColor(203, 213, 225);
  doc.rect(15, curY, 85, 45);
  doc.rect(110, curY, 85, 45);

  doc.setFontSize(8);
  doc.setFont('helvetica', 'normal');
  doc.text('Assinatura do Responsável pela Entrega', 18, curY + 40);
  doc.text('Assinatura / Evidência do Colaborador', 113, curY + 40);

  if (evidenceUrl && evidenceUrl.startsWith('data:image')) {
    try {
      doc.addImage(evidenceUrl, 'PNG', 115, curY + 2, 75, 32);
    } catch {
      // Ignorar falha na conversão de imagem
    }
  }

  // Footer
  doc.setFontSize(7);
  doc.setTextColor(148, 163, 184);
  doc.text(`Documento gerado eletronicamente em ${format(new Date(), 'dd/MM/yyyy HH:mm:ss')} • ${settings.companyName}`, 105, 290, { align: 'center' });

  return doc.output('blob');
};

let cachedTemplateBytes: ArrayBuffer | null = null;

async function getTemplatePdfBytes(): Promise<ArrayBuffer> {
  if (cachedTemplateBytes) return cachedTemplateBytes;
  const templateResponse = await fetch('/ficha_epi_template.pdf');
  if (!templateResponse.ok) {
    throw new Error(`Falha ao carregar o modelo da Ficha de EPI (${templateResponse.status})`);
  }
  cachedTemplateBytes = await templateResponse.arrayBuffer();
  return cachedTemplateBytes;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

async function safeEmbedImage(pdfDoc: PDFDocument, urlOrData: string): Promise<any | null> {
  if (!urlOrData || typeof urlOrData !== 'string') return null;
  try {
    let bytes: Uint8Array;
    if (urlOrData.startsWith('data:image/')) {
      const base64Data = urlOrData.split(',')[1];
      if (!base64Data) return null;
      bytes = base64ToUint8Array(base64Data);
    } else {
      const resolvedUrl = (await resolveSignedUrl(urlOrData, SIGNED_URL_TTL_SECONDS)) || urlOrData;
      const response = await fetch(resolvedUrl);
      if (!response.ok) return null;
      bytes = new Uint8Array(await response.arrayBuffer());
    }
    const format = imageFormat(bytes);
    if (format === 'png') return await pdfDoc.embedPng(bytes);
    if (format === 'jpg') return await pdfDoc.embedJpg(bytes);
    console.warn('Não foi possível embutir imagem na ficha (fallback seguro): formato não suportado');
    return null;
  } catch (err) {
    console.warn('Não foi possível embutir imagem na ficha (fallback seguro):', err);
    return null;
  }
}

export const generateEpiRecordPdf = async (
  worker: Worker | any, 
  epiAssignments: EpiAssignment[] | any[],
  mode: 'download' | 'preview' = 'download',
  customConfig?: { firstRowY?: number; rowHeight?: number; headerY?: number; sigOffsetY?: number }
): Promise<Blob | void> => {
  try {
    const templateBytes = await getTemplatePdfBytes();
    const pdfDoc = await PDFDocument.load(templateBytes);
    const templateSourceDoc = await PDFDocument.load(templateBytes);

    let savedOffsets: any = {};
    try {
      const raw = typeof window !== 'undefined' ? localStorage.getItem('nr6_layout_offsets') : null;
      if (raw) savedOffsets = JSON.parse(raw);
    } catch {
      savedOffsets = {};
    }

    // Accurate calibrated coordinates for ficha_epi_template.pdf (A4: 595.44 x 841.92)
    const headerY = customConfig?.headerY ?? savedOffsets.headerY ?? 725.5;
    const firstRowBottomY = customConfig?.firstRowY ?? savedOffsets.firstRowY ?? 377.0;
    const rowHeight = customConfig?.rowHeight ?? savedOffsets.rowHeight ?? 22.0;
    const ROWS_PER_PAGE = 16;

    // Header Coordinates (Worker Identification Box)
    const HEADER = {
      nameX: 68, 
      nameY: headerY,
      matX: 390, 
      matY: headerY,
      funcX: 72, 
      funcY: headerY - 13.0, // 712.5 pt
      admCoverX: 398,
      admCoverY: headerY - 15.0, // 710.5 pt
      admCoverW: 85,
      admCoverH: 12,
      admX: 410, 
      admY: headerY - 13.0  // 712.5 pt
    };

    // Table Column Coordinates (verified with 0.1pt precision)
    const COL = {
      qtX: 35,              // Col 1 (20.4 to 49.2, center 34.8)
      nameX: 53,            // Col 2 (49.2 to 169.2, left 53)
      caCenterX: 190.6,     // Col 3 (169.2 to 212.1, center 190.6)
      dataEntCoverX: 214,   // Col 4 (212.1 to 268.9)
      dataEntCoverW: 53,
      dataEntTextX: 222.5,  // Centered date in Col 4
      assEntCenterX: 307.9, // Col 5 (268.9 to 346.9, center 307.9)
      dataDevCoverX: 349,   // Col 6 (346.9 to 411.0)
      dataDevCoverW: 60,
      dataDevTextX: 361.0,  // Centered date in Col 6
      assDevCenterX: 450.0  // Col 7 (411.0 to 489.0, center 450.0)
    };

    // Sort ascending by assigned_at so oldest is at top
    const assignments = [...epiAssignments].sort((a, b) => 
      new Date(a.assigned_at || 0).getTime() - new Date(b.assigned_at || 0).getTime()
    );

    const workerName = (worker.full_name || worker.name || '').toUpperCase();
    const workerMat = String(worker.registration_number || worker.matricula || worker.mat || worker.id?.slice(0, 8) || '').toUpperCase();
    const workerRole = String(worker.current_role || worker.job_title || worker.job_role || worker.role || worker.initial_role || worker.department || '').toUpperCase();

    const totalPages = Math.max(1, Math.ceil(assignments.length / ROWS_PER_PAGE));

    for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
      let page;
      if (pageIdx === 0) {
        page = pdfDoc.getPages()[0];
      } else {
        const [copiedPage] = await pdfDoc.copyPages(templateSourceDoc, [0]);
        page = pdfDoc.addPage(copiedPage);
      }

      // Stamp Employee Header on each page
      if (workerName) {
        page.drawText(workerName, { x: HEADER.nameX, y: HEADER.nameY, size: 9 });
      }
      if (workerMat) {
        page.drawText(workerMat, { x: HEADER.matX, y: HEADER.matY, size: 9 });
      }
      if (workerRole) {
        page.drawText(workerRole, { x: HEADER.funcX, y: HEADER.funcY, size: 8.5 });
      }
      if (worker.admission_date) {
        page.drawRectangle({ 
          x: HEADER.admCoverX, 
          y: HEADER.admCoverY, 
          width: HEADER.admCoverW, 
          height: HEADER.admCoverH, 
          color: rgb(1, 1, 1) 
        });
        page.drawText(formatDateBr(worker.admission_date, ''), { 
          x: HEADER.admX, 
          y: HEADER.admY, 
          size: 8.5 
        });
      }

      // Folio / Stamp
      const pageStamp = `Folha ${pageIdx + 1} de ${totalPages} • Impresso em: ${format(new Date(), 'dd/MM/yyyy HH:mm')}`;
      page.drawText(pageStamp, { x: 375, y: 15, size: 7.5 });

      // Rows for this page
      const pageAssignments = assignments.slice(pageIdx * ROWS_PER_PAGE, (pageIdx + 1) * ROWS_PER_PAGE);

      for (let r = 0; r < pageAssignments.length; r++) {
        const assignment = pageAssignments[r];
        const rowBottom = firstRowBottomY - (r * rowHeight);
        const baselineY = rowBottom + 6.5; // Text baseline placed comfortably inside the row
        const centerY = rowBottom + 11.0;  // Vertical middle for signatures/photos

        const catalog = assignment.catalog || assignment.epi?.catalog || {};
        const epiName = catalog.name || 'EPI Desconhecido';
        const caNumber = catalog.ca_number || assignment.epi?.ca_number || '';
        const isUnif = catalog.category?.toLowerCase().includes('uniforme');

        // Col 1: Quantidade
        const itemQty = String(assignment.quantity || 1);
        page.drawText(itemQty, { x: COL.qtX - 2, y: baselineY, size: 8 });

        // Col 2: Descrição do EPI
        let textName = `${isUnif ? '[UNIF]' : '[EPI]'} ${epiName}`;
        if (textName.length > 26) textName = textName.substring(0, 24) + '...';
        page.drawText(textName, { x: COL.nameX, y: baselineY, size: 7.5 });

        // Col 3: CA (centered)
        if (caNumber) {
          const caStr = caNumber.toString();
          const approxCaWidth = caStr.length * 4.2;
          page.drawText(caStr, { x: COL.caCenterX - (approxCaWidth / 2), y: baselineY, size: 7.5 });
        }

        // Col 4: Data de Entrega (cobre os slashes / / sem apagar bordas verticais)
        if (assignment.assigned_at) {
          page.drawRectangle({ 
            x: COL.dataEntCoverX, 
            y: rowBottom + 2, 
            width: COL.dataEntCoverW, 
            height: 18, 
            color: rgb(1, 1, 1) 
          });
          const assignedDate = parseDateLocal(assignment.assigned_at);
          page.drawText(assignedDate ? format(assignedDate, 'dd/MM/yy') : '-', { 
            x: COL.dataEntTextX, 
            y: baselineY, 
            size: 7.5 
          });
        }

        // Col 5: Assinatura / Foto de Evidência da Entrega
        const deliveryEvidenceUrl = assignment.digital_signature_url || assignment.audit_selfie_url || assignment.evidence_photo_url;
        if (deliveryEvidenceUrl) {
          const img = await safeEmbedImage(pdfDoc, deliveryEvidenceUrl);
          if (img) {
            const dims = img.scaleToFit(72, 17);
            page.drawImage(img, {
              x: COL.assEntCenterX - (dims.width / 2),
              y: centerY - (dims.height / 2),
              width: dims.width,
              height: dims.height,
            });
          } else {
            page.drawText('[Assinado]', { x: COL.assEntCenterX - 18, y: baselineY, size: 6.5 });
          }
        }

        // Col 6: Data de Devolução (cobre os slashes / / sem apagar bordas verticais)
        if (assignment.returned_at) {
          page.drawRectangle({ 
            x: COL.dataDevCoverX, 
            y: rowBottom + 2, 
            width: COL.dataDevCoverW, 
            height: 18, 
            color: rgb(1, 1, 1) 
          });
          const returnedDate = parseDateLocal(assignment.returned_at);
          page.drawText(returnedDate ? format(returnedDate, 'dd/MM/yy') : '-', { 
            x: COL.dataDevTextX, 
            y: baselineY, 
            size: 7.5 
          });
        }

        // Col 7: Foto de Devolução / Assinatura
        const returnEvidenceUrl = assignment.return_signature_url || assignment.return_photo_url;
        if (returnEvidenceUrl) {
          const returnImg = await safeEmbedImage(pdfDoc, returnEvidenceUrl);
          if (returnImg) {
            const dims = returnImg.scaleToFit(72, 17);
            page.drawImage(returnImg, {
              x: COL.assDevCenterX - (dims.width / 2),
              y: centerY - (dims.height / 2),
              width: dims.width,
              height: dims.height,
            });
          } else {
            page.drawText('[Devolvido]', { x: COL.assDevCenterX - 18, y: baselineY, size: 6.5 });
          }
        }
      }
    }

    const pdfBytes = await pdfDoc.save();
    const blob = new Blob([pdfBytes], { type: 'application/pdf' });
    
    if (mode === 'preview') {
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank');
    } else {
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `Ficha_EPI_${workerMat || 'Colaborador'}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    }
    
    return blob;

  } catch (error) {
    console.error('Error generating PDF:', error);
    throw error;
  }
};

export const generateSelectiveLostChargePdf = async (
  worker: any,
  assignments: any[],
  siteName?: string,
  mode: 'download' | 'preview' = 'download'
): Promise<Blob> => {
  const settings = await fetchPdfSystemSettings();
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4'
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 14;
  const contentWidth = pageWidth - (margin * 2);

  // Brand Header
  doc.setFillColor(15, 23, 42); // slate-900
  doc.rect(margin, 12, contentWidth, 22, 'F');
  
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(`${settings.companyName.toUpperCase()} • GESTÃO DE SEGURANÇA E EPIS`, margin + 6, 20);
  
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(203, 213, 225); // slate-300
  doc.text('RELATÓRIO DE EXTRAVIO / CAUTELA SELETIVA DE COBRANÇA', margin + 6, 26);
  doc.text(`EMISSÃO: ${format(new Date(), 'dd/MM/yyyy HH:mm')}`, pageWidth - margin - 6, 26, { align: 'right' });

  // Worker Box
  let y = 38;
  doc.setFillColor(248, 250, 252); // slate-50
  doc.setDrawColor(226, 232, 240); // slate-200
  doc.roundedRect(margin, y, contentWidth, 26, 2, 2, 'FD');

  doc.setTextColor(30, 41, 59); // slate-800
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text('DADOS DO COLABORADOR E LOTAÇÃO', margin + 4, y + 6);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text('Nome Completo:', margin + 4, y + 12);
  doc.setFont('helvetica', 'bold');
  doc.text(String(worker.full_name || worker.name || 'N/A'), margin + 30, y + 12);

  doc.setFont('helvetica', 'normal');
  doc.text('CPF:', margin + 4, y + 18);
  doc.setFont('helvetica', 'bold');
  doc.text(String(worker.cpf || 'N/A'), margin + 30, y + 18);

  doc.setFont('helvetica', 'normal');
  doc.text('Matrícula:', margin + 4, y + 24);
  doc.setFont('helvetica', 'bold');
  doc.text(String(worker.registration_number || worker.mat || 'N/A'), margin + 30, y + 24);

  // Column 2
  const col2X = margin + (contentWidth / 2);
  doc.setFont('helvetica', 'normal');
  doc.text('Cargo / Função:', col2X, y + 12);
  doc.setFont('helvetica', 'bold');
  doc.text(String(worker.current_role || worker.initial_role || worker.role || 'N/A'), col2X + 26, y + 12);

  doc.setFont('helvetica', 'normal');
  doc.text('Obra Vinculada:', col2X, y + 18);
  doc.setFont('helvetica', 'bold');
  doc.text(String(siteName || worker.site?.name || 'Obra Central'), col2X + 26, y + 18);

  doc.setFont('helvetica', 'normal');
  doc.text('Admissão:', col2X, y + 24);
  doc.setFont('helvetica', 'bold');
  doc.text(formatDateBr(worker.admission_date, 'N/A'), col2X + 26, y + 24);

  // Table Header
  y = 68;
  doc.setFillColor(30, 41, 59); // slate-800
  doc.rect(margin, y, contentWidth, 7, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);

  const cols = [
    { label: 'ITEM / DESCRIÇÃO DO EPI', x: margin + 3, align: 'left' as const },
    { label: 'C.A.', x: margin + 68, align: 'center' as const },
    { label: 'DATA ENTREGA', x: margin + 92, align: 'center' as const },
    { label: 'STATUS', x: margin + 116, align: 'center' as const },
    { label: 'QTD', x: margin + 138, align: 'center' as const },
    { label: 'VALOR UNIT.', x: margin + 158, align: 'right' as const },
    { label: 'SUBTOTAL (R$)', x: margin + contentWidth - 4, align: 'right' as const },
  ];

  cols.forEach(c => doc.text(c.label, c.x, y + 4.8, { align: c.align }));

  y += 7;
  let totalAmount = 0;
  let totalQty = 0;

  assignments.forEach((assignment, index) => {
    if (y > pageHeight - 65) {
      doc.addPage();
      y = 15;
    }

    const isEven = index % 2 === 0;
    if (isEven) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, contentWidth, 6.5, 'F');
    }

    doc.setDrawColor(241, 245, 249);
    doc.line(margin, y + 6.5, margin + contentWidth, y + 6.5);

    const catalog = assignment.catalog || {};
    const name = catalog.name || 'EPI Não especificado';
    const ca = catalog.ca_number || '-';
    const dateEnt = formatDateBr(assignment.assigned_at, '-');
    const status = assignment.returned_at ? 'Devolvido' : 'Em Posse / Cobrado';
    const qty = Number(assignment.quantity || 1);
    const unitVal = Number(assignment.unit_price_at_delivery ?? catalog.unit_price ?? 0);
    const subtotal = qty * unitVal;

    totalQty += qty;
    totalAmount += subtotal;

    doc.setTextColor(30, 41, 59);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);

    const shortName = name.length > 36 ? name.substring(0, 34) + '...' : name;
    doc.text(shortName, margin + 3, y + 4.5);
    doc.text(String(ca), margin + 68, y + 4.5, { align: 'center' });
    doc.text(dateEnt, margin + 92, y + 4.5, { align: 'center' });
    doc.text(status, margin + 116, y + 4.5, { align: 'center' });
    doc.text(String(qty), margin + 138, y + 4.5, { align: 'center' });
    doc.text(`R$ ${unitVal.toFixed(2)}`, margin + 158, y + 4.5, { align: 'right' });
    doc.setFont('helvetica', 'bold');
    doc.text(`R$ ${subtotal.toFixed(2)}`, margin + contentWidth - 4, y + 4.5, { align: 'right' });

    y += 6.5;
  });

  // Total Summary Box
  y += 3;
  doc.setFillColor(241, 245, 249); // slate-100
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(margin, y, contentWidth, 11, 1.5, 1.5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text(`TOTAL DE ITENS: ${totalQty} unid.`, margin + 5, y + 7);
  doc.setTextColor(180, 83, 9); // amber-700
  doc.text(`VALOR TOTAL COBRADO / EXTRAVIADO: R$ ${totalAmount.toFixed(2)}`, margin + contentWidth - 5, y + 7, { align: 'right' });

  // Declaratory Legal Term
  y += 16;
  doc.setFillColor(254, 252, 232); // amber-50
  doc.setDrawColor(253, 224, 71); // amber-300
  doc.roundedRect(margin, y, contentWidth, 24, 1.5, 1.5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(113, 63, 18); // amber-900
  doc.text('TERMO DE CIÊNCIA E AUTORIZAÇÃO DE DESCONTO (CLT ART. 462, § 1º & NR-06)', margin + 4, y + 5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.setTextColor(113, 63, 18);
  const legalText = `${settings.legalBaseText} (Valor total apurado: R$ ${totalAmount.toFixed(2)})`;
  
  const splitLegal = doc.splitTextToSize(legalText, contentWidth - 8);
  doc.text(splitLegal, margin + 4, y + 9.5);

  // Signatures
  y += 30;
  if (y > pageHeight - 35) {
    doc.addPage();
    y = 30;
  }

  const sigWidth = 75;
  const sigLeftX = margin + 8;
  const sigRightX = pageWidth - margin - sigWidth - 8;

  doc.setDrawColor(71, 85, 105);
  doc.line(sigLeftX, y + 12, sigLeftX + sigWidth, y + 12);
  doc.line(sigRightX, y + 12, sigRightX + sigWidth, y + 12);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(30, 41, 59);
  doc.text(`${worker.full_name || 'COLABORADOR'}`, sigLeftX + (sigWidth / 2), y + 16, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text(`CPF: ${worker.cpf || '-'} • Matrícula: ${worker.registration_number || '-'}`, sigLeftX + (sigWidth / 2), y + 19.5, { align: 'center' });
  doc.text('Assinatura do Colaborador', sigLeftX + (sigWidth / 2), y + 23, { align: 'center' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.text(`${settings.companyName.toUpperCase()} / SEGURANÇA DO TRABALHO`, sigRightX + (sigWidth / 2), y + 16, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text('Responsável Técnico / Almoxarifado', sigRightX + (sigWidth / 2), y + 19.5, { align: 'center' });
  doc.text('Assinatura do Emitente', sigRightX + (sigWidth / 2), y + 23, { align: 'center' });

  // Document Footer
  doc.setTextColor(148, 163, 184);
  doc.setFontSize(6);
  doc.text(`${settings.companyName} • Documento emitido em ${format(new Date(), 'dd/MM/yyyy HH:mm:ss')} • Autenticidade verificável via SGEPI`, pageWidth / 2, pageHeight - 8, { align: 'center' });

  const blob = doc.output('blob');
  if (mode === 'preview') {
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
  } else {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Relatorio_Extravio_${(worker.registration_number || worker.cpf || 'EPI').replace(/[^a-zA-Z0-9]/g, '')}.pdf`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  return blob;
};

export const generateDisciplinaryPdf = async (
  record: {
    worker: any;
    type: string;
    title: string;
    content_html: string;
    applied_by_name?: string;
    site_name?: string;
    witnesses?: string[];
  },
  mode: 'download' | 'preview' = 'download'
): Promise<Blob> => {
  const settings = await fetchPdfSystemSettings();
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4'
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 16;
  const contentWidth = pageWidth - (margin * 2);

  let headerTitle = 'TERMO DE MEDIDA DISCIPLINAR';
  if (record.type === 'ORIENTACAO_SEGURANCA') headerTitle = 'TERMO DE ORIENTAÇÃO DE SEGURANÇA DO TRABALHO';
  else if (record.type === 'ADVERTENCIA_VERBAL') headerTitle = 'REGISTRO FORMAL DE ADVERTÊNCIA VERBAL';
  else if (record.type === 'ADVERTENCIA_ESCRITA') headerTitle = 'COMUNICADO DE ADVERTÊNCIA DISCIPLINAR ESCRITA';
  else if (record.title) headerTitle = record.title.toUpperCase();

  // Top Bar
  doc.setFillColor(15, 23, 42);
  doc.rect(margin, 12, contentWidth, 22, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(settings.companyName.toUpperCase(), margin + 6, 20);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(203, 213, 225);
  doc.text(headerTitle, margin + 6, 26);
  doc.text(`DATA: ${format(new Date(), 'dd/MM/yyyy')}`, pageWidth - margin - 6, 26, { align: 'right' });

  // Worker Info Box
  let y = 38;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, contentWidth, 24, 2, 2, 'FD');

  doc.setTextColor(30, 41, 59);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('IDENTIFICAÇÃO DO COLABORADOR', margin + 4, y + 6);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.text('Colaborador:', margin + 4, y + 12);
  doc.setFont('helvetica', 'bold');
  doc.text(String(record.worker.full_name || 'N/A'), margin + 26, y + 12);

  doc.setFont('helvetica', 'normal');
  doc.text('CPF:', margin + 4, y + 18);
  doc.setFont('helvetica', 'bold');
  doc.text(String(record.worker.cpf || 'N/A'), margin + 26, y + 18);

  const col2X = margin + (contentWidth / 2);
  doc.setFont('helvetica', 'normal');
  doc.text('Matrícula:', col2X, y + 12);
  doc.setFont('helvetica', 'bold');
  doc.text(String(record.worker.registration_number || 'N/A'), col2X + 22, y + 12);

  doc.setFont('helvetica', 'normal');
  doc.text('Função:', col2X, y + 18);
  doc.setFont('helvetica', 'bold');
  doc.text(String(record.worker.current_role || record.worker.initial_role || 'N/A'), col2X + 22, y + 18);

  // Content Box
  y = 66;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text('DESCRIÇÃO DOS FATOS E FUNDAMENTAÇÃO LEGAL', margin, y);

  y += 5;
  const cleanContent = (record.content_html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .trim();

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(51, 65, 85);

  const textLines = doc.splitTextToSize(cleanContent, contentWidth);
  doc.text(textLines, margin, y);

  y += (textLines.length * 4.2) + 12;

  if (y > pageHeight - 65) {
    doc.addPage();
    y = 20;
  }

  // Legal note
  doc.setFillColor(241, 245, 249);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(margin, y, contentWidth, 16, 1.5, 1.5, 'FD');

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(71, 85, 105);
  const legalNote = "Fica o colaborador ciente de que a reincidência em condutas que violem os procedimentos internos e normas regulamentadoras de segurança do trabalho poderá ensejar a aplicação de penalidades mais severas, inclusive a rescisão do contrato de trabalho por justa causa, nos termos do Artigo 482 da Consolidação das Leis do Trabalho (CLT).";
  const noteLines = doc.splitTextToSize(legalNote, contentWidth - 8);
  doc.text(noteLines, margin + 4, y + 5);

  y += 24;
  if (y > pageHeight - 45) {
    doc.addPage();
    y = 25;
  }

  // Signatures
  const sigWidth = 72;
  const leftX = margin + 5;
  const rightX = pageWidth - margin - sigWidth - 5;

  doc.setDrawColor(71, 85, 105);
  doc.line(leftX, y + 12, leftX + sigWidth, y + 12);
  doc.line(rightX, y + 12, rightX + sigWidth, y + 12);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(30, 41, 59);
  doc.text(String(record.worker.full_name || 'COLABORADOR'), leftX + (sigWidth / 2), y + 16, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text('Assinatura do Colaborador (Ciência)', leftX + (sigWidth / 2), y + 20, { align: 'center' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.text(String(record.applied_by_name || `${settings.companyName.toUpperCase()} / LIDERANÇA`), rightX + (sigWidth / 2), y + 16, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text('Empregador / Técnico de Segurança', rightX + (sigWidth / 2), y + 20, { align: 'center' });

  // Witnesses
  y += 28;
  if (y < pageHeight - 25) {
    doc.line(leftX, y + 10, leftX + sigWidth, y + 10);
    doc.line(rightX, y + 10, rightX + sigWidth, y + 10);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.text('Testemunha 1 (Nome e CPF)', leftX + (sigWidth / 2), y + 14, { align: 'center' });
    doc.text('Testemunha 2 (Nome e CPF)', rightX + (sigWidth / 2), y + 14, { align: 'center' });
  }

  const blob = doc.output('blob');
  if (mode === 'preview') {
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
  } else {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Medida_Disciplinar_${(record.worker.registration_number || 'DOC').replace(/[^a-zA-Z0-9]/g, '')}.pdf`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  return blob;
};

export const generateManagementReportPdf = async (
  reportTitle: string,
  filterDescription: string,
  columns: { key: string; label: string; width?: number; align?: 'left' | 'center' | 'right' }[],
  data: any[],
  mode: 'download' | 'preview' = 'download'
): Promise<Blob> => {
  const settings = await fetchPdfSystemSettings();
  const isLandscape = columns.length > 5;
  const doc = new jsPDF({
    orientation: isLandscape ? 'landscape' : 'portrait',
    unit: 'mm',
    format: 'a4'
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 14;
  const contentWidth = pageWidth - (margin * 2);

  // Corporate Header
  doc.setFillColor(15, 23, 42); // slate-900
  doc.rect(margin, 12, contentWidth, 20, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(settings.companyName.toUpperCase(), margin + 6, 20);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(203, 213, 225);
  doc.text(reportTitle.toUpperCase(), margin + 6, 26);
  doc.text(`EMISSÃO: ${format(new Date(), 'dd/MM/yyyy HH:mm')}`, pageWidth - margin - 6, 26, { align: 'right' });

  // Filters Subtitle Box
  let y = 36;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, contentWidth, 12, 1.5, 1.5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`FILTROS APLICADOS:`, margin + 4, y + 5);
  doc.setFont('helvetica', 'normal');
  doc.text(filterDescription || 'Geral (Todos os registros)', margin + 35, y + 5);

  doc.text(`TOTAL DE REGISTROS: ${data.length}`, pageWidth - margin - 4, y + 5, { align: 'right' });

  // Table Setup
  y = 52;
  const colWidth = contentWidth / columns.length;

  // Header
  doc.setFillColor(30, 41, 59);
  doc.rect(margin, y, contentWidth, 7, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);

  columns.forEach((col, idx) => {
    const colX = margin + (idx * colWidth);
    const textX = col.align === 'center' ? colX + (colWidth / 2) : col.align === 'right' ? colX + colWidth - 2 : colX + 2;
    doc.text(col.label, textX, y + 4.8, { align: col.align || 'left' });
  });

  y += 7;

  // Rows
  data.forEach((row, rowIndex) => {
    if (y > pageHeight - 20) {
      doc.addPage();
      y = 15;

      // Repeat Table Header
      doc.setFillColor(30, 41, 59);
      doc.rect(margin, y, contentWidth, 7, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7);

      columns.forEach((col, idx) => {
        const colX = margin + (idx * colWidth);
        const textX = col.align === 'center' ? colX + (colWidth / 2) : col.align === 'right' ? colX + colWidth - 2 : colX + 2;
        doc.text(col.label, textX, y + 4.8, { align: col.align || 'left' });
      });

      y += 7;
    }

    if (rowIndex % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, contentWidth, 6, 'F');
    }

    doc.setDrawColor(241, 245, 249);
    doc.line(margin, y + 6, margin + contentWidth, y + 6);

    doc.setTextColor(30, 41, 59);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);

    columns.forEach((col, idx) => {
      const colX = margin + (idx * colWidth);
      const textX = col.align === 'center' ? colX + (colWidth / 2) : col.align === 'right' ? colX + colWidth - 2 : colX + 2;
      const rawVal = row[col.key] !== null && row[col.key] !== undefined ? String(row[col.key]) : '-';
      const truncated = rawVal.length > 25 ? rawVal.substring(0, 23) + '...' : rawVal;
      doc.text(truncated, textX, y + 4.2, { align: col.align || 'left' });
    });

    y += 6;
  });

  // Footer on each page
  const totalPages = (doc.internal as any).getNumberOfPages() || 1;
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFontSize(6);
    doc.setTextColor(148, 163, 184);
    doc.text(`${settings.companyName} • ${reportTitle} • Página ${i} de ${totalPages}`, pageWidth / 2, pageHeight - 6, { align: 'center' });
  }

  const blob = doc.output('blob');
  if (mode === 'preview') {
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
  } else {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${reportTitle.toLowerCase().replace(/\s+/g, '_')}_${format(new Date(), 'yyyyMMdd_HHmm')}.pdf`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  return blob;
};
