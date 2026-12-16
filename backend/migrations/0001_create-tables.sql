-- Up Migration

CREATE TABLE events (
  id         text PRIMARY KEY,
  name       text NOT NULL,
  starts_at  timestamptz NOT NULL,
  timezone   text NOT NULL
);

CREATE TABLE seats (
  event_id   text NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  seat_id    text NOT NULL,
  section    text NOT NULL,
  "row"      integer NOT NULL,
  number     integer NOT NULL,
  PRIMARY KEY (event_id, seat_id),
  UNIQUE (event_id, section, "row", number)
);

CREATE TABLE waitlist_entries (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The order people joined. Joins of one section run one at a time (section lock),
  -- so a lower number always means "joined earlier".
  seq        bigint GENERATED ALWAYS AS IDENTITY,
  event_id   text NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  section    text NOT NULL,
  user_id    text NOT NULL CHECK (char_length(user_id) BETWEEN 1 AND 50),
  count      integer NOT NULL CHECK (count > 0),
  status     text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'offered', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- One waiting entry per user per section.
CREATE UNIQUE INDEX one_waiting_entry_per_user_and_section
  ON waitlist_entries (event_id, section, user_id) WHERE status = 'waiting';
-- Read the queue of a section in order.
CREATE INDEX waiting_entries_in_order
  ON waitlist_entries (event_id, section, seq) WHERE status = 'waiting';

CREATE TABLE holds (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          text NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  user_id           text NOT NULL CHECK (char_length(user_id) BETWEEN 1 AND 50),
  status            text NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'confirmed', 'expired', 'cancelled')),
  created_at        timestamptz NOT NULL,
  expires_at        timestamptz NOT NULL,
  -- Set only when a worker created this hold as an offer.
  -- UNIQUE: an entry can never get two offers (R7).
  waitlist_entry_id uuid UNIQUE REFERENCES waitlist_entries (id) ON DELETE CASCADE,
  CHECK (expires_at > created_at)
);

-- R2: at most one active hold per user and event.
CREATE UNIQUE INDEX one_active_hold_per_user ON holds (event_id, user_id) WHERE status = 'active';
-- The worker's "what is due?" query.
CREATE INDEX active_holds_by_expiry ON holds (expires_at) WHERE status = 'active';

-- One row = "this hold has this seat".
--   taken      the hold is active or confirmed
--   releasing  the hold ended, the waitlist has not been checked yet; nobody else can take the seat
--   released   the seat is free again (the row stays as history)
CREATE TABLE hold_seats (
  hold_id    uuid NOT NULL REFERENCES holds (id) ON DELETE CASCADE,
  event_id   text NOT NULL,
  seat_id    text NOT NULL,
  state      text NOT NULL DEFAULT 'taken' CHECK (state IN ('taken', 'releasing', 'released')),
  PRIMARY KEY (hold_id, seat_id),
  FOREIGN KEY (event_id, seat_id) REFERENCES seats (event_id, seat_id) ON DELETE CASCADE
);

-- R1: the rule that makes a double booking impossible.
CREATE UNIQUE INDEX one_owner_per_seat ON hold_seats (event_id, seat_id) WHERE state <> 'released';
-- The worker's "which seats wait for the waitlist check?" query.
CREATE INDEX seats_being_released ON hold_seats (event_id, seat_id) WHERE state = 'releasing';

-- The seats of a booking are the seats of its hold. UNIQUE: one hold, at most one booking.
CREATE TABLE bookings (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hold_id    uuid NOT NULL UNIQUE REFERENCES holds (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- R5: a hold leaves 'active' once. After that its status can never change.
CREATE FUNCTION refuse_final_status_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'hold % is already %, it cannot become %', OLD.id, OLD.status, NEW.status;
END $$;

CREATE TRIGGER hold_status_is_final BEFORE UPDATE OF status ON holds
  FOR EACH ROW WHEN (OLD.status <> 'active' AND NEW.status <> OLD.status)
  EXECUTE FUNCTION refuse_final_status_change();

-- R9: the first answer for each (user, key).
CREATE TABLE idempotency_keys (
  user_id         text NOT NULL,
  key             text NOT NULL,
  request_hash    text NOT NULL,
  response_status integer,
  -- text, not jsonb: jsonb would reorder the keys and the replay would not be identical.
  response_body   text,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, key)
);
CREATE INDEX idempotency_keys_by_age ON idempotency_keys (created_at);

-- Down Migration

DROP TABLE idempotency_keys, bookings, hold_seats, holds, waitlist_entries, seats, events;
DROP FUNCTION refuse_final_status_change();
