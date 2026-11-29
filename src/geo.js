import { CustomHeightmapTerrainProvider, WebMercatorTilingScheme, Credit } from 'cesium';

/* ---------- ジオイド高 ----------
 * 地理院の標高タイルは「標高」（海面からの高さ）、PLATEAU の 3D Tiles と Cesium の地球は
 * 「楕円体高」が基準。両者の差がジオイド高（東京で約 37m）で、足さないと建物が地面から浮く。 */

let geoidGrid = null;
export async function loadGeoid() {
  try {
    geoidGrid = await (await fetch('./data/geoid-jp.json')).json();
  } catch {
    geoidGrid = null;
  }
}

export function geoidHeight(lat, lon) {
  const FALLBACK = 36.7;
  const g = geoidGrid;
  if (!g) return FALLBACK;
  const fy = (lat - g.lat0) / g.step;
  const fx = (lon - g.lon0) / g.step;
  const y0 = Math.floor(fy);
  const x0 = Math.floor(fx);
  let sum = 0;
  let wsum = 0;
  for (const [dy, dx] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
    const v = g.rows[y0 + dy]?.[x0 + dx];
    if (v == null) continue;
    const w = (1 - Math.abs(fy - y0 - dy)) * (1 - Math.abs(fx - x0 - dx));
    sum += v * w;
    wsum += w;
  }
  return wsum > 0 ? sum / wsum : FALLBACK;
}

/* ---------- 地形：国土地理院 標高タイル（dem_png） ----------
 * PNG の RGB に標高が 0.01m 単位で入っている。ズーム 14 まであるので、それより細かい
 * タイルはズーム 14 のタイルを補間して作る。 */

const DEM_MAX = 14;
const DEM_MIN = 8; // これより広域では平らな地面で十分（読み込み数を抑える）
const SIZE = 65;
const demCache = new Map();

function fetchDem(x, y, z) {
  const key = `${z}/${x}/${y}`;
  if (!demCache.has(key)) {
    const url = `https://cyberjapandata.gsi.go.jp/xyz/dem_png/${key}.png`;
    demCache.set(
      key,
      fetch(url)
        .then((r) => (r.ok ? r.blob() : null))
        .then((b) => (b ? createImageBitmap(b) : null))
        .then((img) => {
          if (!img) return null;
          const c = new OffscreenCanvas(256, 256);
          const ctx = c.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(img, 0, 0);
          const px = ctx.getImageData(0, 0, 256, 256).data;
          const h = new Float32Array(256 * 256);
          for (let i = 0; i < h.length; i++) {
            const v = px[i * 4] * 65536 + px[i * 4 + 1] * 256 + px[i * 4 + 2];
            h[i] = v === 8388608 ? NaN : (v < 8388608 ? v : v - 16777216) * 0.01;
          }
          return h;
        })
        .catch(() => null),
    );
    if (demCache.size > 400) demCache.delete(demCache.keys().next().value);
  }
  return demCache.get(key);
}

function tileCenterLatLon(x, y, z) {
  const n = 2 ** z;
  const lon = ((x + 0.5) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI;
  return { lat, lon };
}

export function createGsiTerrain() {
  return new CustomHeightmapTerrainProvider({
    width: SIZE,
    height: SIZE,
    tilingScheme: new WebMercatorTilingScheme(),
    credit: new Credit('地形: 国土地理院 標高タイル'),
    callback: async (x, y, level) => {
      const { lat, lon } = tileCenterLatLon(x, y, level);
      const geoid = geoidHeight(lat, lon);
      const out = new Float32Array(SIZE * SIZE);
      if (level < DEM_MIN) return out.fill(geoid);

      // ズーム 14 より細かいときは祖先タイルの一部を切り出す
      const z = Math.min(level, DEM_MAX);
      const scale = 2 ** (level - z);
      const px = Math.floor(x / scale);
      const py = Math.floor(y / scale);
      const dem = await fetchDem(px, py, z);
      if (!dem) return out.fill(geoid);

      const span = 255 / scale;
      const ox = (x - px * scale) * span;
      const oy = (y - py * scale) * span;
      for (let j = 0; j < SIZE; j++) {
        for (let i = 0; i < SIZE; i++) {
          const sx = ox + (i / (SIZE - 1)) * span;
          const sy = oy + (j / (SIZE - 1)) * span;
          let h = bilinear(dem, sx, sy);
          if (!Number.isFinite(h)) h = 0; // 海や欠測
          out[j * SIZE + i] = h + geoid;
        }
      }
      return out;
    },
  });
}

function bilinear(d, x, y) {
  const x0 = Math.min(254, Math.floor(x));
  const y0 = Math.min(254, Math.floor(y));
  const fx = x - x0;
  const fy = y - y0;
  const a = d[y0 * 256 + x0];
  const b = d[y0 * 256 + x0 + 1];
  const c = d[(y0 + 1) * 256 + x0];
  const e = d[(y0 + 1) * 256 + x0 + 1];
  return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + e * fx * fy;
}

/* ---------- 走ったエリアの市区町村と PLATEAU データ ----------
 * コース上の点を一定間隔で地理院の逆ジオコーダに問い合わせ、通った市区町村を集める。 */

export async function findAreas(points, everyMeters = 700) {
  const samples = [];
  let next = 0;
  for (const p of points) {
    if (p.dist >= next) {
      samples.push(p);
      next = p.dist + everyMeters;
    }
  }
  samples.push(points.at(-1));

  const codes = new Map();
  const queue = [...samples];
  const worker = async () => {
    while (queue.length) {
      const p = queue.shift();
      try {
        const url = `https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=${p.lat.toFixed(6)}&lon=${p.lon.toFixed(6)}`;
        const j = await (await fetch(url)).json();
        const cd = j?.results?.muniCd;
        if (cd) {
          const code = cd.padStart(5, '0');
          codes.set(code, (codes.get(code) || 0) + 1);
        }
      } catch {
        /* 一部失敗しても他の点で拾えるので無視 */
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);

  const index = await (await fetch('./data/plateau-bldg.json')).json();
  return [...codes.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([code]) => ({ code, plateau: index[code] || null }));
}
