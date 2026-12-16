import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiFailure, api } from '../lib/api';
import { type Language, TEXTS, type Texts } from '../lib/texts';
import { eventTime } from '../lib/time';
import { useBooking } from '../lib/use-booking';
import { HoldPanel } from './hold-panel';
import { Legend, SeatMap } from './seat-map';

const MAX_SEATS = 6;

/** Stored as a function of the texts, so it changes language together with the page. */
interface Notice {
  kind: 'error' | 'success' | 'info';
  text: (t: Texts, secondsLeft: number) => string;
  retryAt?: number;
}

export function Booking({ user, eventId, language }: { user: string; eventId: string; language: Language }) {
  const t = TEXTS[language];
  const { event, seats, me, online, eventMissing, act, now } = useBooking(user, eventId);
  const [selected, setSelected] = useState<string[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const [blockedUntil, setBlockedUntil] = useState(0); // after a 429
  const [, redraw] = useState(0);

  const hold = me?.activeHold ?? null;

  // Redraw for the countdowns.
  useEffect(() => {
    const timer = setInterval(() => redraw((n) => n + 1), 250);
    return () => clearInterval(timer);
  }, []);

  // Seats that somebody else took while they were selected here.
  useEffect(() => {
    const status = new Map(seats.map((s) => [s.seatId, s.status]));
    const gone = selected.filter((id) => status.get(id) !== 'free');
    if (gone.length === 0) return;
    setSelected((old) => old.filter((id) => !gone.includes(id)));
    if (!hold) setNotice({ kind: 'info', text: (t) => t.seatsGone(gone) });
  }, [seats, selected, hold]);

  // The hold is gone and the user did not end it here: it ran out, or it was ended in another tab.
  const lastHold = useRef(hold);
  const endedHere = useRef<string | null>(null);
  useEffect(() => {
    if (!me) return;
    const before = lastHold.current;
    lastHold.current = hold;
    if (!before || before.holdId === hold?.holdId || before.holdId === endedHere.current) return;
    const ranOut = Date.parse(before.expiresAt) <= Date.parse(me.serverTime);
    setNotice({ kind: 'info', text: (t) => (ranOut ? t.holdRanOut : t.holdEndedElsewhere) });
  }, [me, hold]);

  const run = async (action: () => Promise<unknown>, done: Notice) => {
    setBusy(true);
    setNotice(null);
    try {
      await act(action);
      setNotice(done);
    } catch (error) {
      const failure = error instanceof ApiFailure ? error : new ApiFailure('INTERNAL_ERROR');
      const retryAt = failure.retryAfterSeconds ? Date.now() + failure.retryAfterSeconds * 1000 : undefined;
      if (failure.code === 'RATE_LIMITED' && retryAt) setBlockedUntil(retryAt);
      setNotice({
        kind: 'error',
        retryAt,
        text: (t, secondsLeft) => t.error({ code: failure.code, unavailable: failure.unavailable, secondsLeft }),
      });
    } finally {
      setBusy(false);
    }
  };

  const makeHold = () =>
    run(async () => {
      await api.hold(user, eventId, selected);
      setSelected([]);
    }, { kind: 'success', text: (t) => t.holdMade });

  const endHold = (action: typeof api.confirm | typeof api.cancel, done: Notice) => {
    if (!hold) return;
    const { holdId } = hold;
    return run(async () => {
      await action(user, holdId);
      endedHere.current = holdId;
    }, done);
  };

  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const toggle = useCallback((seatId: string) => {
    const current = selectedRef.current;
    const next = current.includes(seatId) ? current.filter((id) => id !== seatId) : [...current, seatId];
    if (next.length > MAX_SEATS) return setNotice({ kind: 'info', text: (t) => t.tooMany(MAX_SEATS) });
    selectedRef.current = next; // also right for a second click before the next render
    setSelected(next);
  }, []);

  const join = (section: string, count: number) => {
    const free = seats.filter((s) => s.section === section && s.status === 'free').length;
    return run(() => api.joinWaitlist(user, eventId, section, count), {
      kind: 'success',
      text: (t) => (free >= count ? t.joinedButFree(section, free) : t.joined(section)),
    });
  };
  const leave = (entryId: string) =>
    run(() => api.leaveWaitlist(user, entryId), { kind: 'success', text: (t) => t.left });

  const waiting = useMemo(() => me?.waitlist.filter((w) => w.status === 'waiting') ?? [], [me]);

  if (eventMissing) return <p className="notice error" role="alert">{t.error({ code: 'EVENT_NOT_FOUND', unavailable: [], secondsLeft: 0 })}</p>;
  if (!event || !me || seats.length === 0) {
    return online ? <p className="muted" role="status">{t.loading}</p> : <p className="notice error" role="alert">{t.connectionLost}</p>;
  }

  const secondsLeft = notice?.retryAt ? Math.max(0, Math.ceil((notice.retryAt - Date.now()) / 1000)) : 0;

  return (
    <>
      <header className="event">
        <h1><bdi>{event.name}</bdi></h1>
        <p><time dateTime={event.startsAt}>{eventTime(event.startsAt, event.timezone, language)}</time></p>
      </header>

      {!online && <p className="notice error" role="alert">{t.connectionLost}</p>}

      <div className="columns">
        <aside>
          <HoldPanel
            t={t}
            hold={hold}
            msLeft={hold ? Date.parse(hold.expiresAt) - now() : 0}
            selected={selected}
            maxSeats={MAX_SEATS}
            busy={busy}
            blocked={blockedUntil > Date.now()}
            onHold={makeHold}
            onClear={() => setSelected([])}
            onConfirm={() => endHold(api.confirm, { kind: 'success', text: (t) => t.holdConfirmed })}
            onCancel={() => endHold(api.cancel, { kind: 'success', text: (t) => t.holdCancelled })}
          />

          {/* The outer element is always there, otherwise screen readers can miss the first message. */}
          <div aria-live="polite">
            {notice && (
              <div className={`notice ${notice.kind}`}>
                <span>{notice.text(t, secondsLeft)}</span>
                <button className="close" aria-label={t.dismiss} onClick={() => setNotice(null)}>×</button>
              </div>
            )}
          </div>

          <section className="card">
            <h2>{t.bookings}</h2>
            {me.bookings.length === 0 && <p className="muted">{t.noBookings}</p>}
            <ul className="bookings">
              {me.bookings.map((b) => (
                <li key={b.bookingId}>{b.seatIds.map((id) => <bdi key={id} dir="ltr" className="seat-id">{id}</bdi>)}</li>
              ))}
            </ul>
          </section>
          <Legend t={t} />
        </aside>

        <SeatMap
          t={t}
          sections={event.sections}
          seats={seats}
          selected={selected}
          canSelect={!hold}
          waiting={waiting}
          busy={busy}
          onToggle={toggle}
          onJoin={join}
          onLeave={leave}
        />
      </div>
    </>
  );
}
