// PLATEAU データカタログから、市区町村コード → 建築物 3D Tiles の URL の対応表を作る。
// カタログ本体は 10MB 近くあるため、ブラウザでは使わずにここで小さな JSON にしておく。
import fs from 'node:fs';

const CATALOG = 'https://api.plateau.reearth.io/datacatalog/plateau-datasets';
const out = 'public/data/plateau-bldg.json';

const { datasets } = await (await fetch(CATALOG)).json();

// 市区町村ごとに、LOD ごとのいちばん新しいデータを集める
const byCode = {};
for (const d of datasets) {
  if (d.type_en !== 'bldg' || d.format !== '3D Tiles') continue;
  // 政令市は区ごとにデータがあり、地理院の逆ジオコーダも区のコードを返す
  const code = d.ward_code || d.city_code;
  const name = (d.city || '') + (d.ward || '');
  const year = Number(d.year) || 0;
  // LOD2 は外壁の写真付き、LOD1 は写真なしを優先する
  let key;
  if (d.lod === '2' && d.texture) key = 'lod2';
  else if (d.lod === '1') key = 'lod1';
  else continue;
  const rank = key === 'lod1' && !d.texture ? 1 : 0;
  const slot = (byCode[code] ||= { name });
  const cur = slot[key];
  if (!cur || year > cur.year || (year === cur.year && rank > cur.rank)) slot[key] = { year, rank, url: d.url };
}

// LOD2 のデータには、LOD2 のない建物も LOD1 の箱として入っている（属性 _lod が 1 と 2）。
// その場合は LOD2 のデータだけで街全体がそろうので、LOD2 を使う。入っていなければ LOD1 を使う。
async function lod2HasLod1(url) {
  try {
    const t = await (await fetch(url)).json();
    return t.properties?._lod?.minimum === 1;
  } catch {
    return false;
  }
}

const entries = Object.entries(byCode);
const checks = new Map();
const queue = entries.filter(([, s]) => s.lod2);
await Promise.all(
  Array.from({ length: 8 }, async () => {
    while (queue.length) {
      const [code, s] = queue.shift();
      checks.set(code, await lod2HasLod1(s.lod2.url));
    }
  }),
);

const index = {};
let lod2Count = 0;
for (const [code, s] of entries) {
  if (s.lod2 && checks.get(code)) {
    index[code] = { name: s.name, lod: 2, year: s.lod2.year, url: s.lod2.url };
    lod2Count++;
  } else if (s.lod1) {
    index[code] = { name: s.name, lod: 1, year: s.lod1.year, url: s.lod1.url };
  }
}
const sorted = Object.fromEntries(Object.entries(index).sort(([a], [b]) => a.localeCompare(b)));
fs.writeFileSync(out, JSON.stringify(sorted));
console.log(Object.keys(index).length, 'cities (LOD2:', lod2Count, ') →', out, fs.statSync(out).size, 'bytes');
console.log(index['13112']);
