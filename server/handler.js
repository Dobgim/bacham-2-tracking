import { initializeDatabase } from './db.js';
import { ApiError, clearSessionCookie, currentSession, hashPassword, loginFingerprint, requireSession, setSessionCookie, verifyPassword } from './auth.js';

const STATUSES = ['Label Created', 'Facility Received', 'Delayed', 'In Transit', 'Out for Delivery', 'Delivered', 'On Hold', 'Cancelled'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PUBLIC_SITE_URL = (process.env.PUBLIC_SITE_URL || 'https://globalparcelxpress.com').replace(/\/+$/, '');

function json(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

async function bodyOf(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { throw new ApiError(400, 'Request body must be valid JSON.'); }
  }
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1024 * 1024) throw new ApiError(413, 'Request body is too large.');
  }
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new ApiError(400, 'Request body must be valid JSON.'); }
}

function routePath(req) {
  return new URL(req.url, 'http://localhost').pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
}

function str(value, max = 500) {
  return String(value ?? '').trim().slice(0, max);
}

function shipmentInput(input) {
  const status = str(input.status, 40);
  if (!STATUSES.includes(status)) throw new ApiError(400, 'Choose a valid shipment status.');
  const origin = str(input.origin, 160);
  const destination = str(input.destination, 160);
  if (!origin || !destination) throw new ApiError(400, 'Origin and destination are required.');
  const tracking = str(input.trackingNumber, 40).replace(/\s/g, '').toUpperCase();
  if (tracking && !/^[A-Z0-9-]{4,40}$/.test(tracking)) throw new ApiError(400, 'Tracking numbers may use letters, numbers and dashes (4–40 characters).');
  const number = (v, max = null) => {
    if (v === '' || v === null || v === undefined) return null;
    const n = Number(v);
    if (!Number.isFinite(n) || (max !== null && n > max)) throw new ApiError(400, 'A numeric shipment field is invalid.');
    return n;
  };
  const jsonObject = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    tracking_number: tracking,
    status,
    origin,
    destination,
    origin_lat: number(input.originLat),
    origin_lng: number(input.originLng),
    dest_lat: number(input.destLat),
    dest_lng: number(input.destLng),
    route_polyline: str(input.routePolyline, 20000) || null,
    route_distance_km: number(input.routeDistanceKm),
    freight_type: str(input.freightType, 80) || 'Truck Freight',
    service: str(input.service, 100),
    weight: str(input.weight, 80),
    dimensions: str(input.dimensions, 120),
    estimated_delivery: str(input.estimatedDelivery, 30) || null,
    departure_at: str(input.departureAt, 50) || null,
    speed_kmh: number(input.speedKmh, 1200) || 60,
    sender: jsonObject(input.sender),
    receiver: jsonObject(input.receiver),
    notes: str(input.notes, 5000),
    invoice: jsonObject(input.invoice),
    amount_due: number(input.amountDue),
    clearance_note: str(input.clearanceNote, 1000),
    clearance_visible: input.clearanceVisible === true,
  };
}

function shipmentSelect(where = '') {
  return `SELECT s.*,
    COALESCE((SELECT json_agg(json_build_object(
      'id', e.id, 'date', e.date, 'status', e.status, 'location', e.location, 'note', e.note, 'created_at', e.created_at
    ) ORDER BY e.date DESC, e.created_at DESC) FROM shipment_events e WHERE e.shipment_id=s.id), '[]'::json) AS shipment_events
    FROM shipments s ${where}`;
}

function publicTracking(s) {
  return {
    trackingNumber: s.tracking_number,
    status: s.status,
    origin: s.origin,
    destination: s.destination,
    originLat: s.origin_lat,
    originLng: s.origin_lng,
    destLat: s.dest_lat,
    destLng: s.dest_lng,
    routePolyline: s.route_polyline,
    routeDistanceKm: s.route_distance_km,
    speedKmh: s.speed_kmh,
    progressKm: s.progress_km,
    progressAt: s.progress_at,
    freightType: s.freight_type,
    service: s.service,
    weight: s.weight,
    estimatedDelivery: s.estimated_delivery,
    departureAt: s.departure_at,
    updatedAt: s.updated_at,
    serverNow: new Date().toISOString(),
    events: (s.shipment_events || []).map(({ date, status, location, note }) => ({ date, status, location, note })),
    amountDue: s.amount_due,
    clearanceNote: s.clearance_note,
    clearanceVisible: s.clearance_visible,
    deliveryInstruction: s.delivery_instruction,
    deliveryInstructionNote: s.delivery_instruction_note,
  };
}

