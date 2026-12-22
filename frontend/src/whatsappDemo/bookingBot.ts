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
  ReplyOption,
} from './types';
import { addDays, isInPeriod, normalize, understand, weekdayOf, type DayPeriod } from './understand';

const MAX_LIST_ROWS = 10;
const DAYS_AHEAD = 14;
/** Igual que DEPOSIT_REFUND_MIN_HOURS del backend. */
const DEPOSIT_REFUND_MIN_HOURS = 2;
const WEEKDAY_NAMES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

type ListKind = 'service' | 'barber' | 'date' | 'time';
type Step = 'menu' | ListKind | 'name' | 'confirm' | 'change' | 'payment';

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

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

/** Conversación de reserva de un cliente. No depende de la pantalla ni de quién envía los mensajes. */
export class BookingBot {
  private step: Step = 'menu';
  private draft: Draft = {};
  private clientName = '';
  private nextId = 1;
  private bookingList: DemoBooking[] = [];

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
      return [...expired, { text: 'No pude consultar la agenda. Probá de nuevo en un momento.' }];
    }
  }

  /** Libera los turnos cuya seña no se pagó a tiempo y avisa al cliente. */
  expirePending(): BotReply[] {
    const late = this.bookingList.filter(
      (b) => b.status === 'pending_payment' && this.now() >= b.paymentDueAt
    );
    for (const b of late) b.status = 'expired';
    if (late.length && this.step === 'payment') this.step = 'menu';
    return late.map((b) => ({
      text: `Pasaron los ${DEPOSIT_PAYMENT_MINUTES} minutos y no recibimos la seña, así que liberamos el turno del ${formatDay(b.date)} a las ${b.time}.`,
      buttons: [{ id: 'book', title: 'Reservar de nuevo' }],
    }));
  }

  private async handleOption(id: string): Promise<BotReply[]> {
    const [kind, ...rest] = id.split(':');
    const value = rest.join(':');
    switch (kind) {
      case 'book':
        return this.startBooking();
      case 'mine':
        return this.showBookings();
      case 'human':
        return this.handOver();
      case 'more': {
        const [list, page] = value.split(':');
        return this.ask(list as ListKind, Number(page));
      }
      case 'service':
        this.draft.service = this.source.services.find((s) => s.id === value);
        return this.advance();
      case 'barber':
        this.draft.barber = value === 'any' ? null : this.source.barbers.find((b) => b.id === value);
        return this.advance();
      case 'date':
        this.draft.date = value;
        return this.advance();
      case 'time':
        this.draft.time = value;
        return this.advance();
      case 'confirm':
        return this.step === 'confirm' ? this.confirm() : this.advance();
      case 'change':
        return value ? this.changeField(value as ListKind) : this.askWhatToChange();
      case 'pay':
        return this.pay(value);
      case 'cancel':
        return this.askCancel(value);
      case 'cancel-yes':
        return this.cancel(value);
      default:
        return this.menu();
    }
  }

  private async handleText(text: string): Promise<BotReply[]> {
    const t = normalize(text);

    if (/\b(humano|persona|asesor)\b|\bhablar con (alguien|la barberia|ustedes)\b/.test(t)) return this.handOver();
    if (/^(mi|mis) turnos?$|\b(ver|tengo) (mi |mis |un |algun )?turnos?\b/.test(t)) return this.showBookings();
    if (/\b(cancelar|cancela|cancelo|anular)\b/.test(t)) {
      if (this.step !== 'menu' && this.step !== 'payment') {
        this.reset();
        return [{ text: 'Listo, no reservé nada.', buttons: this.menuButtons() }];
      }
      return this.showBookings();
    }
    if (/^(menu|inicio|empezar|volver)$/.test(t)) return this.menu();

    if (this.step === 'name') {
      const name = text.replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!/\p{L}{2,}/u.test(name)) return [{ text: 'Decime tu nombre y apellido para anotar el turno.' }];
      this.clientName = name;
      return this.advance();
    }
    if (this.step === 'confirm') {
      if (/^(si|dale|ok|oka|listo|confirmo|confirmar|de una|perfecto)\b/.test(t)) return this.confirm();
      if (/^no\b/.test(t)) {
        const changed = await this.applyText(text);
        return changed ? this.advance() : this.askWhatToChange();
      }
    }

    const fresh = this.step === 'menu' || this.step === 'payment';
    if (fresh) this.draft = {};
    if (await this.applyText(text)) return this.advance(true);
    if (fresh) {
      if (/\b(turno|reserva|reservar|agendar|lugar|cita)\b/.test(t)) return this.startBooking();
      return this.menu();
    }
    const again = this.step === 'change' ? this.askWhatToChange() : await this.advance();
    again[0] = { ...again[0], text: `No te entendí. ${again[0].text}` };
    return again;
  }

  /** Suma al turno lo que se entendió del texto. Devuelve false si no había nada útil. */
  private async applyText(text: string): Promise<boolean> {
    const found = understand(text, this.source, todayInArgentina(this.now()));
    const d = this.draft;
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

  /** Servicios entre los que dudamos tras un texto ambiguo ("un corte"). */
  private serviceChoices: DemoService[] = [];

  private reset(): void {
    this.step = 'menu';
    this.draft = {};
    this.serviceChoices = [];
  }

  private menuButtons(): ReplyOption[] {
    return [
      { id: 'book', title: 'Reservar turno' },
      { id: 'mine', title: 'Mis turnos' },
      { id: 'human', title: 'Hablar con alguien' },
    ];
  }

  private menu(): BotReply[] {
    this.reset();
    return [
      {
        text: '¡Hola! Soy el asistente de *Lion Barber*. Podés tocar una opción o escribirme directo qué turno querés.',
        buttons: this.menuButtons(),
      },
    ];
  }

  private handOver(): BotReply[] {
    this.reset();
    return [{ text: 'Dale, le aviso a la barbería y te responden por este mismo chat.' }];
  }

  private startBooking(): Promise<BotReply[]> {
    this.reset();
    return this.advance();
  }

  /** Pregunta lo primero que falte; cuando está todo, muestra el resumen. */
  private async advance(fromText = false): Promise<BotReply[]> {
    if (!fromText) this.serviceChoices = [];
    // Si falla la consulta de horarios, el próximo mensaje sigue esta reserva en vez de empezar otra.
    if (this.step === 'menu' || this.step === 'payment') this.step = 'service';
    const d = this.draft;
    if (!d.service) return this.ask('service');
    if (d.barber === undefined) return this.ask('barber');
    if (!d.date) return this.ask('date');

    const slots = await this.freeSlots(d.date, d.barber, d.service.duration);
    if (!slots.length) {
      const day = formatDay(d.date);
      d.date = undefined;
      const [question] = await this.ask('date');
      return [{ ...question, text: `El ${day} no quedan turnos${this.withBarber()}. ${question.text}` }];
    }
    if (!d.time) return this.ask('time');
    if (!slots.includes(d.time)) {
      const wanted = d.time;
      d.time = undefined;
      this.step = 'time';
      const nearest = [...slots]
        .sort((a, b) => Math.abs(toMinutes(a) - toMinutes(wanted)) - Math.abs(toMinutes(b) - toMinutes(wanted)))
        .slice(0, 3)
        .sort();
      return [
        {
          text: `El ${formatDay(d.date)} a las ${wanted} no hay lugar${this.withBarber()}. Lo más cercano es:`,
          buttons: nearest.map((time) => ({ id: `time:${time}`, title: time })),
        },
      ];
    }
    if (!this.clientName) {
      this.step = 'name';
      return [{ text: '¿A nombre de quién lo anoto?' }];
    }
    return this.summary();
  }

  private withBarber(): string {
    return this.draft.barber ? ` con ${this.draft.barber.name}` : '';
  }

  private async ask(kind: ListKind, page = 0): Promise<BotReply[]> {
    this.step = kind;
    const d = this.draft;
    if (kind === 'service') {
      const some = this.serviceChoices;
      const rows = (some.length ? some : this.source.services).map((s) => ({
        id: `service:${s.id}`,
        title: s.name,
        description: `${formatCatalogPriceArs(s.price)}, ${s.duration} min`,
      }));
      return [this.list(kind, some.length ? '¿Cuál de estos servicios querés?' : '¿Qué te hacemos?', 'Ver servicios', rows, page)];
    }
    if (kind === 'barber') {
      const rows = [
        { id: 'barber:any', title: 'Cualquiera', description: 'El primero que esté libre' },
        ...this.source.barbers.map((b) => ({ id: `barber:${b.id}`, title: b.name })),
      ];
      return [this.list(kind, `*${d.service?.name ?? 'Turno'}*, anotado. ¿Con quién querés atenderte?`, 'Ver barberos', rows, page)];
    }
    // Un botón viejo del chat puede llegar sin los datos previos.
    if (!d.service) return this.ask('service');
    const duration = d.service.duration;
    if (kind === 'date') {
      const today = todayInArgentina(this.now());
      const days = Array.from({ length: DAYS_AHEAD }, (_, i) => addDays(today, i));
      const slots = await Promise.all(days.map((day) => this.freeSlots(day, d.barber ?? null, duration)));
      const rows = days.flatMap((day, i) => {
        const n = slots[i].length;
        if (!n) return [];
        const title = i === 0 ? `Hoy, ${formatDay(day)}` : i === 1 ? `Mañana, ${formatDay(day)}` : formatDay(day);
        return [{ id: `date:${day}`, title, description: n === 1 ? '1 horario libre' : `${n} horarios libres` }];
      });
      if (!rows.length) {
        this.reset();
        return [
          {
            text: 'No quedan turnos en las próximas dos semanas. ¿Querés que te responda alguien de la barbería?',
            buttons: [{ id: 'human', title: 'Hablar con alguien' }, { id: 'book', title: 'Probar otra opción' }],
          },
        ];
      }
      return [this.list(kind, `¿Qué día te queda bien${this.withBarber()}?`, 'Ver días', rows, page)];
    }
    if (!d.date) return this.ask('date');
    let slots = await this.freeSlots(d.date, d.barber ?? null, duration);
    let text = `Horarios libres para el *${formatDay(d.date)}*${this.withBarber()}. ¿Cuál preferís?`;
    if (d.period) {
      const period = d.period;
      const filtered = slots.filter((s) => isInPeriod(s, period));
      const when = period === 'mediodía' ? 'al mediodía' : `a la ${period}`;
      if (filtered.length) {
        slots = filtered;
        text = `Esto hay el *${formatDay(d.date)}* ${when}${this.withBarber()}. ¿Cuál preferís?`;
      } else {
        text = `El *${formatDay(d.date)}* no queda nada ${when}${this.withBarber()}. Estos son los otros horarios:`;
        d.period = undefined;
      }
    }
    if (!slots.length) return this.advance();
    return [this.list(kind, text, 'Ver horarios', slots.map((s) => ({ id: `time:${s}`, title: s })), page)];
  }

  /** Lista con el tope de filas de WhatsApp; si no entra todo, la última fila trae más. */
  private list(kind: ListKind, text: string, button: string, all: ReplyOption[], page: number): BotReply {
    let rows = all;
    if (all.length > MAX_LIST_ROWS) {
      const size = MAX_LIST_ROWS - 1;
      const pages = Math.ceil(all.length / size);
      const current = page % pages;
      rows = all.slice(current * size, (current + 1) * size);
      rows.push({
        id: `more:${kind}:${(current + 1) % pages}`,
        title: current + 1 < pages ? 'Ver más' : 'Volver al principio',
      });
    }
    return {
      text,
      list: {
        button,
        rows: rows.map((r) => ({
          ...r,
          title: clip(r.title, 24),
          ...(r.description ? { description: clip(r.description, 72) } : {}),
        })),
      },
    };
  }

  private summary(): BotReply[] {
    this.step = 'confirm';
    const { service, barber, date, time } = this.draft;
    if (!service || !date || !time) return this.menu();
    const price = parseArsAmount(service.price) ?? 0;
    return [
      {
        text: [
          `*${service.name}* con ${barber ? barber.name : 'el barbero que esté libre'}`,
          `${formatDay(date)} a las *${time}*`,
          `A nombre de ${this.clientName}`,
          '',
          `Sale ${formatPesos(price)}. Para confirmarlo se paga una seña de *${formatPesos(calculateDepositAmountArs(price, DEPOSIT_PERCENT))}* y el resto en el local.`,
          '',
          '¿Lo reservo?',
        ].join('\n'),
        buttons: [{ id: 'confirm', title: 'Sí, reservar' }, { id: 'change', title: 'Cambiar algo' }],
      },
    ];
  }

  private askWhatToChange(): BotReply[] {
    if (!this.draft.service) return this.menu();
    this.step = 'change';
    return [
      {
        text: '¿Qué querés cambiar?',
        list: {
          button: 'Ver opciones',
          rows: [
            { id: 'change:service', title: 'Servicio' },
            { id: 'change:barber', title: 'Barbero' },
            { id: 'change:date', title: 'Día' },
            { id: 'change:time', title: 'Horario' },
          ],
        },
      },
    ];
  }

  private changeField(field: ListKind): Promise<BotReply[]> {
    this.draft[field] = undefined;
    if (field === 'time' || field === 'date') this.draft.period = undefined;
    return this.advance();
  }

  private async confirm(): Promise<BotReply[]> {
    const { service, date, time } = this.draft;
    if (!service || !date || !time) return this.advance();
    const barber = await this.findFreeBarber(date, time, service.duration, this.draft.barber ?? null);
    if (!barber) {
      // Se ocupó mientras conversábamos: advance() ofrece los horarios más cercanos.
      return this.advance();
    }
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
    this.step = 'payment';
    return [
      {
        text: `Te guardo el lugar con ${barber.name} por *${DEPOSIT_PAYMENT_MINUTES} minutos*. Pagá la seña de *${formatPesos(booking.depositArs)}* con Mercado Pago y queda confirmado.`,
        buttons: [{ id: `pay:${booking.id}`, title: 'Pagar seña' }, { id: `cancel:${booking.id}`, title: 'Cancelar turno' }],
      },
    ];
  }

  private pay(id: string): BotReply[] {
    const b = this.bookingList.find((x) => x.id === id);
    if (!b || b.status === 'cancelled' || b.status === 'expired') {
      return [{ text: 'Ese turno ya no está reservado.', buttons: [{ id: 'book', title: 'Reservar de nuevo' }] }];
    }
    if (b.status === 'scheduled') return [{ text: 'La seña de ese turno ya está paga.' }];
    b.status = 'scheduled';
    if (this.step === 'payment') this.reset();
    return [
      {
        text: `¡Listo, ${b.name.split(' ')[0]}! Recibimos la seña y tu turno quedó *confirmado*.\n\n${b.service.name} con ${b.barber.name}\n${formatDay(b.date)} a las *${b.time}*\n${SHOP_ADDRESS}\n\nSi no podés venir, avisame por acá.`,
        buttons: [{ id: 'mine', title: 'Mis turnos' }],
      },
    ];
  }

  private activeBookings(): DemoBooking[] {
    return this.bookingList.filter(
      (b) =>
        (b.status === 'scheduled' || b.status === 'pending_payment') && startsAt(b.date, b.time) > this.now()
    );
  }

  private showBookings(): BotReply[] {
    this.reset();
    const active = this.activeBookings();
    if (!active.length) {
      return [{ text: 'No tenés turnos reservados.', buttons: [{ id: 'book', title: 'Reservar turno' }] }];
    }
    return active.map((b) => ({
      text: `*${formatDay(b.date)} a las ${b.time}*\n${b.service.name} con ${b.barber.name}\n${b.status === 'scheduled' ? 'Confirmado' : 'Falta pagar la seña'}`,
      buttons: [
        ...(b.status === 'pending_payment' ? [{ id: `pay:${b.id}`, title: 'Pagar seña' }] : []),
        { id: `cancel:${b.id}`, title: 'Cancelar turno' },
      ],
    }));
  }

  private refundable(b: DemoBooking): boolean {
    return startsAt(b.date, b.time) - this.now() >= DEPOSIT_REFUND_MIN_HOURS * 3_600_000;
  }

  private askCancel(id: string): BotReply[] {
    const b = this.activeBookings().find((x) => x.id === id);
    if (!b) return [{ text: 'Ese turno ya no está reservado.', buttons: this.menuButtons() }];
    const deposit =
      b.status !== 'scheduled'
        ? ''
        : this.refundable(b)
          ? ` Te devolvemos la seña de ${formatPesos(b.depositArs)}.`
          : ` Faltan menos de ${DEPOSIT_REFUND_MIN_HOURS} horas, así que la seña no se devuelve.`;
    return [
      {
        text: `¿Cancelo el turno del ${formatDay(b.date)} a las ${b.time}?${deposit}`,
        buttons: [{ id: `cancel-yes:${b.id}`, title: 'Sí, cancelar' }, { id: 'mine', title: 'No, lo dejo' }],
      },
    ];
  }

  private cancel(id: string): BotReply[] {
    const b = this.activeBookings().find((x) => x.id === id);
    if (!b) return [{ text: 'Ese turno ya no está reservado.', buttons: this.menuButtons() }];
    const refund = b.status === 'scheduled' && this.refundable(b);
    b.status = 'cancelled';
    this.reset();
    return [
      {
        text: `Turno cancelado.${refund ? ` La seña de ${formatPesos(b.depositArs)} vuelve a tu cuenta de Mercado Pago.` : ''}`,
        buttons: [{ id: 'book', title: 'Reservar otro' }],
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
