import { createServer } from 'node:http';
import { handle } from './handler.js';

const port = Number(process.env.API_PORT || 5181);
const server = createServer((req, res) => handle(req, res));
server.listen(port, '127.0.0.1', () => {
  console.log(`Node API listening on http://127.0.0.1:${port}`);
});
