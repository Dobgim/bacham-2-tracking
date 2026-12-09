export async function apiRequest(path, { method = 'GET', body, ...options } = {}) {
  let response;
  try {
    response = await fetch(`/api/${path}`, {
      ...options,
      method,
      credentials: 'same-origin',
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...options.headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error('We could not reach the server. Check your internet connection and try again.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || `The server returned HTTP ${response.status}.`);
  return data;
}
