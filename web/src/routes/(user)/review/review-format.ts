import { DateTime } from 'luxon';

/** `2024-05-01` as May 2024 */
export const formatMonth = (month: string, locale?: string) =>
  DateTime.fromISO(month, { zone: 'utc' }).toLocaleString({ month: 'long', year: 'numeric' }, { locale });

/** `2024-05-01` as May */
export const monthName = (month: string, locale?: string) =>
  DateTime.fromISO(month, { zone: 'utc' }).toLocaleString({ month: 'short' }, { locale });

/** the local time a photo was taken at, which the server sends as if it was UTC */
export const formatTaken = (localDateTime: string, locale?: string) =>
  DateTime.fromISO(localDateTime, { zone: 'utc' }).toLocaleString(DateTime.DATETIME_MED_WITH_WEEKDAY, { locale });
