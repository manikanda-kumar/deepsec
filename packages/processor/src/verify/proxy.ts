// Allowlist-enforcing forward proxy for external scanners (nuclei).
//
// deepsec can't audit what a third-party binary connects to, so it gives the
// binary one way out: this proxy on loopback. Plain HTTP requests arrive with
// an absolute URL and HTTPS arrives as CONNECT; both are checked against
// `verify.allowedHosts` before deepsec opens the upstream socket.

import http from "node:http";
import type { AddressInfo } from "node:net";
import net from "node:net";
import { type AllowlistEntry, assertUrlAllowed } from "./allowlist.js";

interface AllowlistProxy {
  url: string;
  /** `METHOD target` for every request the allowlist refused. */
  blocked: string[];
  close(): Promise<void>;
}

export async function startAllowlistProxy(entries: AllowlistEntry[]): Promise<AllowlistProxy> {
  const blocked: string[] = [];
  const sockets = new Set<net.Socket>();

  const server = http.createServer((req, res) => {
    let target: URL;
    try {
      target = assertUrlAllowed(req.url ?? "", entries);
    } catch {
      blocked.push(`${req.method} ${req.url}`);
      res.writeHead(403).end("blocked by deepsec verify.allowedHosts");
      return;
    }
    if (target.protocol !== "http:") {
      blocked.push(`${req.method} ${req.url}`);
      res.writeHead(400).end("use CONNECT for https");
      return;
    }
    const headers = { ...req.headers };
    delete headers["proxy-connection"];
    delete headers["proxy-authorization"];
    const upstream = http.request(target, { method: req.method, headers }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    });
    upstream.on("error", () => res.writeHead(502).end());
    req.pipe(upstream);
  });

  server.on("connect", (req, client: net.Socket, head) => {
    const authority = req.url ?? "";
    let target: URL;
    try {
      target = assertUrlAllowed(`https://${authority}`, entries);
    } catch {
      blocked.push(`CONNECT ${authority}`);
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const upstream = net.connect(Number(target.port || 443), target.hostname, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    const drop = () => {
      upstream.destroy();
      client.destroy();
    };
    upstream.on("error", drop);
    client.on("error", drop);
  });

  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    blocked,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}
