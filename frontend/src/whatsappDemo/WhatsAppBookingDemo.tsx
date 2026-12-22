import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CheckCheck, Mic, RotateCcw, SendHorizontal, Trash2 } from 'lucide-react';
import { LION_LOGO_URL } from '../constants/brandLogo';
import { AiBot, type AskModel } from './aiBot';
import { BookingBot } from './bookingBot';
import { BookingDesk, formatDay, formatPesos } from './bookingDesk';
import type { BookingSource, BotInput, BotReply, DemoBooking } from './types';
import { browserVoice, VoiceUnavailable, type VoiceInput } from './voice';

interface ChatMessage {
  id: number;
  from: 'client' | 'shop';
  at: string;
  reply: BotReply;
  /** Duración, si fue una nota de voz. */
  voiceSeconds?: number;
}

type Recording = {
  phase: 'starting' | 'listening' | 'ended' | 'finishing';
  seconds: number;
};

const AI_EXAMPLES = [
  '¿Tenés algo mañana después de las 6?',
  'Corte y barba para el sábado a la tarde',
  'Quiero hacerme la barba, me da igual con quién',
  '¿Cuánto sale el corte?',
];

const EXAMPLES = [
  'Arreglo de barba mañana a la tarde',
  '¿Tenés lugar el sábado con Jaime?',
  'Rapado con cualquiera a las 5',
  '¿Cuánto sale el corte?',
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

function duration(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

type Props = {
  source: BookingSource;
  /** De dónde salen los horarios que se muestran. */
  sourceNote: string;
  logoUrl?: string;
  /** IA que conversa con el cliente. Sin esto contesta el bot de reglas. */
  ask?: AskModel;
  loadVoice?: () => VoiceInput | null | Promise<VoiceInput | null>;
};

export default function WhatsAppBookingDemo({
  source,
  sourceNote,
  logoUrl = LION_LOGO_URL,
  ask,
  loadVoice = browserVoice,
}: Props) {
  const [round, setRound] = useState(0);
  /** undefined = todavía no se sabe si se pueden mandar audios. */
  const [voice, setVoice] = useState<VoiceInput | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve(loadVoice())
      .catch(() => null)
      .then((v) => {
        if (!cancelled) setVoice(v);
      });
    return () => {
      cancelled = true;
    };
  }, [loadVoice]);

  return (
    <main className="min-h-screen bg-[#e5c185] font-sans text-zinc-950">
      <Conversation
        key={round}
        source={source}
        sourceNote={sourceNote}
        logoUrl={logoUrl}
        ask={ask}
        voice={voice}
        onVoiceUnavailable={() => setVoice(null)}
        onRestart={() => setRound((n) => n + 1)}
      />
    </main>
  );
}

