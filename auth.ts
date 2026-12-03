// The only file that touches supabase-js. Everything else depends on the Auth type.
import { createHmac } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { NAMES } from "./names.ts";

export type Identity = { username: string; role: "trainer" | "participant" };
export type WebSession = { access: string; refresh: string };
export type Credential = { username: string; password: string };
export type Consent = { kind: "ask"; client: string } | { kind: "redirect"; url: string };
export type Created =
  | { kind: "ok"; created: Credential[]; failed: string[] }
  | { kind: "not_enough_names"; available: number };

export type Auth = {
  verify(accessToken: string): Promise<Identity | null>;
  signIn(username: string, password: string): Promise<WebSession | null>;
  consent(session: WebSession, authorizationId: string): Promise<Consent | null>;
  decide(session: WebSession, authorizationId: string, approve: boolean): Promise<string | null>;
  listParticipants(): Promise<Credential[]>;
  createParticipants(count: number): Promise<Created>;
  deleteParticipant(username: string): Promise<boolean>;
  createTrainer(username: string, password: string): Promise<string | null>;
};

export type AuthConfig = {
  supabaseUrl: string;
  publishableKey: string;
  secretKey: string;
  emailDomain: string;
  timeoutMs: number;
};

const MAX_USERS = 200;

export function supabaseAuth(cfg: AuthConfig): Auth {
  const options = {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (input: RequestInfo | URL, init?: RequestInit) =>
        fetch(input, { ...init, signal: AbortSignal.timeout(cfg.timeoutMs) }),
    },
  };
  const anon = (): SupabaseClient => createClient(cfg.supabaseUrl, cfg.publishableKey, options);
  const admin = createClient(cfg.supabaseUrl, cfg.secretKey, options);
  const verifier = anon();
  const email = (username: string): string => `${username}@${cfg.emailDomain}`;

  // shortcut: passwords are derived, not stored, so the trainer page can show them again;
  // rotating the secret key changes what is displayed. Store them if that ever happens.
  function password(username: string, word: string): string {
    const mac = createHmac("sha256", cfg.secretKey).update(`participant-password:${username}`).digest();
    return `${word}${10 + (mac.readUInt16BE(0) % 90)}`;
  }

  async function asUser(session: WebSession): Promise<SupabaseClient | null> {
    const client = anon();
    const { error } = await client.auth.setSession({ access_token: session.access, refresh_token: session.refresh });
    return error === null ? client : null;
  }

  async function existingUsernames(): Promise<Map<string, { id: string; role: string }>> {
    const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: MAX_USERS });
    if (error !== null) throw error;
    return new Map(
      data.users.map((u) => [
        (u.email ?? "").split("@")[0] ?? "",
        { id: u.id, role: String(u.app_metadata["role"] ?? "") },
      ]),
    );
  }

  return {
    async verify(accessToken) {
      const { data, error } = await verifier.auth.getClaims(accessToken);
      if (error !== null || data === null) return null;
      const username = String(data.claims.email ?? "").split("@")[0] ?? "";
      const role = data.claims.app_metadata?.["role"];
      if (username === "" || (role !== "trainer" && role !== "participant")) return null;
      return { username, role };
    },

    async signIn(username, pwd) {
      const { data, error } = await anon().auth.signInWithPassword({ email: email(username), password: pwd });
      if (error !== null || data.session === null) return null;
      return { access: data.session.access_token, refresh: data.session.refresh_token };
    },

    async consent(session, authorizationId) {
      const client = await asUser(session);
      if (client === null) return null;
      const { data, error } = await client.auth.oauth.getAuthorizationDetails(authorizationId);
      if (error !== null || data === null) return null;
      if ("authorization_id" in data) return { kind: "ask", client: data.client.name };
      return { kind: "redirect", url: data.redirect_url };
    },

    async decide(session, authorizationId, approve) {
      const client = await asUser(session);
      if (client === null) return null;
      const call = approve ? client.auth.oauth.approveAuthorization : client.auth.oauth.denyAuthorization;
      const { data, error } = await call.call(client.auth.oauth, authorizationId, { skipBrowserRedirect: true });
      return error !== null || data === null ? null : data.redirect_url;
    },

    async listParticipants() {
      const existing = await existingUsernames();
      return NAMES.filter(([name]) => existing.get(name)?.role === "participant").map(([name, word]) => ({
        username: name,
        password: password(name, word),
      }));
    },

    async createParticipants(count) {
      const existing = await existingUsernames();
      const free = NAMES.filter(([name]) => !existing.has(name));
      if (free.length < count) return { kind: "not_enough_names", available: free.length };
      const created: Credential[] = [];
      const failed: string[] = [];
      for (const [name, word] of free.slice(0, count)) {
        const pwd = password(name, word);
        const { error } = await admin.auth.admin.createUser({
          email: email(name),
          password: pwd,
          email_confirm: true,
          app_metadata: { role: "participant" },
        });
        if (error === null) created.push({ username: name, password: pwd });
        else failed.push(name);
      }
      return { kind: "ok", created, failed };
    },

    async deleteParticipant(username) {
      const user = (await existingUsernames()).get(username);
      // The role check keeps this from ever removing the trainer account.
      if (user === undefined || user.role !== "participant") return false;
      const { error } = await admin.auth.admin.deleteUser(user.id);
      return error === null;
    },

    async createTrainer(username, pwd) {
      const { error } = await admin.auth.admin.createUser({
        email: email(username),
        password: pwd,
        email_confirm: true,
        app_metadata: { role: "trainer" },
      });
      return error === null ? null : error.message;
    },
  };
}
