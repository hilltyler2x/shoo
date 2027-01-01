import type { AvoidRule, RoadKind } from './types';

/** Order matters: it's the order Shoo tries them in when a map service can only skip one kind at a time. */
export const ROAD_KINDS: { value: RoadKind; label: string; icon: string }[] = [
  { value: 'highways', label: 'Highways', icon: '🛣️' },
  { value: 'tolls', label: 'Tolls', icon: '💸' },
  { value: 'ferries', label: 'Ferries', icon: '⛴️' },
];

const ORDER: RoadKind[] = ROAD_KINDS.map((r) => r.value);

export function sortRoads(roads: Iterable<RoadKind>): RoadKind[] {
  const set = new Set(roads);
  return ORDER.filter((r) => set.has(r));
}

export function isRoadKind(v: unknown): v is RoadKind {
  return typeof v === 'string' && (ORDER as string[]).includes(v);
}

function minutesOf(hhmm: string | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm ?? '');
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

/**
 * Does this rule cover a trip at `at` (epoch ms, read in local time)?
 * No times means all day. A window that ends before it starts (22:00 to
 * 06:00) runs past midnight, and belongs to the day it started on.
 */
export function ruleApplies(rule: AvoidRule, at: number): boolean {
  const d = new Date(at);
  const day = d.getDay();
  const t = d.getHours() * 60 + d.getMinutes();
  const from = minutesOf(rule.from);
  const to = minutesOf(rule.to);
  if (from === null || to === null || from === to) return rule.days.includes(day);
  if (from < to) return rule.days.includes(day) && t >= from && t < to;
  const yesterday = (day + 6) % 7;
  return (rule.days.includes(day) && t >= from) || (rule.days.includes(yesterday) && t < to);
}

/** Every kind of road to skip for a trip at `at`, across all of the user's rules. */
export function roadsToAvoid(rules: AvoidRule[] | undefined, at: number): RoadKind[] {
  const out = new Set<RoadKind>();
  for (const rule of rules ?? []) if (ruleApplies(rule, at)) rule.roads.forEach((r) => out.add(r));
  return sortRoads(out);
}

/** "highways and tolls", for sentences. */
export function listRoads(roads: RoadKind[]): string {
  const words = roads.map((r) => r);
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** "Weekdays 7:00–9:00", "Every day", "Sat, Sun". */
export function describeRule(rule: AvoidRule, dayNames: string[]): string {
  const days = [...rule.days].sort();
  const key = days.join('');
  const dayText =
    key === '0123456' ? 'Every day' : key === '12345' ? 'Weekdays' : key === '06' ? 'Weekends' : days.map((d) => dayNames[d]).join(', ');
  const from = minutesOf(rule.from);
  const to = minutesOf(rule.to);
  if (from === null || to === null || from === to) return dayText;
  return `${dayText} ${rule.from}–${rule.to}`;
}
