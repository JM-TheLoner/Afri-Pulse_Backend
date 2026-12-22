-- AfriPulse Hub: PostgreSQL schema (8 tables)
-- Target: PostgreSQL 13 or newer (uses the built-in gen_random_uuid()).
-- Run once on an empty database:  psql "$DATABASE_URL" -f schema.sql
--
-- Design notes
-- * Regular users and facilities are rows in users; "role" tells them apart (user or facility).
-- * Admins are in their own table, admins. Nothing in the app creates, promotes or deletes an
--   admin: an admin is added by hand with a script run on the server (see the permissions note at
--   the end of this file). Because admins are not in users, no user route can ever reach one.
-- * Facility-only data lives in facility_details, one row per facility account. A facility signs up
--   itself but stays hidden (approved = false) until an admin approves it.
-- * bookings has ONE ROW PER PERSON. A group of three people booked together becomes three
--   rows that share one "reference" (the booking number the user sees), one facility and one
--   date. Each row has its own status, so one person can be completed while another is not.
-- * donor_requests / receiver_requests hold each person's blood details: exactly one row per
--   bookings row. The backend picks the table from the booking's type (donate -> donor_requests,
--   request -> receiver_requests), and the database double-checks it (booking_type column).
-- * Component names (platelets, plasma, ...) and the blood compatibility rules live in
--   the server code, so components are plain text here and the backend validates them.
-- * Composite foreign keys on (id, role) make the database itself refuse a facility
--   reference that points at a non-facility account. (UNIQUE (id, role) on users exists only
--   so those foreign keys have something to point at.)
-- * A booking can be made by a regular user or by an approved facility (for example a walk-in
--   donor, or an emergency request to another facility). Only the status of a booking can
--   change after it is made, and only from pending to completed or cancelled.
-- * A notification is one row with a list of recipient ids (users, facilities and admins), so an
--   event that reaches five admins and a facility is still a single row.
-- * The group-size limit (3) is enforced by the backend, not by this schema.
-- * Failed login attempts are counted by rate-limiting middleware in server memory,
--   so they have no table.

BEGIN;

CREATE TYPE account_role   AS ENUM ('user', 'facility');
CREATE TYPE booking_type   AS ENUM ('donate', 'request');
CREATE TYPE booking_status AS ENUM ('pending', 'completed', 'cancelled');
CREATE TYPE blood_group    AS ENUM ('A', 'B', 'AB', 'O');
CREATE TYPE rh_factor      AS ENUM ('+', '-');

-- ---------------------------------------------------------------------------
-- 1. users: regular users and facility accounts
-- ---------------------------------------------------------------------------
CREATE TABLE users (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name                text NOT NULL,
    email               text NOT NULL,
    password_hash       text NOT NULL,   -- bcrypt string; it already contains the salt and cost
    role                account_role NOT NULL DEFAULT 'user',
    phone               text,
    state               text,
    city                text,
    -- password reset: at most one pending reset link per account; a new request replaces it.
    -- Store a hash of the emailed token, never the raw token.
    reset_token_hash    text,
    reset_token_expires timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, role),
    -- facilities must have a location, because search is by state and city
    CHECK (role <> 'facility' OR (state IS NOT NULL AND city IS NOT NULL)),
    -- the reset hash and its expiry are either both set or both empty
    CHECK ((reset_token_hash IS NULL) = (reset_token_expires IS NULL))
);

CREATE UNIQUE INDEX users_email_unique ON users (lower(email));
-- finds the account that a reset link belongs to
CREATE UNIQUE INDEX users_reset_token ON users (reset_token_hash) WHERE reset_token_hash IS NOT NULL;
-- finds the facilities in one city
CREATE INDEX users_facility_location ON users (state, city) WHERE role = 'facility';

