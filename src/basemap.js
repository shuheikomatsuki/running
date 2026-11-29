import { WebMercatorTilingScheme, Credit, Event } from 'cesium';
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';

/**
 * 国土地理院のベクトルタイル（地理院地図Vector）から、道路・川・水面・鉄道・建物の外形だけを
 * 自前の配色で描いた背景地図。地図記号や文字のレイヤーは描かない。
 * Cesium の ImageryProvider として使う。
 */

// Cesium は地図画像を上下反転した状態で読み込む前提なので、自前で作った画像も反転して渡す。
// 反転しないとタイルごとに上下が逆になり、道路がコースから外れた位置に描かれる。
const finish = (canvas) => createImageBitmap(canvas, { imageOrientation: 'flipY' });

const URL = 'https://cyberjapandata.gsi.go.jp/xyz/experimental_bvmap/{z}/{x}/{y}.pbf';
const DATA_MAX = 16; // ベクトルタイルがあるのはズーム 16 まで
const DATA_MIN = 5;
const SIZE = 512;

const cache = new Map();
function fetchTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (!cache.has(key)) {
    const url = URL.replace('{z}', z).replace('{x}', x).replace('{y}', y);
    cache.set(
      key,
      fetch(url)
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .then((buf) => (buf ? new VectorTile(new Pbf(buf)) : null))
        .catch(() => null),
    );
    if (cache.size > 300) cache.delete(cache.keys().next().value);
  }
  return cache.get(key);
}

// 道路の幅員区分（rnkWidth）ごとの実際の幅の目安（m）
const ROAD_WIDTH_M = [2.5, 4, 8, 15, 22];

export class GsiVectorBasemap {
  constructor(theme) {
    this.c = theme.map;
    this.tilingScheme = new WebMercatorTilingScheme();
    this.rectangle = this.tilingScheme.rectangle;
    this.tileWidth = SIZE;
    this.tileHeight = SIZE;
    this.minimumLevel = 0;
    this.maximumLevel = 19;
    this.tileDiscardPolicy = undefined;
    this.errorEvent = new Event();
    this.credit = new Credit('地図: 国土地理院ベクトルタイル');
    this.proxy = undefined;
    this.hasAlphaChannel = false;
  }

  getTileCredits() {
    return undefined;
  }

  pickFeatures() {
    return undefined;
  }

  async requestImage(x, y, level) {
    const canvas = new OffscreenCanvas(SIZE, SIZE);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = this.c.land;
    ctx.fillRect(0, 0, SIZE, SIZE);
    if (level < DATA_MIN) return finish(canvas);

    // ズーム 16 より細かいときは、ズーム 16 のタイルを拡大して一部を描く
    const z = Math.min(level, DATA_MAX);
    const k = 2 ** (level - z);
    const tx = Math.floor(x / k);
    const ty = Math.floor(y / k);
    const tile = await fetchTile(z, tx, ty);
    if (!tile) return finish(canvas);

    // 1px あたりの実距離（m）。線の太さを実際の幅に合わせるのに使う
    const n = 2 ** level;
    const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n)));
    const mpp = (40075016.7 * Math.cos(latRad)) / (n * SIZE);

    const scale = k; // タイル座標 → 描画座標の拡大率
    const ox = (x - tx * k) * SIZE;
    const oy = (y - ty * k) * SIZE;
    const project = (layer) => {
      const s = (SIZE * scale) / layer.extent;
      return (p) => [p.x * s - ox, p.y * s - oy];
    };

    const draw = (layerName, filter, paint) => {
      const layer = tile.layers[layerName];
      if (!layer) return;
      const P = project(layer);
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i);
        if (filter && !filter(f)) continue;
        ctx.beginPath();
        for (const ring of f.loadGeometry()) {
          ring.forEach((pt, j) => {
            const [px, py] = P(pt);
            if (j === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
          });
          if (f.type === 3) ctx.closePath();
        }
        paint(f);
      }
    };

    const c = this.c;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // 水面
    ctx.fillStyle = c.water;
    draw('waterarea', null, () => ctx.fill());
    // 川の中心線
    ctx.strokeStyle = c.water;
    draw('river', null, () => {
      ctx.lineWidth = Math.max(1, 3 / mpp);
      ctx.stroke();
    });

    // 建物の外形（PLATEAU がない地域でも街の密度がわかるように薄く描く）
    if (level >= 14) {
      ctx.fillStyle = c.building;
      draw('building', (f) => f.type === 3, () => ctx.fill());
    }

    // 道路：外側の縁取り → 中の白、の順に描いて道らしく見せる
    const roads = [];
    const roadLayer = tile.layers.road;
    if (roadLayer) {
      for (let i = 0; i < roadLayer.length; i++) {
        const f = roadLayer.feature(i);
        if (f.type !== 2) continue;
        const w = ROAD_WIDTH_M[f.properties.rnkWidth] ?? 3;
        const major = f.properties.rdCtg === 0 || f.properties.rdCtg === 1 || f.properties.rdCtg === 3;
        roads.push({ f, w: major ? Math.max(w, 10) : w });
      }
      roads.sort((a, b) => a.w - b.w);
      const P = project(roadLayer);
      const path = (f) => {
        ctx.beginPath();
        for (const line of f.loadGeometry()) {
          line.forEach((pt, j) => {
            const [px, py] = P(pt);
            if (j === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
          });
        }
      };
      const minPx = level >= 15 ? 1.2 : 0.8;
      ctx.strokeStyle = c.roadEdge;
      for (const r of roads) {
        path(r.f);
        ctx.lineWidth = Math.max(minPx, r.w / mpp) + 1.6;
        ctx.stroke();
      }
      ctx.strokeStyle = c.road;
      for (const r of roads) {
        path(r.f);
        ctx.lineWidth = Math.max(minPx * 0.6, r.w / mpp);
        ctx.stroke();
      }
    }

    // 鉄道
    ctx.strokeStyle = c.rail;
    draw('railway', (f) => f.type === 2, () => {
      ctx.lineWidth = Math.max(1, 1.5 / mpp);
      ctx.stroke();
    });

    return finish(canvas);
  }
}
