const env = import.meta.env || {};

// Public browser key; restrict it to the deployed website domain in Google Cloud.
export const GOOGLE_MAPS_API_KEY = (env.VITE_GOOGLE_MAPS_API_KEY || '').trim();

// Public support phone number, shown across the site and on invoices.
export const SUPPORT_PHONE = '+1 (409) 939-7480';
export const SUPPORT_PHONE_TEL = 'tel:+14099397480';
