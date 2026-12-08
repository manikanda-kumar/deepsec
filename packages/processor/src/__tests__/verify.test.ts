import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import type { Finding } from "@deepsec/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AllowlistError, assertUrlAllowed, parseAllowlist } from "../verify/allowlist.js";
import { checkEvidence, evidenceMissing } from "../verify/evidence.js";
import { correlateHits, type NucleiHit, nucleiArgs, nucleiEnv } from "../verify/nuclei.js";
import { parsePocPlan } from "../verify/planner.js";
import { runPoc } from "../verify/poc-runner.js";
import { startAllowlistProxy } from "../verify/proxy.js";

describe("verify allowlist", () => {
  it("pins ports, applies scheme defaults, and rejects unlisted hosts", () => {
    const entries = parseAllowlist(["staging.example.com:8443", "127.0.0.1"]);
    expect(() => assertUrlAllowed("https://staging.example.com:8443/x", entries)).not.toThrow();
    // Implicit 443 is not the pinned 8443.
    expect(() => assertUrlAllowed("https://staging.example.com/x", entries)).toThrow(
      AllowlistError,
    );
    // A bare host allows any port.
    expect(() => assertUrlAllowed("http://127.0.0.1:9999/", entries)).not.toThrow();
    // localhost is not 127.0.0.1: names are matched exactly.
    expect(() => assertUrlAllowed("http://localhost/", entries)).toThrow(AllowlistError);
    expect(() => assertUrlAllowed("http://staging.example.com.evil.io/", entries)).toThrow(
      AllowlistError,
    );
    expect(() => assertUrlAllowed("file:///etc/passwd", entries)).toThrow(AllowlistError);
    expect(() => parseAllowlist(["https://staging.example.com"])).toThrow(AllowlistError);
  });
});

describe("verify PoC runner", () => {
  let server: http.Server;
  let base: string;
  let offListHits = 0;
  let offList: http.Server;
  let offListUrl: string;

  beforeAll(async () => {
    offList = http.createServer((_req, res) => {
      offListHits++;
      res.end("reached");
    });
    await new Promise<void>((r) => offList.listen(0, "127.0.0.1", r));
    // Same machine, different name: the allowlist lists only "localhost".
    offListUrl = `http://127.0.0.1:${(offList.address() as AddressInfo).port}/`;

    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      if (url.pathname === "/echo") return res.end(`<p>${url.searchParams.get("q")}</p>`);
      if (url.pathname === "/escaped") {
        const q = (url.searchParams.get("q") ?? "").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
        return res.end(`<p>${q}</p>`);
      }
      if (url.pathname === "/redirect") {
        res.writeHead(302, { location: offListUrl });
        return res.end();
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://localhost:${(server.address() as AddressInfo).port}/`;
  });

  afterAll(() => {
    server.close();
    offList.close();
  });

  const entries = () => parseAllowlist(["localhost"]);

  const xssPlan = (p: string, needle?: string) =>
    parsePocPlan(
      JSON.stringify({
        attemptable: true,
        requests: [{ method: "GET", path: `${p}?q=%3Cscript%3E__DEEPSEC_MARKER__` }],
        proofNeedle: needle ?? null,
        reasoning: "Definitely exploitable, confirmed.",
      }),
    );

  it("confirms only when the declared proof appears with deepsec's marker", async () => {
    const hit = await runPoc({
      targetUrl: base,
      entries: entries(),
      plan: xssPlan("/echo", "<script>__DEEPSEC_MARKER__"),
    });
    expect(hit.confirmed).toBe(true);
    expect(hit.proof).toMatch(/<script>dsx[0-9a-f]{18}/);
  });

  it("does not confirm an escaped echo, even though the marker is reflected", async () => {
    const escaped = await runPoc({
      targetUrl: base,
      entries: entries(),
      plan: xssPlan("/escaped", "<script>__DEEPSEC_MARKER__"),
    });
    expect(escaped.markerReflected).toBe(true);
    expect(escaped.confirmed).toBe(false);
    expect(escaped.requests).toEqual(["GET /escaped?q=%3Cscript%3E__DEEPSEC_MARKER__ -> 200"]);

    // Reflection with no declared proof confirms nothing, whatever the model says.
    const noNeedle = await runPoc({ targetUrl: base, entries: entries(), plan: xssPlan("/echo") });
    expect(noNeedle.markerReflected).toBe(true);
    expect(noNeedle.confirmed).toBe(false);
  });

  it("blocks a redirect hop that leaves the allowlist", async () => {
    const before = offListHits;
    const attempt = await runPoc({
      targetUrl: base,
      entries: entries(),
      plan: parsePocPlan(
        '{"attemptable":true,"requests":[{"method":"GET","path":"/redirect"}],"proofNeedle":"reached","reasoning":"r"}',
      ),
    });
    expect(offListHits).toBe(before);
    expect(attempt.confirmed).toBe(false);
    expect(attempt.requests[0]).toMatch(/BLOCKED/);
  });

  it("refuses an absolute URL in a planned path that points off the allowlist", async () => {
    const before = offListHits;
    const attempt = await runPoc({
      targetUrl: base,
      entries: entries(),
      plan: {
        attemptable: true,
        requests: [{ method: "GET", path: offListUrl }],
        proofNeedle: "reached",
        reasoning: "",
      },
    });
    expect(offListHits).toBe(before);
    expect(attempt.confirmed).toBe(false);
  });

  it("sends nothing for an unparseable plan", async () => {
    const plan = parsePocPlan("sure, just curl it");
    expect(plan.attemptable).toBe(false);
    expect(plan.requests).toEqual([]);
  });
});

describe("verify evidence check", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "deepsec-verify-"));
  fs.writeFileSync(
    path.join(root, "handler.ts"),
    "export function handler(req) {\n  return renderUnsafeHtml(req.query.q);\n}\n",
  );
  const finding = (over: Partial<Finding>): Finding => ({
    severity: "HIGH",
    vulnSlug: "xss",
    title: "XSS in handler",
    description: "renderUnsafeHtml echoes the query",
    lineNumbers: [2],
    recommendation: "escape",
    confidence: "high",
    ...over,
  });

  it("fails findings that cite missing files or lines past the end", () => {
    expect(evidenceMissing(checkEvidence(root, finding({}), "handler.ts"))).toBe(false);
    expect(evidenceMissing(checkEvidence(root, finding({}), "gone.ts"))).toBe(true);
    expect(
      evidenceMissing(checkEvidence(root, finding({ lineNumbers: [2, 40] }), "handler.ts")),
    ).toBe(true);
    expect(evidenceMissing(checkEvidence(root, finding({}), "../etc/passwd"))).toBe(true);
  });

  it("reports whether a quoted identifier is in the file", () => {
    expect(checkEvidence(root, finding({}), "handler.ts").snippetFound).toBe(true);
    expect(
      checkEvidence(root, finding({ description: "sanitizeNothing leaks it" }), "handler.ts")
        .snippetFound,
    ).toBe(false);
  });
});

