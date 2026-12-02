import { useEffect, useState } from 'react';
import { supabase } from './supabase';

export const PRIVATE_STORAGE_BUCKETS = new Set([
  'epi-evidence',
  'epi-receipts',
  'sst-evidence',
  'worker-photos'
]);

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);
const ALLOWED_DOC_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'application/pdf']);

// Link temporário de evidência vale 5 min (LGPD): gere na hora de exibir ou abrir.
export const SIGNED_URL_TTL_SECONDS = 300;

const signedUrlCache = new Map<string, { url: string; expiresAt: number }>();

function extractBucketAndPath(urlOrPath: string, defaultBucket?: string): { bucket: string; path: string } | null {
  const trimmed = urlOrPath.trim();
  const storageMatch = trimmed.match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/([^?]+)/);
  if (storageMatch) {
    return {
      bucket: decodeURIComponent(storageMatch[1]),
      path: decodeURIComponent(storageMatch[2])
    };
  }
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
    return null;
  }
  if (defaultBucket) {
    const prefix = `${defaultBucket}/`;
    const cleanPath = trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed;
    return { bucket: defaultBucket, path: cleanPath };
  }
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx > 0) {
    const maybeBucket = trimmed.slice(0, slashIdx);
    if (PRIVATE_STORAGE_BUCKETS.has(maybeBucket)) {
      return { bucket: maybeBucket, path: trimmed.slice(slashIdx + 1) };
    }
  }
  return null;
}

/**
 * Resolve uma URL assinada temporária para arquivos em buckets privados do Storage.
 * URLs externas ou buckets públicos retornam imediatamente.
 */
export async function resolveSignedUrl(
  urlOrPath?: string | null,
  expiresInSeconds = SIGNED_URL_TTL_SECONDS,
  defaultBucket?: string
): Promise<string | null> {
  if (!urlOrPath) return null;
  const trimmed = urlOrPath.trim();
  if (!trimmed) return null;

  const target = extractBucketAndPath(trimmed, defaultBucket);
  if (!target || !PRIVATE_STORAGE_BUCKETS.has(target.bucket)) {
    return trimmed;
  }

  const cacheKey = `${target.bucket}/${target.path}`;
  const cached = signedUrlCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.url;
  }

  const { data, error } = await supabase.storage
    .from(target.bucket)
    .createSignedUrl(target.path, expiresInSeconds);

  if (error || !data?.signedUrl) {
    console.warn('Falha ao gerar signedUrl:', cacheKey, error?.message);
    return trimmed;
  }

  const ttlMs = Math.max(30_000, (expiresInSeconds - 60) * 1000);
  signedUrlCache.set(cacheKey, { url: data.signedUrl, expiresAt: Date.now() + ttlMs });
  return data.signedUrl;
}

export function useSignedUrl(urlOrPath?: string | null, defaultBucket?: string): string | null {
  const [resolved, setResolved] = useState<string | null>(() => {
    if (!urlOrPath) return null;
    const target = extractBucketAndPath(urlOrPath, defaultBucket);
    if (!target || !PRIVATE_STORAGE_BUCKETS.has(target.bucket)) return urlOrPath;
    const cached = signedUrlCache.get(`${target.bucket}/${target.path}`);
    return cached && cached.expiresAt > Date.now() ? cached.url : null;
  });

  useEffect(() => {
    let active = true;
    if (!urlOrPath) {
      setResolved(null);
      return;
    }
    const target = extractBucketAndPath(urlOrPath, defaultBucket);
    if (!target || !PRIVATE_STORAGE_BUCKETS.has(target.bucket)) {
      setResolved(urlOrPath);
      return;
    }
    resolveSignedUrl(urlOrPath, SIGNED_URL_TTL_SECONDS, defaultBucket).then(url => {
      if (active) setResolved(url);
    });
    return () => {
      active = false;
    };
  }, [urlOrPath, defaultBucket]);

  return resolved;
}

// Assinatura vai como arquivo para o bucket de evidências (sem update/delete); o banco guarda a URL.
export async function uploadSignature(dataUrl: string): Promise<string> {
  const blob = await (await fetch(dataUrl)).blob();
  const path = `signatures/${crypto.randomUUID()}.png`;
  const { error } = await supabase.storage.from('epi-receipts').upload(path, blob, { contentType: 'image/png' });
  if (error) throw error;
  return supabase.storage.from('epi-receipts').getPublicUrl(path).data.publicUrl;
}

export async function uploadImage(file: File, bucket: string): Promise<string> {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('Arquivo excede o limite de 10 MB.');
  }
  const allowPdf = PRIVATE_STORAGE_BUCKETS.has(bucket);
  const allowed = allowPdf ? ALLOWED_DOC_MIME : ALLOWED_IMAGE_MIME;
  if (file.type && !allowed.has(file.type)) {
    throw new Error(`Formato de arquivo não permitido (${file.type}).`);
  }

  const fileExt = (file.name.split('.').pop() || 'png').toLowerCase();
  const fileName = `${crypto.randomUUID()}_${Date.now()}.${fileExt}`;

  const { error: uploadError } = await supabase.storage
    .from(bucket)
    .upload(fileName, file, { contentType: file.type || undefined });

  if (uploadError) {
    throw uploadError;
  }

  const { data: publicUrlData } = supabase.storage
    .from(bucket)
    .getPublicUrl(fileName);

  return publicUrlData.publicUrl;
}
