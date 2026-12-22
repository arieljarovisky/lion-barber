import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AiBot, ModelError, type AgendaTool, type ChatTurn } from './aiBot';
import { BookingDesk } from './bookingDesk';
import { sampleSource } from './sampleSource';

// Martes 22/12/2026, 09:00 en Argentina.
const NOW = Date.parse('2026-12-22T09:00:00-03:00');

type Call = (name: string, input: Record<string, unknown>) => Promise<any>;
type Step = (call: Call, turns: ChatTurn[]) => Promise<string> | string;

/** Un modelo de mentira: cada mensaje del cliente ejecuta el paso siguiente. */
function setup(...steps: Step[]) {
  const clock = { now: NOW };
  const source = { ...sampleSource, getSlots: async () => ['10:00', '11:00', '17:00', '18:00'] };
  const desk = new BookingDesk(source, () => clock.now);
  const seen: ChatTurn[][] = [];
  const bot = new AiBot(desk, async (turns: ChatTurn[], tools: AgendaTool[]) => {
    seen.push(turns);
    const step = steps.shift();
    if (!step) throw new Error('El modelo no esperaba otro mensaje');
    return step((name, input) => tools.find((t) => t.name === name)!.execute(input), turns);
  });
  return { bot, clock, seen, say: (text: string, voice?: boolean) => bot.handle({ text, voice }) };
}

const TURNO = { servicio_id: 'arreglo_barba', barbero_id: 'cualquiera', fecha: '2026-12-23', hora: '18:00', nombre: 'Lucas Pérez' };
const reservar: Step = async (call) => JSON.stringify(await call('reservar_turno', TURNO));

test('saluda sin gastar IA', async () => {
  const { say, seen } = setup();
  const [hola] = await say('Hola');
  assert.equal(hola.buttons?.length, 3);
  assert.equal(seen.length, 0);
});

test('reserva recién cuando el cliente confirma en otro mensaje', async () => {
  const { bot, say } = setup(reservar, reservar);
  const [resumen] = await say('Barba mañana a las 6, soy Lucas Pérez');
  assert.match(resumen.text, /"reservado":false.*\$6\.500/);
  assert.equal(resumen.link, undefined);
  assert.equal(bot.bookings.length, 0);

  const [listo] = await say('dale');
  assert.match(listo.text, /"reservado":true/);
  assert.equal(listo.link?.title, 'Pagar seña de $6.500');
  assert.equal(bot.bookings[0].status, 'pending_payment');

  const [pago] = await bot.handle({ text: 'Pago', optionId: listo.link?.id });
  assert.match(pago.text, /confirmado/);
  assert.equal(bot.bookings[0].status, 'scheduled');
});

test('no reserva aunque la IA insista en el mismo mensaje', async () => {
  const { bot, say } = setup(async (call) => {
    await call('reservar_turno', TURNO);
    return JSON.stringify(await call('reservar_turno', TURNO));
  });
  await say('Reservame ya');
  assert.equal(bot.bookings.length, 0);
});

test('si cambia el horario vuelve a pedir confirmación', async () => {
  const { bot, say } = setup(reservar, async (call) =>
    JSON.stringify(await call('reservar_turno', { ...TURNO, hora: '17:00' }))
  );
  await say('Barba mañana a las 6');
  const [r] = await say('Mejor a las 5');
  assert.match(r.text, /"reservado":false/);
  assert.equal(bot.bookings.length, 0);
});

test('rechaza horarios ocupados y datos inventados', async () => {
  const { say } = setup(async (call) => {
    const ocupado = await call('reservar_turno', { ...TURNO, hora: '12:30' });
    assert.equal(ocupado.reservado, false);
    await assert.rejects(call('reservar_turno', { ...TURNO, servicio_id: 'masaje' }), /servicio_id/);
    await assert.rejects(call('ver_horarios', { servicio_id: 'corte', fecha: '2027-06-01' }), /fecha/);
    await assert.rejects(call('cancelar_turno', { turno_id: '99' }), /turno_id/);
    return 'ok';
  });
  assert.equal((await say('hola, un turno'))[0].text, 'ok');
});

