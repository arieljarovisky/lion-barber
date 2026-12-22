export interface DemoService {
  id: string;
  name: string;
  /** Precio de catálogo tal como lo devuelve la API (ej. "$20.000"). */
  price: string;
  duration: number;
  desc?: string;
}

export interface DemoBarber {
  id: string;
  name: string;
}

/** De dónde salen servicios, barberos y horarios. Solo lectura: la demo nunca crea turnos reales. */
export interface BookingSource {
  services: DemoService[];
  barbers: DemoBarber[];
  /** Horarios libres (HH:mm). `barberId` null = cualquier barbero. */
  getSlots(date: string, barberId: string | null, durationMinutes: number): Promise<string[]>;
}

export interface ReplyOption {
  id: string;
  title: string;
}

/** Mensaje del bot. Los botones solo se usan en el primer saludo; el resto se conversa. */
export interface BotReply {
  text: string;
  /** WhatsApp admite hasta 3 botones de 20 caracteres. */
  buttons?: ReplyOption[];
  /** Enlace dentro del mensaje (en la demo, el pago simulado de la seña). */
  link?: ReplyOption;
}

export interface BotInput {
  /** Texto escrito, o el título de la opción tocada. */
  text: string;
  /** Id de la opción, si el cliente tocó un botón o un enlace. */
  optionId?: string;
  /** Es la transcripción de una nota de voz. */
  voice?: boolean;
}

export interface ChatBot {
  readonly bookings: DemoBooking[];
  handle(input: BotInput): Promise<BotReply[]>;
  /** Libera los turnos con la seña vencida y devuelve los avisos para el cliente. */
  expirePending(): BotReply[];
}

export type BookingStatus = 'pending_payment' | 'scheduled' | 'cancelled' | 'expired';

export interface DemoBooking {
  id: string;
  name: string;
  service: DemoService;
  barber: DemoBarber;
  date: string;
  time: string;
  depositArs: number;
  /** Epoch ms en que vence el plazo para pagar la seña. */
  paymentDueAt: number;
  status: BookingStatus;
}
