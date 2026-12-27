import { describe, expect, it } from "vitest";
import { convert, convertToAll, getLastRate, MissingRateError, rememberRate, resolveRate } from "./fx";
import { buildFxSnapshot, resnapshotOnEdit } from "./snapshot";
import type { FxRates } from "./types";

const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-01-02T00:00:00.000Z";

function baseRates(): FxRates {
  let r: FxRates = {};
  r = rememberRate(r, "USD", 1670, T0);
  r = rememberRate(r, "BRL", 290, T0);
  r = rememberRate(r, "PYG", 0.22, T0);
  return r;
}

describe("memoria de cotización", () => {
  it("autocompleta con la última cotización y la base vale 1", () => {
    const rates = baseRates();
    expect(resolveRate(rates, "USD")).toEqual({ rateToBase: 1670, source: "memory" });
    expect(resolveRate(rates, "ARS")).toEqual({ rateToBase: 1, source: "base" });
  });

  it("devuelve null si la moneda nunca se usó", () => {
    expect(resolveRate({}, "USD")).toBeNull();
    expect(getLastRate({}, "USD")).toBeNull();
  });

  it("la edición manual tiene prioridad sobre la memoria", () => {
    expect(resolveRate(baseRates(), "USD", 1671)).toEqual({ rateToBase: 1671, source: "override" });
  });

  it("rememberRate es inmutable y rechaza tasas inválidas", () => {
    const rates = baseRates();
    const next = rememberRate(rates, "USD", 1671, T1);
    expect(rates.USD?.rateToBase).toBe(1670);
    expect(next.USD).toEqual({ currency: "USD", rateToBase: 1671, updatedAt: T1 });
    expect(() => rememberRate(rates, "USD", 0, T1)).toThrow(RangeError);
    expect(() => rememberRate(rates, "USD", Number.NaN, T1)).toThrow(RangeError);
  });
});

describe("snapshot histórico", () => {
  it("200 USD @ 1670 = 334000 ARS y no cambia al actualizar USD a 1671", () => {
    let rates = baseRates();
    const expense = buildFxSnapshot(200, "USD", resolveRate(rates, "USD")!.rateToBase);
    expect(expense).toEqual({ currency: "USD", fxToBaseSnapshot: 1670, baseAmountSnapshot: 334000 });

    const before = structuredClone(expense);
    rates = rememberRate(rates, "USD", 1671, T1);

    expect(expense).toEqual(before);
    expect(buildFxSnapshot(200, "USD", getLastRate(rates, "USD")!).baseAmountSnapshot).toBe(334200);
  });

  it("gasto en ARS usa tasa 1", () => {
    expect(buildFxSnapshot(1500.5, "ARS", 999)).toEqual({
      currency: "ARS",
      fxToBaseSnapshot: 1,
      baseAmountSnapshot: 1500.5,
    });
  });

  it("editar solo el monto conserva la tasa original", () => {
    const original = { ...buildFxSnapshot(200, "USD", 1670), amount: 200 };
    const edited = resnapshotOnEdit(original, { amount: 100 });
    expect(edited.fxToBaseSnapshot).toBe(1670);
    expect(edited.baseAmountSnapshot).toBe(167000);
  });

  it("editar con tasa explícita la re-congela; cambiar de moneda la exige", () => {
    const original = { ...buildFxSnapshot(200, "USD", 1670), amount: 200 };
    expect(resnapshotOnEdit(original, { rateToBase: 1671 }).baseAmountSnapshot).toBe(334200);
    expect(() => resnapshotOnEdit(original, { currency: "BRL" })).toThrow(RangeError);
    expect(resnapshotOnEdit(original, { currency: "BRL", rateToBase: 290 })).toMatchObject({
      currency: "BRL",
      baseAmountSnapshot: 58000,
    });
  });
});

describe("conversor cruzado", () => {
  it("50 BRL -> ARS, USD y PYG", () => {
    const rates = baseRates();
    expect(convert(50, "BRL", "ARS", rates).result).toBe(14500);
    expect(convert(50, "BRL", "USD", rates).result).toBe(8.68); // 14500 / 1670
    expect(convert(50, "BRL", "PYG", rates).result).toBe(65909); // 14500 / 0.22, PYG sin decimales
  });

  it("convertToAll devuelve todas las monedas con cotización", () => {
    expect(convertToAll(50, "BRL", baseRates())).toEqual({ ARS: 14500, USD: 8.68, BRL: 50, PYG: 65909 });
  });

  it("una tasa editada al vuelo no sobrescribe la memoria", () => {
    const rates = baseRates();
    const snapshotOfMemory = structuredClone(rates);
    expect(convert(50, "BRL", "ARS", rates, { BRL: 300 }).result).toBe(15000);
    expect(rates).toEqual(snapshotOfMemory);
    expect(convert(50, "BRL", "ARS", rates).result).toBe(14500);
  });

  it("lanza MissingRateError sin cotización y convertToAll omite esa moneda", () => {
    const rates = rememberRate({}, "USD", 1670, T0);
    expect(() => convert(10, "BRL", "ARS", rates)).toThrow(MissingRateError);
    expect(convertToAll(10, "USD", rates)).toEqual({ ARS: 16700, USD: 10 });
  });
});

describe("parseDecimal", () => {
  it("interpreta formato es-AR y rechaza basura", async () => {
    const { parseDecimal } = await import("./number");
    expect(parseDecimal("1670")).toBe(1670);
    expect(parseDecimal("1.670,5")).toBe(1670.5);
    expect(parseDecimal("0,22")).toBe(0.22);
    expect(parseDecimal("1671.5")).toBe(1671.5);
    expect(parseDecimal("")).toBeNull();
    expect(parseDecimal("abc")).toBeNull();
    expect(parseDecimal("1,2,3")).toBeNull();
  });
});
