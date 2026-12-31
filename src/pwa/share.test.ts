import { describe, expect, it, vi } from "vitest";
import { canonicalUrl, shareBlurb, shareMessage, shareOrCopy } from "./share";

const URL_ = "https://gastos.example.com";

describe("compartir la app", () => {
  it("usa solo el origen: sin ruta, parámetros ni hash", () => {
    expect(canonicalUrl({ origin: URL_ })).toBe(URL_);
    expect(canonicalUrl(new globalThis.URL("https://gastos.example.com/x?token=1#y"))).toBe(URL_);
  });

  it("el mensaje avisa de la instalación como PWA y del límite de 200 gastos, e incluye el enlace", () => {
    expect(shareBlurb).toMatch(/instalarla como app/);
    expect(shareBlurb).toMatch(/200 gastos activos/);
    expect(shareMessage(URL_)).toContain(URL_);
  });

  it("con menú nativo: comparte título, texto y URL, y no copia", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    const copy = vi.fn().mockResolvedValue(true);
    expect(await shareOrCopy(URL_, { share, copy })).toBe("shared");
    expect(share).toHaveBeenCalledWith({ title: "Calculadora de Gastos", text: shareBlurb, url: URL_ });
    expect(copy).not.toHaveBeenCalled();
  });

  it("sin menú nativo copia el enlace", async () => {
    const copy = vi.fn().mockResolvedValue(true);
    expect(await shareOrCopy(URL_, { copy })).toBe("copied");
    expect(copy).toHaveBeenCalledWith(URL_);
  });

  it("si el menú falla o el usuario lo cancela, ofrece copiar igual", async () => {
    const copy = vi.fn().mockResolvedValue(true);
    expect(await shareOrCopy(URL_, { share: () => Promise.reject(new DOMException("x", "AbortError")), copy })).toBe("cancelled-copied");
    expect(await shareOrCopy(URL_, { share: () => Promise.reject(new TypeError("boom")), copy })).toBe("copied");
  });

  it("informa cuando tampoco se puede copiar", async () => {
    expect(await shareOrCopy(URL_, { copy: async () => false })).toBe("failed");
    expect(await shareOrCopy(URL_, { share: () => Promise.reject(new Error("x")), copy: async () => false })).toBe("failed");
  });
});
