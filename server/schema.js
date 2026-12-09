export const schema = `
CREATE SEQUENCE IF NOT EXISTS invoice_seq START 1001;

CREATE TABLE IF NOT EXISTS admins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  google_maps_api_key text NOT NULL DEFAULT '',
  company_name text NOT NULL DEFAULT 'Global Parcel Xpress',
  company_address text NOT NULL DEFAULT '',
  company_phone text NOT NULL DEFAULT '',
  company_email text NOT NULL DEFAULT 'support@globalparcelxpress.com',
  company_website text NOT NULL DEFAULT '',
  currency text NOT NULL DEFAULT 'USD',
  tax_rate numeric NOT NULL DEFAULT 0 CHECK (tax_rate BETWEEN 0 AND 100),
  invoice_terms text NOT NULL DEFAULT '',
  auto_emails boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE settings ALTER COLUMN company_email SET DEFAULT 'support@globalparcelxpress.com';
INSERT INTO settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
UPDATE settings
SET company_email = 'support@globalparcelxpress.com'
WHERE btrim(company_email) = '';

CREATE TABLE IF NOT EXISTS shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tracking_number text NOT NULL UNIQUE CHECK (tracking_number ~ '^[A-Z0-9-]{4,40}$'),
  invoice_number text NOT NULL UNIQUE DEFAULT ('INV-' || to_char(now(), 'YYYY') || '-' || nextval('invoice_seq')),
  status text NOT NULL DEFAULT 'Label Created'
    CHECK (status IN ('Label Created', 'Facility Received', 'Delayed', 'In Transit', 'Out for Delivery', 'Delivered', 'On Hold', 'Cancelled')),
  origin text NOT NULL CHECK (length(origin) BETWEEN 1 AND 160),
  destination text NOT NULL CHECK (length(destination) BETWEEN 1 AND 160),
  origin_lat double precision,
  origin_lng double precision,
  dest_lat double precision,
  dest_lng double precision,
  route_polyline text,
  route_distance_km numeric CHECK (route_distance_km >= 0),
  freight_type text NOT NULL DEFAULT 'Truck Freight',
  service text NOT NULL DEFAULT '',
  weight text NOT NULL DEFAULT '',
  dimensions text NOT NULL DEFAULT '',
  estimated_delivery date,
  departure_at timestamptz,
  speed_kmh numeric NOT NULL DEFAULT 60 CHECK (speed_kmh > 0 AND speed_kmh <= 1200),
  progress_km numeric NOT NULL DEFAULT 0,
  progress_at timestamptz NOT NULL DEFAULT now(),
  sender jsonb NOT NULL DEFAULT '{}'::jsonb,
  receiver jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes text NOT NULL DEFAULT '',
  invoice jsonb NOT NULL DEFAULT '{}'::jsonb,
  amount_due numeric,
  clearance_note text NOT NULL DEFAULT '',
  clearance_visible boolean NOT NULL DEFAULT false,
  delivery_instruction text NOT NULL DEFAULT '',
  delivery_instruction_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shipments_updated_at_idx ON shipments (updated_at DESC);

CREATE TABLE IF NOT EXISTS shipment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id uuid NOT NULL REFERENCES shipments (id) ON DELETE CASCADE,
  date timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL
    CHECK (status IN ('Label Created', 'Facility Received', 'Delayed', 'In Transit', 'Out for Delivery', 'Delivered', 'On Hold', 'Cancelled')),
  location text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shipment_events_shipment_idx ON shipment_events (shipment_id, date DESC);

CREATE TABLE IF NOT EXISTS quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  email text NOT NULL,
  phone text NOT NULL,
  dimensions text NOT NULL DEFAULT '',
  freight_type text NOT NULL DEFAULT '',
  incoterms text NOT NULL DEFAULT '',
  origin text NOT NULL DEFAULT '',
  destination text NOT NULL DEFAULT '',
  service text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS subscribers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS email_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id uuid NOT NULL REFERENCES shipments (id) ON DELETE CASCADE,
  recipient text NOT NULL,
  subject text NOT NULL,
  kind text NOT NULL,
  ok boolean NOT NULL DEFAULT false,
  error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS email_log_shipment_idx ON email_log (shipment_id, created_at DESC);
CREATE TABLE IF NOT EXISTS login_attempts (
  fingerprint text NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_attempts_recent_idx ON login_attempts (fingerprint, attempted_at DESC);

CREATE OR REPLACE FUNCTION covered_km(
  p_progress_km numeric, p_progress_at timestamptz, p_speed numeric,
  p_status text, p_total numeric, p_at timestamptz DEFAULT now()
) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_total IS NULL THEN v ELSE least(v, p_total) END
  FROM (
    SELECT p_progress_km + CASE WHEN p_status IN ('In Transit', 'Out for Delivery')
      THEN p_speed * greatest(0, extract(epoch FROM (p_at - p_progress_at))) / 3600.0
      ELSE 0 END AS v
  ) x;
$$;

CREATE OR REPLACE FUNCTION shipments_before_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.tracking_number := upper(regexp_replace(coalesce(NEW.tracking_number, ''), '\\s', '', 'g'));
  IF TG_OP = 'INSERT' THEN
    IF NEW.tracking_number = '' THEN
      LOOP
        NEW.tracking_number := 'GPX' || lpad((floor(random() * 1e10))::bigint::text, 10, '0');
        EXIT WHEN NOT EXISTS (SELECT 1 FROM shipments WHERE tracking_number = NEW.tracking_number);
      END LOOP;
    END IF;
    NEW.progress_km := CASE WHEN NEW.status = 'Delivered' THEN coalesce(NEW.route_distance_km, 0) ELSE 0 END;
    NEW.progress_at := coalesce(NEW.departure_at, now());
    NEW.created_at := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  NEW.progress_km := OLD.progress_km;
  NEW.progress_at := OLD.progress_at;
  NEW.created_at := OLD.created_at;
  NEW.invoice_number := OLD.invoice_number;
  NEW.updated_at := now();
  IF (NEW.origin_lat, NEW.origin_lng, NEW.dest_lat, NEW.dest_lng)
     IS DISTINCT FROM (OLD.origin_lat, OLD.origin_lng, OLD.dest_lat, OLD.dest_lng) THEN
    NEW.progress_km := 0;
    NEW.progress_at := coalesce(NEW.departure_at, now());
  ELSIF NEW.status IS DISTINCT FROM OLD.status OR NEW.speed_kmh IS DISTINCT FROM OLD.speed_kmh THEN
    NEW.progress_km := covered_km(OLD.progress_km, OLD.progress_at, OLD.speed_kmh, OLD.status,
                                  coalesce(NEW.route_distance_km, OLD.route_distance_km));
    NEW.progress_at := greatest(now(), OLD.progress_at);
  ELSIF NEW.departure_at IS DISTINCT FROM OLD.departure_at AND OLD.progress_km = 0 THEN
    NEW.progress_at := coalesce(NEW.departure_at, now());
  END IF;
  IF NEW.status = 'Delivered' AND NEW.route_distance_km IS NOT NULL THEN
    NEW.progress_km := NEW.route_distance_km;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS shipments_before_write ON shipments;
CREATE TRIGGER shipments_before_write BEFORE INSERT OR UPDATE ON shipments
  FOR EACH ROW EXECUTE FUNCTION shipments_before_write();

CREATE OR REPLACE FUNCTION shipments_after_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO shipment_events (shipment_id, date, status, location, note)
    VALUES (NEW.id, now(), NEW.status, NEW.origin, 'Shipment created');
  ELSIF NEW.status IS DISTINCT FROM OLD.status AND pg_trigger_depth() = 1 THEN
    INSERT INTO shipment_events (shipment_id, date, status, location, note)
    VALUES (NEW.id, now(), NEW.status, '', 'Status updated to ' || NEW.status);
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS shipments_after_write ON shipments;
CREATE TRIGGER shipments_after_write AFTER INSERT OR UPDATE ON shipments
  FOR EACH ROW EXECUTE FUNCTION shipments_after_write();

CREATE OR REPLACE FUNCTION events_sync_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  sid uuid := coalesce(NEW.shipment_id, OLD.shipment_id);
  latest text;
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN NULL; END IF;
  SELECT status INTO latest FROM shipment_events
    WHERE shipment_id = sid ORDER BY date DESC, created_at DESC LIMIT 1;
  IF latest IS NOT NULL THEN
    UPDATE shipments SET status = latest WHERE id = sid AND status IS DISTINCT FROM latest;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS events_sync_status ON shipment_events;
CREATE TRIGGER events_sync_status AFTER INSERT OR UPDATE OR DELETE ON shipment_events
  FOR EACH ROW EXECUTE FUNCTION events_sync_status();
`;
