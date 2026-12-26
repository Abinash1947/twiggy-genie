export const CITIES: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

export function normalizeCity(city: string): string | null {
  const c = city.trim().toLowerCase();
  if (c === 'bangalore') return 'Bengaluru';
  if (c === 'new delhi') return 'Delhi';
  if (c === 'bombay') return 'Mumbai';
  return Object.keys(CITIES).find((k) => k.toLowerCase() === c) ?? null;
}

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** Straight-line distance, x1.3 for road detours, at 24 km/h city speed. */
export const travelMinutes = (km: number) => Math.ceil(((km * 1.3) / 24) * 60);
