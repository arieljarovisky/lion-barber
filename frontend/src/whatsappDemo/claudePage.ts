import { ModelError, type AgendaTool, type AskModel, type ChatTurn } from './aiBot';
import { VoiceUnavailable, type VoiceInput } from './voice';

/**
 * IA y dictado para la versión de la demo publicada como página de Claude: usa la cuenta de quien la abre,
 * sin claves. En el sitio de la barbería no hay `window.claude` y nada de esto se activa.
 */
interface SampleOptions {
  model: string;
  modelTier: 'default';
  effort: 'medium';
  tools: AgendaTool[];
}
interface Sample {
  json(turns: ChatTurn[], options: SampleOptions): Promise<unknown>;
}
interface Dictation {
  start(options: { language: string }): Promise<void>;
  stop(): Promise<void>;
  onFinal(handler: (e: { text: string }) => void): () => void;
  onState(handler: (e: { state: string; reason?: string }) => void): () => void;
}
interface ClaudeRuntime {
  use(name: 'sample'): Promise<Sample | null>;
  use(name: 'dictation'): Promise<Dictation | null>;
}

const runtime = () => (window as unknown as { claude?: ClaudeRuntime }).claude;

/** El modelo con el que se calculó el costo mensual. */
const MODEL = 'claude-haiku-5-5';

const FORMAT =
  'Respondé solo con un objeto JSON {"mensaje": "..."} con el texto que le mandás al cliente ahora. Ejemplo: {"mensaje": "¡Dale! ¿Qué día te queda bien?"}';

const UNAVAILABLE = [
  'not_granted',
  'sampling_disabled',
  'not_declared',
  'capability_disabled',
  'capability_removed',
  'tools_unavailable',
];

export function claudeModel(): AskModel {
  const sample = runtime()?.use('sample') ?? Promise.resolve(null);
  return async ([instructions, ...turns], tools) => {
    const ask = await sample;
    if (!ask) throw new ModelError('unavailable');
    let answer: unknown;
    try {
      answer = await ask.json([{ ...instructions, content: `${instructions.content}\n\n${FORMAT}` }, ...turns], {
        model: MODEL,
        modelTier: 'default',
        effort: 'medium',
        tools,
      });
    } catch (err) {
      const { code, text } = err as { code?: string; text?: string };
      // Contestó bien pero sin el formato pedido.
      if (code === 'invalid_json' && text?.trim() && !/[{}]/.test(text)) return text.trim();
      console.error('[Demo WhatsApp] Claude', code);
      if (code && UNAVAILABLE.includes(code)) throw new ModelError('unavailable');
      throw new ModelError(code === 'rate_limited' ? 'limit' : 'failed');
    }
    const message = (answer as { mensaje?: unknown } | null)?.mensaje;
    if (typeof message !== 'string' || !message.trim()) throw new ModelError('failed');
    return message.trim();
  };
}

export async function claudeVoice(): Promise<VoiceInput | null> {
  const dictation = await runtime()?.use('dictation');
  if (!dictation) return null;
  let heard = '';
  let notify: ((failed: boolean) => void) | null = null;
  dictation.onFinal(({ text }) => {
    heard += text;
  });
  dictation.onState(({ state, reason }) => {
    if (state !== 'idle') return;
    notify?.(!['stopped', 'viewer_stopped', 'hidden', 'time_limit'].includes(reason ?? ''));
    notify = null;
  });
  return {
    async start(onEnd) {
      heard = '';
      try {
        // Sin nada antes del start(): tiene que salir del toque del botón.
        await dictation.start({ language: 'es' });
        notify = onEnd;
      } catch (err) {
        const { code } = err as { code?: string };
        if (code === 'not_granted' || code === 'unavailable') throw new VoiceUnavailable(code);
        throw new Error(code);
      }
    },
    async stop() {
      notify = null;
      await dictation.stop();
      return heard.trim();
    },
  };
}
