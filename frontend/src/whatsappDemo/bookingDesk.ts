import { DEPOSIT_PAYMENT_MINUTES } from '../constants/depositPayment';
import { DEPOSIT_PERCENT } from '../constants/deposit';
import { calculateDepositAmountArs, parseArsAmount } from '../utils/money';
import type { BookingSource, DemoBarber, DemoBooking, DemoService } from './types';
import { addDays, weekdayOf } from './understand';

const DAYS_AHEAD = 14;
/** Igual que DEPOSIT_REFUND_MIN_HOURS del backend. */
export const DEPOSIT_REFUND_MIN_HOURS = 2;
const WEEKDAY_NAMES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

export function toMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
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

export function depositFor(service: DemoService): number {
  return calculateDepositAmountArs(parseArsAmount(service.price) ?? 0, DEPOSIT_PERCENT);
}

export interface BookingRequest {
  name: string;
  service: DemoService;
  /** null = cualquiera que esté libre. */
  barber: DemoBarber | null;
  date: string;
  time: string;
}

/** Turnos de un cliente y reglas de la agenda. La usan el bot de reglas y el de IA. */
export class BookingDesk {
  private nextId = 1;
  private readonly list: DemoBooking[] = [];

  constructor(
    readonly source: BookingSource,
    readonly now: () => number = Date.now
  ) {}

  get bookings(): DemoBooking[] {
    return this.list.map((b) => ({ ...b }));
  }

  today(): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Argentina/Buenos_Aires',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(this.now());
  }

  nextDays(): string[] {
    return Array.from({ length: DAYS_AHEAD }, (_, i) => addDays(this.today(), i));
  }

  find(id: string): DemoBooking | undefined {
    return this.list.find((b) => b.id === id);
  }

  pending(): DemoBooking | undefined {
    return this.list.find((b) => b.status === 'pending_payment');
  }

  active(): DemoBooking[] {
    return this.list
      .filter((b) => (b.status === 'scheduled' || b.status === 'pending_payment') && startsAt(b.date, b.time) > this.now())
      .sort((a, b) => startsAt(a.date, a.time) - startsAt(b.date, b.time));
  }

  /** Si al cancelarlo ahora corresponde devolver la seña. */
  refundable(b: DemoBooking): boolean {
    return b.status === 'scheduled' && startsAt(b.date, b.time) - this.now() >= DEPOSIT_REFUND_MIN_HOURS * 3_600_000;
  }

  /** Libera los turnos cuya seña no se pagó a tiempo. */
  expireLate(): DemoBooking[] {
    const late = this.list.filter((b) => b.status === 'pending_payment' && this.now() >= b.paymentDueAt);
    for (const b of late) b.status = 'expired';
    return late;
  }

  /** Guarda el lugar a la espera de la seña. null si el horario ya no está libre. */
  async reserve({ name, service, barber: wanted, date, time }: BookingRequest): Promise<DemoBooking | null> {
    const barber = await this.findFreeBarber(date, time, service.duration, wanted);
    if (!barber) return null;
    const booking: DemoBooking = {
      id: String(this.nextId++),
      name,
      service,
      barber,
      date,
      time,
      depositArs: depositFor(service),
      paymentDueAt: this.now() + DEPOSIT_PAYMENT_MINUTES * 60_000,
      status: 'pending_payment',
    };
    this.list.push(booking);
    return booking;
  }

  /** Horarios libres descontando los que ya pasaron y los reservados en esta misma charla. */
  async freeSlots(date: string, barber: DemoBarber | null, duration: number): Promise<string[]> {
    const taken = this.list.filter(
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

  async findFreeBarber(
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
