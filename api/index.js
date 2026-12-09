import { handle } from '../server/handler.js';

export default function apiHandler(req, res) {
  const incoming = new URL(req.url, 'http://localhost');
  const route = Array.isArray(req.query?.path)
    ? req.query.path.join('/')
    : req.query?.path || incoming.searchParams.get('path');

  if (route) {
    incoming.searchParams.delete('path');
    req.url = `/api/${route}${incoming.searchParams.size ? `?${incoming.searchParams}` : ''}`;
  }

  return handle(req, res);
}
