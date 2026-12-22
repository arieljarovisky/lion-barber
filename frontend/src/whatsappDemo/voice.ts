/** Escucha al cliente y devuelve lo que dijo en texto. */
export interface VoiceInput {
  /**
   * Hay que llamarla directo desde el toque del botón.
   * `onEnd` avisa si la escucha se cortó sola; `failed` indica que no se pudo escuchar.
   */
  start(onEnd: (failed: boolean) => void): Promise<void>;
  /** Termina de escuchar y devuelve todo lo que se entendió. */
  stop(): Promise<string>;
}

/** La persona no dio permiso, o este navegador no deja usar el micrófono. */
export class VoiceUnavailable extends Error {}

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  start(): void;
  stop(): void;
}

/** Reconocimiento de voz del navegador (Chrome, Edge y Safari). null si no existe. */
export function browserVoice(): VoiceInput | null {
  const w = window as unknown as Record<string, (new () => Recognition) | undefined>;
  const Recognizer = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  if (!Recognizer) return null;
  let current: Recognition | null = null;
  let heard = '';
  let ended: Promise<void> = Promise.resolve();
  return {
    start(onEnd) {
      const rec = new Recognizer();
      current = rec;
      heard = '';
      rec.lang = 'es-AR';
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (e) => {
        heard = Array.from(e.results, (r) => r[0].transcript.trim()).join(' ').trim();
      };
      return new Promise<void>((resolve, reject) => {
        let error = '';
        let started = false;
        rec.onstart = () => {
          started = true;
          resolve();
        };
        rec.onerror = (e) => {
          error = e.error;
        };
        ended = new Promise((done) => {
          rec.onend = () => {
            const denied = error === 'not-allowed' || error === 'service-not-allowed' || error === 'audio-capture';
            reject(denied ? new VoiceUnavailable(error) : new Error(error || 'cortado'));
            done();
            if (current === rec) {
              current = null;
              if (started) onEnd(Boolean(error) && error !== 'no-speech');
            }
          };
        });
        rec.start();
      });
    },
    async stop() {
      const rec = current;
      current = null;
      rec?.stop();
      await ended;
      return heard;
    },
  };
}
