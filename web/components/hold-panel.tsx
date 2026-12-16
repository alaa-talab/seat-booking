import type { Me } from '../lib/api';
import type { Texts } from '../lib/texts';
import { clock } from '../lib/time';

interface Props {
  t: Texts;
  hold: Me['activeHold'];
  msLeft: number;
  selected: string[];
  maxSeats: number;
  busy: boolean;
  blocked: boolean;
  onHold: () => void;
  onClear: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}

const SeatIds = ({ ids }: { ids: string[] }) => (
  <p className="seat-ids">{ids.map((id) => <bdi key={id} dir="ltr" className="seat-id">{id}</bdi>)}</p>
);

/** Either "choose seats", or "your hold" with its countdown. An offer is a hold with a louder title. */
export function HoldPanel(p: Props) {
  const { t, hold } = p;
  if (!hold) {
    return (
      <section className="card">
        <h2>{t.chooseSeats}</h2>
        {p.selected.length === 0 ? (
          <p className="muted">{t.chooseHelp(p.maxSeats)}</p>
        ) : (
          <>
            <p className="muted">{t.selectedSeats}</p>
            <SeatIds ids={p.selected} />
          </>
        )}
        <div className="actions">
          <button className="primary" onClick={p.onHold} disabled={p.busy || p.blocked || p.selected.length === 0}>{t.hold}</button>
          {p.selected.length > 0 && <button onClick={p.onClear}>{t.clear}</button>}
        </div>
      </section>
    );
  }

  const over = p.msLeft <= 0;
  return (
    <section className={`card hold ${hold.fromWaitlist ? 'offer' : ''}`}>
      <h2 role={hold.fromWaitlist ? 'alert' : undefined}>{hold.fromWaitlist ? t.offerTitle : t.yourHold}</h2>
      {hold.fromWaitlist && <p>{t.offerText(hold.seatIds)}</p>}
      <SeatIds ids={hold.seatIds} />
      <p className="countdown">
        {t.timeLeft} <time role="timer" dir="ltr" className={p.msLeft < 60_000 ? 'urgent' : ''}>{clock(p.msLeft)}</time>
      </p>
      <div className="actions">
        <button className="primary" onClick={p.onConfirm} disabled={p.busy || over}>{t.confirm}</button>
        <button onClick={p.onCancel} disabled={p.busy || over}>{t.cancel}</button>
      </div>
    </section>
  );
}