async function readShipment(db, id) {
  const { rows } = await db.query(shipmentSelect('WHERE s.id=$1'), [id]);
  if (!rows[0]) throw new ApiError(404, 'Shipment not found.');
  return rows[0];
}

async function sendEmail(db, shipmentId, recipient, subject, text, kind) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!key || !from) throw new ApiError(503, 'Email sending is not configured. Add RESEND_API_KEY and EMAIL_FROM in Vercel settings.');
  let ok = false;
  let error = '';
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [recipient], subject, text }),
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      error = result.message || `Email provider returned HTTP ${response.status}.`;
    } else {
      ok = true;
    }
  } catch (cause) {
    error = cause.message || 'Email provider could not be reached.';
  }
  await db.query(
    'INSERT INTO email_log (shipment_id, recipient, subject, kind, ok, error) VALUES ($1,$2,$3,$4,$5,$6)',
    [shipmentId, recipient, subject, kind, ok, error],
  );
  return { ok, error };
}

async function maybeSendStatusEmails(db, shipment, kind) {
  const { rows } = await db.query('SELECT auto_emails, company_name FROM settings WHERE id=1');
  if (!rows[0]?.auto_emails || !process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) return;
  const recipients = [shipment.sender?.email, shipment.receiver?.email].filter((email) => EMAIL_RE.test(String(email || '')));
  const subject = `${rows[0].company_name}: shipment ${shipment.tracking_number} update`;
  const text = `Shipment ${shipment.tracking_number} from ${shipment.origin} to ${shipment.destination} is ${shipment.status}.\n\nTrack it at ${PUBLIC_SITE_URL}/track?code=${encodeURIComponent(shipment.tracking_number)}`;
  for (const recipient of recipients) await sendEmail(db, shipment.id, recipient, subject, text, kind);
}

async function publicRequest(db, req, res, parts) {
  const [resource] = parts;
  const method = req.method;
  if (resource === 'settings' && method === 'GET') {
    const { rows } = await db.query(
      'SELECT google_maps_api_key,company_name,company_address,company_phone,company_email,company_website,currency,tax_rate,invoice_terms FROM settings WHERE id=1',
    );
    const row = rows[0];
    return json(res, 200, row ? {
      googleMapsApiKey: row.google_maps_api_key,
      companyName: row.company_name,
      companyAddress: row.company_address,
      companyPhone: row.company_phone,
      companyEmail: row.company_email,
      companyWebsite: row.company_website,
      currency: row.currency,
      taxRate: row.tax_rate,
      invoiceTerms: row.invoice_terms,
    } : {});
  }
  if (resource === 'track' && method === 'GET') {
    const code = str(new URL(req.url, 'http://localhost').searchParams.get('code'), 40).replace(/\s/g, '').toUpperCase();
    if (!code) throw new ApiError(400, 'Enter a tracking number.');
    const { rows } = await db.query(shipmentSelect('WHERE s.tracking_number=$1'), [code]);
    if (!rows[0]) return json(res, 200, null);
    return json(res, 200, publicTracking(rows[0]));
  }
  if (resource === 'invoice' && method === 'GET') {
    const code = str(new URL(req.url, 'http://localhost').searchParams.get('code'), 40).replace(/\s/g, '').toUpperCase();
    const { rows } = await db.query('SELECT invoice_number, tracking_number, invoice FROM shipments WHERE tracking_number=$1', [code]);
    return json(res, 200, rows[0] ? { invoiceNumber: rows[0].invoice_number, trackingNumber: rows[0].tracking_number, ...rows[0].invoice } : null);
  }
  if (resource === 'quote' && method === 'POST') {
    const input = await bodyOf(req);
    const name = str(input.name, 120);
    const email = str(input.email, 160).toLowerCase();
    const phone = str(input.phone, 40);
    if (!name || !phone || !EMAIL_RE.test(email)) throw new ApiError(400, 'Please enter your name, a valid email address and phone number.');
    const { rows } = await db.query('SELECT count(*)::int AS total FROM quotes WHERE email=$1 AND created_at > now() - interval \'1 hour\'', [email]);
    if (rows[0].total >= 5) throw new ApiError(429, 'You have sent several requests already. Our team will be in touch shortly.');
    await db.query(
      'INSERT INTO quotes (name,email,phone,dimensions,freight_type,incoterms,origin,destination,service) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [name, email, phone, str(input.dimensions, 80), str(input.freightType, 60), str(input.incoterms, 20), str(input.origin, 160), str(input.destination, 160), str(input.service, 60)],
    );
    return json(res, 201, { received: true });
  }
  if (resource === 'subscribe' && method === 'POST') {
    const input = await bodyOf(req);
    const email = str(input.email, 160).toLowerCase();
    if (!EMAIL_RE.test(email)) throw new ApiError(400, 'Please enter a valid email address.');
    const { rowCount } = await db.query('INSERT INTO subscribers (email) VALUES ($1) ON CONFLICT (email) DO NOTHING', [email]);
    return json(res, 200, rowCount ? 'subscribed' : 'exists');
  }
  if (resource === 'delivery-instruction' && method === 'POST') {
    const input = await bodyOf(req);
    const code = str(input.code, 40).replace(/\s/g, '').toUpperCase();
    const instruction = str(input.instruction, 40);
    const note = str(input.note, 500);
    if (!['Leave at door', 'Hand it to me', 'Leave with a neighbor', 'Leave at reception', 'Other'].includes(instruction)) {
      throw new ApiError(400, 'Please select a valid delivery instruction.');
    }
    if (instruction === 'Other' && !note) throw new ApiError(400, 'Please add delivery details for Other.');
    const { rows } = await db.query(
      `UPDATE shipments SET delivery_instruction=$1, delivery_instruction_note=$2
       WHERE tracking_number=$3 AND status NOT IN ('Delivered','Cancelled') RETURNING id`,
      [instruction, instruction === 'Other' ? note : '', code],
    );
    if (!rows[0]) throw new ApiError(404, 'This shipment could not be found or is already closed.');
    const { rows: shipmentRows } = await db.query(shipmentSelect('WHERE s.tracking_number=$1'), [code]);
    return json(res, 200, shipmentRows[0] ? publicTracking(shipmentRows[0]) : null);
  }
  throw new ApiError(404, 'API endpoint not found.');
}

