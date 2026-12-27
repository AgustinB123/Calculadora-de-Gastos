import { describe, expect, it } from "vitest";
import { expensesToCsv, sanitizeCell, toCsv } from "./csv";
import { currentMonth, localDay, monthDayRange, shiftMonth } from "./period";
import { budgetLevel, evaluateBudgets, expensesInMonth, filterExpenses, summarize, type ReportExpense } from "./reports";
import { buildFxSnapshot } from "./snapshot";

/** Mediodía LOCAL del día indicado: estable en cualquier zona horaria. */
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();
const mk = (o: Partial<ReportExpense> & { id?: string; fxToBaseSnapshot?: number } = {}) => ({
  id: "x", spentAt: at(2026, 3, 10), currency: "ARS" as const, amount: 100, baseAmountSnapshot: 100,
  categoryId: "comida", subcategoryId: null, description: "Almuerzo", fxToBaseSnapshot: 1, ...o,
});

describe("períodos (hora local)", () => {
  it("un gasto a las 23:30 locales cuenta para ese día; rangos de mes", () => {
    expect(localDay(at(2026, 3, 31, 23))).toBe("2026-03-31");
    expect(monthDayRange({ year: 2026, month: 2 })).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(monthDayRange({ year: 2028, month: 2 }).to).toBe("2028-02-29");
    expect(shiftMonth({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
    expect(shiftMonth({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(currentMonth(new Date(2026, 4, 3))).toEqual({ year: 2026, month: 5 });
  });
});

describe("summarize: respeta snapshots congelados", () => {
  it("200 USD @1670 y 100 USD @1700 suman 334.000 + 170.000 aunque hoy el dólar valga otra cosa", () => {
    const a = { ...mk({ currency: "USD", amount: 200 }), ...buildFxSnapshot(200, "USD", 1670) };
    const b = { ...mk({ currency: "USD", amount: 100 }), ...buildFxSnapshot(100, "USD", 1700) };
    const ars = mk({ amount: 500, baseAmountSnapshot: 500, categoryId: "ocio" });
    const s = summarize([a, b, ars]);
    expect(s.totalBase).toBe(504500);
    expect(s.byCurrency).toEqual([
      { currency: "USD", amount: 300, base: 504000, count: 2 },
      { currency: "ARS", amount: 500, base: 500, count: 1 },
    ]);
    expect(s.byCategory.map((c) => [c.categoryId, c.base])).toEqual([["comida", 504000], ["ocio", 500]]);
    // summarize no recibe cotizaciones: no hay forma de que la tasa de hoy altere el pasado.
    expect(summarize.length).toBe(1);
  });

  it("redondea sin arrastrar error de punto flotante", () => {
    const rows = Array.from({ length: 3 }, () => mk({ baseAmountSnapshot: 0.1, amount: 0.1 }));
    expect(summarize(rows).totalBase).toBe(0.3);
    expect(summarize([]).totalBase).toBe(0);
  });
});

describe("filterExpenses", () => {
  const list = [
    mk({ id: "1", spentAt: at(2026, 3, 1), description: "Café" }),
    mk({ id: "2", spentAt: at(2026, 3, 15), currency: "USD", categoryId: "ocio", subcategoryId: "cine", description: "Entradas" }),
    mk({ id: "3", spentAt: at(2026, 4, 1), categoryId: "comida", subcategoryId: "resto", description: "Cena" }),
  ];
  const names = { category: new Map([["comida", "Comida"], ["ocio", "Ocio"]]), subcategory: new Map([["cine", "Cine"], ["resto", "Restaurante"]]) };
  const ids = (f: Parameters<typeof filterExpenses>[1]) => filterExpenses(list, f, names).map((e) => (e as typeof list[number]).id);

  it("rango de fechas inclusivo en ambos extremos", () => {
    expect(ids({ from: "2026-03-01", to: "2026-03-15" })).toEqual(["1", "2"]);
    expect(ids({ from: "2026-03-02" })).toEqual(["2", "3"]);
    expect(ids({ to: "2026-03-01" })).toEqual(["1"]);
  });
  it("moneda, categoría, detalle y combinaciones", () => {
    expect(ids({ currency: "USD" })).toEqual(["2"]);
    expect(ids({ categoryId: "comida" })).toEqual(["1", "3"]);
    expect(ids({ categoryId: "comida", subcategoryId: "resto" })).toEqual(["3"]);
    expect(ids({ categoryId: "comida", currency: "USD" })).toEqual([]);
  });
  it("búsqueda sin tildes ni mayúsculas, en descripción, categoría y detalle", () => {
    expect(ids({ search: "cafe" })).toEqual(["1"]);
    expect(ids({ search: "OCIO" })).toEqual(["2"]);
    expect(ids({ search: "restaurante" })).toEqual(["3"]);
    expect(ids({ search: "  " })).toEqual(["1", "2", "3"]);
  });
  it("expensesInMonth usa el mes calendario local", () => {
    expect(expensesInMonth(list, { year: 2026, month: 3 })).toHaveLength(2);
    expect(expensesInMonth(list, { year: 2026, month: 4 })).toHaveLength(1);
  });
});

describe("presupuestos: alertas 80 % / 100 %", () => {
  it("umbrales exactos", () => {
    expect(budgetLevel(79.99, 100)).toBe("ok");
    expect(budgetLevel(80, 100)).toBe("warning");
    expect(budgetLevel(99.99, 100)).toBe("warning");
    expect(budgetLevel(100, 100)).toBe("exceeded");
    expect(budgetLevel(250, 100)).toBe("exceeded");
    expect(budgetLevel(0.8 * 3, 3)).toBe("warning"); // 2.4000000000000004 vs 2.4
    expect(budgetLevel(10, 0)).toBe("ok");
  });
  it("global vs por categoría, con gasto en ARS según snapshots", () => {
    const month = [mk({ baseAmountSnapshot: 60000 }), mk({ categoryId: "ocio", baseAmountSnapshot: 25000 })];
    const [global, comida, ocio] = evaluateBudgets(
      [{ categoryId: null, monthlyLimit: 100000 }, { categoryId: "comida", monthlyLimit: 60000 }, { categoryId: "ocio", monthlyLimit: 100000 }],
      month,
    );
    expect(global).toMatchObject({ spent: 85000, remaining: 15000, level: "warning" });
    expect(comida).toMatchObject({ spent: 60000, level: "exceeded", remaining: 0 });
    expect(ocio).toMatchObject({ spent: 25000, level: "ok" });
  });
});

describe("CSV", () => {
  it("escapa comas, comillas y saltos de línea", () => {
    expect(toCsv([["a,b", 'di"jo', "x\ny", "ok"]])).toBe('"a,b","di""jo","x\ny",ok\r\n');
  });
  it("neutraliza fórmulas (CSV injection) solo en texto", () => {
    expect(sanitizeCell("=HYPERLINK(\"http://x\")")).toBe("'=HYPERLINK(\"http://x\")");
    for (const bad of ["+1", "-2", "@cmd", "\tx"]) expect(sanitizeCell(bad).startsWith("'")).toBe(true);
    expect(sanitizeCell("Café")).toBe("Café");
  });
  it("exporta fecha local, cotización congelada y monto en ARS", () => {
    const e = mk({ id: "abc", currency: "USD", amount: 200, fxToBaseSnapshot: 1670, baseAmountSnapshot: 334000, description: "=cmd", subcategoryId: "cine" });
    const csv = expensesToCsv([e], { category: new Map([["comida", "Comida"]]), subcategory: new Map([["cine", "Cine, 3D"]]) });
    expect(csv.split("\r\n")).toEqual([
      "fecha,hora,descripcion,categoria,detalle,moneda,monto,cotizacion,monto_ars,id",
      "2026-03-10,12:00,'=cmd,Comida,\"Cine, 3D\",USD,200,1670,334000,abc",
      "",
    ]);
  });
});
