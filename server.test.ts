import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Auth, Credential, Identity } from "./auth.ts";
import { start } from "./server.ts";

// Behavioural fake: accounts and tokens live in memory, like the real provider's state.
function fakeAuth(): Auth {
  const users = new Map<string, { password: string; role: Identity["role"] }>([
    ["arthur", { password: "trainer-secret", role: "trainer" }],
    ["dartagnan", { password: "mousquetaire10", role: "participant" }],
  ]);
  const participants = (): Credential[] =>
    [...users].filter(([, u]) => u.role === "participant").map(([username, u]) => ({ username, password: u.password }));
  return {
    async verify(token) {
      const username = token.replace(/^token-/, "");
      const user = token.startsWith("token-") ? users.get(username) : undefined;
      return user === undefined ? null : { username, role: user.role };
    },
    async signIn(username, password) {
      return users.get(username)?.password === password ? { access: `token-${username}`, refresh: "r" } : null;
    },
    async consent(_session, id) {
      return id === "valid" ? { kind: "ask", client: "<script>alert(1)</script>" } : null;
    },
    async decide(_session, id, approve) {
      return id === "valid" ? `https://client.example/cb?${approve ? "code=1" : "error=access_denied"}` : null;
    },
    async listParticipants() {
      return participants();
    },
    async createParticipants(count) {
      if (count > 3) return { kind: "not_enough_names", available: 3 };
      const created = Array.from({ length: count }, (_, i) => ({ username: `new${i}`, password: `word1${i}` }));
      for (const c of created) users.set(c.username, { password: c.password, role: "participant" });
      return { kind: "ok", created, failed: [] };
    },
    async deleteParticipant(username) {
      return users.get(username)?.role === "participant" && users.delete(username);
    },
    async createTrainer() {
      return null;
    },
  };
}

async function boot(t: TestContext): Promise<string> {
  const server = start(0, { auth: fakeAuth(), publicUrl: "https://app.example", issuer: "https://idp.example/auth/v1" });
  // Cleanup must run on failure too, or the open server keeps the process alive.
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, "listening");
  return `http://localhost:${(server.address() as unknown as AddressInfo).port}`;
}

const cookie = (user: string): { cookie: string } => ({ cookie: `at=token-${user}; rt=r` });
const form = (fields: Record<string, string>, headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  redirect: "manual",
  headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
  body: new URLSearchParams(fields),
});

test("the connector refuses calls without a valid token and says where to log in", async (t) => {
  const base = await boot(t);
  const init = { method: "POST", headers: { "content-type": "application/json" }, body: "{}" };
  for (const headers of [{}, { authorization: "Bearer nope" }, { authorization: "token-dartagnan" }]) {
    const res = await fetch(`${base}/mcp`, { ...init, headers: { ...init.headers, ...headers } });
    assert.equal(res.status, 401);
    assert.equal(
      res.headers.get("www-authenticate"),
      'Bearer resource_metadata="https://app.example/.well-known/oauth-protected-resource"',
    );
  }
  const meta = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
  assert.deepEqual(meta, {
    resource: "https://app.example/mcp",
    authorization_servers: ["https://idp.example/auth/v1"],
    bearer_methods_supported: ["header"],
  });
});

test("a participant's tool call reaches the trainer feed with their name", async (t) => {
  const base = await boot(t);
  assert.equal((await fetch(`${base}/events`)).status, 401);
  assert.equal((await fetch(`${base}/events`, { headers: cookie("dartagnan") })).status, 403);
  const feed = await fetch(`${base}/events`, { headers: cookie("arthur") });
  assert.ok(feed.body);
  const reader = feed.body.getReader();

  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { authorization: "Bearer token-dartagnan" } },
    }),
  );
  const hit = await client.callTool({ name: "search_customer", arguments: { query: "lyon" } });
  assert.match(JSON.stringify(hit.content), /Boulangerie Martin/);

  const event = JSON.parse(new TextDecoder().decode((await reader.read()).value).replace(/^data: /, ""));
  assert.equal(event.who, "dartagnan");
  assert.equal(event.tool, "search_customer");
  assert.deepEqual(event.args, { query: "lyon" });

  const invalid = await client.callTool({ name: "search_customer", arguments: { query: "" } });
  assert.equal(invalid.isError, true);
});

