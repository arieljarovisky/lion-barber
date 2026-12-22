import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BookingBot } from './bookingBot';
import type { BookingSource, BotReply } from './types';
import { understand } from './understand';
import { sampleSource } from './sampleSource';

// Martes 22/12/2026, 09:00 en Argentina.
const NOW = Date.parse('2026-12-22T09:00:00-03:00');
const TODAY = '2026-12-22';

const hours = ['10:00', '10:20', '10:40', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '17:20', '18:00', '19:00'];

function setup(getSlots: BookingSource['getSlots'] = async () => hours) {
  const clock = { now: NOW };
  const bot = new BookingBot({ ...sampleSource, getSlots }, () => clock.now);
  const log: BotReply[] = [];
  const keep = async (p: Promise<BotReply[]>) => {
    const replies = await p;
    log.push(...replies);
    return replies;
  };
  return {
    bot,
    clock,
    log,
    say: (text: string) => keep(bot.handle({ text })),
    tap: (optionId: string) => keep(bot.handle({ text: '', optionId })),
  };
}

const read = (text: string) => {
  const u = understand(text, sampleSource, TODAY);
  return { date: u.date, time: u.time, period: u.period, barber: u.barber?.name, services: u.services.map((s) => s.id) };
};

test('entiende fechas en castellano', () => {
  assert.equal(read('hoy').date, TODAY);
  assert.equal(read('mañana').date, '2026-12-23');
  assert.equal(read('pasado mañana').date, '2026-12-24');
  assert.equal(read('el sábado').date, '2026-12-26');
  assert.equal(read('el sábado 26').date, '2026-12-26');
  assert.equal(read('el 5').date, '2027-01-05');
  assert.equal(read('15/1').date, '2027-01-15');
  assert.equal(read('3 de enero').date, '2027-01-03');
  assert.equal(read('31/2').date, undefined);
});

test('distingue mañana (día) de a la mañana (momento)', () => {
  assert.deepEqual([read('a la mañana').date, read('a la mañana').period], [undefined, 'mañana']);
  assert.deepEqual([read('mañana a la mañana').date, read('mañana a la mañana').period], ['2026-12-23', 'mañana']);
});

test('entiende horarios', () => {
  assert.equal(read('a las 5').time, '17:00');
  assert.equal(read('a las 5 y media').time, '17:30');
  assert.equal(read('17:20').time, '17:20');
  assert.equal(read('tipo 18hs').time, '18:00');
  assert.equal(read('a las 11 de la mañana').time, '11:00');
  assert.equal(read('el 29').time, undefined);
  assert.equal(read('el 29 a las 17:20').date, '2026-12-29');
});

test('reconoce servicio y barbero', () => {
  assert.deepEqual(read('arreglo de barba con toni').services, ['arreglo_barba']);
  assert.equal(read('arreglo de barba con toni').barber, 'Toni');
  assert.deepEqual(read('un corte para mi nene').services, ['corte_ninos']);
  assert.deepEqual(read('quiero un corte').services, ['corte', 'corte_ninos']);
  assert.deepEqual(read('hola').services, []);
});

test('reserva completa tocando opciones', async () => {
  const { bot, say, tap } = setup();
  await say('Hola');
  await tap('book');
  await tap('service:corte');
  await tap('barber:any');
  await tap('date:2026-12-23');
  await tap('time:17:00');
  const [summary] = await say('Martín Pérez');
  assert.match(summary.text, /Martín Pérez/);
  assert.match(summary.text, /\$10\.000/);
  await tap('confirm');
  assert.equal(bot.bookings[0].status, 'pending_payment');
  assert.equal(bot.bookings[0].barber.name, 'Valen');
  await tap('pay:1');
  assert.equal(bot.bookings[0].status, 'scheduled');
});

test('con un solo mensaje completo solo falta el nombre', async () => {
  const { say } = setup();
  const [reply] = await say('Arreglo de barba con Toni mañana a las 17:20');
  assert.match(reply.text, /nombre de quién/);
  const [summary] = await say('Ana');
  assert.match(summary.text, /Miércoles 23\/12 a las \*17:20\*/);
});

