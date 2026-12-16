import { memo, useState } from 'react';
import type { Me, Seat } from '../lib/api';
import type { Texts } from '../lib/texts';

type Look = Seat['status'] | 'selected';

/** Colour is never the only difference: each look also has its own mark. */
const MARKS: Record<Look, string> = { free: '', selected: '✓', mine: '★', held: '…', booked: '×' };

const SeatButton = memo(function SeatButton(props: {
  seatId: string;
  number: number;
  look: Look;
  label: string;
  disabled: boolean;
  onToggle: (seatId: string) => void;
}) {
  const { seatId, number, look, label, disabled, onToggle } = props;
  return (
    <button
      className={`seat ${look}`}
      data-seat={seatId}
      aria-label={label}
      aria-pressed={look === 'selected'}
      title={label}
      disabled={disabled}
      onClick={() => onToggle(seatId)}
    >
      {MARKS[look] || number}
    </button>
  );
});

export function SeatMap(props: {
  t: Texts;
  sections: string[];
  seats: Seat[];
  selected: string[];
  canSelect: boolean;
  waiting: Me['waitlist'];
  busy: boolean;
  onToggle: (seatId: string) => void;
  onJoin: (section: string, count: number) => void;
  onLeave: (entryId: string) => void;
}) {
  const { t, seats, selected } = props;
  return (
    <div className="map">
      {props.sections.map((section) => {
        const inSection = seats.filter((s) => s.section === section);
        const rows = [...new Set(inSection.map((s) => s.row))];
        return (
          <section key={section} className="card section" aria-label={t.section(section)}>
            <h2>
              {t.section(section)}{' '}
              <span className="muted">{t.freeCount(inSection.filter((s) => s.status === 'free').length)}</span>
            </h2>
            <div className="rows">
              {rows.map((row) => (
                <div className="seat-row" key={row}>
                  <span className="row-number" title={t.row(row)}>{row}</span>
                  {inSection.filter((s) => s.row === row).map((seat) => {
                    const look: Look = selected.includes(seat.seatId) && seat.status === 'free' ? 'selected' : seat.status;
                    return (
                      <SeatButton
                        key={seat.seatId}
                        seatId={seat.seatId}
                        number={seat.number}
                        look={look}
                        label={`⁦${seat.seatId}⁩ ${t[look]}`}
                        disabled={seat.status !== 'free' || !props.canSelect}
                        onToggle={props.onToggle}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
            <Waitlist
              t={t}
              section={section}
              entry={props.waiting.find((w) => w.section === section)}
              busy={props.busy}
              onJoin={props.onJoin}
              onLeave={props.onLeave}
            />
          </section>
        );
      })}
    </div>
  );
}

function Waitlist(props: {
  t: Texts;
  section: string;
  entry: Me['waitlist'][number] | undefined;
  busy: boolean;
  onJoin: (section: string, count: number) => void;
  onLeave: (entryId: string) => void;
}) {
  const { t, section, entry, busy } = props;
  const [count, setCount] = useState(1);
  if (entry) {
    return (
      <div className="waitlist waiting">
        <strong>{t.position(entry.position ?? 0, entry.count)}</strong>
        <button onClick={() => props.onLeave(entry.entryId)} disabled={busy}>{t.leaveWaitlist}</button>
      </div>
    );
  }
  return (
    <div className="waitlist">
      <label>
        {t.seatsWanted}{' '}
        <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
          {[1, 2, 3, 4, 5, 6].map((n) => <option key={n}>{n}</option>)}
        </select>
      </label>
      <button onClick={() => props.onJoin(section, count)} disabled={busy}>{t.joinWaitlist}</button>
    </div>
  );
}

export function Legend({ t }: { t: Texts }) {
  const looks: Look[] = ['free', 'selected', 'mine', 'held', 'booked'];
  return (
    <section className="card" aria-label={t.legend}>
      <ul className="legend">
        {looks.map((look) => (
          <li key={look}><span className={`seat ${look}`} aria-hidden>{MARKS[look] || 1}</span> {t[look]}</li>
        ))}
      </ul>
    </section>
  );
}
