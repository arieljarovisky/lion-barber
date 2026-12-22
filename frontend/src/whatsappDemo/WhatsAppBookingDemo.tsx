import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CheckCheck, List, RotateCcw, SendHorizontal, X } from 'lucide-react';
import { LION_LOGO_URL } from '../constants/brandLogo';
import { BookingBot, formatDay, formatPesos } from './bookingBot';
import type { BookingSource, BotInput, BotReply, DemoBooking } from './types';

interface ChatMessage {
  id: number;
  from: 'client' | 'shop';
  at: string;
  reply: BotReply;
}

const EXAMPLES = [
  'Arreglo de barba mañana a la tarde',
  '¿Tenés lugar el sábado con Toni?',
  'Rapado con cualquiera a las 5',
  'Mis turnos',
];

function clockTime(): string {
  return new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
}

/** *negrita* como la muestra WhatsApp. */
function formatted(text: string): ReactNode[] {
  return text.split(/(\*[^*\n]+\*)/g).map((part, i) =>
    part.startsWith('*') && part.length > 2 ? <strong key={i}>{part.slice(1, -1)}</strong> : part
  );
}

const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

type Props = {
  source: BookingSource;
  /** De dónde salen los horarios que se muestran. */
  sourceNote: string;
  logoUrl?: string;
};

export default function WhatsAppBookingDemo({ source, sourceNote, logoUrl = LION_LOGO_URL }: Props) {
  const [round, setRound] = useState(0);
  return (
    <main className="min-h-screen bg-[#e5c185] font-sans text-zinc-950">
      <Conversation
        key={round}
        source={source}
        sourceNote={sourceNote}
        logoUrl={logoUrl}
        onRestart={() => setRound((n) => n + 1)}
      />
    </main>
  );
}

