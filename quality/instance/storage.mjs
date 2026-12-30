// A minimal stand-in for S3 on the test instance: PUT, GET, HEAD and DELETE of objects in memory.
// It does not check signatures, so it must hold only synthetic data.
import http from 'node:http';

const objects = new Map();
const MAX_BYTES = 64 * 1024 * 1024;

const server = http.createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://storage');
  const reply = (status, body = '', headers = {}) => {
    response.writeHead(status, { 'access-control-allow-origin': '*', ...headers });
    response.end(request.method === 'HEAD' ? undefined : body);
  };
  if (request.method === 'OPTIONS') {
    reply(204, '', {
      'access-control-allow-methods': 'GET, PUT, HEAD, DELETE',
      'access-control-allow-headers': '*',
    });
  } else if (request.method === 'PUT') {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BYTES) chunks.push(chunk);
    });
    request.on('end', () => {
      if (size > MAX_BYTES) return reply(413);
      objects.set(pathname, Buffer.concat(chunks));
      return reply(200, '', { etag: '"quality"' });
    });
  } else if (request.method === 'DELETE') {
    objects.delete(pathname);
    reply(204);
  } else if (objects.has(pathname)) {
    const body = objects.get(pathname);
    reply(200, body, { 'content-type': 'text/csv', 'content-length': body.length });
  } else {
    reply(404, '<Error><Code>NoSuchKey</Code></Error>', { 'content-type': 'application/xml' });
  }
});

server.listen(9000, () => console.log('storage ready on 9000'));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
