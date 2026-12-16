import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LEGACY_HOSTS, legacyHostRedirect } from "./canonical-host.ts";

const legacy = LEGACY_HOSTS[0];
const canonicalOrigin = "https://www.lavimsoft.com.br";

function redirect(over: Partial<Parameters<typeof legacyHostRedirect>[0]> = {}) {
  return legacyHostRedirect({
    host: legacy,
    method: "GET",
    pathname: "/app/pdv",
    search: "?loja=2",
    canonicalOrigin,
    ...over,
  });
}

describe("redirecionamento do host antigo da vercel.app", () => {
  it("leva para o dominio oficial mantendo caminho e query", () => {
    assert.equal(redirect(), "https://www.lavimsoft.com.br/app/pdv?loja=2");
    assert.equal(redirect({ pathname: "/", search: "" }), "https://www.lavimsoft.com.br/");
  });

  it("ignora caixa e porta no host", () => {
    assert.equal(redirect({ host: legacy.toUpperCase() }), "https://www.lavimsoft.com.br/app/pdv?loja=2");
    assert.equal(redirect({ host: `${legacy}:443` }), "https://www.lavimsoft.com.br/app/pdv?loja=2");
  });

  it("nao mexe em outros hosts: dominio oficial, preview e local", () => {
    for (const host of [
      "www.lavimsoft.com.br",
      "lavimsoft.com.br",
      "gestao-comercial-git-feature-time.vercel.app",
      "gestao-comercial-abc123-time.vercel.app",
      "localhost:5181",
      "evil-gestao-comercial-tawny-mu.vercel.app",
    ]) {
      assert.equal(redirect({ host }), null, host);
    }
  });

  it("so redireciona GET e HEAD", () => {
    assert.equal(redirect({ method: "HEAD" }), "https://www.lavimsoft.com.br/app/pdv?loja=2");
    assert.equal(redirect({ method: "POST" }), null);
    assert.equal(redirect({ method: "PUT" }), null);
  });

  it("sem origem oficial configurada ou invalida, nao redireciona", () => {
    assert.equal(redirect({ canonicalOrigin: undefined }), null);
    assert.equal(redirect({ canonicalOrigin: "" }), null);
    assert.equal(redirect({ canonicalOrigin: "isto nao e url" }), null);
    assert.equal(redirect({ host: null }), null);
  });
});