function Conversation({
  source,
  sourceNote,
  logoUrl,
  ask,
  voice,
  onVoiceUnavailable,
  onRestart,
}: {
  key?: number;
  source: BookingSource;
  sourceNote: string;
  logoUrl: string;
  ask?: AskModel;
  voice: VoiceInput | null | undefined;
  onVoiceUnavailable: () => void;
  onRestart: () => void;
}) {
  const bot = useMemo(() => {
    const desk = new BookingDesk(source);
    return ask ? new AiBot(desk, ask) : new BookingBot(desk);
  }, [ask, source]);
  const [aiMissing, setAiMissing] = useState(false);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [voiceNote, setVoiceNote] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [bookings, setBookings] = useState<DemoBooking[]>([]);
  const [draft, setDraft] = useState('');
  const [typing, setTyping] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const busy = useRef(false);
  const alive = useRef(true);
  const nextId = useRef(1);
  const thread = useRef<HTMLDivElement>(null);

  const add = useCallback((from: ChatMessage['from'], replies: BotReply[], voiceSeconds?: number) => {
    const at = clockTime();
    setMessages((prev) => [...prev, ...replies.map((reply) => ({ id: nextId.current++, from, at, reply, voiceSeconds }))]);
  }, []);

  const send = useCallback(
    async (input: BotInput, voiceSeconds?: number) => {
      if (busy.current || !input.text.trim()) return;
      busy.current = true;
      add('client', [{ text: input.text.trim() }], voiceSeconds);
      setVoiceNote('');
      setTyping(true);
      const [replies] = await Promise.all([bot.handle(input), pause(900)]);
      busy.current = false;
      if (!alive.current) return;
      setTyping(false);
      add('shop', replies);
      setNow(Date.now());
      setBookings(bot.bookings);
      setAiMissing(bot instanceof AiBot && !bot.usingAi);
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
  }, [messages, typing, voiceNote]);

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

  const listening = recording?.phase === 'listening';
  useEffect(() => {
    if (!listening) return;
    const timer = window.setInterval(
      () => setRecording((r) => (r?.phase === 'listening' ? { ...r, seconds: r.seconds + 1 } : r)),
      1000
    );
    return () => window.clearInterval(timer);
  }, [listening]);

  /** Cada grabación tiene su número, para ignorar lo que llegue de una que ya se descartó. */
  const take = useRef(0);
  useEffect(
    () => () => {
      if (take.current) void voice?.stop();
      take.current = 0;
    },
    [voice]
  );

  const record = () => {
    if (!voice || recording || busy.current) return;
    const id = Date.now();
    take.current = id;
    setVoiceNote('');
    setRecording({ phase: 'starting', seconds: 0 });
    const fail = (message: string) => {
      if (take.current !== id) return;
      take.current = 0;
      setRecording(null);
      setVoiceNote(message);
    };
    voice
      .start((failed) => {
        if (failed) fail('Se cortó la grabación. Probá de nuevo.');
        else if (take.current === id) setRecording((r) => r && { ...r, phase: 'ended' });
      })
      .then(() => {
        if (take.current === id) setRecording({ phase: 'listening', seconds: 0 });
      })
      .catch((err) => {
        if (err instanceof VoiceUnavailable) {
          fail('No tengo permiso para usar el micrófono. Podés seguir escribiendo.');
          onVoiceUnavailable();
        } else {
          fail('No pude empezar a grabar. Probá de nuevo.');
        }
      });
  };

  const discardRecording = () => {
    take.current = 0;
    setRecording(null);
    void voice?.stop();
  };

  const sendRecording = async () => {
    if (!voice || !recording) return;
    const id = take.current;
    const seconds = Math.max(1, recording.seconds);
    setRecording({ ...recording, phase: 'finishing' });
    const text = await voice.stop().catch(() => '');
    if (take.current !== id || !alive.current) return;
    take.current = 0;
    setRecording(null);
    if (text) void send({ text, voice: true }, seconds);
    else setVoiceNote('No se escuchó nada. Probá grabar de nuevo.');
  };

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
          {voice ? 'Escribí o mandá un audio' : 'Escribí'} como si fueras un cliente.{' '}
          {ask && !aiMissing ? 'Te contesta una IA que mira la agenda.' : 'El bot te contesta charlando.'}
        </p>
        {voice === null && (
          <p className="mt-2 max-w-md text-[15px] leading-relaxed">
            Para mandar audios, abrí esta página en Chrome desde la computadora y permití el micrófono.
          </p>
        )}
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
          {aiMissing && (
            <p className="mx-auto max-w-[19rem] rounded-lg bg-[#fff3c4] px-3 py-1.5 text-center text-[13px] leading-snug text-zinc-800">
              La IA no está disponible acá, así que contesta un bot con respuestas armadas.
            </p>
          )}
          {messages.map((m) => (
            <Bubble key={m.id} message={m} disabled={typing || Boolean(recording)} onPick={send} />
          ))}
          {typing && (
            <p className="w-fit rounded-xl rounded-tl-none bg-white px-4 py-2 text-sm text-zinc-600">escribiendo…</p>
          )}
          {voiceNote && (
            <p className="mx-auto max-w-[19rem] rounded-lg bg-white/80 px-3 py-1.5 text-center text-[13px] leading-snug text-zinc-800">
              {voiceNote}
            </p>
          )}
        </div>

        {recording ? (
          <RecordingBar recording={recording} onDiscard={discardRecording} onSend={() => void sendRecording()} />
        ) : (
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
            {voice && !draft.trim() ? (
              <button type="button" aria-label="Grabar audio" disabled={typing} onClick={record} className={ROUND_BUTTON}>
                <Mic size={20} aria-hidden />
              </button>
            ) : (
              <button type="submit" aria-label="Enviar" className={ROUND_BUTTON}>
                <SendHorizontal size={20} aria-hidden />
              </button>
            )}
          </form>
        )}
      </section>

      <section aria-labelledby="demo-ejemplos" className="md:col-start-1 md:row-start-2">
        <h2 id="demo-ejemplos" className="font-bold">
          Probá con uno de estos mensajes
        </h2>
        <div className="mt-2 flex flex-wrap gap-2">
          {(ask && !aiMissing ? AI_EXAMPLES : EXAMPLES).map((text) => (
            <button
              key={text}
              type="button"
              disabled={typing || Boolean(recording)}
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

const ROUND_BUTTON =
  'flex h-11 w-11 flex-none items-center justify-center rounded-full bg-[#075e54] text-white hover:bg-[#064c44] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#075e54] disabled:opacity-60';

function RecordingBar({
  recording,
  onDiscard,
  onSend,
}: {
  recording: Recording;
  onDiscard: () => void;
  onSend: () => void;
}) {
  const { phase, seconds } = recording;
  const label = {
    starting: 'Activando el micrófono…',
    listening: 'Grabando',
    ended: 'Listo para enviar',
    finishing: 'Enviando…',
  }[phase];
  return (
    <div className="flex items-center gap-2 bg-[#f0f2f5] p-2">
      <button
        type="button"
        aria-label="Descartar audio"
        onClick={onDiscard}
        className="flex h-11 w-11 flex-none items-center justify-center rounded-full text-zinc-700 hover:bg-zinc-200 focus-visible:outline-2 focus-visible:outline-[#075e54]"
      >
        <Trash2 size={20} aria-hidden />
      </button>
      <p className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-full bg-white px-4 text-base text-zinc-900">
        {phase === 'listening' && (
          <span className="h-2.5 w-2.5 flex-none rounded-full bg-red-600 motion-safe:animate-pulse" aria-hidden />
        )}
        <span role="status">{label}</span>
        {phase !== 'starting' && <span className="ml-auto tabular-nums">{duration(seconds)}</span>}
      </p>
      <button
        type="button"
        aria-label="Enviar audio"
        disabled={phase === 'starting' || phase === 'finishing'}
        onClick={onSend}
        className={ROUND_BUTTON}
      >
        <SendHorizontal size={20} aria-hidden />
      </button>
    </div>
  );
}

function Bubble({
  message,
  disabled,
  onPick,
}: {
  key?: number;
  message: ChatMessage;
  disabled: boolean;
  onPick: (input: BotInput) => Promise<void>;
}) {
  const { reply, from, at, voiceSeconds } = message;
  const option =
    'flex min-h-11 w-full items-center justify-center gap-2 bg-white px-3 py-2 text-[15px] font-bold text-[#027a63] hover:bg-zinc-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#075e54]';
  if (from === 'client') {
    return (
      <div className="ml-auto w-fit max-w-[82%] rounded-xl rounded-tr-none bg-[#d9fdd3] px-3 py-1.5 text-[15px] leading-snug">
        {voiceSeconds !== undefined && (
          <span className="mb-0.5 flex items-center gap-1 text-[13px] font-bold text-[#075e54]">
            <Mic size={15} aria-hidden /> Audio de {duration(voiceSeconds)}
          </span>
        )}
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
        {reply.link && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => void onPick({ text: 'Pago de la seña enviado', optionId: reply.link?.id })}
            className="block min-h-11 text-left font-medium text-[#0369a1] underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-[#075e54]"
          >
            {reply.link.title}
          </button>
        )}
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
    </div>
  );
}

function AgendaRow({ booking: b, now }: { key?: string; booking: DemoBooking; now: number }) {
  const left = Math.max(0, Math.ceil((b.paymentDueAt - now) / 1000));
  const released = b.status === 'cancelled' || b.status === 'expired';
  const status = {
    pending_payment: `Esperando la seña, quedan ${duration(left)}`,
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
