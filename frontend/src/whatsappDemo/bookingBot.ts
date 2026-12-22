import { DEPOSIT_PAYMENT_MINUTES } from '../constants/depositPayment';
import { DEPOSIT_PERCENT } from '../constants/deposit';
import { SHOP_ADDRESS } from '../constants/shopLocation';
import { calculateDepositAmountArs, formatCatalogPriceArs, parseArsAmount } from '../utils/money';
import type {
  BookingSource,
  BotInput,
  BotReply,
  DemoBarber,
  DemoBooking,
  DemoService,
} from './types';
import { addDays, isInPeriod, normalize, understand, weekdayOf, type DayPeriod } from './understand';

const DAYS_AHEAD = 14;
/** Igual que DEPOSIT_REFUND_MIN_HOURS del backend. */
const DEPOSIT_REFUND_MIN_HOURS = 2;
const WEEKDAY_NAMES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

/** Cuántos días y horarios nombrar por mensaje, para que se lea como una charla. */
const DAYS_TO_MENTION = 4;
const TIMES_TO_MENTION = 5;

type Field = 'service' | 'barber' | 'date' | 'time';
type Step = 'idle' | Field | 'name' | 'confirm' | 'change' | 'cancel';

interface Draft {
  service?: DemoService;
  /** undefined = falta preguntar; null = cualquiera. */
  barber?: DemoBarber | null;
  date?: string;
  time?: string;
  period?: DayPeriod;
}

function toMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

