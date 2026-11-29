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
const state = { run: null, t: 0, playing: false, rate: 60, metric: 'hr', currentLap: -1 };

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
async function openFit(buffer, name = '') {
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
  state.playing = false;
  state.currentLap = -1;
  document.title = `${fmtDate(run.summary.startTime)} ・ 走行ログ 3D`;

  $('drop').hidden = true;
  $('activity').hidden = false;
  $('colorBy').hidden = false;
  $('lapsBlock').hidden = !run.laps.length;
  $('bottom').hidden = false;
  $('readout').hidden = false;

  renderSummary(run, name);
  renderMetricButtons(run);
  renderLaps(run);
  chart.setData(run.points, theme);
  applyMetric();
  scene.setStartEnd(run.points[0], run.points.at(-1));
  scene.flyToRoute(run.points);
  $('clockEnd').textContent = fmtDuration(run.points.at(-1).t);
  update();

  loadBuildings(run);
}

async function loadBuildings(run) {
  const src = $('bldgSource');
  src.className = '';
  src.textContent = '建物：通過した市区町村を確認中…';
  showStatus('建物データを探しています');
  try {
    const areas = await findAreas(run.points);
    const loaded = await scene.loadBuildings(areas);
    const missing = areas.filter((a) => !a.plateau);
    const names = loaded.map((a) => `${a.plateau.name}（LOD${a.plateau.lod}・${a.plateau.year}）`);
    src.textContent = names.length ? `建物：PLATEAU ${names.join('、')}` : '建物：PLATEAU の対象地域ではありません';
    if (missing.length) {
      const li = document.createElement('li');
      li.className = 'warn';
      li.textContent = `PLATEAU の対象外の地域を ${missing.length} 箇所通っています（建物は表示されません）`;
      src.after(li);
    }
    hideStatus();
  } catch (e) {
    console.error(e);
    src.className = 'warn';
    src.textContent = '建物：データを取得できませんでした';
    hideStatus();
  }
}

function renderSummary(run, name) {
  const s = run.summary;
  $('date').textContent = fmtDate(s.startTime);
  $('device').textContent = [s.device, name].filter(Boolean).join(' ・ ');
  const items = [
    ['距離', fmtKm(s.distance), 'km'],
    ['タイム', fmtDuration(s.timerTime), ''],
    ['平均ペース', fmtPace(s.avgSpeed ? 1000 / s.avgSpeed : null), '/km'],
    ['平均心拍', fmtNum(s.avgHr), 'bpm'],
    ['上昇', fmtNum(s.ascent), 'm'],
    ['平均ピッチ', fmtNum(s.avgCadence), 'spm'],
    ['最大心拍', fmtNum(s.maxHr), 'bpm'],
    ['消費', fmtNum(s.calories), 'kcal'],
  ];
  $('summary').innerHTML = items
    .map(([k, val, u]) => `<div><dt>${k}</dt><dd>${val}${u ? `<small>${u}</small>` : ''}</dd></div>`)
    .join('');
}

function renderMetricButtons(run) {
  const seg = $('metricSeg');
  seg.innerHTML = '';
  for (const [key, m] of Object.entries(METRICS)) {
    if (!domain(run.points, m)) continue;
    const b = document.createElement('button');
    b.type = 'button';
    b.role = 'radio';
    b.textContent = m.label;
    b.dataset.key = key;
    b.addEventListener('click', () => {
      state.metric = key;
      applyMetric();
    });
    seg.append(b);
  }
  if (!seg.querySelector(`[data-key="${state.metric}"]`)) state.metric = seg.firstChild?.dataset.key;
}

function applyMetric() {
  const run = state.run;
  const m = METRICS[state.metric];
  const [lo, hi] = domain(run.points, m);
  for (const b of $('metricSeg').children) b.setAttribute('aria-checked', String(b.dataset.key === state.metric));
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

function renderLaps(run) {
  $('laps').innerHTML = run.laps
    .map(
      (l, i) => `<tr data-i="${i}">
        <td>${l.n}</td>
        <td>${fmtKm(l.distance)}</td>
        <td>${fmtDuration(l.time)}</td>
        <td>${fmtPace(l.avgSpeed ? 1000 / l.avgSpeed : null)}</td>
        <td>${fmtNum(l.avgHr)}</td>
        <td>${fmtNum(l.ascent)}</td>
      </tr>`,
    )
    .join('');
  for (const tr of $('laps').children) {
    tr.addEventListener('click', () => seek(run.laps[Number(tr.dataset.i)].startT + 0.01));
  }
}

/* ---------- 再生 ---------- */
function seek(t) {
  state.t = Math.max(0, Math.min(t, state.run.points.at(-1).t));
  update();
}

function update() {
  const run = state.run;
  if (!run) return;
  const p = sampleAt(run.points, state.t);
  scene.setPosition(p);
  chart.setCursor(p.dist);
  $('rTime').textContent = fmtDuration(p.t);
  $('clockNow').textContent = fmtDuration(p.t);
  $('rDist').textContent = fmtKm(p.dist);
  $('rPace').textContent = fmtPace(p.pace);
  $('rSpeed').textContent = p.speedSmooth ? (p.speedSmooth * 3.6).toFixed(1) : '–';
  $('rHr').textContent = fmtNum(p.hr);
  $('rAlt').textContent = fmtNum(p.alt);
  $('rCad').textContent = fmtNum(p.cadence);
  $('rPow').textContent = fmtNum(p.power);

  let lap = -1;
  run.laps.forEach((l, i) => { if (p.t >= l.startT) lap = i; });
  if (lap !== state.currentLap) {
    state.currentLap = lap;
    for (const tr of $('laps').children) tr.classList.toggle('current', Number(tr.dataset.i) === lap);
  }
}

function setPlaying(on) {
  state.playing = on;
  $('playIcon').setAttribute('d', on ? 'M4 2.5h3v11H4zM9 2.5h3v11H9z' : 'M4 2.5v11l9-5.5z');
  $('play').setAttribute('aria-label', on ? '一時停止' : '再生');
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

/* ---------- 操作 ---------- */
$('play').addEventListener('click', () => state.run && setPlaying(!state.playing));
$('rate').addEventListener('change', (e) => { state.rate = Number(e.target.value); });
$('follow').addEventListener('change', (e) => {
  scene.setFollow(e.target.checked);
  update();
});
$('overview').addEventListener('click', () => {
  $('follow').checked = false;
  scene.setFollow(false);
  state.run && scene.flyToRoute(state.run.points, 1.0);
});

document.addEventListener('keydown', (e) => {
  if (!state.run || e.target.closest('input, select')) return;
  if (e.code === 'Space') { e.preventDefault(); setPlaying(!state.playing); }
  if (e.code === 'ArrowRight') seek(state.t + 30);
  if (e.code === 'ArrowLeft') seek(state.t - 30);
});

$('file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (f) openFit(await f.arrayBuffer(), f.name);
  e.target.value = '';
});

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
  if (f) openFit(await f.arrayBuffer(), f.name);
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
    .then((b) => openFit(b, qs.split('/').pop()))
    .catch((e) => showStatus(`サンプルを開けませんでした：${e.message}`));
}