-- ---------------------------------------------------------------------------
-- 2. admins: created by hand only. The app can read this table and update the
--    session and reset columns, but it must not be able to insert, delete or
--    change anything else (see the permissions note at the end).
--
-- An admin can be signed in on ONE device at a time: logging in stores a new
-- refresh token hash here and so replaces the previous one, which signs the
-- other device out.
-- ---------------------------------------------------------------------------
CREATE TABLE admins (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name                  text NOT NULL,
    email                 text NOT NULL,
    password_hash         text NOT NULL,
    refresh_token_hash    text,           -- hash of the current session token; empty when logged out
    refresh_token_expires timestamptz,
    -- rotation: each refresh swaps the token. The previous hash is kept briefly so a second
    -- tab or request that used the old token a moment later is not logged out.
    prev_refresh_token_hash text,
    refresh_token_rotated_at timestamptz,
    reset_token_hash      text,           -- same idea as in users
    reset_token_expires   timestamptz,
    created_at            timestamptz NOT NULL DEFAULT now(),
    CHECK ((refresh_token_hash IS NULL) = (refresh_token_expires IS NULL)),
    CHECK ((prev_refresh_token_hash IS NULL) = (refresh_token_rotated_at IS NULL)),
    CHECK ((reset_token_hash   IS NULL) = (reset_token_expires   IS NULL))
);

CREATE UNIQUE INDEX admins_email_unique ON admins (lower(email));
CREATE UNIQUE INDEX admins_refresh_token ON admins (refresh_token_hash) WHERE refresh_token_hash IS NOT NULL;
CREATE UNIQUE INDEX admins_reset_token   ON admins (reset_token_hash)   WHERE reset_token_hash   IS NOT NULL;
CREATE INDEX admins_prev_refresh_token ON admins (prev_refresh_token_hash) WHERE prev_refresh_token_hash IS NOT NULL;

-- An email may exist in only one of users and admins, otherwise login would be ambiguous.
-- (The backend also checks this first. This is the second layer.)
CREATE FUNCTION email_unique_across_accounts() RETURNS trigger AS $$
BEGIN
    IF TG_TABLE_NAME = 'users' THEN
        IF EXISTS (SELECT 1 FROM admins WHERE lower(email) = lower(NEW.email)) THEN
            RAISE EXCEPTION 'email already belongs to an admin account' USING ERRCODE = 'unique_violation';
        END IF;
    ELSE
        IF EXISTS (SELECT 1 FROM users WHERE lower(email) = lower(NEW.email)) THEN
            RAISE EXCEPTION 'email already belongs to a user account' USING ERRCODE = 'unique_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER users_email_across  BEFORE INSERT OR UPDATE OF email ON users
    FOR EACH ROW EXECUTE FUNCTION email_unique_across_accounts();
CREATE TRIGGER admins_email_across BEFORE INSERT OR UPDATE OF email ON admins
    FOR EACH ROW EXECUTE FUNCTION email_unique_across_accounts();

-- ---------------------------------------------------------------------------
-- 3. refresh_tokens: one row per login session of a user or facility, so one
--    account can be logged in on several devices at once (needed for shared
--    facility accounts). Logging out deletes only that device's row.
-- ---------------------------------------------------------------------------
CREATE TABLE refresh_tokens (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,      -- store a hash, never the raw token
    expires_at timestamptz NOT NULL,
    -- rotation: every refresh replaces token_hash with a new one. The old hash is kept for a few
    -- seconds (prev_hash) so two tabs refreshing at once do not log the user out. An old hash
    -- used AFTER that window means the token was copied, and the session is ended.
    prev_hash  text,
    rotated_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((prev_hash IS NULL) = (rotated_at IS NULL))
);