test("login sets a session, rejects a wrong password and never redirects off-site", async (t) => {
  const base = await boot(t);
  const anonymous = await fetch(`${base}/oauth/consent?authorization_id=valid`, { redirect: "manual" });
  assert.equal(anonymous.headers.get("location"), "/login?next=%2Foauth%2Fconsent%3Fauthorization_id%3Dvalid");

  const wrong = await fetch(`${base}/login`, form({ username: "dartagnan", password: "nope", next: "/" }));
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get("set-cookie"), null);

  const ok = await fetch(`${base}/login`, form({ username: " Dartagnan ", password: "mousquetaire10", next: "/oauth/consent?authorization_id=valid" }));
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get("location"), "/oauth/consent?authorization_id=valid");
  assert.match(ok.headers.getSetCookie().join("\n"), /^at=token-dartagnan; HttpOnly; Secure; SameSite=Lax/);

  for (const next of ["//evil.example", "https://evil.example", "/\\evil.example"]) {
    const res = await fetch(`${base}/login`, form({ username: "dartagnan", password: "mousquetaire10", next }));
    assert.equal(res.headers.get("location"), "/");
  }
});

test("the consent page escapes the client name and forwards the decision", async (t) => {
  const base = await boot(t);
  const shown = await fetch(`${base}/oauth/consent?authorization_id=valid`, { headers: cookie("dartagnan") });
  const body = await shown.text();
  assert.ok(!body.includes("<script>alert"));
  assert.ok(body.includes("&#60;script&#62;"));
  assert.ok(body.includes('href="/app.css"'));

  const approve = await fetch(`${base}/oauth/consent`, form({ authorization_id: "valid", decision: "approve" }, cookie("dartagnan")));
  assert.equal(approve.headers.get("location"), "https://client.example/cb?code=1");
  const deny = await fetch(`${base}/oauth/consent`, form({ authorization_id: "valid", decision: "deny" }, cookie("dartagnan")));
  assert.equal(deny.headers.get("location"), "https://client.example/cb?error=access_denied");
  const unknown = await fetch(`${base}/oauth/consent`, form({ authorization_id: "expired", decision: "approve" }, cookie("dartagnan")));
  assert.equal(unknown.status, 400);
});

test("only the trainer creates participants and sees their credentials", async (t) => {
  const base = await boot(t);
  const denied = await fetch(`${base}/participants`, form({ count: "2" }, cookie("dartagnan")));
  assert.equal(denied.status, 403);
  const participantHome = await (await fetch(`${base}/`, { headers: cookie("dartagnan") })).text();
  assert.ok(!participantHome.includes("mousquetaire10"));

  const created = await fetch(`${base}/participants`, form({ count: "2" }, cookie("arthur")));
  assert.equal(created.headers.get("location"), "/participants?notice=created");
  const home = await (await fetch(`${base}/participants`, { headers: cookie("arthur") })).text();
  assert.ok(home.includes("Participants <em>3</em>"));
  assert.equal((await fetch(`${base}/participants`, { headers: cookie("dartagnan") })).status, 403);
  assert.ok(home.includes("new1") && home.includes("mousquetaire10"));

  for (const [count, notice] of [["0", "invalid_count"], ["1.5", "invalid_count"], ["4", "not_enough_names"]]) {
    const res = await fetch(`${base}/participants`, form({ count: count ?? "" }, cookie("arthur")));
    assert.equal(res.headers.get("location"), `/participants?notice=${notice}`);
  }
});

test("static files are served from an allowlist only", async (t) => {
  const base = await boot(t);
  const css = await fetch(`${base}/app.css`);
  assert.equal(css.headers.get("content-type"), "text/css; charset=utf-8");
  assert.equal((await fetch(`${base}/fonts/figtree.woff2`)).status, 200);
  for (const path of ["/fonts/../server.ts", "/fonts/%2e%2e/.env", "/.env", "/server.ts"]) {
    const res = await fetch(`${base}${path}`, { redirect: "manual" });
    assert.notEqual(res.status, 200, path);
  }
});

test("only the trainer deletes a participant, and never a non-participant", async (t) => {
  const base = await boot(t);
  const denied = await fetch(`${base}/participants/delete`, form({ username: "dartagnan" }, cookie("dartagnan")));
  assert.equal(denied.status, 403);
  assert.equal((await fetch(`${base}/participants/delete`, form({ username: "dartagnan" }))).status, 401);

  for (const username of ["arthur", "asterix", ""]) {
    const res = await fetch(`${base}/participants/delete`, form({ username }, cookie("arthur")));
    assert.equal(res.headers.get("location"), "/participants?notice=delete_failed", username);
  }
  assert.equal((await fetch(`${base}/`, { headers: cookie("arthur") })).status, 200);

  const before = await (await fetch(`${base}/participants`, { headers: cookie("arthur") })).text();
  assert.ok(before.includes('aria-label="Supprimer dartagnan"'));
  const done = await fetch(`${base}/participants/delete`, form({ username: "dartagnan" }, cookie("arthur")));
  assert.equal(done.headers.get("location"), "/participants?notice=deleted");
  const after = await (await fetch(`${base}/participants`, { headers: cookie("arthur") })).text();
  assert.ok(after.includes("Participants <em>0</em>") && !after.includes("mousquetaire10"));
});
