// Autoteste do filtro de endereço das evidências. Rodar: node scripts/test_safe_url.ts
import assert from 'node:assert/strict';
import { isWebUrl } from '../src/lib/safeUrl.ts';

const base = 'https://engenharq-os.vercel.app';

// Esquemas perigosos: sempre recusados.
assert.equal(isWebUrl('javascript:alert(1)', base), false);
assert.equal(isWebUrl('  JavaScript:alert(1)', base), false);
assert.equal(isWebUrl('java\tscript:alert(1)', base), false);
assert.equal(isWebUrl('data:text/html,x', base), false);
assert.equal(isWebUrl('vbscript:msgbox(1)', base), false);
assert.equal(isWebUrl('file:///etc/passwd', base), false);

// Vazio: recusado.
assert.equal(isWebUrl('', base), false);
assert.equal(isWebUrl(null, base), false);
assert.equal(isWebUrl(undefined, base), false);

// Endereço web: aceito.
assert.equal(isWebUrl('https://ozsmevkqcytrtpnpoekp.supabase.co/storage/v1/object/sign/epi-receipts/a.pdf?token=x', base), true);
assert.equal(isWebUrl('http://localhost:5190/x.pdf', base), true);
assert.equal(isWebUrl('/relativo/ficha.pdf', base), true); // vira https da própria origem

console.log('test_safe_url: ok');
