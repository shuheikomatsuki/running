// 国土地理院のジオイド高計算サービスから、日本周辺の 0.5° 格子のジオイド高を取得して
// public/data/geoid-jp.json に保存する。ブラウザから直接は呼べない（CORS 非対応）ため事前生成。
import fs from 'node:fs';

const LAT0 = 24, LAT1 = 46, LON0 = 122, LON1 = 146, STEP = 0.5;
const out = 'public/data/geoid-jp.json';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function geoidAt(lat, lon) {
  const url = `https://vldb.gsi.go.jp/sokuchi/surveycalc/geoid/calcgh/cgi/geoidcalc.pl?outputType=json&latitude=${lat}&longitude=${lon}`;
  for (let i = 0; i < 3; i++) {
    try {
      const j = await (await fetch(url)).json();
      const g = parseFloat(j.OutputData.geoidHeight);
      return Number.isFinite(g) ? Math.round(g * 100) / 100 : null; // 範囲外は null
    } catch {
      await sleep(1000);
    }
  }
  return null;
}

const lats = [];
const lons = [];
for (let lat = LAT0; lat <= LAT1 + 1e-9; lat += STEP) lats.push(lat);
for (let lon = LON0; lon <= LON1 + 1e-9; lon += STEP) lons.push(lon);
const rows = lats.map(() => new Array(lons.length).fill(null));
const jobs = lats.flatMap((lat, y) => lons.map((lon, x) => ({ lat, lon, x, y })));
const total = jobs.length;

// 相手のサーバーに負担をかけすぎないよう、同時 4 件まで
await Promise.all(
  Array.from({ length: 4 }, async () => {
    while (jobs.length) {
      const j = jobs.shift();
      rows[j.y][j.x] = await geoidAt(j.lat, j.lon);
      if (jobs.length % 200 === 0) process.stdout.write(`${total - jobs.length}/${total}\n`);
      await sleep(100);
    }
  }),
);
fs.writeFileSync(out, JSON.stringify({ lat0: LAT0, lon0: LON0, step: STEP, rows }));
console.log('wrote', out);
