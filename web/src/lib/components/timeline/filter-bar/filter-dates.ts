import type { PageFilter } from '#lib/utils/page-filter.ts';
import { DateTime } from 'luxon';

/** localDateTime is the wall clock time of a photo stored as UTC, so days are UTC days here */
const zone = 'utc';

export type FilterDates = { from?: DateTime; to?: DateTime };

const toIso = (date: DateTime) => date.toISO({ suppressMilliseconds: false })!;

const asDay = (date: DateTime) => DateTime.fromObject({ year: date.year, month: date.month, day: date.day }, { zone });

/** Both days are included */
export const toDateCondition = ({ from, to }: FilterDates): PageFilter['localDateTime'] =>
  from || to
    ? {
        gte: from && toIso(asDay(from)),
        lt: to && toIso(asDay(to).plus({ days: 1 })),
      }
    : undefined;

const parse = (value: string | undefined) => {
  const date = value ? DateTime.fromISO(value, { zone }) : undefined;
  return date?.isValid ? date : undefined;
};

export const getFilterDates = (filter: PageFilter): FilterDates => {
  const { gte, gt, lt, lte } = filter.localDateTime ?? {};
  const end = parse(lt ?? lte);
  return {
    from: parse(gte ?? gt)?.startOf('day'),
    to: lt ? end?.minus({ milliseconds: 1 }).startOf('day') : end?.startOf('day'),
  };
};

export const getPeriod = (year: number, month?: number): Required<FilterDates> => {
  const from = DateTime.fromObject({ year, month: month ?? 1 }, { zone });
  return { from, to: from.endOf(month ? 'month' : 'year').startOf('day') };
};

/** The year, or the month of a year, that the dates cover exactly */
export const matchPeriod = ({ from, to }: FilterDates): { year: number; month?: number } | undefined => {
  if (!from || !to || from.day !== 1 || from.year !== to.year) {
    return;
  }
  const { year, month } = from;
  if (month === 1 && to.hasSame(getPeriod(year).to, 'day')) {
    return { year };
  }
  if (to.hasSame(getPeriod(year, month).to, 'day')) {
    return { year, month };
  }
};

export const formatDates = ({ from, to }: FilterDates, locale: string | undefined) => {
  const period = matchPeriod({ from, to });
  if (period) {
    return period.month
      ? from!.toLocaleString({ month: 'long', year: 'numeric' }, { locale })
      : from!.toLocaleString({ year: 'numeric' }, { locale });
  }
  const [start, end] = [from, to].map((date) => date?.toLocaleString(DateTime.DATE_MED, { locale }));
  return { start, end };
};
