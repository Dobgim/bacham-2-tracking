import { apiRequest } from './http.js';

/** Shipment for a tracking number, or null when unknown. */
export const trackShipment = (code) => apiRequest(`public/track?code=${encodeURIComponent(code)}`);

/** Saves the receiver's delivery instruction (the database then emails the company). */
export async function saveDeliveryInstruction(code, instruction, note = '') {
  const data = await apiRequest('public/delivery-instruction', {
    method: 'POST',
    body: { code, instruction, note },
  });
  const messages = {
    not_found: 'This shipment could not be found.',
    shipment_closed: 'Delivery instructions can no longer be changed for this shipment.',
    invalid_instruction: 'Please select a valid delivery instruction.',
    invalid_note: 'Please add delivery details (up to 500 characters) for Other.',
  };
  if (data?.error) throw new Error(messages[data.error] || 'Could not save your delivery instructions. Please try again.');
  return data;
}

/** Invoice charges for a tracking number (items, tax, payments), or null. */
export const getShipmentInvoice = (code) => apiRequest(`public/invoice?code=${encodeURIComponent(code)}`);

export const submitQuote = (quote) => apiRequest('public/quote', { method: 'POST', body: quote });

/** Resolves to 'subscribed' or 'exists'. */
export const subscribe = (email) => apiRequest('public/subscribe', { method: 'POST', body: { email } });

let settingsPromise = null;
/** Map key + public contact details, fetched once per page load. */
export function getPublicSettings() {
  settingsPromise ??= apiRequest('public/settings').catch((err) => {
    settingsPromise = null;
    throw err;
  });
  return settingsPromise;
}
