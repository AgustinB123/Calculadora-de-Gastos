import { describe, expect, it } from "vitest";
import { MAX_AMOUNT, MIN_RATE } from "./currency";
import { formatDateTime, formatSnapshotLine } from "./format";
import { parseDecimal, sanitizeDecimalInput } from "./number";
import { fromLocalInput, toLocalInput } from "./period";
import { buildFxSnapshot } from "./snapshot";

describe("sanitizeDecimalInput: no admite texto", () => {
  it.each([
    ["abc", ""],
    ["12abc34", "1234"],
    ["1.5.5", "1.55"], // un solo separador
    ["1,5,5", "1,55"],
    ["1,5.5", "1,55"],
    ["  1 670 ", "1670"],
    ["-5", "5"],
    ["+5", "5"],
    ["1e5", "15"],
    ["$ 1.670,50", "1.67050"],
    ["١٢٣", ""], // dígitos no latinos
    ["", ""],
    ["0,22", "0,22"],
    ["1670.5", "1670.5"],
  ])("%j -> %j", (input, expected) => {
    expect(sanitizeDecimalInput(input)).toBe(expected);
  });

  it("limita el largo", () => {
    expect(sanitizeDecimalInput("9".repeat(100))).toHaveLength(24);
  });

  it("lo sanitizado siempre es parseable o vacío (nunca texto)", () => {
    for (const raw of ["abc", "1.2.3", "--5", "1e9", "12,3,4", "٣"]) {
      const clean = sanitizeDecimalInput(raw);
      expect(clean === "" || parseDecimal(clean) !== null || /^\d+[.,]$/.test(clean)).toBe(true);
    }
  });
});

describe("parseDecimal estricto", () => {
  it.each(["1e5", "Infinity", "NaN", "0x10", "1,2,3", "--1", "1 2", "٣"])("rechaza %j", (v) => {
    expect(parseDecimal(v)).toBeNull();
  });
});

describe("límites numéricos (alineados con Postgres y el protocolo)", () => {
  it("rechaza montos y cotizaciones fuera de rango en el dominio", () => {
    expect(() => buildFxSnapshot(MAX_AMOUNT * 10, "USD", 1)).toThrow(RangeError);
    expect(() => buildFxSnapshot(1, "USD", MIN_RATE / 10)).toThrow(RangeError);
    expect(() => buildFxSnapshot(1, "USD", 0)).toThrow(RangeError);
    expect(() => buildFxSnapshot(MAX_AMOUNT, "USD", 1e11)).toThrow(/demasiado grande/);
    expect(buildFxSnapshot(1, "PYG", 0.22).baseAmountSnapshot).toBe(0.22);
  });
});

describe("línea de snapshot legible", () => {
  it("muestra la tasa como ARS/MONEDA y el total en ARS", () => {
    expect(formatSnapshotLine("USD", 1670, 334000)).toBe("Tasa: 1.670 ARS/USD → 334.000,00 ARS");
    expect(formatSnapshotLine("PYG", 0.22, 22)).toBe("Tasa: 0,22 ARS/PYG → 22,00 ARS");
    expect(formatSnapshotLine("USD", 1670, 283900)).toBe("Tasa: 1.670 ARS/USD → 283.900,00 ARS");
  });
});

describe("fecha y hora", () => {
  it("datetime-local <-> ISO es un viaje de ida y vuelta (hora local)", () => {
    const iso = new Date(2026, 11, 27, 14, 32).toISOString();
    expect(toLocalInput(iso)).toBe("2026-12-27T14:32");
    expect(fromLocalInput("2026-12-27T14:32")).toBe(iso);
    expect(formatDateTime(iso)).toMatch(/27.*dic.*2026 · 14:32/);
  });
  it("rechaza vacíos e inválidos", () => {
    for (const v of ["", "ayer", "2026-12-27", "2026-13-40T10:00", "2026-12-27 10:00"]) expect(fromLocalInput(v)).toBeNull();
  });
  it("medianoche y fin de año", () => {
    const iso = new Date(2026, 11, 31, 23, 59).toISOString();
    expect(toLocalInput(iso)).toBe("2026-12-31T23:59");
    expect(toLocalInput(new Date(2027, 0, 1, 0, 0).toISOString())).toBe("2027-01-01T00:00");
  });
});
