import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';

// Cesium は Workers や Assets を実行時に読み込む。開発時は node_modules から配信し、
// ビルド時は dist/cesium/ にコピーする。
const CESIUM_DIR = path.resolve('node_modules/cesium/Build/Cesium');
const PARTS = ['Workers', 'ThirdParty', 'Assets', 'Widgets'];

function cesiumAssets() {
  let outDir;
  return {
    name: 'cesium-assets',
    configResolved(c) {
      outDir = path.resolve(c.root, c.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/cesium', (req, res, next) => {
        const rel = decodeURIComponent(req.url.split('?')[0]);
        const file = path.join(CESIUM_DIR, rel);
        if (!file.startsWith(CESIUM_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return next();
        const types = { '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.wasm': 'application/wasm' };
        res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
        fs.createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      for (const p of PARTS) fs.cpSync(path.join(CESIUM_DIR, p), path.join(outDir, 'cesium', p), { recursive: true });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [cesiumAssets()],
  build: { chunkSizeWarningLimit: 6000 },
});
