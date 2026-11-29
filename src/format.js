export const fmtPace = (secPerKm) => {
  if (secPerKm == null || !Number.isFinite(secPerKm)) return '–';
  const s = Math.round(secPerKm);
  return `${Math.floor(s / 60)}'${String(s % 60).padStart(2, '0')}"`;
};

export const fmtDuration = (sec) => {
  if (sec == null) return '–';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

export const fmtKm = (m, digits = 2) => (m == null ? '–' : (m / 1000).toFixed(digits));

export const fmtNum = (v, digits = 0) => (v == null || !Number.isFinite(v) ? '–' : v.toFixed(digits));

export const fmtDate = (d) => {
  const w = '日月火水木金土'[d.getDay()];
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日（${w}）${hh}:${mm}`;
};
