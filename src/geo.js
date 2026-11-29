import { CustomHeightmapTerrainProvider, GeographicTilingScheme, Credit } from 'cesium';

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
 * PNG の RGB に標高が 0.01m 単位で入っている（ズーム 14 まで、Web メルカトルのタイル）。
 *
 * Cesium の地形タイルは緯度経度の格子（GeographicTilingScheme）で作る。地形まで Web メルカトルの
 * 格子にすると、地形に貼る地図画像の位置がタイルごとにずれ、コースが道路から外れて見えるため。
 * そこで、地形タイルの各点の緯度経度から、地理院タイルの該当ピクセルを読んで高さを補間する。 */

const DEM_MAX = 14;
const LEVEL_MIN = 7; // これより広域では平らな地面で十分（読み込み数を抑える）
const SIZE = 65;
const demCache = new Map();

function fetchDem(z, x, y) {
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

const toDeg = (r) => (r * 180) / Math.PI;

export function createGsiTerrain() {
  const tilingScheme = new GeographicTilingScheme();
  return new CustomHeightmapTerrainProvider({
    width: SIZE,
    height: SIZE,
    tilingScheme,
    credit: new Credit('地形: 国土地理院 標高タイル'),
    callback: async (x, y, level) => {
      const r = tilingScheme.tileXYToRectangle(x, y, level);
      const west = toDeg(r.west);
      const east = toDeg(r.east);
      const north = toDeg(r.north);
      const south = toDeg(r.south);
      const geoid = geoidHeight((north + south) / 2, (west + east) / 2);
      const out = new Float32Array(SIZE * SIZE);
      if (level < LEVEL_MIN) return out.fill(geoid);

      // 緯度経度の格子のレベル L は、横幅がメルカトルのズーム L+1 とほぼ同じ
      const z = Math.min(DEM_MAX, level + 1);
      const n = 2 ** z * 256;
      // 地理院タイルの全体ピクセル座標（ピクセルの中心が整数になるよう 0.5 ずらす）
      const gx = (lon) => ((lon + 180) / 360) * n - 0.5;
      const gy = (lat) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n - 0.5;

      // この地形タイルにかかる地理院タイルをまとめて読む
      const tx0 = Math.floor(Math.max(0, gx(west)) / 256);
      const tx1 = Math.floor((gx(east) + 1) / 256);
      const ty0 = Math.floor(Math.max(0, gy(north)) / 256);
      const ty1 = Math.floor((gy(south) + 1) / 256);
      const tiles = new Map();
      const jobs = [];
      for (let tx = tx0; tx <= tx1; tx++) {
        for (let ty = ty0; ty <= ty1; ty++) {
          jobs.push(fetchDem(z, tx, ty).then((d) => tiles.set(`${tx}/${ty}`, d)));
        }
      }
      await Promise.all(jobs);

      const at = (px, py) => {
        const d = tiles.get(`${Math.floor(px / 256)}/${Math.floor(py / 256)}`);
        if (!d) return NaN;
        return d[(py & 255) * 256 + (px & 255)];
      };
      for (let j = 0; j < SIZE; j++) {
        // 1 行目が北端
        const lat = north - (j / (SIZE - 1)) * (north - south);
        const py = gy(lat);
        const y0 = Math.floor(py);
        const fy = py - y0;
        for (let i = 0; i < SIZE; i++) {
          const px = gx(west + (i / (SIZE - 1)) * (east - west));
          const x0 = Math.floor(px);
          const fx = px - x0;
          let h =
            at(x0, y0) * (1 - fx) * (1 - fy) +
            at(x0 + 1, y0) * fx * (1 - fy) +
            at(x0, y0 + 1) * (1 - fx) * fy +
            at(x0 + 1, y0 + 1) * fx * fy;
          if (!Number.isFinite(h)) h = at(Math.round(px), Math.round(py));
          if (!Number.isFinite(h)) h = 0; // 海や欠測
          out[j * SIZE + i] = h + geoid;
        }
      }
      return out;
    },
  });
}

/* ---------- 走ったエリアの市区町村と PLATEAU データ ----------
 * コース上の点を一定間隔で地理院の逆ジオコーダに問い合わせ、通った市区町村と町名を集める。 */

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
  const places = [];
  const queue = [...samples];
  const worker = async () => {
    while (queue.length) {
      const p = queue.shift();
      try {
        const url = `https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=${p.lat.toFixed(6)}&lon=${p.lon.toFixed(6)}`;
        const j = await (await fetch(url)).json();
        const cd = j?.results?.muniCd;
        const town = j?.results?.lv01Nm;
        if (town && town !== '－') {
          // 「用賀二丁目」→「用賀」のように丁目を落とす
          places.push({ dist: p.dist, name: town.replace(/[一二三四五六七八九十]+丁目$/, '') });
        }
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
  const areas = [...codes.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([code]) => ({ code, plateau: index[code] || null }));
  places.sort((a, b) => a.dist - b.dist);
  return { areas, places };
}
