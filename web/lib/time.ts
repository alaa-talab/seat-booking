import { type Language, ltr } from './texts';

// Latin digits also in Arabic, because the seat ids use them.
const LOCALES: Record<Language, string> = { en: 'en-GB', ar: 'ar-JO-u-nu-latn' };

function parts(date: Date, language: Language, timeZone?: string) {
  const format = new Intl.DateTimeFormat(LOCALES[language], {
    weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone,
  });
  const part = Object.fromEntries(format.formatToParts(date).map((p) => [p.type, p.value]));
  return { day: `${part.weekday} ${part.day} ${part.month}`, time: `${part.hour}:${part.minute}` };
}

/**
 * "Sun 20 June, 21:00 (Asia/Amman 20:00)": the viewer's own time, then the event's.
 * When it is already another day for the viewer, the event's day is added to avoid a wrong reading.
 */
export function eventTime(startsAt: string, timezone: string, language: Language, viewerZone?: string): string {
  const date = new Date(startsAt);
  const comma = language === 'ar' ? '،' : ',';
  const here = parts(date, language, viewerZone);
  const there = parts(date, language, timezone);
  const otherDay = here.day === there.day ? '' : `${there.day}${comma} `;
  return `${here.day}${comma} ${here.time} (${ltr(timezone)} ${otherDay}${there.time})`;
}

/** 125000 -> "02:05" */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