CREATE INDEX refresh_tokens_user ON refresh_tokens (user_id);
CREATE INDEX refresh_tokens_prev ON refresh_tokens (prev_hash) WHERE prev_hash IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 4. facility_details: one row per facility account
--    components_handled  e.g. {platelets,plasma}
--    stock_available     e.g. [{"component":"platelets","group":"A","rh":"+"}]
--    donation_needs      same shape as stock_available
-- A list entry means "yes"; a missing entry means "no". The three lists are
-- independent of each other. The backend validates every entry.
--
-- approved: a new facility starts hidden (false). After the admin's checks, an admin
-- approves it. Search results and bookings only include approved facilities.
--
-- How a row gets here: when a facility signs up, the backend inserts the users row
-- (role 'facility') and then this row with user_id = that new id, in one transaction.
-- The "role" column always holds 'facility' (it fills itself in); together with user_id
-- it lets the foreign key check that the id exists in users AND belongs to a facility.
-- ---------------------------------------------------------------------------
CREATE TABLE facility_details (
    user_id            uuid PRIMARY KEY,
    role               account_role NOT NULL DEFAULT 'facility' CHECK (role = 'facility'),
    address            text NOT NULL,     -- shown to users and used for the Maps link, not for search
    website            text CHECK (website IS NULL OR (website ~* '^https?://[^[:space:]]+$' AND length(website) <= 250)),   -- optional; never affects approval
    components_handled text[] NOT NULL DEFAULT '{}',
    stock_available    jsonb  NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(stock_available) = 'array'),
    donation_needs     jsonb  NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(donation_needs) = 'array'),
    approved           boolean NOT NULL DEFAULT false,
    approved_at        timestamptz,
    -- days the facility accepts donation bookings: weekdays 1 = Monday ... 7 = Sunday.
    -- The default is Monday to Friday; the facility can change it.
    open_days          smallint[] NOT NULL DEFAULT '{1,2,3,4,5}'
                       CHECK (open_days <@ ARRAY[1,2,3,4,5,6,7]::smallint[]),
    -- most people the facility can attend to in one day; empty means no limit
    daily_limit        integer CHECK (daily_limit IS NULL OR daily_limit > 0),
    -- specific dates the facility is closed (holidays and so on); the backend can drop past dates
    closed_dates       date[] NOT NULL DEFAULT '{}',
    FOREIGN KEY (user_id, role) REFERENCES users (id, role) ON DELETE CASCADE,
    CHECK (approved = (approved_at IS NOT NULL))
);

CREATE INDEX facility_details_handled ON facility_details USING gin (components_handled);
CREATE INDEX facility_details_stock   ON facility_details USING gin (stock_available jsonb_path_ops);
CREATE INDEX facility_details_needs   ON facility_details USING gin (donation_needs jsonb_path_ops);

-- ---------------------------------------------------------------------------
-- 5. bookings: ONE ROW PER PERSON, each with its own status.
--
-- Who books: a regular user, or an approved facility (walk-in donors, emergency requests to
-- another facility, and so on). A booking at a facility needs that facility to be approved.
-- Facilities and admins can cancel or complete one person at a time (a row, not the group).
--
-- Days: for a donation booked by someone other than the facility itself, the date must be one
-- of the facility's open weekdays, not a closed date, and the day must not be full (daily_limit).
-- Pending and completed bookings use up places; cancelled ones free them. Requests use a
-- needed-by date, so these day rules do not apply to them.
--
-- Concurrency: every booking is a plain INSERT of new rows, so many people booking at
-- the same moment never overwrite each other. "arrival" is handed out by a database counter in
-- order of arrival, so rows are strictly ordered even when they come in at the same instant.
-- (A failed insert can leave a gap in the numbers, but numbers never repeat or go backwards.)
-- For the daily limit, the trigger below locks the chosen facility's row while it checks, so
-- bookings for one facility are checked one after another: when two compete for the last
-- place exactly one wins and the other is refused as full. A group booked in one transaction
-- either fits completely or is refused completely.
--
-- No editing: after a booking is made only its status can change, from pending to completed
-- or cancelled, and then it is final. "note" holds the reason when it is cancelled.
--
-- Deleting an account: booking history is kept. The deleted account's id in booker_id or
-- facility_id becomes empty (NULL), and the view bookings_with_deleted (below) shows the word
-- 'deleted' there (a uuid column cannot hold text). An account that still has a PENDING booking,
-- as the booker or as the chosen facility, cannot be deleted.
-- ---------------------------------------------------------------------------
CREATE TABLE bookings (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    arrival       bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    reference     text NOT NULL,          -- the booking number the user sees; shared by everyone booked together
    booker_id     uuid,                   -- who made the booking (a user or a facility); empty once that account is deleted
    booker_role   account_role NOT NULL,
    facility_id   uuid,                   -- the facility chosen; empty once that facility is deleted
    facility_role account_role NOT NULL DEFAULT 'facility' CHECK (facility_role = 'facility'),
    type          booking_type NOT NULL,
    booking_date  date NOT NULL,          -- donation date, or the needed-by date for a request
    status        booking_status NOT NULL DEFAULT 'pending',
    note          text,                   -- the reason, filled in when the booking is cancelled
    created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (id, type),                    -- only a hook so the detail tables can check the booking's type
    CHECK (note IS NULL OR status = 'cancelled'),
    FOREIGN KEY (booker_id, booker_role)     REFERENCES users (id, role) ON DELETE SET NULL (booker_id),
    FOREIGN KEY (facility_id, facility_role) REFERENCES users (id, role) ON DELETE SET NULL (facility_id)
);

