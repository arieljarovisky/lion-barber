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
  assert.deepEqual(read('arreglo de barba con jaime').services, ['arreglo_barba']);
  assert.equal(read('arreglo de barba con jaime').barber, 'Jaime');
  assert.deepEqual(read('un corte para mi nene').services, ['corte_ninos']);
  assert.deepEqual(read('quiero un corte').services, ['corte', 'corte__barba', 'corte__afeitado']);
  assert.deepEqual(read('corte y barba').services, ['corte__barba']);
  assert.deepEqual(read('corte de cabello').services, ['corte']);
  assert.deepEqual(read('hola').services, []);
});

test('reserva completa charlando, con respuestas cortas', async () => {
  const { bot, log, say, tap } = setup();
  await say('Hola');
  await tap('book');
  await say('corte de cabello');
  await say('me da igual');
  await say('mañana');
  await say('5');
  const [summary] = await say('soy martín pérez');
  assert.match(summary.text, /^Martín, te anoto \*corte de cabello\*/);
  assert.match(summary.text, /mañana a las \*17:00\*/);
  assert.match(summary.text, /\$13\.000/);
  await say('dale');
  assert.equal(bot.bookings[0].name, 'Martín Pérez');
  assert.equal(bot.bookings[0].barber.name, 'Valentin');
  assert.equal(bot.bookings[0].status, 'pending_payment');
  await tap('pay:1');
  assert.equal(bot.bookings[0].status, 'scheduled');
  await say('gracias');
  await say('mis turnos');
  assert.equal(log[0].buttons?.length, 3);
  assert.ok(log.slice(1).every((r) => !r.buttons), 'solo el saludo lleva botones');
});

test('con un solo mensaje completo solo falta el nombre', async () => {
  const { say } = setup();
  const [reply] = await say('Arreglo de barba con Jaime mañana a las 17:20');
  assert.match(reply.text, /nombre de quién/);
  const [summary] = await say('Ana');
  assert.match(summary.text, /mañana a las \*17:20\*/);
});

test('si el horario pedido está ocupado ofrece los más cercanos', async () => {
  const { say } = setup();
  const [reply] = await say('rapado con Agustin mañana a las 17:40');
  assert.match(reply.text, /17:00, 17:20 o 18:00\?/);
});

test('si el día no tiene lugar propone otros días', async () => {
  const { say } = setup(async (date) => (date === '2026-12-23' ? [] : hours));
  const [reply] = await say('rapado con Agustin mañana');
  assert.match(reply.text, /mañana no me queda nada con Agustin/);
  assert.match(reply.text, /Tengo lugar hoy, el jueves 24/);
});

test('en la pregunta de horario entiende "de mañana", "el primero" y pedir más', async () => {
  const { say } = setup();
  await say('rapado con Agustin el jueves');
  assert.match((await say('qué otro horario hay?'))[0].text, /10:20, 10:40/);
  const [morning] = await say('de mañana');
  assert.match(morning.text, /a la mañana con Agustin tengo a las 10:00/);
  assert.match((await say('el primero'))[0].text, /a las 10:00 tengo lugar/);
});

test('se puede cambiar de idea en el resumen', async () => {
  const { say } = setup();
  await say('rapado con Agustin mañana a las 17');
  await say('Ana');
  assert.match((await say('mejor a las 18'))[0].text, /a las \*18:00\*/);
  assert.match((await say('no'))[0].text, /qué te cambio/);
  assert.match((await say('el barbero'))[0].text, /Con quién/);
  assert.match((await say('Jaime'))[0].text, /con Jaime/);
});

test('responde precio y dirección sin perder la reserva', async () => {
  const { say } = setup();
  await say('rapado con Agustin');
  const replies = await say('¿cuánto sale?');
  assert.match(replies[0].text, /Rapado: \$13\.000/);
  assert.match(replies[1].text, /Qué día/);
  assert.match((await say('dónde queda?'))[0].text, /Repetto/);
  assert.match((await say('mañana a las 17'))[0].text, /nombre de quién/);
});

