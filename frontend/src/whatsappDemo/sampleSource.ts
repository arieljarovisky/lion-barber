import type { BookingSource } from './types';
import { weekdayOf } from './understand';

/** Datos de ejemplo para mostrar la demo sin conexión con la agenda real. */
export const sampleSource: BookingSource = {
  services: [
    { id: 'corte', name: 'Corte de cabello', price: '$20.000', duration: 30 },
    { id: 'corte_ninos', name: 'Corte de niños 0 a 6', price: '$22.000', duration: 30 },
    { id: 'cabellos_largos', name: 'Cabellos largos 10cm', price: '$22.000', duration: 45 },
    { id: 'arreglo_barba', name: 'Arreglo de barba', price: '$10.000', duration: 30 },
    { id: 'perfilado_cejas', name: 'Perfilado de cejas', price: '$1.000', duration: 15 },
    { id: 'rapado', name: 'Rapado', price: '$10.000', duration: 20 },
    { id: 'afeitado_tradicional', name: 'Afeitado tradicional', price: '$8.000', duration: 30 },
  ],
  barbers: [
    { id: 'barber_2', name: 'Valen' },
    { id: 'barber_3', name: 'Toni' },
    { id: 'barber_1', name: 'Agus' },
  ],
  async getSlots(date, barberId, durationMinutes) {
    if (weekdayOf(date) === 0) return [];
    if (!barberId) {
      const all = await Promise.all(this.barbers.map((b) => this.getSlots(date, b.id, durationMinutes)));
      return [...new Set(all.flat())].sort();
    }
    const busy = (minute: number) => {
      // Ocupación inventada pero estable: cada barbero tiene tomada cerca de un tercio de las horas.
      let hash = 7;
      for (const ch of `${date}${barberId}${Math.floor(minute / 60)}`) hash = (hash * 31 + ch.charCodeAt(0)) % 9973;
      return hash % 3 === 0;
    };
    const slots: string[] = [];
    for (let start = 10 * 60; start + durationMinutes <= 20 * 60; start += 20) {
      if (busy(start) || busy(start + durationMinutes - 1)) continue;
      slots.push(`${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`);
    }
    return slots;
  },
};
