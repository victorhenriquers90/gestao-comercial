/**
 * Manda quem abre o endereco antigo (*.vercel.app) para o dominio oficial.
 * Nome em ordem alfabetica antes de grok-pwa.ts: roda primeiro, antes de
 * qualquer renderizacao. Preview deployments (outros hosts *.vercel.app) nao
 * entram na lista, so o alias de producao antigo -- ver `LEGACY_HOSTS`.
 */
import { legacyHostRedirect } from "../../src/lib/canonical-host";

interface CanonicalHostEvent {
  url: URL;
  req: { method: string; headers: Headers };
}

export default function canonicalHostMiddleware(
  event: CanonicalHostEvent,
  next: () => unknown | Promise<unknown>,
): unknown | Promise<unknown> {
  const location = legacyHostRedirect({
    host: event.req.headers.get("x-forwarded-host") ?? event.req.headers.get("host") ?? event.url.host,
    method: event.req.method ?? "GET",
    pathname: event.url.pathname,
    search: event.url.search,
    canonicalOrigin: process.env.BETTER_AUTH_URL,
  });
  if (!location) return next();
  return new Response(null, { status: 308, headers: { location } });
}
