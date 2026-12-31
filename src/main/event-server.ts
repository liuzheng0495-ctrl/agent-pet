import http from 'node:http';
import { HookEnvelopeInput, TaskTracker } from './task-tracker';

export class LocalEventServer {
  private server: http.Server | null = null;
  private activePort = 47821;

  constructor(private readonly tracker: TaskTracker) {}

  public getPort(): number {
    return this.activePort;
  }

  public async start(preferredPort: number = 47821): Promise<number> {
    for (let port = preferredPort; port < preferredPort + 15; port++) {
      try {
        await this.listenOnPort(port);
        this.activePort = port;
        return port;
      } catch (err: any) {
        if (err?.code !== 'EADDRINUSE') {
          throw err;
        }
      }
    }
    // Fallback to OS-assigned ephemeral port
    await this.listenOnPort(0);
    return this.activePort;
  }

  private listenOnPort(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => this.handleRequest(req, res));
      const onError = (err: Error) => {
        srv.close();
        reject(err);
      };
      srv.once('error', onError);
      srv.listen(port, '127.0.0.1', () => {
        srv.removeListener('error', onError);
        const addr = srv.address();
        if (addr && typeof addr === 'object') {
          this.activePort = addr.port;
        }
        this.server = srv;
        resolve();
      });
    });
  }

  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    if (req.method === 'GET' && req.url === '/api/health') {
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, port: this.activePort }));
      return;
    }

    if (req.method === 'POST' && req.url?.startsWith('/api/hook-event')) {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total <= 2 * 1024 * 1024) {
          chunks.push(chunk);
        }
      });
      req.on('end', () => {
        try {
          const raw = Buffer.concat(chunks).toString('utf-8');
          const parsed = JSON.parse(raw || '{}') as HookEnvelopeInput;
          this.tracker.handleHookEnvelope(parsed);
          res.writeHead(200);
          res.end('{"ok":true}');
        } catch {
          res.writeHead(400);
          res.end('{"ok":false}');
        }
      });
      return;
    }

    res.writeHead(404);
    res.end('{"ok":false,"error":"not_found"}');
  }

  public stop(): void {
    if (this.server) {
      this.server.close();
      this.server = null;
    }
  }
}