CREATE INDEX bookings_reference    ON bookings (reference);
CREATE INDEX bookings_booker       ON bookings (booker_id, created_at DESC);
CREATE INDEX bookings_facility     ON bookings (facility_id, status);
CREATE INDEX bookings_facility_day ON bookings (facility_id, booking_date);

-- Checks made when a booking is created (the backend checks the same things first).
CREATE FUNCTION bookings_before_insert() RETURNS trigger AS $$
DECLARE
    f     facility_details%ROWTYPE;
    taken integer;
BEGIN
    IF NEW.booker_id IS NULL OR NEW.facility_id IS NULL THEN
        RAISE EXCEPTION 'a booking needs both a booker and a facility' USING ERRCODE = 'check_violation';
    END IF;

    -- lock the chosen facility's row so bookings for it are checked one at a time
    SELECT * INTO f FROM facility_details WHERE user_id = NEW.facility_id FOR UPDATE;
    IF NOT FOUND OR NOT f.approved THEN
        RAISE EXCEPTION 'facility is not approved' USING ERRCODE = 'check_violation';
    END IF;

    IF NEW.booker_role = 'facility'
       AND NOT EXISTS (SELECT 1 FROM facility_details WHERE user_id = NEW.booker_id AND approved) THEN
        RAISE EXCEPTION 'an unapproved facility cannot make bookings' USING ERRCODE = 'check_violation';
    END IF;

    -- a facility recording its own walk-in (booker = facility) is not held to the day rules
    IF NEW.type = 'donate' AND NEW.booker_id <> NEW.facility_id THEN
        IF NOT (extract(isodow FROM NEW.booking_date)::smallint = ANY (f.open_days)) THEN
            RAISE EXCEPTION 'the facility does not accept bookings on that weekday' USING ERRCODE = 'check_violation';
        END IF;
        IF NEW.booking_date = ANY (f.closed_dates) THEN
            RAISE EXCEPTION 'the facility is closed on that date' USING ERRCODE = 'check_violation';
        END IF;
        IF f.daily_limit IS NOT NULL THEN
            SELECT count(*) INTO taken FROM bookings
             WHERE facility_id = NEW.facility_id AND booking_date = NEW.booking_date
               AND type = 'donate' AND status IN ('pending', 'completed');
            IF taken >= f.daily_limit THEN
                RAISE EXCEPTION 'that day is full' USING ERRCODE = 'check_violation';
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER bookings_checks BEFORE INSERT ON bookings
    FOR EACH ROW EXECUTE FUNCTION bookings_before_insert();

-- After creation only the status (and the cancel note) can change.
CREATE FUNCTION bookings_only_status_changes() RETURNS trigger AS $$
BEGIN
    IF (NEW.id, NEW.arrival, NEW.reference, NEW.booker_role, NEW.facility_role, NEW.type,
        NEW.booking_date, NEW.created_at)
       IS DISTINCT FROM
       (OLD.id, OLD.arrival, OLD.reference, OLD.booker_role, OLD.facility_role, OLD.type,
        OLD.booking_date, OLD.created_at) THEN
        RAISE EXCEPTION 'a booking cannot be edited; only its status can change' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.booker_id IS DISTINCT FROM OLD.booker_id
       AND NOT (NEW.booker_id IS NULL AND NOT EXISTS (SELECT 1 FROM users WHERE id = OLD.booker_id)) THEN
        RAISE EXCEPTION 'a booking cannot be edited; only its status can change' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.facility_id IS DISTINCT FROM OLD.facility_id
       AND NOT (NEW.facility_id IS NULL AND NOT EXISTS (SELECT 1 FROM users WHERE id = OLD.facility_id)) THEN
        RAISE EXCEPTION 'a booking cannot be edited; only its status can change' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status <> OLD.status AND OLD.status <> 'pending' THEN
        RAISE EXCEPTION 'a completed or cancelled booking cannot change again' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.note IS DISTINCT FROM OLD.note AND NEW.status = OLD.status THEN
        RAISE EXCEPTION 'a note can only be added when the status changes' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER bookings_no_edit BEFORE UPDATE ON bookings
    FOR EACH ROW EXECUTE FUNCTION bookings_only_status_changes();

