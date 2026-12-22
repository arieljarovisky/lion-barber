import type { BookingSource } from './types';
import { weekdayOf } from './understand';

/** Servicios, precios y barberos copiados de la barbería (diciembre 2026). Los horarios son inventados. */
export const sampleSource: BookingSource = {
  services: [
    { id: 'corte', name: 'Corte de cabello', price: '$26.000', duration: 40, desc: 'Corte clásico o degradado' },
    { id: 'cabellos_largos', name: 'Corte cabello largo', price: '$29.000', duration: 60, desc: 'Corte y moldeado para cabellos largos con mas de 10cm' },
    { id: 'corte_ninos', name: 'Corte de niños 0 a 6 años', price: '$29.000', duration: 40, desc: 'Corte especial para los más pequeños.' },
    { id: 'arreglo_barba', name: 'Arreglo de barba', price: '$13.000', duration: 20, desc: 'Perfilado de barba con líneas bien definidas acorde a tu estilo.' },
    { id: 'afeitado_tradicional', name: 'Afeitado tradicional', price: '$8.000', duration: 10, desc: 'Afeitado clásico a cero con maquina' },
    { id: 'rapado', name: 'Rapado', price: '$13.000', duration: 20, desc: 'Rapado completo a máquina.' },
    { id: 'perfilado_cejas', name: 'Perfilado de cejas', price: '$2.000', duration: 10, desc: 'Diseño y perfilado de cejas.' },
    { id: 'corte__barba', name: 'Corte + Barba', price: '$35.000', duration: 60, desc: 'Corte de cabello y arreglo de la barba para un look completo' },
    { id: 'corte__cejas', name: 'Corte + Perf. Cejas', price: '$28.000', duration: 40, desc: 'Corte de cabello y perfilado de cejas' },
    { id: 'corte__afeitado', name: 'Corte + Afeitado', price: '$30.000', duration: 40, desc: 'Corte de cabello con un acabado al ras en la barba' },
    { id: 'rapado__barba', name: 'Rapado + Barba', price: '$26.000', duration: 40, desc: 'Rapado completo al ras con una barba bien definida' },
    { id: 'rapado__afeitado', name: 'Rapado + Afeitado', price: '$18.000', duration: 20, desc: 'Terminaciones a cero para una mayor suavidad en la piel' },
  ],
  barbers: [
    { id: 'barber_2', name: 'Valentin' },
    { id: 'barber_3', name: 'Jaime' },
    { id: 'barber_1', name: 'Agustin' },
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
