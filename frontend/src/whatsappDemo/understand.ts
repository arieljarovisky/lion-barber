import type { DemoBarber, DemoService } from './types';

export type DayPeriod = 'mañana' | 'mediodía' | 'tarde' | 'noche';

export interface Understood {
  /** Servicios que coinciden con lo escrito. Más de uno = hay que preguntar cuál. */
  services: DemoService[];
  /** `null` = el cliente dijo que le da igual. */
  barber?: DemoBarber | null;
  date?: string;
  time?: string;
  period?: DayPeriod;
}

const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const MONTHS = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];
const IGNORED_WORDS = new Set(['de', 'del', 'a', 'al', 'la', 'el', 'los', 'las', 'con', 'y', 'para', 'por']);
const SYNONYMS: Record<string, string> = {
  nene: 'nino', nena: 'nino', hijo: 'nino', hija: 'nino', chico: 'nino',
  pelo: 'cabello', cortarme: 'corte', cortar: 'corte', pelado: 'rapado', rapar: 'rapado', raparme: 'rapado',
  afeitar: 'afeitado', afeitarme: 'afeitado', ceja: 'ceja',
};

export function normalize(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/\s+/g, ' ').trim();
}

function words(text: string): string[] {
  return (normalize(text).match(/[a-z]+/g) ?? [])
    .filter((w) => w.length > 2 && !IGNORED_WORDS.has(w))
    .map((w) => (w.length > 4 ? w.replace(/s$/, '') : w))
    .map((w) => SYNONYMS[w] ?? w);
}

export function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function weekdayOf(ymd: string): number {
  return new Date(`${ymd}T12:00:00Z`).getUTCDay();
}

/** Próxima fecha con ese día y mes (o ese día, si no se dijo el mes). */
function nextDate(today: string, day: number, month?: number): string | undefined {
  for (let i = 0; i <= 366; i++) {
    const ymd = addDays(today, i);
    if (Number(ymd.slice(8)) === day && (month == null || Number(ymd.slice(5, 7)) === month)) return ymd;
  }
  return undefined;
}

function findDate(t: string, today: string): string | undefined {
  const numeric = t.match(/\b(\d{1,2})\/(\d{1,2})\b/);
  if (numeric) return nextDate(today, Number(numeric[1]), Number(numeric[2]));
  const named = t.match(new RegExp(`\\b(\\d{1,2}) de (${MONTHS.join('|')})\\b`));
  if (named) return nextDate(today, Number(named[1]), MONTHS.indexOf(named[2]) + 1);
  if (/\bpasado manana\b/.test(t)) return addDays(today, 2);
  // "a la mañana" habla del momento del día, no de mañana.
  if (/\bmanana\b/.test(t.replace(/\b(a|por|de|en) la manana\b/g, ''))) return addDays(today, 1);
  if (/\bhoy\b/.test(t)) return today;
  const dayOnly = t.match(/\b(?:el|dia)(?: (?:dia|lunes|martes|miercoles|jueves|viernes|sabado|domingo))? (\d{1,2})\b(?![:.]\d|\s*(?:hs?|horas)\b)/);
  if (dayOnly) return nextDate(today, Number(dayOnly[1]));
  const weekday = WEEKDAYS.findIndex((d) => new RegExp(`\\b${d}\\b`).test(t));
  if (weekday >= 0) return addDays(today, (weekday - weekdayOf(today) + 7) % 7);
  return undefined;
}

function findTime(t: string): string | undefined {
  const m =
    t.match(/\b(\d{1,2})[:.](\d{2})(?!\d)/) ??
    t.match(/\ba las? (\d{1,2})(?: y (media|cuarto))?\b/) ??
    t.match(/\b(\d{1,2})(?: y (media|cuarto))? ?(?:hs?|horas|pm|am)\b/);
  if (!m) return undefined;
  let hour = Number(m[1]);
  const minutes = m[2] === 'media' ? 30 : m[2] === 'cuarto' ? 15 : Number(m[2] ?? 0);
  const morning = /\b(?:de|a|por) la manana\b|\d ?am\b/.test(t);
  const evening = /\b(?:de|a|por) la (?:tarde|noche)\b|\d ?pm\b/.test(t);
  // La barbería abre a las 10: "a las 5" es a las 17.
  if (hour < 12 && !morning && (evening || hour <= 8)) hour += 12;
  if (hour > 23 || minutes > 59) return undefined;
  return `${String(hour).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function findPeriod(t: string): DayPeriod | undefined {
  if (/\b(?:a|por|de|en) la manana\b/.test(t)) return 'mañana';
  if (/\bmediodia\b/.test(t)) return 'mediodía';
  if (/\btarde\b/.test(t)) return 'tarde';
  if (/\bnoche\b/.test(t)) return 'noche';
  return undefined;
}

export function isInPeriod(time: string, period: DayPeriod): boolean {
  const hour = Number(time.slice(0, 2));
  if (period === 'mañana') return hour < 12;
  if (period === 'mediodía') return hour >= 12 && hour < 14;
  if (period === 'tarde') return hour >= 13 && hour < 19;
  return hour >= 19;
}

function findServices(text: string, services: DemoService[]): DemoService[] {
  const said = new Set(words(text));
  const scored = services.map((service) => {
    const name = new Set(words(service.name));
    const score = [...name].filter((w) => said.has(w)).length;
    return { service, score, unsaid: name.size - score };
  });
  const best = Math.max(0, ...scored.map((s) => s.score));
  if (best === 0) return [];
  // "corte de cabello" es ese servicio, no también "corte cabello largo".
  const matches = scored.filter((s) => s.score === best);
  const closest = Math.min(...matches.map((s) => s.unsaid));
  return matches.filter((s) => s.unsaid === closest).map((s) => s.service);
}

/** Lo último que preguntó el bot: ayuda a leer respuestas cortas como "5" o "mañana". */
export type Expecting = 'date' | 'time';

function withContext(t: string, expecting?: Expecting): string {
  if (expecting === 'time') {
    if (/^(?:de |mejor )?manana$/.test(t)) return 'a la manana';
    const hour = t.match(/^(?:tipo |a eso de |mejor )?(\d{1,2})(?: y (?:media|cuarto))?$/);
    if (hour) return t.replace(/(\d{1,2})/, 'a las $1');
  }
  if (expecting === 'date' && /^\d{1,2}$/.test(t)) return `el ${t}`;
  return t;
}

/** Extrae del mensaje todo lo que sirva para reservar. Son reglas fijas: no usa IA. */
export function understand(
  text: string,
  catalog: { services: DemoService[]; barbers: DemoBarber[] },
  today: string,
  expecting?: Expecting
): Understood {
  const t = withContext(normalize(text).replace(/[¿?¡!.,]+$/g, ''), expecting);
  const said = new Set(t.match(/[a-z]+/g) ?? []);
  const result: Understood = { services: findServices(text, catalog.services) };
  const barber = catalog.barbers.find((b) => said.has(normalize(b.name).split(' ')[0]));
  if (barber) result.barber = barber;
  else if (/\bcualquiera?\b|\bindistinto\b|\bda igual\b|\bel que (?:sea|este|puedas?)\b|\bsin preferencia\b|\bno tengo preferencia\b/.test(t)) result.barber = null;
  result.date = findDate(t, today);
  result.time = findTime(t);
  result.period = findPeriod(t);
  return result;
}
