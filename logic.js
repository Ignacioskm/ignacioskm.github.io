/* Lógica de puntaje para nadar en Playa Los Lilenes (Concón).
   Funciones puras: sin DOM, para poder probarlas aparte. */
(function (root) {
  'use strict';

  // interpolación lineal por tramos, con tope en los extremos
  function pw(x, pts) {
    if (x <= pts[0][0]) return pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      if (x <= pts[i][0]) {
        const a = pts[i - 1], b = pts[i];
        return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]);
      }
    }
    return pts[pts.length - 1][1];
  }
  const mean = (a) => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // Valores por defecto si no hay día de referencia disponible
  const DEFAULT_BASE = { wave: 1.4, period: 11, energy: 1.4 * 1.4 * 11, wind: 18, gust: 28, sst: 14, date: null, isDefault: true };

  const LEVELS = [
    { min: 72, key: 'good', label: 'Bueno para nadar' },
    { min: 52, key: 'careful', label: 'Con precaución' },
    { min: 32, key: 'poor', label: 'Mejor no meterse' },
    { min: -Infinity, key: 'no', label: 'No nadar' }
  ];
  const levelOf = (score) => LEVELS.find((l) => score >= l.min);

  // Une la respuesta de la API marina con la del clima, por hora.
  function join(marine, weather) {
    const m = marine.hourly, w = weather.hourly;
    const wi = new Map(w.time.map((t, i) => [t, i]));
    const g = (o, k, i) => (o && o[k] && o[k][i] != null ? o[k][i] : null);
    return m.time.map((t, i) => {
      const j = wi.has(t) ? wi.get(t) : null;
      return {
        t, date: t.slice(0, 10), hour: +t.slice(11, 13),
        wave: g(m, 'wave_height', i), period: g(m, 'wave_period', i), waveDir: g(m, 'wave_direction', i),
        swell: g(m, 'swell_wave_height', i), swellPeriod: g(m, 'swell_wave_period', i), swellDir: g(m, 'swell_wave_direction', i),
        windWave: g(m, 'wind_wave_height', i), sst: g(m, 'sea_surface_temperature', i), sea: g(m, 'sea_level_height_msl', i),
        wind: j == null ? null : g(w, 'wind_speed_10m', j), gust: j == null ? null : g(w, 'wind_gusts_10m', j),
        windDir: j == null ? null : g(w, 'wind_direction_10m', j), temp: j == null ? null : g(w, 'temperature_2m', j),
        rain: j == null ? null : g(w, 'precipitation_probability', j), cloud: j == null ? null : g(w, 'cloud_cover', j)
      };
    });
  }

  // Condiciones promedio (10 a 19 h) del día que tú consideras "tranquilo".
  function baselineFrom(hours, date) {
    const hs = hours.filter((h) => h.date === date && h.hour >= 10 && h.hour <= 19 && h.wave != null && h.period != null);
    if (hs.length < 5) return null;
    const energy = mean(hs.map((h) => h.wave * h.wave * h.period));
    return {
      date,
      wave: mean(hs.map((h) => h.wave)),
      period: mean(hs.map((h) => h.period)),
      // se acota para que un día de referencia excepcionalmente liso o excepcionalmente grande no distorsione todo
      energy: clamp(energy, 9, 40),
      wind: mean(hs.filter((h) => h.wind != null).map((h) => h.wind)) ?? DEFAULT_BASE.wind,
      gust: mean(hs.filter((h) => h.gust != null).map((h) => h.gust)) ?? DEFAULT_BASE.gust,
      sst: mean(hs.filter((h) => h.sst != null).map((h) => h.sst)) ?? DEFAULT_BASE.sst,
      isDefault: false
    };
  }

  // Puntaje 0-100 de una hora. k = exigencia (1.3 principiante, 1 normal, 0.8 experimentado)
  function scoreHour(r, base, k) {
    k = k || 1;
    const flags = [];
    let waveP = 0, ratio = null;
    if (r.wave != null) {
      const per = r.period != null ? r.period : base.period;
      ratio = (r.wave * r.wave * per) / base.energy;
      waveP = pw(ratio, [[1.15, 0], [1.5, 25], [2.2, 55], [3.5, 80]]);
    }
    const windP = r.wind != null ? pw(r.wind, [[15, 0], [25, 15], [35, 40], [45, 65]]) : 0;
    const gustP = r.gust != null ? pw(r.gust, [[25, 0], [35, 10], [45, 30], [60, 55]]) : 0;
    const wp = Math.min(70, windP + 0.5 * gustP);
    const sstP = r.sst != null ? pw(r.sst, [[12, 10], [14, 5], [16, 0]]) : 0;
    let s = 100 - k * (waveP + wp) - sstP;

    // topes absolutos de seguridad, independientes del día de referencia
    if (r.wave != null && r.wave >= 3.0) { s = Math.min(s, 25); flags.push('olas'); }
    else if (r.wave != null && r.wave >= 2.2) { s = Math.min(s, 45); }
    if (r.swell != null && r.swellPeriod != null && r.swell >= 2.5 && r.swellPeriod >= 13) { s = Math.min(s, 35); flags.push('marejada'); }
    if (r.period != null && r.wave != null && r.period >= 15 && r.wave >= 1.8) { s = Math.min(s, 55); flags.push('largo'); }
    if (r.gust != null && r.gust >= 55) { s = Math.min(s, 30); flags.push('viento'); }
    s = clamp(Math.round(s), 0, 100);
    return { score: s, level: levelOf(s), flags, ratio, waveP, wp };
  }

  // Máximos y mínimos de marea (aprox.) de un día, a partir de la serie horaria completa.
  function tides(hours, date) {
    const out = [];
    for (let i = 1; i < hours.length - 1; i++) {
      const h = hours[i];
      if (h.date !== date || h.sea == null || hours[i - 1].sea == null || hours[i + 1].sea == null) continue;
      if (h.sea > hours[i - 1].sea && h.sea >= hours[i + 1].sea) out.push({ type: 'alta', hour: h.hour, v: h.sea });
      else if (h.sea < hours[i - 1].sea && h.sea <= hours[i + 1].sea) out.push({ type: 'baja', hour: h.hour, v: h.sea });
    }
    return out;
  }

  // Análisis de un día completo
  function analyzeDay(hours, date, base, k) {
    const dayHours = hours.filter((h) => h.date === date);
    const scored = dayHours.map((h) => ({ h, s: scoreHour(h, base, k) }));
    const daylight = scored.filter((x) => x.h.hour >= 10 && x.h.hour <= 19);
    if (!daylight.length) return null;

    // mejor ventana de 3 horas seguidas
    let best = null;
    for (let i = 0; i + 2 < daylight.length; i++) {
      const avg = mean([daylight[i].s.score, daylight[i + 1].s.score, daylight[i + 2].s.score]);
      if (!best || avg > best.avg) best = { from: daylight[i].h.hour, to: daylight[i + 2].h.hour + 1, avg: Math.round(avg) };
    }
    if (!best) best = { from: daylight[0].h.hour, to: daylight[daylight.length - 1].h.hour + 1, avg: Math.round(mean(daylight.map((x) => x.s.score))) };

    const num = (f) => daylight.map((x) => x.h[f]).filter((v) => v != null);
    const am = daylight.filter((x) => x.h.hour <= 13), pm = daylight.filter((x) => x.h.hour >= 15);
    const flags = Array.from(new Set(daylight.flatMap((x) => x.s.flags)));
    const ratios = daylight.map((x) => x.s.ratio).filter((v) => v != null);
    return {
      date, scored, daylight, best,
      dayMean: Math.round(mean(daylight.map((x) => x.s.score))),
      level: levelOf(best.avg),
      flags,
      wave: mean(num('wave')), period: mean(num('period')), swell: mean(num('swell')), swellPeriod: mean(num('swellPeriod')),
      windWave: mean(num('windWave')), sst: mean(num('sst')),
      wind: mean(num('wind')), gust: mean(num('gust')), maxGust: Math.max(...num('gust'), 0),
      windDir: mean(pm.map((x) => x.h.windDir).filter((v) => v != null)),
      windAm: mean(am.map((x) => x.h.wind).filter((v) => v != null)),
      windPm: mean(pm.map((x) => x.h.wind).filter((v) => v != null)),
      ratio: mean(ratios),
      temp: Math.max(...num('temp'), -Infinity),
      rain: Math.max(...num('rain'), 0),
      tides: tides(hours, date)
    };
  }

  const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
  const dirName = (d) => (d == null || isNaN(d) ? '' : DIRS[Math.round(((d % 360) + 360) % 360 / 45) % 8]);

  // Explicación en lenguaje simple
  function explain(d, base) {
    const out = [];
    const f1 = (v) => (v == null ? '?' : v.toFixed(1).replace('.', ','));
    const f0 = (v) => (v == null ? '?' : Math.round(v));

    // olas
    let t = `Olas de unos ${f1(d.wave)} m que llegan cada ${f0(d.period)} segundos.`;
    if (d.ratio != null) {
      const r = d.ratio;
      const rr = r.toFixed(1).replace('.', ',');
      if (r <= 1.15) t += ' Igual o más suaves que tu día de referencia.';
      else if (r <= 1.5) t += ` Algo más fuertes que tu día de referencia (${rr} veces su energía).`;
      else if (r <= 2.2) t += ` Claramente más fuertes que tu día de referencia (${rr} veces su energía): ojo con la rompiente y las corrientes.`;
      else t += ` Mucho más fuertes que el día que te pareció tranquilo (${rr} veces su energía).`;
    }
    out.push({ icon: '🌊', text: t });

    if (d.period >= 14) out.push({ icon: '⏱️', text: 'Las olas vienen muy espaciadas (14 s o más): es mar de fondo que viene de lejos. Llegan con más fuerza de lo que su altura sugiere, vienen en series que revientan más grande de lo esperado y favorecen las corrientes de retorno (esas que te arrastran mar adentro).' });
    else if (d.period != null && d.period < 8) out.push({ icon: '⏱️', text: 'Olas muy seguidas y cortas (menos de 8 s): mar picado, de viento local. Incómodo, pero con poca fuerza de fondo.' });

    if (d.windWave != null && d.wave) {
      const share = d.windWave / d.wave;
      if (share > 0.7) out.push({ icon: '💨', text: 'Casi todo el oleaje es “mar de viento”: depende de que el viento siga soplando, y cambia rápido durante el día.' });
    }

    // viento
    const dn = dirName(d.windDir);
    let w = `Viento promedio de ${f0(d.wind)} km/h con ráfagas de hasta ${f0(d.maxGust)} km/h`;
    if (dn) w += `, por la tarde desde el ${dn}`;
    w += '.';
    if (d.windDir != null) {
      const dd = d.windDir;
      if (dd >= 150 && dd <= 260) w += ' Es viento del sur/suroeste (la “virazón” típica del verano): pica el mar y se levanta en la tarde.';
      else if (dd >= 30 && dd <= 120) w += ' Viene de tierra (terral): deja el agua lisa, pero empuja hacia afuera; no te alejes con flotadores.';
      else if (dd >= 300 || dd < 30) w += ' Viento del norte: a veces avisa un cambio de tiempo.';
    }
    out.push({ icon: '🌬️', text: w });
    if (d.windAm != null && d.windPm != null && d.windPm - d.windAm >= 8) out.push({ icon: '🕙', text: `El viento sube de ${f0(d.windAm)} km/h en la mañana a ${f0(d.windPm)} km/h en la tarde: conviene nadar temprano.` });

    // agua
    if (d.sst != null) {
      let a = `Agua a ${f1(d.sst)} °C`;
      if (d.sst < 14) a += ': muy fría (efecto de la corriente de Humboldt). Entra de a poco y no te quedes demasiado rato.';
      else if (d.sst < 16) a += ': fresca, normal para la zona.';
      else a += ': agradable para la zona.';
      out.push({ icon: '🌡️', text: a });
    }

    if (d.flags.includes('marejada')) out.push({ icon: '🚨', text: 'Hay indicios de marejada (oleaje alto y de periodo largo). Revisa los avisos oficiales de la Armada (SHOA) antes de ir.' });
    if (d.flags.includes('olas') && !d.flags.includes('marejada')) out.push({ icon: '🚨', text: 'Oleaje alto en el modelo (3 m o más): no es día de nado.' });
    return out;
  }

  const api = { pw, mean, DEFAULT_BASE, LEVELS, levelOf, join, baselineFrom, scoreHour, analyzeDay, tides, explain, dirName };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Lilenes = api;
})(typeof window !== 'undefined' ? window : this);