describe("verify nuclei cross-check", () => {
  const hit = (tags: string[], matchedAt: string): NucleiHit => ({
    templateId: "t",
    name: "t",
    severity: "high",
    tags,
    matchedAt,
  });
  const base = "http://staging:8080/";

  it("pairs a hit only on the same bug class and a path the PoC requested", () => {
    const sqliUsers = hit(["sqli", "error"], "http://staging:8080/users?id=1'");
    const sqliOrders = hit(["sqli"], "http://staging:8080/orders?id=1'");
    const xssUsers = hit(["xss"], "http://staging:8080/users?q=x");
    const nosqlUsers = hit(["nosqli"], "http://staging:8080/users");
    const all = [sqliUsers, sqliOrders, xssUsers, nosqlUsers];
    const poc = ["/users?id=__DEEPSEC_MARKER__'"];
    expect(correlateHits("sql-injection", poc, all, base)).toEqual([sqliUsers]);
    // nosql slugs must not pick up plain sqli hits, and vice versa.
    expect(correlateHits("js-nosql-injection", poc, all, base)).toEqual([nosqlUsers]);
    // No PoC paths means no pairing at all: class alone is too loose.
    expect(correlateHits("sql-injection", [], all, base)).toEqual([]);
    expect(correlateHits("hardcoded-secret", poc, all, base)).toEqual([]);
  });

  it("runs nuclei with update checks and interactsh off, HTTP only, through the proxy", () => {
    const args = nucleiArgs({ targetUrl: base, templates: "/t", proxyUrl: "http://127.0.0.1:1" });
    expect(args).toEqual(
      expect.arrayContaining(["-disable-update-check", "-no-interactsh", "-type", "http"]),
    );
    expect(args[args.indexOf("-proxy") + 1]).toBe("http://127.0.0.1:1");
    const env = nucleiEnv({ PATH: "/bin", PDCP_API_KEY: "k", ENABLE_CLOUD_UPLOAD: "true" });
    expect(env).toEqual({
      PATH: "/bin",
      DISABLE_CLOUD_UPLOAD: "true",
      DISABLE_CLOUD_UPLOAD_WRN: "true",
    });
  });

  it("proxy forwards allowlisted hosts and refuses everything else", async () => {
    let hits = 0;
    const upstream = http.createServer((_req, res) => {
      hits++;
      res.end("upstream");
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    const port = (upstream.address() as AddressInfo).port;
    const proxy = await startAllowlistProxy(parseAllowlist([`localhost:${port}`]));
    const viaProxy = (absoluteUrl: string, method = "GET") =>
      new Promise<number>((resolve, reject) => {
        const p = new URL(proxy.url);
        const req = http.request(
          { host: p.hostname, port: p.port, method, path: absoluteUrl },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
        req.end();
      });
    const connect = (authority: string) =>
      new Promise<number>((resolve, reject) => {
        const p = new URL(proxy.url);
        const req = http.request({
          host: p.hostname,
          port: p.port,
          method: "CONNECT",
          path: authority,
        });
        req.on("connect", (res, socket) => {
          socket.destroy();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end();
      });
    try {
      expect(await viaProxy(`http://localhost:${port}/a`)).toBe(200);
      expect(hits).toBe(1);
      // Same server by IP: not on the list, never reaches upstream.
      expect(await viaProxy(`http://127.0.0.1:${port}/a`)).toBe(403);
      expect(await connect(`127.0.0.1:${port}`)).toBe(403);
      expect(hits).toBe(1);
      expect(proxy.blocked).toEqual([
        `GET http://127.0.0.1:${port}/a`,
        `CONNECT 127.0.0.1:${port}`,
      ]);
    } finally {
      await proxy.close();
      upstream.close();
    }
  });
});
