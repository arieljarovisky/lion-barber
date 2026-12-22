import { useEffect, useState } from 'react';
import { api } from '../api';
import { sampleSource } from '../whatsappDemo/sampleSource';
import type { BookingSource } from '../whatsappDemo/types';
import WhatsAppBookingDemo from '../whatsappDemo/WhatsAppBookingDemo';

/** Agenda real, solo consultas: los turnos de la demo quedan en el navegador. */
async function loadLiveSource(): Promise<BookingSource> {
  const [services, barbers] = await Promise.all([api.getServices(), api.getBarbers()]);
  if (!Array.isArray(services) || !Array.isArray(barbers) || !services.length || !barbers.length) {
    throw new Error('Catálogo vacío');
  }
  return {
    services: services.filter((s) => !s.internal),
    barbers: barbers.map((b) => ({ id: b.id, name: b.name })),
    getSlots: async (date, barberId, durationMinutes) =>
      (barberId
        ? await api.getAvailability(date, barberId, durationMinutes)
        : await api.getAvailabilityAny(date, durationMinutes)
      ).slots,
  };
}

export default function WhatsAppDemoPage() {
  const [loaded, setLoaded] = useState<{ source: BookingSource; note: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadLiveSource()
      .then((source) => ({ source, note: 'Los horarios son los de la agenda real.' }))
      .catch(() => ({ source: sampleSource, note: 'Los horarios son de ejemplo.' }))
      .then((result) => {
        if (!cancelled) setLoaded(result);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!loaded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#e5c185] font-sans font-medium text-zinc-950">
        Cargando la agenda…
      </div>
    );
  }
  return <WhatsAppBookingDemo source={loaded.source} sourceNote={loaded.note} />;
}