async function adminRequest(db, req, res, parts) {
  const [resource, id, action, subId] = parts;
  const method = req.method;
  if (resource === 'session' && method === 'GET') {
    const session = currentSession(req);
    if (!session) return json(res, 200, { user: null });
    const { rows } = await db.query('SELECT id, email, created_at FROM admins WHERE id=$1', [session.id]);
    return json(res, 200, { user: rows[0] ? { id: rows[0].id, email: rows[0].email, createdAt: rows[0].created_at } : null });
  }
  if (resource === 'login' && method === 'POST') {
    const input = await bodyOf(req);
    const email = str(input.email, 160).toLowerCase();
    const password = String(input.password || '');
    if (password.length > 200) throw new ApiError(400, 'Password is too long.');
    const ip = str(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown', 100).split(',')[0].trim();
    const fingerprint = loginFingerprint(email, ip);
    await db.query('DELETE FROM login_attempts WHERE attempted_at < now() - interval \'1 hour\'');
    const { rows: failed } = await db.query(
      'SELECT count(*)::int AS total FROM login_attempts WHERE fingerprint=$1 AND attempted_at > now() - interval \'15 minutes\'',
      [fingerprint],
    );
    if (failed[0].total >= 8) throw new ApiError(429, 'Too many sign-in attempts. Please wait 15 minutes and try again.');
    const { rows } = await db.query('SELECT id, email, password_hash, created_at FROM admins WHERE email=$1', [email]);
    const user = rows[0];
    const valid = user && await verifyPassword(password, user.password_hash);
    if (!valid) {
      await db.query('INSERT INTO login_attempts (fingerprint) VALUES ($1)', [fingerprint]);
      throw new ApiError(401, 'Incorrect email or password.');
    }
    await db.query('DELETE FROM login_attempts WHERE fingerprint=$1', [fingerprint]);
    setSessionCookie(res, user);
    return json(res, 200, { user: { id: user.id, email: user.email, createdAt: user.created_at } });
  }
  const user = requireSession(req);
  const { rows: activeAdmin } = await db.query('SELECT id FROM admins WHERE id=$1', [user.id]);
  if (!activeAdmin[0]) {
    clearSessionCookie(res);
    throw new ApiError(401, 'Your admin access has been removed. Please sign in again.');
  }

  if (resource === 'stats' && method === 'GET') {
    const [shipments, quotes, subscribers] = await Promise.all([
      db.query('SELECT id, tracking_number, status, origin, destination, updated_at FROM shipments ORDER BY updated_at DESC'),
      db.query('SELECT id, name, email, origin, destination, status, created_at FROM quotes ORDER BY created_at DESC'),
      db.query('SELECT count(*)::int AS total FROM subscribers'),
    ]);
    const byStatus = Object.fromEntries(STATUSES.map((status) => [status, 0]));
    for (const row of shipments.rows) byStatus[row.status] = (byStatus[row.status] || 0) + 1;
    const quoteRow = (r) => ({ id: r.id, name: r.name, email: r.email, origin: r.origin, destination: r.destination, status: r.status, createdAt: r.created_at });
    return json(res, 200, {
      totals: {
        shipments: shipments.rows.length,
        active: ['Facility Received', 'Delayed', 'In Transit', 'Out for Delivery'].reduce((sum, s) => sum + (byStatus[s] || 0), 0),
        delivered: byStatus.Delivered || 0,
        quotes: quotes.rows.length,
        newQuotes: quotes.rows.filter((q) => q.status === 'new').length,
        subscribers: subscribers.rows[0].total,
      },
      byStatus,
      recentShipments: shipments.rows.slice(0, 6).map((s) => ({ id: s.id, trackingNumber: s.tracking_number, status: s.status, origin: s.origin, destination: s.destination, updatedAt: s.updated_at })),
      recentQuotes: quotes.rows.slice(0, 5).map(quoteRow),
    });
  }

  if (resource === 'shipments' && method === 'GET' && !id) {
    const { rows } = await db.query(shipmentSelect('ORDER BY s.updated_at DESC'));
    return json(res, 200, rows);
  }
  if (resource === 'shipments' && method === 'POST' && !id) {
    const input = shipmentInput(await bodyOf(req));
    const cols = Object.keys(input);
    const values = Object.values(input);
    const placeholders = cols.map((_, i) => `$${i + 1}`).join(',');
    const { rows } = await db.query(
      `INSERT INTO shipments (${cols.join(',')}) VALUES (${placeholders}) RETURNING id`,
      values,
    );
    const shipment = await readShipment(db, rows[0].id);
    await maybeSendStatusEmails(db, shipment, 'created');
    return json(res, 201, shipment);
  }
  if (resource === 'shipments' && id && UUID_RE.test(id) && action === 'events' && method === 'POST') {
    const input = await bodyOf(req);
    const status = str(input.status, 40);
    if (!STATUSES.includes(status)) throw new ApiError(400, 'Choose a valid shipment status.');
    const previousShipment = await readShipment(db, id);
    const { rows } = await db.query(
      'INSERT INTO shipment_events (shipment_id,status,location,note,date) VALUES ($1,$2,$3,$4,coalesce($5,now())) RETURNING id',
      [id, status, str(input.location, 160), str(input.note, 1000), str(input.date, 50) || null],
    );
    if (!rows[0]) throw new ApiError(404, 'Shipment not found.');
    const shipment = await readShipment(db, id);
    if (previousShipment.status !== shipment.status) await maybeSendStatusEmails(db, shipment, 'status');
    return json(res, 201, shipment);
  }
  if (resource === 'shipments' && id && UUID_RE.test(id) && action === 'events' && subId && UUID_RE.test(subId) && method === 'DELETE') {
    await db.query('DELETE FROM shipment_events WHERE id=$1 AND shipment_id=$2', [subId, id]);
    return json(res, 200, await readShipment(db, id));
  }
  if (resource === 'shipments' && id && UUID_RE.test(id) && action === 'emails' && method === 'GET') {
    const { rows } = await db.query(
      'SELECT id,recipient,subject,kind,ok,error,created_at FROM email_log WHERE shipment_id=$1 ORDER BY created_at DESC LIMIT 25',
      [id],
    );
    return json(res, 200, rows.map((r) => ({ id: r.id, recipient: r.recipient, subject: r.subject, kind: r.kind, ok: r.ok, error: r.error, created_at: r.created_at })));
  }
  if (resource === 'shipments' && id && UUID_RE.test(id) && action === 'notify' && method === 'POST') {
    const input = await bodyOf(req);
    const shipment = await readShipment(db, id);
    const type = str(input.type, 30) || 'custom';
    let recipients = [];
    if (type === 'resend') {
      const { rows } = await db.query(
        `SELECT DISTINCT ON (recipient) recipient FROM email_log
         WHERE shipment_id=$1 AND ok=false ORDER BY recipient,created_at DESC`,
        [id],
      );
      recipients = rows.map((row) => row.recipient);
    } else if (type === 'reminder') {
      recipients = [shipment.receiver?.email, shipment.sender?.email].filter((email) => EMAIL_RE.test(String(email || '')));
    } else {
      const to = Array.isArray(input.to) ? input.to : [];
      recipients = to
        .map((key) => key === 'sender' ? shipment.sender?.email : key === 'receiver' ? shipment.receiver?.email : '')
        .filter((email) => EMAIL_RE.test(String(email || '')));
    }
    if (type === 'resend' && !recipients.length) return json(res, 200, { sent: 0, failed: 0, error: '' });
    if (!recipients.length) throw new ApiError(400, 'Choose at least one valid recipient.');
    const subject = type === 'custom'
      ? str(input.subject, 180)
      : `Global Parcel Xpress: shipment ${shipment.tracking_number} update`;
    const message = type === 'custom'
      ? str(input.message, 10000)
      : `Shipment ${shipment.tracking_number} from ${shipment.origin} to ${shipment.destination} is ${shipment.status}.\n\nTrack it at ${PUBLIC_SITE_URL}/track?code=${encodeURIComponent(shipment.tracking_number)}`;
    if (!subject || !message) throw new ApiError(400, 'Email subject and message are required.');
    const results = [];
    for (const recipient of recipients) results.push(await sendEmail(db, id, recipient, subject, message, type));
    const sent = results.filter((r) => r.ok).length;
    return json(res, 200, { sent, failed: results.length - sent, error: results.find((r) => r.error)?.error || '' });
  }
  if (resource === 'shipments' && id && UUID_RE.test(id) && !action && method === 'GET') {
    return json(res, 200, await readShipment(db, id));
  }
  if (resource === 'shipments' && id && UUID_RE.test(id) && !action && method === 'PUT') {
    const input = shipmentInput(await bodyOf(req));
    const { rows: previousRows } = await db.query('SELECT status FROM shipments WHERE id=$1', [id]);
    if (!previousRows[0]) throw new ApiError(404, 'Shipment not found.');
    const cols = Object.keys(input);
    const values = Object.values(input);
    const assignments = cols.map((key, index) => `${key}=$${index + 1}`).join(',');
    const { rowCount } = await db.query(`UPDATE shipments SET ${assignments} WHERE id=$${values.length + 1}`, [...values, id]);
    if (!rowCount) throw new ApiError(404, 'Shipment not found.');
    const shipment = await readShipment(db, id);
    if (previousRows[0].status !== shipment.status) await maybeSendStatusEmails(db, shipment, 'status');
    return json(res, 200, shipment);
  }
  if (resource === 'shipments' && id && UUID_RE.test(id) && !action && method === 'DELETE') {
    const { rowCount } = await db.query('DELETE FROM shipments WHERE id=$1', [id]);
    if (!rowCount) throw new ApiError(404, 'Shipment not found.');
    return json(res, 200, { deleted: true });
  }

  if (resource === 'quotes' && method === 'GET' && !id) {
    const { rows } = await db.query('SELECT * FROM quotes ORDER BY created_at DESC');
    return json(res, 200, rows);
  }
  if (resource === 'quotes' && id && UUID_RE.test(id) && method === 'PATCH') {
    const input = await bodyOf(req);
    const status = str(input.status, 20);
    if (!['new', 'contacted', 'closed'].includes(status)) throw new ApiError(400, 'Choose a valid quote status.');
    await db.query('UPDATE quotes SET status=$1,updated_at=now() WHERE id=$2', [status, id]);
    return json(res, 200, { updated: true });
  }
  if (resource === 'quotes' && id && UUID_RE.test(id) && method === 'DELETE') {
    await db.query('DELETE FROM quotes WHERE id=$1', [id]);
    return json(res, 200, { deleted: true });
  }
  if (resource === 'subscribers' && method === 'GET' && !id) {
    const { rows } = await db.query('SELECT id,email,created_at FROM subscribers ORDER BY created_at DESC');
    return json(res, 200, rows);
  }
  if (resource === 'subscribers' && id && UUID_RE.test(id) && method === 'DELETE') {
    await db.query('DELETE FROM subscribers WHERE id=$1', [id]);
    return json(res, 200, { deleted: true });
  }
  if (resource === 'settings' && method === 'GET') {
    const { rows } = await db.query('SELECT * FROM settings WHERE id=1');
    return json(res, 200, rows[0] || {});
  }
  if (resource === 'settings' && method === 'PUT') {
    const input = await bodyOf(req);
    const allowed = ['google_maps_api_key', 'company_name', 'company_address', 'company_phone', 'company_email', 'company_website', 'currency', 'tax_rate', 'invoice_terms', 'auto_emails'];
    const fields = Object.keys(input).filter((key) => allowed.includes(key));
    if (!fields.length) throw new ApiError(400, 'No supported settings were supplied.');
    if (input.auto_emails === true && (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM)) {
      throw new ApiError(503, 'Configure RESEND_API_KEY and EMAIL_FROM in Vercel before enabling automatic emails.');
    }
    const values = fields.map((key) => input[key]);
    const assignments = fields.map((key, index) => `${key}=$${index + 1}`).join(',');
    const { rows } = await db.query(`UPDATE settings SET ${assignments},updated_at=now() WHERE id=1 RETURNING *`, values);
    return json(res, 200, rows[0]);
  }
  if (resource === 'admins' && method === 'GET' && !id) {
    const { rows } = await db.query('SELECT id AS user_id,email,created_at FROM admins ORDER BY created_at');
    return json(res, 200, rows);
  }
  if (resource === 'admins' && method === 'POST' && !id) {
    const input = await bodyOf(req);
    const email = str(input.email, 160).toLowerCase();
    const password = String(input.password || '');
    if (!EMAIL_RE.test(email)) throw new ApiError(400, 'Enter a valid admin email address.');
    if (password.length < 12 || password.length > 200) throw new ApiError(400, 'Admin passwords must be 12–200 characters.');
    const { rows } = await db.query(
      'INSERT INTO admins (email,password_hash) VALUES ($1,$2) RETURNING id AS user_id,email,created_at',
      [email, await hashPassword(password)],
    );
    return json(res, 201, rows[0]);
  }
  if (resource === 'admins' && id && UUID_RE.test(id) && method === 'DELETE') {
    if (id === user.id) throw new ApiError(400, 'You cannot remove your own admin access.');
    const { rows } = await db.query('SELECT count(*)::int AS total FROM admins');
    if (rows[0].total <= 1) throw new ApiError(400, 'At least one administrator must remain.');
    await db.query('DELETE FROM admins WHERE id=$1', [id]);
    return json(res, 200, { deleted: true });
  }
  if (resource === 'change-password' && method === 'POST') {
    const input = await bodyOf(req);
    const current = String(input.currentPassword || '');
    const next = String(input.newPassword || '');
    if (current.length > 200 || next.length < 12 || next.length > 200) {
      throw new ApiError(400, 'Passwords must be no more than 200 characters; new passwords must have at least 12.');
    }
    const { rows } = await db.query('SELECT password_hash FROM admins WHERE id=$1', [user.id]);
    if (!rows[0] || !await verifyPassword(current, rows[0].password_hash)) throw new ApiError(400, 'Your current password is incorrect.');
    await db.query('UPDATE admins SET password_hash=$1 WHERE id=$2', [await hashPassword(next), user.id]);
    return json(res, 200, { updated: true });
  }
  throw new ApiError(404, 'Admin API endpoint not found.');
}

export async function handle(req, res) {
  try {
    const parts = routePath(req);
    if (parts[0] === 'admin' && parts[1] === 'logout' && req.method === 'POST') {
      clearSessionCookie(res);
      return json(res, 200, { ok: true });
    }
    const db = await initializeDatabase();
    if (parts[0] === 'public') return await publicRequest(db, req, res, parts.slice(1));
    if (parts[0] === 'admin') return await adminRequest(db, req, res, parts.slice(1));
    throw new ApiError(404, 'API endpoint not found.');
  } catch (error) {
    if (error instanceof ApiError || error.status) return json(res, error.status || 500, { error: error.message });
    if (error.code === '23505') {
      const message = error.constraint?.includes('tracking')
        ? 'Another shipment already uses this tracking number.'
        : error.constraint?.includes('admins_email')
          ? 'An administrator already exists with this email.'
          : 'This record already exists.';
      return json(res, 409, { error: message });
    }
    if (error.code === '23514' || error.code === '22P02' || error.code === '22007') {
      return json(res, 400, { error: 'Some details are invalid. Please check the fields and try again.' });
    }
    if (error.code === '23503') return json(res, 404, { error: 'The related record could not be found.' });
    console.error('API request failed', error);
    return json(res, 500, { error: 'The server could not complete this request. Please try again.' });
  }
}