test('si el horario pedido está ocupado ofrece los más cercanos', async () => {
  const { say } = setup();
  const [reply] = await say('rapado con Agus mañana a las 17:40');
  assert.deepEqual(reply.buttons?.map((b) => b.title), ['17:00', '17:20', '18:00']);
});

test('si el día no tiene lugar propone otros días', async () => {
  const { say } = setup(async (date) => (date === '2026-12-23' ? [] : hours));
  const [reply] = await say('rapado con Agus mañana');
  assert.match(reply.text, /Miércoles 23\/12 no quedan turnos con Agus/);
  assert.ok(reply.list?.rows.every((r) => r.id !== 'date:2026-12-23'));
});

test('se puede cambiar de idea en el resumen', async () => {
  const { say } = setup();
  await say('rapado con Agus mañana a las 17');
  await say('Ana');
  const [reply] = await say('mejor a las 18');
  assert.match(reply.text, /a las \*18:00\*/);
});

test('el horario reservado deja de ofrecerse para ese barbero', async () => {
  const { say, tap } = setup();
  await say('corte de cabello con Toni mañana a las 17:00');
  await say('Ana');
  await say('dale');
  await tap('pay:1');
  const [reply] = await say('rapado con Toni mañana a las 17:20');
  assert.match(reply.text, /no hay lugar con Toni/);
});

test('si se ocupa antes de confirmar no reserva', async () => {
  let free = hours;
  const { bot, say } = setup(async () => free);
  await say('rapado con Agus mañana a las 17');
  await say('Ana');
  free = hours.filter((h) => h !== '17:00');
  const [reply] = await say('sí');
  assert.match(reply.text, /no hay lugar/);
  assert.equal(bot.bookings.length, 0);
});

test('la seña impaga vence a los 10 minutos', async () => {
  const { bot, clock, say, tap } = setup();
  await say('rapado con Agus mañana a las 17');
  await say('Ana');
  await say('sí');
  clock.now += 10 * 60_000;
  const replies = await tap('pay:1');
  assert.match(replies[0].text, /liberamos el turno/);
  assert.equal(bot.bookings[0].status, 'expired');
});

test('al cancelar informa la devolución según las 2 horas', async () => {
  const { bot, clock, say, tap } = setup();
  await say('rapado con Agus hoy a las 17');
  await say('Ana');
  await say('sí');
  await tap('pay:1');
  assert.match((await tap('cancel:1'))[0].text, /Te devolvemos la seña/);
  clock.now = Date.parse('2026-12-22T15:30:00-03:00');
  assert.match((await tap('cancel:1'))[0].text, /no se devuelve/);
  await tap('cancel-yes:1');
  assert.equal(bot.bookings[0].status, 'cancelled');
});

test('no ofrece horarios que ya pasaron', async () => {
  const { clock, say } = setup();
  clock.now = Date.parse('2026-12-22T16:30:00-03:00');
  const [reply] = await say('rapado con Agus hoy');
  assert.equal(reply.list?.rows[0].title, '17:00');
});

test('si falla la agenda avisa y conserva lo elegido', async () => {
  let down = true;
  const { say } = setup(async () => {
    if (down) throw new Error('sin conexión');
    return hours;
  });
  const quiet = console.error;
  console.error = () => {};
  const [failed] = await say('rapado con Agus mañana a las 17');
  console.error = quiet;
  assert.match(failed.text, /No pude consultar la agenda/);
  down = false;
  assert.match((await say('a las 17'))[0].text, /nombre de quién/);
});

test('respeta los límites de WhatsApp para botones y listas', async () => {
  const { log, say, tap } = setup();
  await say('Hola');
  await tap('book');
  await tap('service:corte');
  await tap('barber:barber_1');
  await tap('more:date:1');
  await tap('date:2026-12-23');
  await tap('more:time:1');
  await tap('time:17:00');
  await say('Ana');
  await tap('change');
  await tap('change:time');
  await tap('time:18:00');
  await tap('confirm');
  await tap('mine');
  await tap('cancel:1');
  for (const reply of log) {
    assert.ok((reply.buttons?.length ?? 0) <= 3);
    for (const b of reply.buttons ?? []) assert.ok(b.title.length <= 20, b.title);
    assert.ok((reply.list?.rows.length ?? 0) <= 10);
    for (const r of reply.list?.rows ?? []) assert.ok(r.title.length <= 24, r.title);
  }
});
