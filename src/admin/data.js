import { apiRequest } from '../lib/http.js';

const numOrNull = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

export const fromRow = (r) => ({
  id: r.id,
  trackingNumber: r.tracking_number,
  invoiceNumber: r.invoice_number,
  status: r.status,
  origin: r.origin,
  destination: r.destination,
  originLat: numOrNull(r.origin_lat),
  originLng: numOrNull(r.origin_lng),
  destLat: numOrNull(r.dest_lat),
  destLng: numOrNull(r.dest_lng),
  routePolyline: r.route_polyline,
  routeDistanceKm: numOrNull(r.route_distance_km),
  freightType: r.freight_type,
  service: r.service,
  weight: r.weight,
  dimensions: r.dimensions,
  estimatedDelivery: r.estimated_delivery,
  departureAt: r.departure_at,
  speedKmh: numOrNull(r.speed_kmh),
  progressKm: numOrNull(r.progress_km),
  progressAt: r.progress_at,
  sender: r.sender || {},
  receiver: r.receiver || {},
  notes: r.notes || '',
  invoice: r.invoice || {},
  amountDue: numOrNull(r.amount_due),
  clearanceNote: r.clearance_note || '',
  clearanceVisible: r.clearance_visible === true,
  deliveryInstruction: r.delivery_instruction || '',
  deliveryInstructionNote: r.delivery_instruction_note || '',
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  events: (r.shipment_events || [])
    .map((e) => ({ id: e.id, date: e.date, status: e.status, location: e.location, note: e.note, createdAt: e.created_at }))
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)),
});

const toRow = (s) => ({
  trackingNumber: s.trackingNumber || '',
  status: s.status,
  origin: s.origin.trim(),
  destination: s.destination.trim(),
  originLat: numOrNull(s.originLat),
  originLng: numOrNull(s.originLng),
  destLat: numOrNull(s.destLat),
  destLng: numOrNull(s.destLng),
  routePolyline: s.routePolyline || null,
  routeDistanceKm: numOrNull(s.routeDistanceKm),
  freightType: s.freightType,
  service: s.service || '',
  weight: s.weight || '',
  dimensions: s.dimensions || '',
  estimatedDelivery: s.estimatedDelivery || null,
  departureAt: s.departureAt || null,
  speedKmh: numOrNull(s.speedKmh) || 60,
  sender: s.sender || {},
  receiver: s.receiver || {},
  notes: s.notes || '',
  invoice: s.invoice || {},
  amountDue: numOrNull(s.amountDue),
  clearanceNote: (s.clearanceNote || '').trim(),
  clearanceVisible: !!s.clearanceVisible,
});

export async function listShipments() {
  return (await apiRequest('admin/shipments')).map(fromRow);
}

export async function getShipment(id) {
  return fromRow(await apiRequest(`admin/shipments/${encodeURIComponent(id)}`));
}

export async function createShipment(shipment) {
  return fromRow(await apiRequest('admin/shipments', { method: 'POST', body: toRow(shipment) }));
}

export async function updateShipment(id, shipment) {
  return fromRow(await apiRequest(`admin/shipments/${encodeURIComponent(id)}`, { method: 'PUT', body: toRow(shipment) }));
}

export async function deleteShipment(id) {
  await apiRequest(`admin/shipments/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function addEvent(shipmentId, event) {
  return fromRow(await apiRequest(`admin/shipments/${encodeURIComponent(shipmentId)}/events`, { method: 'POST', body: event }));
}

export async function deleteEvent(shipmentId, eventId) {
  return fromRow(await apiRequest(`admin/shipments/${encodeURIComponent(shipmentId)}/events/${encodeURIComponent(eventId)}`, { method: 'DELETE' }));
}

export const getStats = () => apiRequest('admin/stats');

const quoteFromRow = (r) => ({
  id: r.id,
  name: r.name,
  email: r.email,
  phone: r.phone,
  dimensions: r.dimensions,
  freightType: r.freight_type,
  incoterms: r.incoterms,
  origin: r.origin,
  destination: r.destination,
  service: r.service,
  status: r.status,
  createdAt: r.created_at,
});

export async function listQuotes() {
  return (await apiRequest('admin/quotes')).map(quoteFromRow);
}

export async function setQuoteStatus(id, status) {
  await apiRequest(`admin/quotes/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status } });
}

export async function deleteQuote(id) {
  await apiRequest(`admin/quotes/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function listSubscribers() {
  return (await apiRequest('admin/subscribers')).map((r) => ({ id: r.id, email: r.email, createdAt: r.created_at }));
}

export async function deleteSubscriber(id) {
  await apiRequest(`admin/subscribers/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

let settingsCache = null;

export async function getSettings({ fresh = false } = {}) {
  if (!settingsCache || fresh) settingsCache = await apiRequest('admin/settings');
  return settingsCache;
}

export async function saveSettings(fields) {
  settingsCache = await apiRequest('admin/settings', { method: 'PUT', body: fields });
  return settingsCache;
}

export const listAdmins = () => apiRequest('admin/admins');

export async function grantAdmin(email, password) {
  return apiRequest('admin/admins', { method: 'POST', body: { email, password } });
}

export async function removeAdmin(userId) {
  await apiRequest(`admin/admins/${encodeURIComponent(userId)}`, { method: 'DELETE' });
}

export async function changePassword(_email, currentPassword, newPassword) {
  await apiRequest('admin/change-password', { method: 'POST', body: { currentPassword, newPassword } });
}

export async function listEmailLog(shipmentId) {
  return (await apiRequest(`admin/shipments/${encodeURIComponent(shipmentId)}/emails`)).map((r) => ({
    id: r.id,
    recipient: r.recipient,
    subject: r.subject,
    kind: r.kind,
    ok: r.ok,
    error: r.error,
    createdAt: r.created_at,
  }));
}

export const notifyShipment = (shipmentId, type, extra = {}) =>
  apiRequest(`admin/shipments/${encodeURIComponent(shipmentId)}/notify`, {
    method: 'POST',
    body: { type, ...extra },
  });
