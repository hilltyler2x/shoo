import { describe, expect, it } from 'vitest';
import { describeRule, listRoads, roadsToAvoid, ruleApplies, type AvoidRule } from '../src/core';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// Monday 2027-01-04, local time.
const mon = (h: number, m = 0) => new Date(2027, 0, 4, h, m).getTime();
const sun = (h: number, m = 0) => new Date(2027, 0, 3, h, m).getTime();

const rush: AvoidRule = { id: 'r', roads: ['highways'], days: [1, 2, 3, 4, 5], from: '07:00', to: '09:00' };
const tolls: AvoidRule = { id: 't', roads: ['tolls'], days: [0, 1, 2, 3, 4, 5, 6] };
const night: AvoidRule = { id: 'n', roads: ['ferries'], days: [0], from: '22:00', to: '06:00' };

describe('roads to skip', () => {
  it('matches days and time windows', () => {
    expect(ruleApplies(rush, mon(7))).toBe(true);
    expect(ruleApplies(rush, mon(8, 59))).toBe(true);
    expect(ruleApplies(rush, mon(9))).toBe(false);
    expect(ruleApplies(rush, mon(6, 59))).toBe(false);
    expect(ruleApplies(rush, sun(8))).toBe(false);
  });

  it('treats a rule without times as all day', () => {
    expect(ruleApplies(tolls, sun(3))).toBe(true);
    expect(ruleApplies(tolls, mon(23, 59))).toBe(true);
  });

  it('runs an overnight window past midnight, owned by the day it starts', () => {
    expect(ruleApplies(night, sun(23))).toBe(true);
    expect(ruleApplies(night, mon(5))).toBe(true); // still Sunday night
    expect(ruleApplies(night, mon(23))).toBe(false); // Monday night isn't in the rule
    expect(ruleApplies(night, sun(5))).toBe(false); // Saturday night isn't either
  });

  it('combines every rule that applies, in a fixed order', () => {
    expect(roadsToAvoid([tolls, rush], mon(8))).toEqual(['highways', 'tolls']);
    expect(roadsToAvoid([tolls, rush], mon(12))).toEqual(['tolls']);
    expect(roadsToAvoid([], mon(8))).toEqual([]);
    expect(roadsToAvoid(undefined, mon(8))).toEqual([]);
  });

  it('describes rules in plain words', () => {
    expect(describeRule(rush, DAYS)).toBe('Weekdays 07:00–09:00');
    expect(describeRule(tolls, DAYS)).toBe('Every day');
    expect(describeRule({ ...tolls, days: [6, 0] }, DAYS)).toBe('Weekends');
    expect(describeRule({ ...tolls, days: [2, 4] }, DAYS)).toBe('Tue, Thu');
    expect(listRoads(['highways', 'tolls', 'ferries'])).toBe('highways, tolls and ferries');
    expect(listRoads(['tolls'])).toBe('tolls');
  });
});
