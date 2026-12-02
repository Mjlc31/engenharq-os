import React from 'react';
import { useSignedUrl } from '../../lib/storage';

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

export function SignedLink({ href, defaultBucket, children, ...props }: SignedLinkProps) {
  const signedHref = useSignedUrl(href, defaultBucket);
  if (!signedHref) return null;
  return (
    <a href={signedHref} {...props}>
      {children}
    </a>
  );
}
