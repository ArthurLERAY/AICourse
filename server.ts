import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { Auth, Identity, WebSession } from "./auth.ts";
import { NAMES } from "./names.ts";
import { castPage, consentPage, homePage, invalidPage, isNotice, livePage, loginPage } from "./views.ts";

export type Deps = { auth: Auth; publicUrl: string; issuer: string };

const CUSTOMERS = [
  { id: "C-001", name: "Boulangerie Martin", city: "Lyon", plan: "Pro" },
  { id: "C-002", name: "Garage Dupont", city: "Nantes", plan: "Starter" },
  { id: "C-003", name: "Cabinet Leroy", city: "Lille", plan: "Pro" },
];

const MAX_EVENTS = 200;
const MAX_FORM_BYTES = 4096;
// Static files are an explicit allowlist read at boot: no path from a request ever reaches the disk.
const asset = (file: string, type: string): { type: string; body: Buffer } => ({
  type,
  body: readFileSync(new URL(`./public/${file}`, import.meta.url)),
});
const ASSETS = new Map([
  ["/app.css", asset("app.css", "text/css; charset=utf-8")],
  ...["figtree", "dm-mono"].map(
    (name) => [`/fonts/${name}.woff2`, asset(`fonts/${name}.woff2`, "font/woff2")] as const,
  ),
]);

function html(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(body);
}

function redirect(res: ServerResponse, location: string, cookies: string[] = []): void {
  res.writeHead(303, { location, "set-cookie": cookies }).end();
}

// Only same-site paths, so the login form cannot be used to bounce a trainee to another site.
const localPath = (next: string | null): string =>
  next !== null && /^\/(?![/\\])/.test(next) ? next : "/";

function sessionOf(req: IncomingMessage): WebSession | null {
  const jar = new Map(
    (req.headers.cookie ?? "").split(";").map((part) => {
      const [k, ...v] = part.trim().split("=");
      return [k ?? "", v.join("=")] as const;
    }),
  );
  const access = jar.get("at");
  const refresh = jar.get("rt");
  return access === undefined || refresh === undefined || access === "" ? null : { access, refresh };
}

// shortcut: the access token lasts one hour and is not refreshed, so pages ask to log in again after that.
const sessionCookies = (s: WebSession | null): string[] =>
  (["at", "rt"] as const).map(
    (name) =>
      `${name}=${s === null ? "" : name === "at" ? s.access : s.refresh}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${s === null ? 0 : 3600}`,
  );

