import { DateTime } from 'luxon';
import { formatDates, getFilterDates, getPeriod, matchPeriod, toDateCondition } from './filter-dates.ts';

describe('filter dates', () => {
  it('includes the last day', () => {
    const condition = toDateCondition(getPeriod(2024, 2));
    expect(condition).toEqual({ gte: '2024-02-01T00:00:00.000Z', lt: '2024-03-01T00:00:00.000Z' });
    expect(matchPeriod(getFilterDates({ localDateTime: condition }))).toEqual({ year: 2024, month: 2 });
  });

  it('uses the picked calendar day, whatever the zone of the browser', () => {
    const picked = DateTime.fromObject({ year: 2024, month: 7, day: 4 }, { zone: 'America/Los_Angeles' });
    expect(toDateCondition({ from: picked, to: picked })).toEqual({
      gte: '2024-07-04T00:00:00.000Z',
      lt: '2024-07-05T00:00:00.000Z',
    });
  });

  it('recognizes a whole year', () => {
    expect(matchPeriod(getPeriod(2023))).toEqual({ year: 2023 });
    expect(formatDates(getPeriod(2023), 'en')).toBe('2023');
    expect(formatDates(getPeriod(2023, 5), 'en')).toBe('May 2023');
  });

  it('leaves an open end open', () => {
    const condition = toDateCondition({ from: getPeriod(2023).from });
    expect(condition).toEqual({ gte: '2023-01-01T00:00:00.000Z', lt: undefined });
    expect(getFilterDates({ localDateTime: condition }).to).toBeUndefined();
    expect(toDateCondition({})).toBeUndefined();
  });
});
