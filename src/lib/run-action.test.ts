import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { falhaDeRede, mensagemDeErro } from "./run-action.ts";

describe("mensagemDeErro", () => {
  it("erro do servidor (Error comum) mostra a mensagem em pt-BR dele", () => {
    assert.equal(
      mensagemDeErro(new Error("Este título já está quitado.")),
      "Este título já está quitado.",
    );
  });

  it("falha de rede (TypeError -- fetch que nunca completou) usa o fallback e diz a causa, sem o texto em ingles", () => {
    assert.equal(
      mensagemDeErro(new TypeError("Failed to fetch"), "Não foi possível salvar a nota."),
      "Não foi possível salvar a nota. Sem resposta do servidor: confira a conexão.",
    );
    assert.equal(
      mensagemDeErro(new TypeError("NetworkError when attempting to fetch resource."), "Falha ao salvar"),
      "Falha ao salvar. Sem resposta do servidor: confira a conexão.",
    );
  });

  it("falha de rede sem fallback explicito cai no texto generico, nunca no 'Failed to fetch'", () => {
    assert.equal(
      mensagemDeErro(new TypeError("Load failed")),
      "Não foi possível concluir. Sem resposta do servidor: confira a conexão.",
    );
  });

  it("TypeError de defeito da tela nao culpa a conexao nem mostra o texto tecnico", () => {
    const defeito = new TypeError("Cannot read properties of undefined (reading 'id')");
    assert.equal(falhaDeRede(defeito), false);
    assert.equal(mensagemDeErro(defeito, "Falha ao salvar."), "Falha ao salvar.");
  });

  it("algo que nem e Error (string lancada, por exemplo) usa o fallback", () => {
    assert.equal(mensagemDeErro("string solta", "Falha ao salvar."), "Falha ao salvar.");
  });
});