-- Person details cannot be edited either.
CREATE FUNCTION details_cannot_change() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'booking details cannot be edited' USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

-- An account with a pending booking (as the booker or as the chosen facility) cannot be deleted.
-- (The backend checks first and gives a friendly message; this is the second layer.)
CREATE FUNCTION block_delete_with_pending_bookings() RETURNS trigger AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM bookings
                WHERE status = 'pending' AND (booker_id = OLD.id OR facility_id = OLD.id)) THEN
        RAISE EXCEPTION 'this account has pending bookings' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER users_no_delete_with_pending BEFORE DELETE ON users
    FOR EACH ROW EXECUTE FUNCTION block_delete_with_pending_bookings();

-- The same bookings with the word 'deleted' where a deleted account's id would be.
CREATE VIEW bookings_with_deleted AS
SELECT id, arrival, reference,
       COALESCE(booker_id::text, 'deleted')   AS booker_id,
       booker_role,
       COALESCE(facility_id::text, 'deleted') AS facility_id,
       type, booking_date, status, note, created_at
  FROM bookings;

-- ---- B. a facility that changes who or where it is must be approved again ----
-- Changes made by an admin do not reset approval. The backend marks an admin's change by running
--     SET LOCAL afripulse.admin_change = 'on';
-- at the start of that transaction. Nothing else should ever set it.

CREATE FUNCTION facility_identity_changed() RETURNS trigger AS $$
BEGIN
    IF COALESCE(current_setting('afripulse.admin_change', true), '') <> 'on' THEN
        UPDATE facility_details SET approved = false, approved_at = NULL
         WHERE user_id = NEW.id AND approved;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER users_facility_identity BEFORE UPDATE ON users
    FOR EACH ROW
    WHEN (OLD.role = 'facility'
          AND (NEW.name, NEW.state, NEW.city) IS DISTINCT FROM (OLD.name, OLD.state, OLD.city))
    EXECUTE FUNCTION facility_identity_changed();

CREATE FUNCTION facility_address_changed() RETURNS trigger AS $$
BEGIN
    IF COALESCE(current_setting('afripulse.admin_change', true), '') <> 'on' THEN
        NEW.approved := false;
        NEW.approved_at := NULL;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER facility_details_address BEFORE UPDATE ON facility_details
    FOR EACH ROW
    WHEN (NEW.address IS DISTINCT FROM OLD.address)
    EXECUTE FUNCTION facility_address_changed();

