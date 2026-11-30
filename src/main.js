import { parseFit, sampleAt, timeAtDistance } from './fit.js';
import { loadGeoid, findAreas } from './geo.js';
import { RunScene } from './scene.js';
import { TrackChart } from './chart.js';
import { fmtPace, fmtDuration, fmtKm, fmtNum, fmtDate } from './format.js';

const $ = (id) => document.getElementById(id);
const css = getComputedStyle(document.documentElement);
const v = (name) => css.getPropertyValue(name).trim();
const theme = {
  paper: v('--paper'),
  sky: v('--sky'),
  ink: v('--ink'),
  muted: v('--muted'),
  rule: v('--rule'),
  accent: v('--accent'),
  fill: v('--fill'),
  building: v('--building'),
  map: {
    land: v('--map-land'),
    water: v('--map-water'),
    road: v('--map-road'),
    roadEdge: v('--map-road-edge'),
    rail: v('--map-rail'),
    building: v('--map-building'),
  },
  ramp: [0, 1, 2, 3, 4].map((i) => v(`--ramp-${i}`)),
  fontUi: v('--font-ui'),
  fontNum: v('--font-num'),
};

/* ---------- 色分けの指標 ---------- */
const METRICS = {
  hr: { label: '心拍', get: (p) => p.hr, fmt: (x) => `${Math.round(x)}`, unit: 'bpm' },
  pace: { label: 'ペース', get: (p) => p.pace, fmt: fmtPace, unit: '/km', invert: true },
  alt: { label: '標高', get: (p) => p.alt, fmt: (x) => `${Math.round(x)}`, unit: 'm' },
  cadence: { label: 'ピッチ', get: (p) => p.cadence, fmt: (x) => `${Math.round(x)}`, unit: 'spm' },
  power: { label: 'パワー', get: (p) => p.power, fmt: (x) => `${Math.round(x)}`, unit: 'W' },
};

function domain(points, m) {
  const vs = points.map(m.get).filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!vs.length) return null;
  const q = (k) => vs[Math.floor(k * (vs.length - 1))];
  return [q(0.05), q(0.95)];
}