function Conversation({
  source,
  sourceNote,
  logoUrl,
  onRestart,
}: Required<Props> & { key?: number; onRestart: () => void }) {
  const bot = useMemo(() => new BookingBot(source), [source]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [bookings, setBookings] = useState<DemoBooking[]>([]);
  const [draft, setDraft] = useState('');
  const [typing, setTyping] = useState(false);
  const [openList, setOpenList] = useState<BotReply['list'] | null>(null);
  const busy = useRef(false);
  const alive = useRef(true);
  const nextId = useRef(1);
  const thread = useRef<HTMLDivElement>(null);

  const add = useCallback((from: ChatMessage['from'], replies: BotReply[]) => {
    setMessages((prev) => [...prev, ...replies.map((reply) => ({ id: nextId.current++, from, at: clockTime(), reply }))]);
  }, []);

  const send = useCallback(
    async (input: BotInput) => {
      if (busy.current || !input.text.trim()) return;
      busy.current = true;
      setOpenList(null);
      add('client', [{ text: input.text.trim() }]);
      setTyping(true);
      const [replies] = await Promise.all([bot.handle(input), pause(600)]);
      busy.current = false;
      if (!alive.current) return;
      setTyping(false);
      add('shop', replies);
      setBookings(bot.bookings);
    },
    [add, bot]
  );

  useEffect(() => {
    alive.current = true;
    void send({ text: 'Hola' });
    return () => {
      alive.current = false;
    };
  }, [send]);

  useEffect(() => {
    const el = thread.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, typing]);

  const [now, setNow] = useState(() => Date.now());
  const waitingPayment = bookings.some((b) => b.status === 'pending_payment');
  useEffect(() => {
    if (!waitingPayment) return;
    const timer = window.setInterval(() => {
      setNow(Date.now());
      if (busy.current) return;
      const expired = bot.expirePending();
      if (expired.length) {
        add('shop', expired);
        setBookings(bot.bookings);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [add, bot, waitingPayment]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy.current || !draft.trim()) return;
    void send({ text: draft });
    setDraft('');
  };

  return (
    <div className="mx-auto grid max-w-6xl gap-x-10 gap-y-6 px-4 py-6 md:grid-cols-[minmax(0,1fr)_minmax(0,390px)] md:grid-rows-[auto_auto_1fr] md:items-start md:py-10 lg:px-8">
      <header className="md:col-start-1 md:row-start-1">
        <h1 className="max-w-lg text-3xl font-black leading-[1.05] tracking-tight sm:text-4xl lg:text-5xl">
          Reservá un turno por WhatsApp
        </h1>
        <p className="mt-3 max-w-md text-base font-medium leading-relaxed">
          Escribí como si fueras un cliente, o tocá las opciones del chat.
        </p>
      </header>

      <section
        aria-label="Chat de prueba"
        className="relative flex h-[min(700px,calc(100dvh-2rem))] min-h-[520px] flex-col overflow-hidden rounded-[2rem] border-[6px] border-zinc-950 bg-[#efeae2] md:col-start-2 md:row-span-3 md:row-start-1"
      >
        <div className="flex items-center gap-3 bg-[#075e54] px-3 py-2.5 text-white">
          <img src={logoUrl} alt="" className="h-10 w-10 rounded-full bg-zinc-950 object-contain p-0.5" />
          <div className="min-w-0 flex-1">
            <p className="truncate font-bold leading-tight">Lion Barber</p>
            <p className="text-sm leading-tight text-white/85">{typing ? 'escribiendo…' : 'en línea'}</p>
          </div>
          <button
            type="button"
            onClick={onRestart}
            className="flex h-11 items-center gap-1.5 rounded-lg px-2.5 text-sm font-bold hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-white"
          >
            <RotateCcw size={16} aria-hidden /> Reiniciar
          </button>
        </div>

        <div ref={thread} role="log" aria-live="polite" className="flex-1 space-y-2 overflow-y-auto px-3 py-4">
          <p className="mx-auto max-w-[19rem] rounded-lg bg-[#fff3c4] px-3 py-1.5 text-center text-[13px] leading-snug text-zinc-800">
            Es una demo: no se reserva ni se cobra nada de verdad. {sourceNote}
          </p>
          {messages.map((m) => (
            <Bubble key={m.id} message={m} disabled={typing} onPick={send} onOpenList={setOpenList} />
          ))}
          {typing && (
            <p className="w-fit rounded-xl rounded-tl-none bg-white px-4 py-2 text-sm text-zinc-600">escribiendo…</p>
          )}
        </div>

        <form onSubmit={submit} className="flex gap-2 bg-[#f0f2f5] p-2">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Escribí un mensaje"
            aria-label="Mensaje"
            maxLength={300}
            autoComplete="off"
            className="h-11 min-w-0 flex-1 rounded-full bg-white px-4 text-base text-zinc-900 outline-none placeholder:text-zinc-500 focus-visible:ring-2 focus-visible:ring-[#075e54]"
          />
          <button
            type="submit"
            aria-label="Enviar"
            className="flex h-11 w-11 flex-none items-center justify-center rounded-full bg-[#075e54] text-white hover:bg-[#064c44] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#075e54]"
          >
            <SendHorizontal size={20} aria-hidden />
          </button>
        </form>

        {openList && <OptionSheet list={openList} onClose={() => setOpenList(null)} onPick={send} />}
      </section>

      <section aria-labelledby="demo-ejemplos" className="md:col-start-1 md:row-start-2">
        <h2 id="demo-ejemplos" className="font-bold">
          Probá con uno de estos mensajes
        </h2>
        <div className="mt-2 flex flex-wrap gap-2">
          {EXAMPLES.map((text) => (
            <button
              key={text}
              type="button"
              disabled={typing}
              onClick={() => void send({ text })}
              className="min-h-11 rounded-2xl rounded-tr-none bg-[#d9fdd3] px-4 py-2 text-left text-[15px] font-medium hover:bg-[#c4f5bc] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-950 disabled:cursor-default"
            >
              {text}
            </button>
          ))}
        </div>
      </section>

      <section aria-labelledby="demo-agenda" className="rounded-2xl bg-zinc-950 p-5 text-white md:col-start-1 md:row-start-3">
        <h2 id="demo-agenda" className="text-lg font-bold">
          Lo que ve la barbería
        </h2>
        {bookings.length === 0 ? (
          <p className="mt-2 max-w-md text-[15px] text-zinc-300">
            Cuando termines la reserva en el chat, el turno aparece acá.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-800">
            {[...bookings].reverse().map((b) => (
              <AgendaRow key={b.id} booking={b} now={now} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Bubble({
  message,
  disabled,
  onPick,
  onOpenList,
}: {
  key?: number;
  message: ChatMessage;
  disabled: boolean;
  onPick: (input: BotInput) => Promise<void>;
  onOpenList: (list: BotReply['list']) => void;
}) {
  const { reply, from, at } = message;
  const option =
    'flex min-h-11 w-full items-center justify-center gap-2 bg-white px-3 py-2 text-[15px] font-bold text-[#027a63] hover:bg-zinc-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#075e54]';
  if (from === 'client') {
    return (
      <div className="ml-auto w-fit max-w-[82%] rounded-xl rounded-tr-none bg-[#d9fdd3] px-3 py-1.5 text-[15px] leading-snug">
        <span className="whitespace-pre-wrap break-words">{reply.text}</span>
        <span className="ml-2 inline-flex translate-y-0.5 items-center gap-0.5 text-xs text-zinc-600">
          {at} <CheckCheck size={14} className="text-[#0277a8]" aria-hidden />
        </span>
      </div>
    );
  }
  return (
    <div className="w-fit max-w-[86%] overflow-hidden rounded-xl rounded-tl-none bg-white text-[15px] leading-snug">
      <div className="px-3 py-1.5">
        <span className="whitespace-pre-wrap break-words">{formatted(reply.text)}</span>
        <span className="ml-2 text-xs text-zinc-600">{at}</span>
      </div>
      {reply.buttons?.map((b) => (
        <div key={b.id} className="border-t border-zinc-200">
          <button
            type="button"
            disabled={disabled}
            className={option}
            onClick={() => void onPick({ text: b.title, optionId: b.id })}
          >
            {b.title}
          </button>
        </div>
      ))}
      {reply.list && (
        <div className="border-t border-zinc-200">
          <button type="button" disabled={disabled} className={option} onClick={() => onOpenList(reply.list)}>
            <List size={18} aria-hidden /> {reply.list.button}
          </button>
        </div>
      )}
    </div>
  );
}

function OptionSheet({
  list,
  onClose,
  onPick,
}: {
  list: NonNullable<BotReply['list']>;
  onClose: () => void;
  onPick: (input: BotInput) => Promise<void>;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="absolute inset-0 z-10 flex flex-col justify-end bg-black/45" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={list.button}
        className="flex max-h-[80%] flex-col rounded-t-2xl bg-white"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-zinc-200 px-2 py-1.5">
          <button
            ref={closeButton}
            type="button"
            aria-label="Cerrar"
            onClick={onClose}
            className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-[#075e54]"
          >
            <X size={20} aria-hidden />
          </button>
          <p className="font-bold">{list.button}</p>
        </div>
        <ul className="overflow-y-auto pb-2">
          {list.rows.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => void onPick({ text: r.title, optionId: r.id })}
                className="min-h-12 w-full px-5 py-2 text-left hover:bg-zinc-100 focus-visible:bg-zinc-100 focus-visible:outline-none"
              >
                <span className="block text-base font-medium">{r.title}</span>
                {r.description && <span className="block text-sm text-zinc-600">{r.description}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function AgendaRow({ booking: b, now }: { key?: string; booking: DemoBooking; now: number }) {
  const left = Math.max(0, Math.ceil((b.paymentDueAt - now) / 1000));
  const countdown = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  const released = b.status === 'cancelled' || b.status === 'expired';
  const status = {
    pending_payment: `Esperando la seña, quedan ${countdown}`,
    scheduled: `Confirmado, seña de ${formatPesos(b.depositArs)} paga`,
    cancelled: 'Cancelado por el cliente, horario libre',
    expired: 'No pagó la seña, horario libre',
  }[b.status];
  return (
    <li className="flex gap-4 py-3">
      <p className={`w-20 flex-none text-2xl font-black tabular-nums ${released ? 'text-zinc-400 line-through' : 'text-[#e5c185]'}`}>
        {b.time}
      </p>
      <div className="min-w-0 text-[15px] leading-snug">
        <p className="font-bold">
          {b.name}, {formatDay(b.date).toLowerCase()}
        </p>
        <p className="text-zinc-300">
          {b.service.name} con {b.barber.name}
        </p>
        <p className={`mt-1 font-medium ${b.status === 'scheduled' ? 'text-[#7fdca0]' : 'text-zinc-300'}`}>{status}</p>
      </div>
    </li>
  );
}
