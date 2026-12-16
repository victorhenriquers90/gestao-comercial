// Endereco antigo da Vercel: o login so aceita a origem de BETTER_AUTH_URL
// (www.lavimsoft.com.br), entao quem abre este host cai numa tela que nao entra.
export const LEGACY_HOSTS: readonly string[] = ["gestao-comercial-tawny-mu.vercel.app"];

export function legacyHostRedirect(input: {
  host: string | null | undefined;
  method: string;
  pathname: string;
  search: string;
  canonicalOrigin: string | null | undefined;
}): string | null {
  const method = input.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") return null;
  if (!input.canonicalOrigin || !input.host) return null;

  const host = input.host.split(":")[0].toLowerCase();
  if (!LEGACY_HOSTS.includes(host)) return null;

  let origin: string;
  try {
    origin = new URL(input.canonicalOrigin).origin;
  } catch {
    return null;
  }
  return origin + input.pathname + input.search;
}