-- ---------------------------------------------------------------------------
-- 6. donor_requests: the details of the person donating; one row per donate booking row
-- ---------------------------------------------------------------------------
CREATE TABLE donor_requests (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id   uuid NOT NULL UNIQUE,
    -- always 'donate'; fills itself in. With booking_id it makes the database refuse a donor
    -- row for a booking whose type is 'request'. (Second layer: the backend also picks the table.)
    booking_type booking_type NOT NULL DEFAULT 'donate' CHECK (booking_type = 'donate'),
    person_name  text NOT NULL,
    blood_group  blood_group NOT NULL,
    rh           rh_factor NOT NULL,
    component    text NOT NULL,
    FOREIGN KEY (booking_id, booking_type) REFERENCES bookings (id, type) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- 7. receiver_requests: the details of the patient; one row per request booking row
-- ---------------------------------------------------------------------------
CREATE TABLE receiver_requests (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id   uuid NOT NULL UNIQUE,
    -- always 'request'; same idea as in donor_requests
    booking_type booking_type NOT NULL DEFAULT 'request' CHECK (booking_type = 'request'),
    patient_name text NOT NULL,
    blood_group  blood_group NOT NULL,
    rh           rh_factor NOT NULL,
    component    text NOT NULL,
    FOREIGN KEY (booking_id, booking_type) REFERENCES bookings (id, type) ON DELETE CASCADE
);

CREATE TRIGGER donor_no_edit    BEFORE UPDATE ON donor_requests
    FOR EACH ROW EXECUTE FUNCTION details_cannot_change();
CREATE TRIGGER receiver_no_edit BEFORE UPDATE ON receiver_requests
    FOR EACH ROW EXECUTE FUNCTION details_cannot_change();

-- ---------------------------------------------------------------------------
-- 8. notifications: ONE row per event, with the list of everyone who receives it
--    (recipient_ids). The ids are the ids of users, facilities and admins; they are all
--    UUIDs, so one list can hold any mix. For example a facility sign-up is one row whose
--    list holds the facility and every admin, however many admins there are.
--    Everyone in the list sees the same row in their history, newest first; there is no
--    read flag and no delete.
--
-- A database cannot put a foreign key on the items of a list, so deleting an account is
-- handled by the trigger below, which removes that id from every list (and deletes
-- notifications left with nobody).
-- Because every recipient sees the same row, the message text is written without "you"
-- (for example: "Booking BK-7 was cancelled by City Hospital. Reason: ..."). The backend must
-- never send recipient_ids to the browser, since it holds other people's ids.
-- ---------------------------------------------------------------------------
CREATE FUNCTION valid_recipient_list(ids uuid[]) RETURNS boolean AS $$
    SELECT ids IS NOT NULL
       AND cardinality(ids) >= 1
       AND array_position(ids, NULL) IS NULL                         -- no empty items
       AND (SELECT count(DISTINCT e) FROM unnest(ids) AS e) = cardinality(ids);  -- no repeats
$$ LANGUAGE sql IMMUTABLE;

CREATE TABLE notifications (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    recipient_ids uuid[] NOT NULL CHECK (valid_recipient_list(recipient_ids)),
    booking_id    uuid REFERENCES bookings (id) ON DELETE SET NULL,
    facility_id   uuid REFERENCES users (id)    ON DELETE SET NULL,   -- for sign-up and approval notices
    type          text NOT NULL,
    message       text NOT NULL,   -- includes the cancel reason when there is one
    created_at    timestamptz NOT NULL DEFAULT now()
);

-- "everything addressed to person X": WHERE recipient_ids @> ARRAY[X]::uuid[] ORDER BY created_at DESC
CREATE INDEX notifications_recipients ON notifications USING gin (recipient_ids);
CREATE INDEX notifications_recent     ON notifications (created_at DESC);

CREATE FUNCTION remove_account_from_notifications() RETURNS trigger AS $$
BEGIN
    DELETE FROM notifications WHERE recipient_ids = ARRAY[OLD.id];
    UPDATE notifications SET recipient_ids = array_remove(recipient_ids, OLD.id)
     WHERE recipient_ids @> ARRAY[OLD.id];
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER users_notifications_cleanup  AFTER DELETE ON users
    FOR EACH ROW EXECUTE FUNCTION remove_account_from_notifications();
CREATE TRIGGER admins_notifications_cleanup AFTER DELETE ON admins
    FOR EACH ROW EXECUTE FUNCTION remove_account_from_notifications();

COMMIT;

-- ---------------------------------------------------------------------------
-- Permissions note (run separately, once, after creating a database user for the app).
-- Replace afripulse_app with the user the backend connects as. Keep your own, more
-- powerful credential for the create-admin script and for you; never put it in the app.
--
--   GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO afripulse_app;
--   REVOKE INSERT, DELETE, UPDATE ON admins FROM afripulse_app;
--   GRANT SELECT ON admins TO afripulse_app;
--   GRANT UPDATE (password_hash, refresh_token_hash, refresh_token_expires,
--                 reset_token_hash, reset_token_expires) ON admins TO afripulse_app;
--
-- With this, the app can read admins, sign them in and out and reset their password, but
-- cannot create or delete an admin or change an admin's name or email.
-- ---------------------------------------------------------------------------