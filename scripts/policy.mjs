import fs from 'node:fs/promises';
import path from 'node:path';
// Deterministic signals, not a claim that arbitrary code or media is safe.
export async function checkPolicy(root,blobs){
 const hasSource=blobs.some(b=>/\.(?:ts|tsx|jsx)$/.test(b.path)||/^src\/.+\.js$/.test(b.path));
 for(const b of blobs){
  if(!/\.(?:[cm]?js|[jt]sx?|json|md|html|css|sh|py)$/i.test(b.path))continue;
  const text=await fs.readFile(path.join(root,b.path),'utf8');
  if(/\.(?:[cm]?js)$/.test(b.path)&&text.split('\n').some(line=>line.length>2000)&&!hasSource)throw Error('Listing policy: bundled/minified code requires repository source');
  if(/(?:google-analytics\.com|api\.segment\.io|api\.mixpanel\.com|app\.posthog\.com)/i.test(text))throw Error('Listing policy: tracking/analytics endpoint detected');
  if(/(?:eval\s*\(\s*atob\s*\(|powershell\s+[^\n]*-enc(?:odedcommand)?\b|curl[^\n]+\|\s*(?:ba)?sh\b)/i.test(text))throw Error('Listing policy: obfuscated or downloaded executable code detected');
 }
}
