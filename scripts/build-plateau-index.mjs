// PLATEAU データカタログから、市区町村コード → 建築物 3D Tiles の URL の対応表を作る。
// カタログ本体は 10MB 近くあるため、ブラウザでは使わずにここで小さな JSON にしておく。
import fs from 'node:fs';

const CATALOG = 'https://api.plateau.reearth.io/datacatalog/plateau-datasets';
const out = 'public/data/plateau-bldg.json';

const { datasets } = await (await fetch(CATALOG)).json();
const index = {};
for (const d of datasets) {
  if (d.type_en !== 'bldg' || d.format !== '3D Tiles') continue;
  // 政令市は区ごとにデータがあり、地理院の逆ジオコーダも区のコードを返す
  const code = d.ward_code || d.city_code;
  const name = (d.city || '') + (d.ward || '');
  // LOD1 を使う。LOD2（屋根の形まである詳細モデル）は主要な建物にしかないため、
  // 住宅街では LOD2 だけだと建物がまばらになる。LOD1 は全建物を高さ付きの箱で持っている。
  const rank = d.lod === '1' ? (d.texture ? 2 : 3) : 0;
  if (!rank) continue;
  const cur = index[code];
  const year = Number(d.year) || 0;
  if (!cur || rank > cur.rank || (rank === cur.rank && year > cur.year)) {
    index[code] = { name, lod: Number(d.lod), year, rank, url: d.url };
  }
}
for (const v of Object.values(index)) delete v.rank;
fs.writeFileSync(out, JSON.stringify(index));
console.log(Object.keys(index).length, 'cities →', out, fs.statSync(out).size, 'bytes');
console.log(index['13112']);
