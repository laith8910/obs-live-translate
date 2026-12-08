import http from 'node:http';
import { readFile } from 'node:fs/promises';

const host = '127.0.0.1:8765';
const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/sample', ['sample.html', 'text/html; charset=utf-8']],
  ['/sample.mp3', ['assets/arabic-sample.mp3', 'audio/mpeg']],
]);
http.createServer(async (req, res) => {
  const send = (code, type, body) => res.writeHead(code, {'Content-Type':type, 'Cache-Control':'no-store'}).end(body);
  try {
    if (req.headers.host !== host) return send(403, 'text/plain', 'Use the loopback URL.');
    if (req.method === 'POST' && req.url === '/session') {
      if (req.headers.origin !== 'http://' + host) return send(403, 'text/plain', 'Local page required.');
      if (!process.env.OPENAI_API_KEY) return send(503, 'text/plain', 'Start the server with OPENAI_API_KEY set.');
      const upstream = await fetch('https://api.openai.com/v1/realtime/translations/client_secrets', {
        method:'POST', headers:{Authorization:'Bearer ' + process.env.OPENAI_API_KEY, 'Content-Type':'application/json'},
        body:JSON.stringify({session:{model:'gpt-realtime-translate', audio:{output:{language:'en'}}}}),
        signal:AbortSignal.timeout(15000)
      });
      const result = await upstream.json();
      if (!upstream.ok) return send(upstream.status, 'text/plain', 'OpenAI session request failed (' + (result.error?.code || upstream.status) + ').');
      return send(200, 'application/json', JSON.stringify({value:result.value}));
    }
    const entry = files.get(req.url);
    if (!entry || req.method !== 'GET') return send(404,'text/plain','Not found');
    send(200, entry[1], await readFile(new URL(entry[0], import.meta.url)));
  } catch { send(502, 'text/plain', 'Could not complete the request.'); }
}).listen(8765,'127.0.0.1',()=>console.log('http://' + host));
