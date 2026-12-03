// The only place that reads process.env. Missing value = refuse to start.
import type { AuthConfig } from "./auth.ts";

export type Config = { port: number; publicUrl: string; auth: AuthConfig };

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`Missing environment variable ${name}`);
  return value;
}

export function loadConfig(): Config {
  const publicUrl = required("PUBLIC_URL").replace(/\/$/, "");
  return {
    port: Number(required("PORT")),
    publicUrl,
    auth: {
      supabaseUrl: required("SUPABASE_URL").replace(/\/$/, ""),
      publishableKey: required("SUPABASE_PUBLISHABLE_KEY"),
      secretKey: required("SUPABASE_SECRET_KEY"),
      emailDomain: new URL(publicUrl).hostname,
      timeoutMs: 10_000,
    },
  };
}
