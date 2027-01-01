// The map services Shoo talks to. The server uses these with its keys; the app
// also calls the free ones directly when the server can't be reached.

import { sortRoads } from './core/avoid';
import { estimateTravel } from './core/geo';
import type { LatLng, Place, RoadKind, TravelEstimate, TravelMode } from './core/types';

export type Fetch = typeof fetch;

export interface ProviderEnv {
  GOOGLE_MAPS_API_KEY?: string;
  /** Contact address sent to OpenStreetMap's free geocoder, as its usage policy asks. */
  CONTACT_EMAIL?: string;
  /** False when calling from a browser, where a custom User-Agent forces a CORS preflight. */
  sendUserAgent?: boolean;
}

const GOOGLE_MODES: Record<TravelMode, string> = { drive: 'DRIVE', transit: 'TRANSIT', walk: 'WALK', bike: 'BICYCLE' };

export async function route(
  env: ProviderEnv,
  fetchFn: Fetch,
  from: LatLng,
  to: LatLng,
  mode: TravelMode,
  departAt?: number,
  avoid: RoadKind[] = [],
): Promise<TravelEstimate> {
  // Skipping roads only means something behind the wheel.
  const skip = mode === 'drive' ? sortRoads(avoid) : [];
  try {
    if (env.GOOGLE_MAPS_API_KEY) return await googleRoute(env.GOOGLE_MAPS_API_KEY, fetchFn, from, to, mode, departAt, skip);
    if (mode === 'drive') return await osrmRoute(fetchFn, from, to, skip);
  } catch (err) {
    console.warn('routing failed, using estimate:', (err as Error).message);
  }
  // The straight-line guess already assumes slow roads, but it can't promise which ones.
  return { ...estimateTravel(from, to, mode), avoided: [] };
}

async function googleRoute(
  key: string,
  fetchFn: Fetch,
  from: LatLng,
  to: LatLng,
  mode: TravelMode,
  departAt?: number,
  avoid: RoadKind[] = [],
): Promise<TravelEstimate> {
  const point = (p: LatLng) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });
  const body: Record<string, unknown> = { origin: point(from), destination: point(to), travelMode: GOOGLE_MODES[mode] };
  if (mode === 'drive') body.routingPreference = 'TRAFFIC_AWARE';
  if (avoid.length) {
    body.routeModifiers = {
      avoidHighways: avoid.includes('highways'),
      avoidTolls: avoid.includes('tolls'),
      avoidFerries: avoid.includes('ferries'),
    };
  }
  // Google rejects departure times in the past.
  if (departAt && departAt > Date.now() + 60_000) body.departureTime = new Date(departAt).toISOString();

  const res = await fetchFn('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Google Routes ${res.status}`);
  const data = (await res.json()) as { routes?: { duration?: string; distanceMeters?: number }[] };
  const r = data.routes?.[0];
  if (!r?.duration) throw new Error('Google Routes returned no route');
  return {
    minutes: Math.max(1, Math.ceil(parseFloat(r.duration) / 60)),
    distanceMeters: r.distanceMeters ?? 0,
    trafficAware: mode === 'drive',
    provider: 'google',
    // Google treats these as strong preferences: when no route can avoid them it still answers.
    avoided: avoid,
  };
}

// OSRM's names for the road classes Shoo can skip.
const OSRM_CLASS: Record<RoadKind, string> = { highways: 'motorway', tolls: 'toll', ferries: 'ferry' };

interface OsrmRoute {
  duration: number;
  distance: number;
  legs?: { steps?: { intersections?: { classes?: string[] }[] }[] }[];
}

/** The road classes a route actually drives on, read from its turn-by-turn steps. */
function classesUsed(r: OsrmRoute): Set<string> {
  const used = new Set<string>();
  for (const leg of r.legs ?? [])
    for (const step of leg.steps ?? []) for (const x of step.intersections ?? []) x.classes?.forEach((c) => used.add(c));
  return used;
}

async function osrmFetch(fetchFn: Fetch, from: LatLng, to: LatLng, exclude?: string): Promise<OsrmRoute | null> {
  // OSRM's public demo server: free, no key, no live traffic, car only.
  let url = `https://router.project-osrm.org/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=false`;
  if (exclude !== undefined) url += `&steps=true${exclude ? `&exclude=${exclude}` : ''}`;
  const res = await fetchFn(url, { signal: AbortSignal.timeout(8000) });
  // 400 means this server can't skip that class: try another way.
  if (res.status === 400 && exclude) return null;
  if (!res.ok) throw new Error(`OSRM ${res.status}`);
  const data = (await res.json()) as { code?: string; routes?: OsrmRoute[] };
  const r = data.routes?.[0];
  if (!r) {
    if (exclude) return null;
    throw new Error('OSRM returned no route');
  }
  return r;
}

/**
 * OSRM's car profile can only skip one class of road per request. So Shoo
 * skips each asked-for kind in turn and keeps the first route that happens to
 * stay off all of them; failing that, the one that skips the most important
 * kind. Either way it reports only what the route really avoids.
 */
async function osrmRoute(fetchFn: Fetch, from: LatLng, to: LatLng, avoid: RoadKind[] = []): Promise<TravelEstimate> {
  let best: { r: OsrmRoute; avoided: RoadKind[] } | null = null;
  if (avoid.length) {
    for (const kind of avoid) {
      const r = await osrmFetch(fetchFn, from, to, OSRM_CLASS[kind]);
      if (!r) continue;
      const used = classesUsed(r);
      const avoided = avoid.filter((k) => !used.has(OSRM_CLASS[k]));
      if (!best || avoided.length > best.avoided.length) best = { r, avoided };
      if (avoided.length === avoid.length) break;
    }
    if (!best) {
      const r = (await osrmFetch(fetchFn, from, to, ''))!;
      const used = classesUsed(r);
      best = { r, avoided: avoid.filter((k) => !used.has(OSRM_CLASS[k])) };
    }
  }
  const r = best?.r ?? (await osrmFetch(fetchFn, from, to))!;
  // No traffic data, so pad by 15% to stay on the safe side.
  return {
    minutes: Math.max(1, Math.ceil((r.duration * 1.15) / 60)),
    distanceMeters: Math.round(r.distance),
    trafficAware: false,
    provider: 'osrm',
    avoided: best?.avoided ?? [],
  };
}

export async function geocode(env: ProviderEnv, fetchFn: Fetch, query: string): Promise<Place[]> {
  if (env.GOOGLE_MAPS_API_KEY) {
    const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(query)}&key=${env.GOOGLE_MAPS_API_KEY}`;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Google Geocoding ${res.status}`);
    const data = (await res.json()) as {
      results?: { formatted_address: string; geometry: { location: { lat: number; lng: number } } }[];
    };
    return (data.results ?? []).slice(0, 5).map((r) => ({ label: r.formatted_address, location: r.geometry.location }));
  }
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(query)}`;
  const headers: Record<string, string> =
    env.sendUserAgent === false ? {} : { 'User-Agent': `Shoo/0.1 (${env.CONTACT_EMAIL || 'never-be-late app'})` };
  const res = await fetchFn(url, { headers, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Nominatim ${res.status}`);
  const data = (await res.json()) as { display_name: string; lat: string; lon: string }[];
  return data.map((r) => ({ label: r.display_name, location: { lat: Number(r.lat), lng: Number(r.lon) } }));
}