function hexToRgb(h) {
  const n = parseInt(h.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const rampRgb = theme.ramp.map(hexToRgb);
function rampColor(k) {
  const x = Math.min(1, Math.max(0, k)) * (rampRgb.length - 1);
  const i = Math.min(rampRgb.length - 2, Math.floor(x));
  const f = x - i;
  const c = rampRgb[i].map((a, j) => Math.round(a + (rampRgb[i + 1][j] - a) * f));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

/* ---------- 状態 ---------- */
const state = { run: null, t: 0, touched: false, playing: false, rate: 60, metric: 'hr', currentLap: -1 };

const scene = new RunScene($('map'), theme);
if (import.meta.env.DEV) {
  window.__scene = scene; // 開発時の確認用
  import('cesium').then((m) => { window.Cesium = m; });
}
const chart = new TrackChart($('chart'), {
  onSeek: (d) => seek(timeAtDistance(state.run.points, d)),
  onHover: (d) => {
    if (!state.run) return;
    scene.setHover(d == null ? null : sampleAt(state.run.points, timeAtDistance(state.run.points, d)));
  },
});
const geoidReady = loadGeoid();

/* ---------- 読み込み ---------- */
async function openFit(buffer) {
  let run;
  try {
    run = parseFit(buffer);
  } catch (e) {
    showStatus(`読み込めませんでした：${e.message}`);
    return;
  }
  await geoidReady;
  state.run = run;
  state.t = 0;
  state.touched = false;
  state.playing = false;
  state.currentLap = -1;
  setPlaying(false);

  $('drop').hidden = true;
  $('key').hidden = false;
  $('panel').hidden = false;
  applyUi();

  renderCaption(run);
  renderMetricButtons(run);
  renderLaps(run);
  chart.setData(run.points, theme);
  applyMetric();
  scene.setStartEnd(run.points[0], run.points.at(-1));
  // 狭い画面ではコース全体が小さく、注記どうしが重なるので出さない
  scene.setNotes(window.innerWidth >= 760 ? findMoments(run) : []);
  scene.flyToRoute(run.points);
  update();

  loadAreas(run);
}

async function loadAreas(run) {
  showStatus('建物データを探しています…');
  try {
    const { areas, places } = await findAreas(run.points);
    if (state.run !== run) return;
    const route = describeRoute(places, run);
    if (route) {
      $('where').textContent = route;
      document.title = `${route}・走行ログ 3D`;
    }
    const loaded = await scene.loadBuildings(areas);
    const names = loaded.map((a) => a.plateau.name).join('・');
    const missing = areas.filter((a) => !a.plateau).length;
    let credit = '地図・地形 国土地理院';
    if (names) credit += `　建物 PLATEAU（国土交通省）${names}`;
    if (missing) credit += `　※ PLATEAU の対象外の地域では建物を表示していません`;
    $('credit').textContent = credit;
  } catch (e) {
    console.error(e);
  }
  hideStatus();
}

/** スタート・折り返し（スタートから一番遠い点）・ゴールの町名で、どこを走ったかを書く */
function describeRoute(places, run) {
  if (!places.length) return null;
  const near = (d) => places.reduce((a, b) => (Math.abs(b.dist - d) < Math.abs(a.dist - d) ? b : a)).name;
  const p0 = run.points[0];
  let far = p0;
  let best = 0;
  for (const p of run.points) {
    const d = (p.lat - p0.lat) ** 2 + ((p.lon - p0.lon) * Math.cos((p0.lat * Math.PI) / 180)) ** 2;
    if (d > best) { best = d; far = p; }
  }
  const names = [near(0), near(far.dist), near(run.points.at(-1).dist)];
  const uniq = names.filter((n, i) => n !== names[i - 1]);
  return uniq.join(' → ');
}

function timeOfDay(d) {
  const h = d.getHours();
  if (h < 5) return '深夜';
  if (h < 10) return '朝';
  if (h < 16) return '昼';
  if (h < 19) return '夕方';
  return '夜';
}

function renderCaption(run) {
  const s = run.summary;
  const d = s.startTime;
  const w = '日月火水木金土'[d.getDay()];
  $('when').textContent = `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日（${w}）${timeOfDay(d)}のラン`;
  $('where').textContent = `${fmtKm(s.distance)} km のラン`;
  document.title = `${fmtDate(d)}・走行ログ 3D`;
  const parts = [
    `<b>${fmtKm(s.distance)}</b> km`,
    `<b>${fmtDuration(s.timerTime)}</b>`,
    `平均 ${fmtPace(s.avgSpeed ? 1000 / s.avgSpeed : null)}/km`,
  ];
  if (s.avgHr) parts.push(`心拍 ${fmtNum(s.avgHr)}`);
  if (s.ascent) parts.push(`上昇 ${fmtNum(s.ascent)} m`);
  $('facts').innerHTML = parts.map((x) => `<span>${x}</span>`).join('');
}

/** 地図に書き込む「このランの出来事」：最高心拍の地点と、いちばん速かった 1km */
function findMoments(run) {
  const notes = [];
  let top = null;
  for (const p of run.points) if (p.hr && (!top || p.hr > top.hr)) top = p;
  if (top) notes.push({ lat: top.lat, lon: top.lon, text: `心拍 ${top.hr}` });
  const fast = fastestLap(run);
  if (fast) {
    const mid = sampleAt(run.points, fast.startT + fast.time / 2);
    notes.push({ lat: mid.lat, lon: mid.lon, text: `最速ラップ ${fmtPace(1000 / fast.avgSpeed)}` });
  }
  return notes;
}

function fastestLap(run) {
  const full = run.laps.filter((l) => l.distance >= 900 && l.avgSpeed);
  return full.length ? full.reduce((a, b) => (b.avgSpeed > a.avgSpeed ? b : a)) : null;
}

function renderMetricButtons(run) {
  const box = $('metrics');
  box.innerHTML = '';
  for (const [key, m] of Object.entries(METRICS)) {
    if (!domain(run.points, m)) continue;
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = m.label;
    b.dataset.key = key;
    b.addEventListener('click', () => {
      state.metric = key;
      applyMetric();
    });
    box.append(b);
  }
  if (!box.querySelector(`[data-key="${state.metric}"]`)) state.metric = box.firstChild?.dataset.key;
}

function applyMetric() {
  const run = state.run;
  const m = METRICS[state.metric];
  const [lo, hi] = domain(run.points, m);
  for (const b of $('metrics').children) b.setAttribute('aria-pressed', String(b.dataset.key === state.metric));
  const k = (x) => (x == null ? null : (x - lo) / (hi - lo || 1));
  scene.setRoute(run.points, (p) => {
    const kk = k(m.get(p));
    if (kk == null) return theme.muted;
    return rampColor(m.invert ? 1 - kk : kk);
  });
  // 凡例は「薄い → 濃い」の向きで、値の小さい方 / 大きい方を出す
  $('legendLo').textContent = `${m.fmt(m.invert ? hi : lo)}`;
  $('legendHi').textContent = `${m.fmt(m.invert ? lo : hi)} ${m.unit}`;
}

/** ラップは表ではなく棒で見せる。幅が距離、高さが速さ。数字は最速ラップにだけ添える */
function renderLaps(run) {
  const box = $('laps');
  box.innerHTML = '';
  $('laps').parentElement.hidden = !run.laps.length;
  if (!run.laps.length) return;
  const speeds = run.laps.map((l) => l.avgSpeed || 0);
  const lo = Math.min(...speeds) * 0.92;
  const hi = Math.max(...speeds);
  const fast = fastestLap(run);
  run.laps.forEach((l, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.style.flexGrow = String(l.distance || 1);
    b.style.height = `${18 + 82 * (((l.avgSpeed || lo) - lo) / (hi - lo || 1))}%`;
    const pace = fmtPace(l.avgSpeed ? 1000 / l.avgSpeed : null);
    b.title = `${l.n}　${fmtKm(l.distance)} km　${pace}/km　心拍 ${fmtNum(l.avgHr)}`;
    b.setAttribute('aria-label', b.title);
    if (l === fast) b.innerHTML = `<span class="tag">${pace}</span>`;
    b.dataset.i = i;
    b.addEventListener('click', () => {
      state.touched = true;
      seek(l.startT + 0.01);
    });
    box.append(b);
  });
}

/* ---------- 再生 ---------- */
function seek(t) {
  state.touched = true;
  state.currentLap = -2;
  state.t = Math.max(0, Math.min(t, state.run.points.at(-1).t));
  update();
}

function update() {
  const run = state.run;
  if (!run) return;
  const p = sampleAt(run.points, state.t);
  scene.setPosition(p);
  // 影は、その時刻の太陽の位置で落とす
  scene.setTime(new Date(run.t0.getTime() + p.t * 1000));
  // 一度も動かしていないうちは、グラフに現在位置の線を出さない（左端に線が貼りついて見えるため）
  chart.setCursor(state.touched ? p.dist : null);
  const unit = (v, u) => `<b>${v}</b><span>${u}</span>`;
  const items = [
    `<b>${fmtDuration(p.t)}</b>`,
    unit(fmtKm(p.dist), 'km'),
    unit(fmtPace(p.pace), '/km'),
  ];
  if (p.hr) items.push(unit(fmtNum(p.hr), 'bpm'));
  if (p.alt != null) items.push(unit(fmtNum(p.alt), 'm'));
  $('now').innerHTML = items.join('　');

  let lap = -1;
  run.laps.forEach((l, i) => { if (p.t >= l.startT) lap = i; });
  if (lap !== state.currentLap) {
    state.currentLap = lap;
    for (const b of $('laps').children) b.classList.toggle('current', state.touched && Number(b.dataset.i) === lap);
  }
}

function setPlaying(on) {
  state.playing = on;
  $('play').textContent = on ? '停止' : '再生';
  if (!state.run) return;
  if (on) {
    state.touched = true;
    state.currentLap = -2; // ラップの表示を更新させる
  }
  if (on && state.t >= state.run.points.at(-1).t) state.t = 0;
  if (on) requestAnimationFrame(tick);
}

let last = 0;
function tick(now) {
  if (!state.playing) { last = 0; return; }
  if (last) {
    state.t += ((now - last) / 1000) * state.rate;
    if (state.t >= state.run.points.at(-1).t) {
      state.t = state.run.points.at(-1).t;
      update();
      setPlaying(false);
      return;
    }
    update();
  }
  last = now;
  requestAnimationFrame(tick);
}

/* ---------- 見出しとグラフの表示・非表示 ---------- */
const UI_KEY = 'run3d.ui';
const ui = { caption: true, chart: true };
try {
  Object.assign(ui, JSON.parse(localStorage.getItem(UI_KEY) || '{}'));
} catch {
  /* 保存できない環境でも表示は既定のまま */
}

function applyUi() {
  // ファイルを開く前は案内として見出しを必ず出す
  $('caption').hidden = !!state.run && !ui.caption;
  $('toggleCaption').hidden = !state.run;
  $('toggleCaption').textContent = ui.caption ? '見出しを隠す' : '見出しを表示';
  $('panel').classList.toggle('compact', !ui.chart);
  $('toggleChart').textContent = ui.chart ? 'グラフを隠す' : 'グラフを表示';
  try {
    localStorage.setItem(UI_KEY, JSON.stringify(ui));
  } catch {
    /* 同上 */
  }
  // 地図の高さが変わるので描き直す
  requestAnimationFrame(() => scene.requestRender());
}

$('toggleCaption').addEventListener('click', () => {
  ui.caption = !ui.caption;
  applyUi();
});
$('toggleChart').addEventListener('click', () => {
  ui.chart = !ui.chart;
  applyUi();
});

/* ---------- 操作 ---------- */
const RATES = [30, 60, 120, 300];
$('play').addEventListener('click', () => state.run && setPlaying(!state.playing));
$('rate').addEventListener('click', () => {
  state.rate = RATES[(RATES.indexOf(state.rate) + 1) % RATES.length];
  $('rate').textContent = `${state.rate}倍`;
});
$('follow').addEventListener('click', () => {
  const on = $('follow').getAttribute('aria-pressed') !== 'true';
  $('follow').setAttribute('aria-pressed', String(on));
  scene.setFollow(on);
  update();
});
$('overview').addEventListener('click', () => {
  $('follow').setAttribute('aria-pressed', 'false');
  scene.setFollow(false);
  state.run && scene.flyToRoute(state.run.points, 1.0);
});

document.addEventListener('keydown', (e) => {
  if (!state.run || e.target.closest('input, select, button')) return;
  if (e.code === 'Space') { e.preventDefault(); setPlaying(!state.playing); }
  if (e.code === 'ArrowRight') seek(state.t + 30);
  if (e.code === 'ArrowLeft') seek(state.t - 30);
  // H で見出しとグラフをまとめて隠す / 戻す
  if (e.code === 'KeyH') {
    const show = !(ui.caption || ui.chart);
    ui.caption = show;
    ui.chart = show;
    applyUi();
  }
});

for (const id of ['file', 'file2']) {
  $(id).addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (f) openFit(await f.arrayBuffer());
    e.target.value = '';
  });
}

const drop = $('drop');
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  drop.hidden = false;
  drop.classList.add('over');
});
window.addEventListener('dragleave', (e) => {
  if (e.relatedTarget) return;
  drop.classList.remove('over');
  if (state.run) drop.hidden = true;
});
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const f = e.dataTransfer.files[0];
  if (f) openFit(await f.arrayBuffer());
  else if (state.run) drop.hidden = true;
});

function showStatus(text) {
  $('status').textContent = text;
  $('status').hidden = false;
}
function hideStatus() {
  $('status').hidden = true;
}

// 開発用：?fit=/local/sample.fit のように指定すると自動で開く
const qs = new URLSearchParams(location.search).get('fit');
if (qs) {
  fetch(qs)
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(r.status))))
    .then((b) => openFit(b))
    .catch((e) => showStatus(`サンプルを開けませんでした：${e.message}`));
}