test('el horario reservado deja de ofrecerse para ese barbero', async () => {
  const { say, tap } = setup();
  await say('corte de cabello con Jaime mañana a las 17:00');
  await say('Ana');
  await say('dale');
  await tap('pay:1');
  const [reply] = await say('rapado con Jaime mañana a las 17:20');
  assert.match(reply.text, /no tengo lugar con Jaime/);
});

test('si se ocupa antes de confirmar no reserva', async () => {
  let free = hours;
  const { bot, say } = setup(async () => free);
  await say('rapado con Agustin mañana a las 17');
  await say('Ana');
  free = hours.filter((h) => h !== '17:00');
  assert.match((await say('sí'))[0].text, /no tengo lugar/);
  assert.equal(bot.bookings.length, 0);
});

test('la seña impaga vence a los 10 minutos', async () => {
  const { bot, clock, say, tap } = setup();
  await say('rapado con Agustin mañana a las 17');
  await say('Ana');
  await say('sí');
  const [reminder] = await say('ya pagué');
  assert.match(reminder.text, /no me figura/);
  assert.equal(reminder.link?.id, 'pay:1');
  clock.now += 10 * 60_000;
  assert.match((await tap('pay:1'))[0].text, /liberar el turno de mañana a las 17:00/);
  assert.equal(bot.bookings[0].status, 'expired');
});

test('al cancelar pide confirmación e informa la devolución según las 2 horas', async () => {
  const { bot, clock, say, tap } = setup();
  await say('rapado con Agustin hoy a las 17');
  await say('Ana');
  await say('sí');
  await tap('pay:1');
  assert.match((await say('no puedo ir'))[0].text, /Te devolvemos la seña/);
  await say('no');
  assert.equal(bot.bookings[0].status, 'scheduled');
  clock.now = Date.parse('2026-12-22T15:30:00-03:00');
  assert.match((await say('quiero cancelar'))[0].text, /no se devuelve/);
  await say('sí');
  assert.equal(bot.bookings[0].status, 'cancelled');
});

test('con dos turnos pregunta cuál cancelar', async () => {
  const { bot, say } = setup();
  await say('rapado con Agustin mañana a las 17');
  await say('Ana');
  await say('sí');
  await say('rapado con Jaime el jueves a las 11');
  await say('sí');
  assert.match((await say('cancelar'))[0].text, /Cuál cancelo/);
  assert.match((await say('el del jueves'))[0].text, /con Jaime/);
  await say('sí');
  assert.deepEqual(bot.bookings.map((b) => b.status), ['pending_payment', 'cancelled']);
});

test('reconoce al cliente que vuelve a saludar', async () => {
  const { say } = setup();
  await say('rapado con Agustin mañana a las 17');
  await say('Ana');
  await say('sí');
  const [hello] = await say('hola');
  assert.match(hello.text, /Hola de nuevo, Ana/);
  assert.equal(hello.buttons, undefined);
  assert.match((await say('sí'))[0].text, /Ana! ¿Qué te querés hacer/);
});

test('no ofrece horarios que ya pasaron', async () => {
  const { clock, say } = setup();
  clock.now = Date.parse('2026-12-22T16:30:00-03:00');
  const [reply] = await say('rapado con Agustin hoy');
  assert.match(reply.text, /tengo a las 17:00/);
});

test('si falla la agenda avisa y conserva lo elegido', async () => {
  let down = true;
  const { say } = setup(async () => {
    if (down) throw new Error('sin conexión');
    return hours;
  });
  const quiet = console.error;
  console.error = () => {};
  const [failed] = await say('rapado con Agustin mañana a las 17');
  console.error = quiet;
  assert.match(failed.text, /no pude mirar la agenda/);
  down = false;
  assert.match((await say('a las 17'))[0].text, /nombre de quién/);
});

test('si duda entre servicios, la respuesta se lee sobre esas opciones', async () => {
  const { say } = setup();
  assert.match((await say('quiero un corte'))[0].text, /Corte de cabello .* o Corte \+ Afeitado/);
  assert.match((await say('el de cabello'))[0].text, /Perfecto, corte de cabello/);
});
