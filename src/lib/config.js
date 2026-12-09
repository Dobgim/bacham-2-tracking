const env = import.meta.env || {};

// Public browser key; restrict it to the deployed website domain in Google Cloud.
export const GOOGLE_MAPS_API_KEY = (env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