async function readForm(req: IncomingMessage): Promise<URLSearchParams | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_FORM_BYTES) return null;
    chunks.push(chunk as Buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

export function start(port: number, deps: Deps): Server {
  const { auth, publicUrl, issuer } = deps;
  const mcpUrl = `${publicUrl}/mcp`;
  const metadataUrl = `${publicUrl}/.well-known/oauth-protected-resource`;
  const events: string[] = [];
  const watchers = new Set<ServerResponse>();

  function record(who: string, tool: string, args: unknown): void {
    const line = JSON.stringify({ at: new Date().toISOString(), who, tool, args });
    events.push(line);
    if (events.length > MAX_EVENTS) events.shift();
    for (const res of watchers) res.write(`data: ${line}\n\n`);
  }

  function buildMcp(who: Identity): McpServer {
    const mcp = new McpServer({ name: "aicourse-training", version: "0.0.0" });
    mcp.registerTool(
      "search_customer",
      {
        description: "Search the fictional training CRM for customers by name or city.",
        inputSchema: { query: z.string().min(1).max(100) },
      },
      async ({ query }) => {
        record(who.username, "search_customer", { query });
        const q = query.toLowerCase();
        const found = CUSTOMERS.filter((c) => `${c.name} ${c.city}`.toLowerCase().includes(q));
        return { content: [{ type: "text", text: JSON.stringify({ customers: found }) }] };
      },
    );
    return mcp;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const route = `${req.method} ${url.pathname}`;

    const file = req.method === "GET" ? ASSETS.get(url.pathname) : undefined;
    if (file !== undefined) {
      res.writeHead(200, { "content-type": file.type, "cache-control": "public, max-age=300" }).end(file.body);
      return;
    }

    if (url.pathname === "/mcp") {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
      const who = token === undefined ? null : await auth.verify(token);
      if (who === null) {
        res.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${metadataUrl}"` }).end();
        return;
      }
      // Stateless: one MCP server and transport per request, so no state is shared between trainees.
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => void transport.close());
      await buildMcp(who).connect(transport);
      await transport.handleRequest(req, res);
      return;
    }

    if (req.method === "GET" && url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ resource: mcpUrl, authorization_servers: [issuer], bearer_methods_supported: ["header"] }));
      return;
    }

    if (route === "GET /login") return html(res, 200, loginPage(localPath(url.searchParams.get("next")), false));

    if (route === "POST /login") {
      const form = await readForm(req);
      const next = localPath(form?.get("next") ?? null);
      const username = (form?.get("username") ?? "").trim().toLowerCase();
      const session = /^[a-z0-9]{1,32}$/.test(username)
        ? await auth.signIn(username, form?.get("password") ?? "")
        : null;
      if (session === null) return html(res, 401, loginPage(next, true));
      return redirect(res, next, sessionCookies(session));
    }

    if (route === "POST /logout") return redirect(res, "/login", sessionCookies(null));

    // Everything below needs a logged-in browser session.
    const session = sessionOf(req);
    const who = session === null ? null : await auth.verify(session.access);
    if (session === null || who === null) {
      if (req.method === "GET" && url.pathname !== "/events") {
        return redirect(res, `/login?next=${encodeURIComponent(url.pathname + url.search)}`);
      }
      res.writeHead(401).end();
      return;
    }

    if (route === "GET /oauth/consent") {
      const id = url.searchParams.get("authorization_id") ?? "";
      const consent = await auth.consent(session, id);
      if (consent === null) return html(res, 400, invalidPage());
      if (consent.kind === "redirect") return redirect(res, consent.url);
      return html(res, 200, consentPage(id, consent.client));
    }

    if (route === "POST /oauth/consent") {
      const form = await readForm(req);
      const decision = form?.get("decision");
      const target =
        decision === "approve" || decision === "deny"
          ? await auth.decide(session, form?.get("authorization_id") ?? "", decision === "approve")
          : null;
      if (target === null) return html(res, 400, invalidPage());
      return redirect(res, target);
    }

    if (who.role === "participant") {
      if (route === "GET /") return html(res, 200, homePage(who, mcpUrl));
      res.writeHead(403).end();
      return;
    }

    if (route === "GET /") return html(res, 200, livePage(who));

    if (route === "GET /participants") {
      const key = url.searchParams.get("notice") ?? "";
      return html(res, 200, castPage(who, await auth.listParticipants(), isNotice(key) ? key : null, mcpUrl));
    }

    if (route === "POST /participants") {
      const count = Number((await readForm(req))?.get("count"));
      if (!Number.isInteger(count) || count < 1 || count > NAMES.length) return redirect(res, "/participants?notice=invalid_count");
      const result = await auth.createParticipants(count);
      if (result.kind === "not_enough_names") return redirect(res, "/participants?notice=not_enough_names");
      return redirect(res, result.failed.length === 0 ? "/participants?notice=created" : "/participants?notice=partial");
    }

    if (route === "POST /participants/delete") {
      const username = (await readForm(req))?.get("username") ?? "";
      const known = NAMES.some(([name]) => name === username);
      const deleted = known && (await auth.deleteParticipant(username));
      return redirect(res, `/participants?notice=${deleted ? "deleted" : "delete_failed"}`);
    }

    if (route === "GET /events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      res.flushHeaders(); // without this the client waits for the first event before the stream opens
      for (const line of events) res.write(`data: ${line}\n\n`);
      watchers.add(res);
      res.on("close", () => watchers.delete(res));
      return;
    }

    res.writeHead(404).end();
  }

  return createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      process.stderr.write(`${JSON.stringify({ level: "error", event: "request_failed", path: req.url, error: String(error) })}\n`);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  }).listen(port);
}

if (import.meta.main) {
  const { loadConfig } = await import("./config.ts");
  const { supabaseAuth } = await import("./auth.ts");
  const config = loadConfig();
  start(config.port, {
    auth: supabaseAuth(config.auth),
    publicUrl: config.publicUrl,
    issuer: `${config.auth.supabaseUrl}/auth/v1`,
  });
  process.stdout.write(`${JSON.stringify({ level: "info", event: "listening", port: config.port })}\n`);
}
