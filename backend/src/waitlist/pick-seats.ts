export interface FreeSeat {
  seatId: string;
  row: number;
  number: number;
}

/**
 * R7: seats next to each other in one row when possible, otherwise any free seats.
 * `free` must be sorted by row and number. Returns null when there are not enough seats.
 */
export function pickSeats(free: FreeSeat[], count: number): string[] | null {
  if (free.length < count) return null;
  let run: FreeSeat[] = [];
  for (const seat of free) {
    const last = run.at(-1);
    const isNeighbour = last && last.row === seat.row && last.number + 1 === seat.number;
    run = isNeighbour ? [...run, seat] : [seat];
    if (run.length === count) return run.map((s) => s.seatId);
  }
  return free.slice(0, count).map((s) => s.seatId);
}
