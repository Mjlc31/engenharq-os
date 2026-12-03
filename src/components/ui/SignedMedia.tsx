
import React from 'react';
import { resolveSignedUrl, useSignedUrl } from '../../lib/storage';
import { isWebUrl } from '../../lib/safeUrl';

interface SignedImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  src?: string | null;
  defaultBucket?: string;
}

export function SignedImage({ src, defaultBucket, alt = '', ...props }: SignedImageProps) {
  const signedSrc = useSignedUrl(src, defaultBucket);
  if (!signedSrc) return null;
  return <img src={signedSrc} alt={alt} {...props} />;
}

interface SignedLinkProps extends React.AnchorHTMLAttributes<HTMLAnchorElement> {
  href?: string | null;
  defaultBucket?: string;
}

// O link temporário expira em 5 min: no clique gera um novo, para a tela aberta há muito tempo não abrir link vencido.
export function SignedLink({ href, defaultBucket, children, onClick, target, ...props }: SignedLinkProps) {
  const signedHref = useSignedUrl(href, defaultBucket);
  if (!signedHref) return null;

  const handleClick = async (event: React.MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || !href) return;
    event.preventDefault();
    const newTab = target === '_blank';
    // A aba nasce no próprio clique (sem bloqueio de pop-up) e recebe o link quando ele fica pronto.
    const win = newTab ? window.open('', '_blank') : null;
    if (win) win.opener = null;
    const freshUrl = (await resolveSignedUrl(href, undefined, defaultBucket)) || signedHref;
    // O valor vem do banco: só navega para endereço web (bloqueia javascript:, data: etc.).
    if (!isWebUrl(freshUrl)) {
      win?.close();
      return;
    }
    if (win) {
      win.location.href = freshUrl;
    } else {
      window.location.assign(freshUrl);
    }
  };

  return (
    <a href={signedHref} target={target} onClick={handleClick} {...props}>
      {children}
    </a>
  );
}
