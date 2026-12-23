import { QueryClient } from "@tanstack/react-query";
export const client = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});
let token = "",
  pending: Promise<boolean> | undefined;
export function authenticate(value: string) {
  token = value;
}
export function refresh() {
  return (pending ??= fetch("/control/v1/auth/refresh", {
    method: "POST",
    headers: { "x-gateflow": "1", "content-type": "application/json" },
    body: "{}",
  })
    .then(async (r) => {
      if (!r.ok) return false;
      token = (await r.json()).accessToken;
      return true;
    })
    .catch(() => false)
    .finally(() => (pending = undefined)));
}
export async function call<T>(
  path: string,
  body?: unknown,
  method = body ? "POST" : "GET",
  retry = true,
): Promise<T> {
  const r = await fetch("/control/v1/" + path, {
    method,
    headers: {
      authorization: "Bearer " + token,
      "x-gateflow": "1",
      "content-type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401 && retry && !path.startsWith("auth/")) {
    if (await refresh()) return call<T>(path, body, method, false);
    window.dispatchEvent(new Event("expired"));
  }
  if (!r.ok)
    throw Error(
      (
        {
          400: "Check the fields and allowed values.",
          401: "Check your credentials or sign in again.",
          403: "This action needs an administrator.",
          404: "This item is no longer available.",
          409: "This email or route is already registered.",
          429: "Too many attempts. Try again in one minute.",
        } as Record<number, string>
      )[r.status] ?? "Gateway unavailable. Try again.",
    );
  return r.status === 204 ? (undefined as T) : await r.json();
}
export async function watch(
  signal: AbortSignal,
  change: (online: boolean) => void,
) {
  while (!signal.aborted) {
    try {
      const response = await fetch("/control/v1/events", {
        headers: { authorization: "Bearer " + token },
        signal,
      });
      if (!response.ok || !response.body) throw Error();
      const reader = response.body.getReader();
      while (!signal.aborted) {
        const chunk = await reader.read();
        if (chunk.done) break;
        change(true);
        void client.invalidateQueries({ queryKey: ["snapshot"] });
      }
    } catch {
      if (!signal.aborted) change(false);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}
export type Snapshot = Omit<
  ReturnType<
    ReturnType<typeof import("../gateway/console.ts").monitor>["snapshot"]
  >,
  "events"
> & { events: Entry[] };
export type Entry = {
  gateway?: string;
  upstreamMs?: number;
  keyId?: string;
  reason?: string;
  id?: string;
  route?: string;
  method?: string;
  status?: number;
  ms?: number;
  time: number;
  instance?: string;
  from?: string;
  to?: string;
  cache?: string;
  failures?: number;
};
export type Route = {
  id: string;
  prefix: string;
  service: string;
  method: string;
  auth: string;
  timeout: number;
  enabled: boolean;
};
export type Key = {
  id: string;
  prefix: string;
  expires_at: string;
  last_used_at: string;
  usage_count: string;
  revoked_at?: string;
};
export type Me = { role: string; user: string; org: string };
