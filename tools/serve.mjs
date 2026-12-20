// Local static server for development on Windows: `npm run dev` → http://localhost:5173
// Camera and sensors need HTTPS on the iPhone: test on the phone through GitHub Pages (see README).
import { createServer } from 'node:http';
import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize, resolve, basename, sep } from 'node:path';

const root = resolve(process.argv.slice(2).find(a => !a.startsWith('--')) || 'app'), port = +(process.env.PORT || 5173);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };

// dev only (off by default, server bound to 127.0.0.1): lets automated browser checks save exports to test-output/
const UPLOAD = process.argv.includes('--allow-upload');

createServer(async (req, res) => {
  try {
    if (UPLOAD && req.method === 'POST' && req.url.startsWith('/__upload/')) {
      const name = basename(decodeURIComponent(req.url.slice(10))), chunks = [];
      for await (const c of req) chunks.push(c);
      await mkdir('test-output', { recursive: true }); await writeFile(join('test-output', name), Buffer.concat(chunks));
      res.writeHead(200).end('ok'); return;
    }
    let path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
    let file = join(root, path);
    if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    if ((await stat(file).catch(() => null))?.isDirectory()) file = join(file, 'index.html');
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }).end(data);
  } catch { res.writeHead(404).end('404'); }
}).listen(port, '127.0.0.1', () => console.log(`LightField em http://localhost:${port}  (raiz: ${root})`));
