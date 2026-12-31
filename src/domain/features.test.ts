import { describe, expect, it } from "vitest";
import {
  CATEGORY_COLORS,
  buildRateSeries,
  categoryColor,
  compareCurrencies,
  currencyInfo,
  divideCustom,
  describeRate,
  divideEqually,
  equivalents,
  paymentCurrencyLabel,
  formatMoney,
  indexTo100,
  pickCategoryColor,
  registerCustomCurrencies,
  roundToCurrency,
  splitEqual,
  activeCurrencyCodes,
  type CustomCurrency,
} from "@/domain";

const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString();
const exp = (currency: string, n: number, rate: number, deletedAt: string | null = null) => ({ currency, spentAt: day(n), fxToBaseSnapshot: rate, deletedAt });

describe("monedas personalizadas (registro del dominio)", () => {
  const usdf: CustomCurrency = { code: "USDF", name: "Dólar físico", symbol: "US$", flag: "💵", decimals: 2, createdAt: day(0), updatedAt: day(0), deletedAt: null };
  it("formatea y redondea con los decimales de la moneda; archivada sigue mostrándose pero no se ofrece", () => {
    registerCustomCurrencies([usdf, { ...usdf, code: "PESOK", name: "Peso K", decimals: 0, deletedAt: day(1) }]);
    expect(currencyInfo("USDF")).toMatchObject({ name: "Dólar físico", flag: "💵", custom: true, archived: false });
    expect(formatMoney(1234.5, "USDF")).toContain("USDF");
    expect(roundToCurrency(10.6, "PESOK")).toBe(11);
    expect(currencyInfo("PESOK").archived).toBe(true);
    expect(activeCurrencyCodes()).toContain("USDF");
    expect(activeCurrencyCodes()).not.toContain("PESOK");
    expect(currencyInfo("DESCONOCIDA")).toMatchObject({ name: "DESCONOCIDA", decimals: 2 }); // código de otro usuario: no rompe
    registerCustomCurrencies([]);
  });
});

describe("colores de categorías", () => {
  it("asigna el menos usado y es estable para categorías sin color", () => {
    expect(pickCategoryColor([])).toBe(CATEGORY_COLORS[0]);
    expect(pickCategoryColor([CATEGORY_COLORS[0]])).toBe(CATEGORY_COLORS[1]);
    const all = CATEGORY_COLORS.map((c) => c);
    expect(new Set(Array.from({ length: all.length }, (_, i) => pickCategoryColor(all.slice(0, i)))).size).toBe(all.length);
    expect(categoryColor({ id: "abc" })).toBe(categoryColor({ id: "abc" }));
    expect(categoryColor({ id: "abc", color: "#112233" })).toBe("#112233");
    expect(categoryColor({ id: "abc", color: "rojo" })).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("análisis de monedas", () => {
  const series = buildRateSeries(
    [exp("USD", 0, 1000), exp("USD", 10, 1100), exp("USD", 20, 1200), exp("USD", 5, 9999, day(1)), exp("EUR", 0, 1200), exp("EUR", 20, 1200), exp("ARS", 0, 1), exp("BRL", 0, 200)],
    [{ currency: "USD", rateToBase: 1200, updatedAt: day(20) }],
  );
  it("arma series desde los snapshots (ignora borrados, ARS y duplicados)", () => {
    expect(series.get("USD")?.map((p) => p.rate)).toEqual([1000, 1100, 1200]);
    expect(series.has("ARS")).toBe(false);
  });
  it("compara variación %, volatilidad y elige a las mejores", () => {
    const c = compareCurrencies(series, null);
    const usd = c.stats.find((s) => s.currency === "USD")!;
    expect(usd.changePct).toBeCloseTo(20, 6);
    expect(usd.volatilityPct).toBeGreaterThan(0);
    expect(c.stats.find((s) => s.currency === "EUR")).toMatchObject({ changePct: 0, volatilityPct: 0 });
    expect(c.stats.find((s) => s.currency === "BRL")).toMatchObject({ points: 1, changePct: null, volatilityPct: null });
    expect(c.biggestRise?.currency).toBe("USD");
    expect(c.cheapest?.currency).toBe("EUR");
    expect(c.mostStable?.currency).toBe("EUR");
  });
  it("respeta el período y pasa a base 100", () => {
    const from = Date.parse(day(15));
    expect(compareCurrencies(series, from).stats.find((s) => s.currency === "USD")?.points).toBe(1);
    expect(indexTo100(series.get("USD")!).map((p) => Math.round(p.rate))).toEqual([100, 110, 120]);
  });
});

describe("división de gastos", () => {
  it("reparte sin perder centavos", () => {
    expect(splitEqual(10, 3, 2)).toEqual([3.34, 3.33, 3.33]);
    expect(splitEqual(100, 4, 0)).toEqual([25, 25, 25, 25]);
    expect(splitEqual(100, 3, 0)).toEqual([34, 33, 33]);
    expect(() => splitEqual(0, 2, 2)).toThrow();
  });
  it("con el creador incluido se queda la parte más chica", () => {
    expect(divideEqually(100, 2, true, "ARS", 2)).toEqual({ shares: [33.34, 33.33], creatorShare: 33.33 });
    expect(divideEqually(100, 2, false, "ARS", 2)).toEqual({ shares: [50, 50], creatorShare: 0 });
  });
  it("montos personalizados: el resto es del creador y no pueden pasarse del total", () => {
    expect(divideCustom(100, [30, 20], "ARS")).toEqual({ shares: [30, 20], creatorShare: 50 });
    expect(() => divideCustom(100, [60, 50], "ARS")).toThrow();
    expect(() => divideCustom(100, [0, 10], "ARS")).toThrow();
  });
});

describe("equivalentes de un gasto compartido (snapshot de cotizaciones)", () => {
  const rates = { USD: 1250, BRL: 250, PYG: 0.2 };
  it("convierte el monto a ARS y a las demás monedas con cotización, sin cambiar de moneda original", () => {
    const eq = equivalents(10, "USD", rates);
    expect(eq).toEqual([
      { currency: "ARS", amount: 12500 },
      { currency: "BRL", amount: 50 },
      { currency: "PYG", amount: 62500 }, // PYG sin decimales
    ]);
  });
  it("desde ARS usa las cotizaciones de las demás; sin cotización de la moneda del gasto no inventa nada", () => {
    expect(equivalents(12500, "ARS", rates)).toEqual([
      { currency: "USD", amount: 10 },
      { currency: "BRL", amount: 50 },
      { currency: "PYG", amount: 62500 },
    ]);
    expect(equivalents(10, "EUR", rates)).toEqual([]);
    expect(equivalents(10, "USD", {})).toEqual([]); // sin cotización de USD: no se inventa nada
  });
  it("describe la cotización y la moneda del alias", () => {
    expect(describeRate("USD", rates)).toBe("1 USD = $1.250 ARS");
    expect(describeRate("ARS", rates)).toBeNull();
    expect(describeRate("EUR", rates)).toBeNull();
    expect(paymentCurrencyLabel("USD")).toBe("Alias en Dólar estadounidense (USD)");
    expect(paymentCurrencyLabel("ZZZ")).toBe("Alias en ZZZ");
  });
});