function todayInArgentina(now: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function startsAt(date: string, time: string): number {
  return Date.parse(`${date}T${time}:00-03:00`);
}

export function formatDay(date: string): string {
  return `${WEEKDAY_NAMES[weekdayOf(date)]} ${Number(date.slice(8))}/${Number(date.slice(5, 7))}`;
}

export function formatPesos(amount: number): string {
  return `$${Math.round(amount).toLocaleString('es-AR')}`;
}

/** "a, b y c" */
function join(items: string[], last = 'y'): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} ${last} ${items[items.length - 1]}`;
}

/** Elige `count` valores repartidos a lo largo de la lista. */
function spread<T>(items: T[], count: number): T[] {
  if (items.length <= count) return items;
  return Array.from({ length: count }, (_, i) => items[Math.round((i * (items.length - 1)) / (count - 1))]);
}

const YES = /^(si|dale|ok|oka|okey|listo|bueno|obvio|claro|confirmo|confirmar|de una|perfecto|joya|genial|esta bien|va)\b/;
const NO = /^(no|nop|mejor no)\b/;

/** Conversación de reserva de un cliente. No depende de la pantalla ni de quién envía los mensajes. */
export class BookingBot {
  private step: Step = 'idle';
  private draft: Draft = {};
  private clientName = '';
  private nextId = 1;
  private bookingList: DemoBooking[] = [];
  /** Servicios entre los que dudamos tras un texto ambiguo ("un corte"). */
  private serviceChoices: DemoService[] = [];
  private servicesListed = false;
  /** Horarios que ofrecimos en el último mensaje. */
  private offered: string[] = [];
  /** Turno que el cliente está por cancelar. */
  private cancelling: DemoBooking | null = null;
  /** Le preguntamos si quiere un turno: un "sí" empieza la reserva. */
  private inviting = false;

  constructor(
    private readonly source: BookingSource,
    private readonly now: () => number = Date.now
  ) {}

  get bookings(): DemoBooking[] {
    return this.bookingList.map((b) => ({ ...b }));
  }

  async handle(input: BotInput): Promise<BotReply[]> {
    const expired = this.expirePending();
    try {
      const replies = input.optionId
        ? await this.handleOption(input.optionId)
        : await this.handleText(input.text);
      return [...expired, ...replies];
    } catch (err) {
      console.error('[Demo WhatsApp]', err);
      return [...expired, { text: 'Uy, no pude mirar la agenda. ¿Me lo escribís de nuevo en un ratito?' }];
    }
  }

  /** Libera los turnos cuya seña no se pagó a tiempo y avisa al cliente. */
  expirePending(): BotReply[] {
    const late = this.bookingList.filter(
      (b) => b.status === 'pending_payment' && this.now() >= b.paymentDueAt
    );
    for (const b of late) b.status = 'expired';
    return late.map((b) => ({
      text: `${this.firstName(b.name)}, pasaron los ${DEPOSIT_PAYMENT_MINUTES} minutos y no me llegó la seña, así que tuve que liberar el turno ${this.when(b.date, b.time)}. Si todavía lo querés, decime y busco lugar de nuevo.`,
    }));
  }

  private async handleOption(id: string): Promise<BotReply[]> {
    const [kind, value] = id.split(':');
    if (kind === 'book') return this.startBooking();
    if (kind === 'mine') return this.showBookings();
    if (kind === 'human') return this.handOver();
    return this.pay(value);
  }

  private async handleText(text: string): Promise<BotReply[]> {
    const t = normalize(text).replace(/^[¿¡]+/, '');

    if (/\b(humano|asesor|persona real)\b|\bhablar con una persona\b|\bhablar con (alguien|la barberia|ustedes)\b/.test(t)) return this.handOver();
    if (/^(mi|mis) turnos?\b|\bturnos? tengo\b|\b(ver|tengo|cuando es) (mi |mis |un |algun )?turnos?\b/.test(t)) return this.showBookings();
    if (this.step === 'cancel') return this.continueCancel(text, t);
    const cantGo = this.step === 'idle' && /\bno (puedo|voy a poder) ir\b/.test(t);
    if (cantGo || /\b(cancelar|cancela|cancelo|cancelame|anular)\b/.test(t)) {
      if (this.step !== 'idle') {
        this.reset();
        return [{ text: 'Listo, lo dejamos ahí y no reservé nada. Cuando quieras, escribime.' }];
      }
      return this.startCancel(text);
    }
    if (this.step === 'idle' && /^(hola|holis|buenas|buen dia|buenos dias|buenas tardes|buenas noches|menu)[\s!.,]*$/.test(t)) {
      return this.greet();
    }
    if (/\bya (pague|transferi|esta pag[ao])\b/.test(t)) return this.checkPayment();

    const question = this.answerQuestion(t, text);
    if (question) return this.step === 'idle' ? [question] : [question, ...(await this.advance())];

    if (this.step === 'name' && !/\d|^(no|mejor|cambi)/.test(t)) return this.saveName(text);
    if (this.step === 'confirm' && YES.test(t)) return this.confirm();
    if (this.step === 'time' && this.offered.length) {
      if (this.offered.length === 1 && YES.test(t)) this.draft.time = this.offered[0];
      else if (/\b(primero|primera|lo antes posible|cuanto antes|cualquiera?)\b/.test(t)) this.draft.time = this.offered[0];
      else if (/\bultim[oa]\b/.test(t)) this.draft.time = this.offered[this.offered.length - 1];
      else if (/\b(otros?|mas|todos) (horarios?|opciones)\b|\b(que|alguno?|hay) (otro|mas)\b|^(no|ningun[oa])( |$)(?!.*\d)/.test(t) && !this.applyText(text)) return this.allTimes();
      if (this.draft.time) return this.advance();
    }

    const fresh = this.step === 'idle';
    if (fresh) this.draft = {};
    if (this.applyText(text)) return this.advance(true);
    if (fresh) {
      if (/\b(turnos?|reserva|reservar|reservame|agendar|lugar|cita)\b/.test(t)) return this.startBooking();
      return this.smallTalk(t);
    }
    if (this.step === 'confirm' || this.step === 'change') {
      const field = this.fieldNamed(t);
      if (field) {
        this.draft[field] = undefined;
        if (field === 'time' || field === 'date') this.draft.period = undefined;
        return this.advance();
      }
      this.step = 'change';
      return [
        {
          text: NO.test(t)
            ? 'Dale, ¿qué te cambio? Puede ser el servicio, el barbero, el día o el horario.'
            : 'Perdón, no te seguí. ¿Querés que cambie el servicio, el barbero, el día o el horario?',
        },
      ];
    }
    const again = await this.advance();
    again[0] = { ...again[0], text: `Perdón, no te seguí. ${again[0].text}` };
    return again;
  }

  private fieldNamed(t: string): Field | null {
    if (/\b(horarios?|hora)\b/.test(t)) return 'time';
    if (/\b(dia|fecha)\b/.test(t)) return 'date';
    if (/\b(barbero|peluquero)\b/.test(t)) return 'barber';
    if (/\bservicio\b/.test(t)) return 'service';
    return null;
  }

  /** Suma al turno lo que se entendió del texto. Devuelve false si no había nada útil. */
  private applyText(text: string): boolean {
    const expecting = this.step === 'date' || this.step === 'time' ? this.step : undefined;
    const found = understand(text, this.source, this.today(), expecting);
    const d = this.draft;
    if (this.serviceChoices.length) {
      // "el de cabello" responde sobre los servicios que acabamos de nombrar, no sobre todo el catálogo.
      const { services } = understand(text, { ...this.source, services: this.serviceChoices }, this.today());
      if (services.length) found.services = services;
      else if (/\b(normal|comun|clasico|adulto|primero|para mi)\b/.test(normalize(text))) {
        found.services = [this.serviceChoices[0]];
      }
    }
    if (found.services.length === 1) d.service = found.services[0];
    this.serviceChoices = found.services.length > 1 && !d.service ? found.services : [];
    if (found.barber !== undefined) d.barber = found.barber;
    if (found.date) d.date = found.date;
    if (found.time) d.time = found.time;
    if (found.period && !found.time) {
      d.period = found.period;
      d.time = undefined;
    }
    return Boolean(
      found.services.length || found.barber !== undefined || found.date || found.time || found.period
    );
  }

  private reset(): void {
    this.step = 'idle';
    this.draft = {};
    this.serviceChoices = [];
    this.offered = [];
    this.cancelling = null;
    this.inviting = false;
    this.servicesListed = false;
  }

  private today(): string {
    return todayInArgentina(this.now());
  }

  private firstName(name = this.clientName): string {
    return name.split(' ')[0];
  }

  /** "hoy", "mañana" o "el jueves 24" */
  private day(date: string): string {
    if (date === this.today()) return 'hoy';
    if (date === addDays(this.today(), 1)) return 'mañana';
    return `el ${WEEKDAY_NAMES[weekdayOf(date)].toLowerCase()} ${Number(date.slice(8))}`;
  }

  /** "de hoy a las 17:00", "del jueves 24 a las 17:00" */
  private when(date: string, time: string): string {
    return `de ${this.day(date)} a las ${time}`.replace('de el ', 'del ');
  }

  private greet(): BotReply[] {
    this.reset();
    if (this.clientName) {
      this.inviting = true;
      return [{ text: `¡Hola de nuevo, ${this.firstName()}! ¿Te busco un turno?` }];
    }
    return [
      {
        text: '¡Hola! Gracias por escribir a *Lion Barber*. ¿En qué te ayudo?',
        buttons: [
          { id: 'book', title: 'Reservar turno' },
          { id: 'mine', title: 'Mis turnos' },
          { id: 'human', title: 'Hablar con alguien' },
        ],
      },
    ];
  }

  private smallTalk(t: string): Promise<BotReply[]> | BotReply[] {
    const next = this.activeBookings()[0];
    if (/\b(gracias|genial|chau|nos vemos|joya|buenisimo)\b/.test(t)) {
      const name = this.clientName ? `, ${this.firstName()}` : '';
      return [{ text: next ? `¡Gracias a vos${name}! Nos vemos ${this.day(next.date)} a las ${next.time}.` : `¡Gracias a vos${name}!` }];
    }
    if (YES.test(t) && (this.inviting || !next)) return this.startBooking();
    if (NO.test(t) || YES.test(t)) return [{ text: 'Dale, cualquier cosa escribime.' }];
    return [{ text: 'Perdón, no te seguí. Contame si querés sacar un turno, ver los que tenés o que te responda alguien de la barbería.' }];
  }

  /** Preguntas sueltas que se pueden hacer en cualquier momento. */
  private answerQuestion(t: string, text: string): BotReply | null {
    if (/\b(cuanto (sale|cuesta|esta|vale|cobran)|precios?)\b/.test(t)) {
      const { services } = understand(text, this.source, this.today());
      const asked = services.length ? services : this.source.services;
      const prices = asked.map((s) => `${s.name}: ${formatCatalogPriceArs(s.price)}`);
      const invite = this.step === 'idle' ? '\n\nSi querés un turno, decime qué te hacés y qué día te queda bien.' : '';
      return { text: `${prices.join('\n')}${invite}` };
    }
    if (/\b(donde (estan|queda|quedan|es)|direccion|ubicacion)\b/.test(t)) return { text: `Estamos en ${SHOP_ADDRESS}.` };
    return null;
  }

  private handOver(): BotReply[] {
    this.reset();
    return [{ text: 'Dale, le aviso a los chicos y te responden por acá.' }];
  }

  private startBooking(): Promise<BotReply[]> {
    this.reset();
    return this.advance();
  }

  private saveName(text: string): BotReply[] | Promise<BotReply[]> {
    const name = text
      .replace(/^\s*(?:me llamo|soy|a nombre de|mi nombre es|es para|para)\s+/i, '')
      .replace(/\s+/g, ' ')
      .replace(/[.!,]+$/, '')
      .trim()
      .slice(0, 60);
    if (!/\p{L}{2,}/u.test(name)) return [{ text: '¿Me pasás tu nombre y apellido así te anoto?' }];
    this.clientName = name.replace(/(^|\s)\p{Ll}/gu, (c) => c.toUpperCase());
    return this.advance();
  }

  /** Pregunta lo primero que falte; cuando está todo, pide la confirmación. */
  private async advance(fromText = false): Promise<BotReply[]> {
    if (!fromText) this.serviceChoices = [];
    this.offered = [];
    // Si falla la consulta de horarios, el próximo mensaje sigue esta reserva en vez de empezar otra.
    if (this.step === 'idle') this.step = 'service';
    const d = this.draft;
    if (!d.service) return this.askService();
    if (d.barber === undefined) return this.askBarber(d.service);
    if (!d.date) return this.askDate(d.service);

    const slots = await this.freeSlots(d.date, d.barber, d.service.duration);
    if (!slots.length) {
      const day = this.day(d.date);
      d.date = undefined;
      return this.askDate(d.service, `Uh, ${day} no me queda nada${this.withBarber()}. `);
    }
    if (!d.time) return this.askTime(d.date, slots);
    if (!slots.includes(d.time)) {
      const wanted = d.time;
      d.time = undefined;
      this.step = 'time';
      this.offered = [...slots]
        .sort((a, b) => Math.abs(toMinutes(a) - toMinutes(wanted)) - Math.abs(toMinutes(b) - toMinutes(wanted)))
        .slice(0, 3)
        .sort();
      return [
        {
          text: `Uh, ${this.day(d.date)} a las ${wanted} no tengo lugar${this.withBarber()}. ¿Te sirve a las ${join(this.offered, 'o')}?`,
        },
      ];
    }
    if (!this.clientName) {
      this.step = 'name';
      return [{ text: `Genial, ${this.day(d.date)} a las ${d.time} tengo lugar${this.withBarber()}. ¿A nombre de quién lo anoto?` }];
    }
    return this.summary(d.service, d.date, d.time);
  }

  private withBarber(): string {
    return this.draft.barber ? ` con ${this.draft.barber.name}` : '';
  }

  private askService(): BotReply[] {
    this.step = 'service';
    const priced = (s: DemoService) => `${s.name} (${formatCatalogPriceArs(s.price)})`;
    if (this.serviceChoices.length) {
      return [{ text: `¿Cuál sería: ${join(this.serviceChoices.map(priced), 'o')}?` }];
    }
    if (this.servicesListed) {
      const names = join(this.source.services.map((s) => s.name.toLowerCase()), 'o');
      return [{ text: `Me falta saber qué te querés hacer. ¿${names[0].toUpperCase()}${names.slice(1)}?` }];
    }
    this.servicesListed = true;
    const name = this.clientName ? `, ${this.firstName()}` : '';
    return [{ text: `¡Dale${name}! ¿Qué te querés hacer? Tenemos:\n\n${this.source.services.map(priced).join('\n')}` }];
  }

  private askBarber(service: DemoService): BotReply[] {
    this.step = 'barber';
    const names = join(this.source.barbers.map((b) => b.name));
    return [
      {
        text: `Perfecto, ${service.name.toLowerCase()}. ¿Con quién te gustaría atenderte? Están ${names}. Si te da igual, te busco el primero que esté libre.`,
      },
    ];
  }

  private async askDate(service: DemoService, before = ''): Promise<BotReply[]> {
    this.step = 'date';
    const days = Array.from({ length: DAYS_AHEAD }, (_, i) => addDays(this.today(), i));
    const slots = await Promise.all(days.map((day) => this.freeSlots(day, this.draft.barber ?? null, service.duration)));
    const free = days.filter((_, i) => slots[i].length).slice(0, DAYS_TO_MENTION);
    if (!free.length) {
      const who = this.withBarber();
      this.reset();
      return [{ text: `No me queda lugar${who} en las próximas dos semanas. Si querés probamos con otro barbero, o le aviso a los chicos para que te respondan.` }];
    }
    const lead = before || (this.draft.barber ? `Dale, con ${this.draft.barber.name}. ` : '');
    return [{ text: `${lead}¿Qué día te queda bien? Tengo lugar ${join(free.map((d) => this.day(d)))}.` }];
  }

  private askTime(date: string, slots: string[]): BotReply[] {
    this.step = 'time';
    const { period } = this.draft;
    const inPeriod = period ? slots.filter((s) => isInPeriod(s, period)) : slots;
    const when = !period ? '' : period === 'mediodía' ? ' al mediodía' : ` a la ${period}`;
    const options = inPeriod.length ? inPeriod : slots;
    this.offered = spread(options, TIMES_TO_MENTION);
    const times = join(this.offered);
    if (!inPeriod.length) {
      this.draft.period = undefined;
      return [{ text: `Uh, ${this.day(date)}${when} no me queda nada${this.withBarber()}. Sí tengo a las ${times}. ¿Te sirve?` }];
    }
    const more = options.length > this.offered.length ? ', entre otros' : '';
    return [
      { text: `Para ${this.day(date)}${when}${this.withBarber()} tengo a las ${times}${more}. ¿A qué hora querés venir?` },
    ];
  }

  private async allTimes(): Promise<BotReply[]> {
    const { service, barber, date } = this.draft;
    if (!service || !date) return this.advance();
    this.offered = await this.freeSlots(date, barber ?? null, service.duration);
    if (!this.offered.length) return this.advance();
    return [{ text: `Estos son todos los que tengo ${this.day(date)}${this.withBarber()}: ${join(this.offered)}. ¿Cuál preferís?` }];
  }

  private summary(service: DemoService, date: string, time: string): BotReply[] {
    this.step = 'confirm';
    const price = parseArsAmount(service.price) ?? 0;
    const deposit = formatPesos(calculateDepositAmountArs(price, DEPOSIT_PERCENT));
    return [
      {
        text: `${this.firstName()}, te anoto *${service.name.toLowerCase()}*${this.withBarber() || ' con el primero que esté libre'}, ${this.day(date)} a las *${time}*.\n\nSale ${formatPesos(price)}: ${deposit} de seña para confirmarlo y el resto lo pagás en el local. ¿Te lo reservo?`,
      },
    ];
  }

  private async confirm(): Promise<BotReply[]> {
    const { service, date, time } = this.draft;
    if (!service || !date || !time) return this.advance();
    const barber = await this.findFreeBarber(date, time, service.duration, this.draft.barber ?? null);
    // Si se ocupó mientras conversábamos, advance() ofrece los horarios más cercanos.
    if (!barber) return this.advance();
    const booking: DemoBooking = {
      id: String(this.nextId++),
      name: this.clientName,
      service,
      barber,
      date,
      time,
      depositArs: calculateDepositAmountArs(parseArsAmount(service.price) ?? 0, DEPOSIT_PERCENT),
      paymentDueAt: this.now() + DEPOSIT_PAYMENT_MINUTES * 60_000,
      status: 'pending_payment',
    };
    this.bookingList.push(booking);
    this.reset();
    return [
      {
        text: `¡Buenísimo! Te guardo el lugar con ${barber.name} por *${DEPOSIT_PAYMENT_MINUTES} minutos*. Pagá la seña de ${formatPesos(booking.depositArs)} con este link de Mercado Pago y queda confirmado:`,
        link: this.payLink(booking),
      },
    ];
  }

  private payLink(b: DemoBooking): BotReply['link'] {
    return { id: `pay:${b.id}`, title: `Pagar seña de ${formatPesos(b.depositArs)}` };
  }

  private checkPayment(): BotReply[] {
    const pending = this.bookingList.find((b) => b.status === 'pending_payment');
    if (pending) return [{ text: 'Todavía no me figura el pago. Te dejo el link de nuevo:', link: this.payLink(pending) }];
    const next = this.activeBookings()[0];
    if (next) return [{ text: `Sí, la seña ya me figura. Te esperamos ${this.day(next.date)} a las ${next.time}.` }];
    return [{ text: 'No tengo ningún turno esperando seña. ¿Te busco uno?' }];
  }

  private pay(id: string): BotReply[] {
    const b = this.bookingList.find((x) => x.id === id);
    if (!b || b.status === 'cancelled' || b.status === 'expired') {
      return [{ text: 'Ese turno ya no está reservado. Si querés, te busco otro.' }];
    }
    if (b.status === 'scheduled') return [{ text: 'Esa seña ya está paga y el turno está confirmado.' }];
    b.status = 'scheduled';
    return [
      {
        text: `¡Listo, ${this.firstName(b.name)}! Me llegó la seña y tu turno quedó *confirmado*. ${b.barber.name} te espera ${this.day(b.date)} a las *${b.time}* en ${SHOP_ADDRESS}.\n\nSi no podés venir, avisame por acá.`,
      },
    ];
  }

  private activeBookings(): DemoBooking[] {
    return this.bookingList
      .filter(
        (b) => (b.status === 'scheduled' || b.status === 'pending_payment') && startsAt(b.date, b.time) > this.now()
      )
      .sort((a, b) => startsAt(a.date, a.time) - startsAt(b.date, b.time));
  }

  private describe(b: DemoBooking): string {
    return `${b.service.name.toLowerCase()} con ${b.barber.name} ${this.day(b.date)} a las ${b.time}`;
  }

  private showBookings(): BotReply[] {
    this.reset();
    const active = this.activeBookings();
    if (!active.length) return [{ text: 'No tenés ningún turno reservado. ¿Te busco uno?' }];
    const pending = active.find((b) => b.status === 'pending_payment');
    const list = active.map((b) => this.describe(b) + (b.status === 'pending_payment' ? ', falta la seña' : ''));
    return [
      {
        text: `Tenés ${join(list)}. Si no podés venir, escribime y lo cancelo.`,
        ...(pending ? { link: this.payLink(pending) } : {}),
      },
    ];
  }

  private refundable(b: DemoBooking): boolean {
    return startsAt(b.date, b.time) - this.now() >= DEPOSIT_REFUND_MIN_HOURS * 3_600_000;
  }

  private startCancel(text: string): BotReply[] {
    const active = this.activeBookings();
    if (!active.length) return [{ text: 'No tenés ningún turno reservado para cancelar.' }];
    this.step = 'cancel';
    return active.length === 1 ? this.askCancel(active[0]) : this.pickCancel(text, active);
  }

  private pickCancel(text: string, active: DemoBooking[]): BotReply[] {
    const found = understand(text, this.source, this.today(), 'date');
    const hinted = Boolean(found.date || found.time || found.barber || found.services.length);
    const matches = active.filter(
      (b) =>
        (!found.date || b.date === found.date) &&
        (!found.time || b.time === found.time) &&
        (!found.barber || b.barber.id === found.barber.id) &&
        (!found.services.length || found.services.some((s) => s.id === b.service.id))
    );
    if (hinted && matches.length === 1) return this.askCancel(matches[0]);
    return [{ text: `¿Cuál cancelo: ${join(active.map((b) => this.describe(b)), 'o')}?` }];
  }

  private askCancel(b: DemoBooking): BotReply[] {
    this.cancelling = b;
    const deposit =
      b.status !== 'scheduled'
        ? ''
        : this.refundable(b)
          ? ` Te devolvemos la seña de ${formatPesos(b.depositArs)}.`
          : ` Como faltan menos de ${DEPOSIT_REFUND_MIN_HOURS} horas, la seña no se devuelve.`;
    return [{ text: `¿Seguro que cancelo tu ${this.describe(b)}?${deposit}` }];
  }

  private continueCancel(text: string, t: string): BotReply[] {
    const b = this.cancelling;
    if (NO.test(t)) {
      this.reset();
      return [{ text: 'Perfecto, lo dejo como está.' }];
    }
    if (!b) return this.startCancel(text);
    if (!YES.test(t) && !/\bcancela/.test(t)) return [{ text: '¿Lo cancelo? Respondeme sí o no.' }];
    this.reset();
    if (!this.activeBookings().includes(b)) return [{ text: 'Ese turno ya no estaba reservado.' }];
    const refund = b.status === 'scheduled' && this.refundable(b);
    b.status = 'cancelled';
    return [
      {
        text: `Listo, lo cancelé.${refund ? ` La seña de ${formatPesos(b.depositArs)} vuelve a tu cuenta de Mercado Pago.` : ''} Cuando quieras otro turno, escribime.`,
      },
    ];
  }

  /** Horarios libres descontando los que ya pasaron y los reservados en esta misma charla. */
  private async freeSlots(date: string, barber: DemoBarber | null, duration: number): Promise<string[]> {
    const taken = this.bookingList.filter(
      (b) => b.date === date && (b.status === 'scheduled' || b.status === 'pending_payment')
    );
    let slots: string[];
    if (!barber && taken.length) {
      const perBarber = await Promise.all(this.source.barbers.map((b) => this.freeSlots(date, b, duration)));
      slots = [...new Set(perBarber.flat())].sort();
    } else {
      slots = await this.source.getSlots(date, barber?.id ?? null, duration);
    }
    return slots.filter((time) => {
      if (startsAt(date, time) <= this.now()) return false;
      const start = toMinutes(time);
      return !taken.some((b) => {
        const other = toMinutes(b.time);
        return b.barber.id === barber?.id && start < other + b.service.duration && other < start + duration;
      });
    });
  }

  private async findFreeBarber(
    date: string,
    time: string,
    duration: number,
    wanted: DemoBarber | null
  ): Promise<DemoBarber | null> {
    for (const barber of wanted ? [wanted] : this.source.barbers) {
      if ((await this.freeSlots(date, barber, duration)).includes(time)) return barber;
    }
    return null;
  }
}
