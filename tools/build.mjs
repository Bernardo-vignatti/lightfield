// Build = copy app/ to dist/ after checking the service-worker precache list. No bundler needed:
// the app is plain ES modules that Safari 16.4+ runs directly.
import { cpSync, rmSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const walk = d => readdirSync(d).flatMap(f => statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]);
const files = walk('app').map(f => relative('app', f).replaceAll('\\', '/')).filter(f => f !== 'sw.js' && !f.endsWith('LUCIDE-LICENSE'));
const listed = [...readFileSync('app/sw.js', 'utf8').matchAll(/'([^']+\.[a-z]+)'/g)].map(m => m[1]).filter(f => !f.startsWith('lightfield-'));
const missing = files.filter(f => !listed.includes(f)), stale = listed.filter(f => !files.includes(f));
if (missing.length || stale.length) { console.error('sw.js FILES desatualizado.', { missing, stale }); process.exit(1); }
rmSync('dist', { recursive: true, force: true });
cpSync('app', 'dist', { recursive: true });
console.log(`dist/ pronto: ${files.length + 1} arquivos. Publique a pasta dist/ (GitHub Pages: veja README).`);