test('la IA conoce los servicios combinados con su precio', async () => {
  const { say, seen } = setup(() => 'ok');
  await say('corte y barba');
  assert.match(seen[0][0].content, /corte__barba: Corte \+ Barba, \$35\.000, 60 minutos/);
});

test('consulta horarios por día y por barbero', async () => {
  const { say } = setup(async (call) => {
    const dias = await call('ver_horarios', { servicio_id: 'corte' });
    assert.deepEqual(dias[0], { fecha: '2026-12-22', dia: 'Martes 22/12', primero: '10:00', ultimo: '18:00', libres: 4 });
    const dia = await call('ver_horarios', { servicio_id: 'corte', fecha: '2026-12-23', barbero_id: 'barber_3' });
    assert.deepEqual(dia.libres, { Jaime: ['10:00', '11:00', '17:00', '18:00'] });
    return 'ok';
  });
  assert.equal((await say('¿Qué tenés?'))[0].text, 'ok');
});

test('cancela solo después del sí del cliente', async () => {
  const cancelar: Step = async (call) => JSON.stringify(await call('cancelar_turno', { turno_id: '1' }));
  const { bot, say } = setup(reservar, reservar, cancelar, cancelar);
  await say('Barba');
  const [listo] = await say('sí');
  await bot.handle({ text: 'Pago', optionId: listo.link?.id });
  assert.match((await say('No puedo ir'))[0].text, /"cancelado":false.*Se le devuelve la seña/);
  assert.equal(bot.bookings[0].status, 'scheduled');
  assert.match((await say('sí, cancelalo'))[0].text, /"cancelado":true/);
  assert.equal(bot.bookings[0].status, 'cancelled');
});

test('la IA sabe qué mensajes fueron audios y qué turnos hay', async () => {
  const { say, seen } = setup(reservar, reservar, () => 'ok');
  await say('una barba para mañana a las seis', true);
  await say('sí');
  await say('¿a qué hora era?');
  assert.equal(seen[0][1].content, '[Nota de voz transcripta] una barba para mañana a las seis');
  assert.match(seen[2][0].content, /turno_id 1: Arreglo de barba con Valentin, miércoles 23\/12 a las 18:00/);
  assert.match(seen[2][0].content, /Hoy es martes 22\/12 \(2026-12-22\) y son las 09:00/);
});

test('si la IA se corta después de reservar, igual manda el link', async () => {
  const { say } = setup(reservar, async (call) => {
    await call('reservar_turno', TURNO);
    throw new ModelError('failed');
  });
  await say('Barba');
  const [r] = await say('sí');
  assert.match(r.text, /Te guardé el turno/);
  assert.ok(r.link);
});

test('si un mensaje falla pide que lo repita y no lo duplica', async () => {
  const { say, seen } = setup(
    () => {
      throw new ModelError('limit');
    },
    () => 'ok'
  );
  assert.match((await say('Un corte'))[0].text, /límite de uso/);
  await say('Un corte');
  assert.equal(seen[1].filter((t) => t.content === 'Un corte').length, 1);
});

test('sin IA sigue contestando el bot de reglas', async () => {
  const { bot, say } = setup(() => {
    throw new ModelError('unavailable');
  });
  assert.match((await say('Arreglo de barba mañana a las 18'))[0].text, /quién/i);
  assert.equal(bot.usingAi, false);
  assert.ok((await say('con Jaime'))[0].text);
});

test('avisa cuando vence la seña y la IA se entera', async () => {
  const { bot, clock, say, seen } = setup(reservar, reservar, () => 'ok');
  await say('Barba');
  await say('sí');
  clock.now += 11 * 60_000;
  assert.match(bot.expirePending()[0].text, /liberar el turno/);
  await say('uh, perdón');
  assert.match(seen[2][0].content, /Turnos de este cliente: ninguno/);
  assert.ok(seen[2].some((t) => /liberar el turno/.test(t.content)));
});
