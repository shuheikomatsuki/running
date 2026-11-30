import { Decoder, Stream } from '@garmin/fitsdk';

const SEMI = 180 / 2 ** 31;

/**
 * FIT ファイルを読み、表示用に整えた走行データを返す。
 * points は位置のある記録だけを時刻順に並べたもの。
 */
export function parseFit(arrayBuffer) {
  const decoder = new Decoder(Stream.fromArrayBuffer(arrayBuffer));
  if (!decoder.isFIT()) throw new Error('FIT ファイルではないようです');
  const { messages, errors } = decoder.read({ convertDateTimesToDates: true });
  if (errors.length) console.warn('FIT decode warnings', errors);

  const records = messages.recordMesgs || [];
  if (!records.length) throw new Error('記録データ（record）が見つかりません');
  const start = records[0].timestamp.getTime();

  const points = [];
  for (const r of records) {
    if (r.positionLat == null || r.positionLong == null) continue;
    const speed = r.enhancedSpeed ?? r.speed ?? null;
    points.push({
      t: (r.timestamp.getTime() - start) / 1000,
      lat: r.positionLat * SEMI,
      lon: r.positionLong * SEMI,
      dist: r.distance ?? null,
      alt: r.enhancedAltitude ?? r.altitude ?? null,
      hr: r.heartRate || null,
      speed,
      // FIT のランニングのケイデンスは片足分なので、一般的な歩/分にするには 2 倍する
      cadence: r.cadence ? r.cadence * 2 + (r.fractionalCadence || 0) * 2 : null,
      power: r.power || null,
    });
  }
  if (points.length < 2) throw new Error('位置情報のある記録がほとんどありません');

  fillDistance(points);
  // GPS 由来の速度はばらつくので、ペースは前後 15 秒の移動平均にする
  const smooth = movingAverage(points.map((p) => p.speed), 15);
  points.forEach((p, i) => {
    p.speedSmooth = smooth[i];
    p.pace = smooth[i] > 0.8 ? 1000 / smooth[i] : null; // 秒/km。ほぼ止まっているときは出さない
  });

  const s = (messages.sessionMesgs || [])[0] || {};
  const device = (messages.fileIdMesgs || [])[0] || {};
  const summary = {
    startTime: s.startTime || records[0].timestamp,
    sport: s.sport,
    distance: s.totalDistance ?? points.at(-1).dist,
    timerTime: s.totalTimerTime ?? points.at(-1).t,
    elapsedTime: s.totalElapsedTime ?? points.at(-1).t,
    avgHr: s.avgHeartRate,
    maxHr: s.maxHeartRate,
    avgSpeed: s.enhancedAvgSpeed ?? s.avgSpeed,
    ascent: s.totalAscent,
    descent: s.totalDescent,
    calories: s.totalCalories,
    avgCadence: s.avgRunningCadence ? s.avgRunningCadence * 2 : null,
    avgPower: s.avgPower,
    device: device.productName || device.manufacturer || '',
  };

  const laps = (messages.lapMesgs || []).map((l, i) => ({
    n: i + 1,
    distance: l.totalDistance,
    time: l.totalTimerTime,
    avgSpeed: l.enhancedAvgSpeed ?? l.avgSpeed,
    avgHr: l.avgHeartRate,
    ascent: l.totalAscent,
    descent: l.totalDescent,
    startT: (l.startTime.getTime() - start) / 1000,
  }));

  // points[].t は最初の記録からの秒数。時刻に戻すときは t0 を足す
  return { points, summary, laps, t0: new Date(start) };
}

function fillDistance(points) {
  // 距離が欠けている記録は、直前の点からの直線距離で補う
  let last = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.dist == null) {
      p.dist = i ? last + haversine(points[i - 1], p) : 0;
    }
    last = p.dist;
  }
}

export function haversine(a, b) {
  const R = 6371008.8;
  const toR = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toR;
  const dLon = (b.lon - a.lon) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function movingAverage(values, half) {
  const out = new Array(values.length);
  let sum = 0;
  let n = 0;
  let lo = 0;
  let hi = -1;
  for (let i = 0; i < values.length; i++) {
    while (hi < Math.min(values.length - 1, i + half)) {
      hi++;
      if (values[hi] != null) { sum += values[hi]; n++; }
    }
    while (lo < i - half) {
      if (values[lo] != null) { sum -= values[lo]; n--; }
      lo++;
    }
    out[i] = n ? sum / n : null;
  }
  return out;
}

/** 時刻 t（秒）における位置と値を、前後の記録から補間して返す */
export function sampleAt(points, t) {
  let lo = 0;
  let hi = points.length - 1;
  if (t <= points[0].t) return { ...points[0], i: 0 };
  if (t >= points[hi].t) return { ...points[hi], i: hi };
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= t) lo = mid; else hi = mid;
  }
  const a = points[lo];
  const b = points[hi];
  const k = (t - a.t) / (b.t - a.t || 1);
  const mix = (x, y) => (x == null || y == null ? x ?? y : x + (y - x) * k);
  return {
    i: lo,
    t,
    lat: mix(a.lat, b.lat),
    lon: mix(a.lon, b.lon),
    dist: mix(a.dist, b.dist),
    alt: mix(a.alt, b.alt),
    hr: k < 0.5 ? a.hr : b.hr,
    pace: mix(a.pace, b.pace),
    speedSmooth: mix(a.speedSmooth, b.speedSmooth),
    cadence: k < 0.5 ? a.cadence : b.cadence,
    power: k < 0.5 ? a.power : b.power,
  };
}

/** 距離（m）に最も近い記録の時刻を返す */
export function timeAtDistance(points, d) {
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].dist <= d) lo = mid; else hi = mid;
  }
  const a = points[lo];
  const b = points[hi];
  const k = (d - a.dist) / (b.dist - a.dist || 1);
  return a.t + (b.t - a.t) * Math.min(1, Math.max(0, k));
}
