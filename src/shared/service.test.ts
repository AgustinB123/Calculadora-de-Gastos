import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb, USER_A, USER_B } from "@/sync/test-helpers";
import { actOnShare, createSharedExpense, deleteSharedExpense, getProof, listShared, MAX_PROOF_BYTES, putProof, searchUsers, sniffImage, updateSharedExpense } from "./service";

const ctx = await createTestDb();
const { db } = ctx;
const USER_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const USER_D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

beforeEach(async () => {
  await ctx.reset();
  await ctx.client.exec(
    `insert into users(id,email,password_hash) values ('${USER_C}','carla@example.com','!'),('${USER_D}','dario@example.com','!') on conflict do nothing`,
  );
});

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const base = { description: "Asado", totalAmount: 100, currency: "ARS", paymentInfo: "alias.asado" };

async function create(creator: string, extra: Record<string, unknown>) {
  const r = await createSharedExpense(db, creator, { ...base, ...extra });
  if (!r.ok) throw new Error(`create falló: ${r.error}`);
  return r.value.id;
}
const sharesOf = async (creator: string) => (await listShared(db, creator)).created.flatMap((e) => e.shares);

describe("crear y dividir", () => {
  it("partes iguales incluyendo al creador: 100 entre 3 personas, sin perder centavos", async () => {
    await create(USER_A, { mode: "equal", includeSelf: true, participants: [{ userId: USER_B }, { userId: USER_C }] });
    const shares = await sharesOf(USER_A);
    expect(shares.map((s) => s.amount).sort()).toEqual([33.33, 33.34]); // el creador se queda con 33,33
    expect(shares.every((s) => s.status === "pending")).toBe(true);
  });

  it("partes iguales sin el creador y montos personalizados", async () => {
    await create(USER_A, { mode: "equal", includeSelf: false, participants: [{ userId: USER_B }, { userId: USER_C }, { userId: USER_D }] });
    expect((await sharesOf(USER_A)).map((s) => s.amount).reduce((a, b) => a + b, 0)).toBeCloseTo(100, 6);

    await ctx.reset();
    await ctx.client.exec(`insert into users(id,email,password_hash) values ('${USER_C}','carla@example.com','!') on conflict do nothing`);
    await create(USER_A, { mode: "custom", participants: [{ userId: USER_B, amount: 70 }, { userId: USER_C, amount: 20 }] });
    expect((await sharesOf(USER_A)).map((s) => s.amount).sort((a, b) => b - a)).toEqual([70, 20]);
  });

  it("rechaza: montos que superan el total, participante propio/repetido/inexistente, y datos inválidos", async () => {
    const bad = async (extra: Record<string, unknown>) => (await createSharedExpense(db, USER_A, { ...base, ...extra })).ok;
    expect(await bad({ mode: "custom", participants: [{ userId: USER_B, amount: 80 }, { userId: USER_C, amount: 30 }] })).toBe(false);
    expect(await bad({ mode: "equal", participants: [{ userId: USER_A }] })).toBe(false);
    expect(await bad({ mode: "equal", participants: [{ userId: USER_B }, { userId: USER_B }] })).toBe(false);
    expect(await bad({ mode: "equal", participants: [{ userId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" }] })).toBe(false);
    expect(await bad({ mode: "equal", participants: [{ userId: "00000000-0000-0000-0000-000000000000" }] })).toBe(false);
    expect(await bad({ mode: "equal", participants: [] })).toBe(false);
    expect(await bad({ mode: "equal", totalAmount: -5, participants: [{ userId: USER_B }] })).toBe(false);
    expect(await bad({ mode: "equal", paymentInfo: "  ", participants: [{ userId: USER_B }] })).toBe(false);
    expect(await bad({ mode: "equal", currency: "usd", participants: [{ userId: USER_B }] })).toBe(false);
    expect(await bad({ mode: "equal", participants: [{ userId: USER_B }] })).toBe(true);
  });
});

describe("vistas y aislamiento", () => {
  it("el deudor ve cuánto debe, a quién y el alias; el acreedor ve quién le debe", async () => {
    await create(USER_A, { mode: "equal", includeSelf: true, participants: [{ userId: USER_B }] });
    const debtor = await listShared(db, USER_B);
    expect(debtor.created).toEqual([]);
    expect(debtor.owed).toMatchObject([{ creatorEmail: "a@example.com", amount: 50, paymentInfo: "alias.asado", currency: "ARS", status: "pending", hasProof: false }]);
    const creditor = await listShared(db, USER_A);
    expect(creditor.owed).toEqual([]);
    expect(creditor.created[0]).toMatchObject({ description: "Asado", totalAmount: 100, shares: [{ debtorEmail: "b@example.com", amount: 50 }] });
  });

  it("un tercero no ve nada, ni puede actuar, ver el comprobante ni cancelar", async () => {
    const id = await create(USER_A, { mode: "equal", participants: [{ userId: USER_B }] });
    const shareId = (await sharesOf(USER_A))[0]!.shareId;
    await putProof(db, USER_B, shareId, JPEG);

    expect(await listShared(db, USER_C)).toEqual({ created: [], owed: [] });
    for (const action of ["mark_paid", "confirm", "reject"] as const) expect(await actOnShare(db, USER_C, shareId, action)).toMatchObject({ ok: false, status: 404 });
    expect(await getProof(db, USER_C, shareId)).toMatchObject({ ok: false, status: 404 });
    expect(await putProof(db, USER_C, shareId, JPEG)).toMatchObject({ ok: false, status: 404 });
    expect(await deleteSharedExpense(db, USER_C, id)).toMatchObject({ ok: false, status: 404 });
    expect(await actOnShare(db, USER_A, "no-es-uuid", "confirm")).toMatchObject({ ok: false, status: 404 });
  });
});

describe("estado de pago", () => {
  it("pendiente -> (deudor) pago pendiente de aprobación -> (acreedor) pagado", async () => {
    await create(USER_A, { mode: "equal", participants: [{ userId: USER_B }] });
    const shareId = (await sharesOf(USER_A))[0]!.shareId;

    expect(await actOnShare(db, USER_A, shareId, "confirm")).toMatchObject({ ok: false, status: 409 }); // no se puede aprobar antes de que pague
    expect(await actOnShare(db, USER_A, shareId, "mark_paid")).toMatchObject({ ok: false, status: 404 }); // el acreedor no marca por el deudor

    expect(await actOnShare(db, USER_B, shareId, "mark_paid")).toEqual({ ok: true, value: { status: "marked_paid" } });
    expect((await sharesOf(USER_A))[0]).toMatchObject({ status: "marked_paid" });
    expect((await listShared(db, USER_B)).owed[0]).toMatchObject({ status: "marked_paid" });

    expect(await actOnShare(db, USER_B, shareId, "confirm")).toMatchObject({ ok: false, status: 404 }); // el deudor no se aprueba solo
    expect(await actOnShare(db, USER_A, shareId, "confirm")).toEqual({ ok: true, value: { status: "paid" } });
    expect((await sharesOf(USER_A))[0]).toMatchObject({ status: "paid" });
    // repetir es inofensivo
    expect(await actOnShare(db, USER_A, shareId, "confirm")).toEqual({ ok: true, value: { status: "paid" } });
    expect(await actOnShare(db, USER_B, shareId, "mark_paid")).toMatchObject({ ok: false, status: 409 });
  });

  it("rechazar vuelve a pendiente y descarta el comprobante", async () => {
    await create(USER_A, { mode: "equal", participants: [{ userId: USER_B }] });
    const shareId = (await sharesOf(USER_A))[0]!.shareId;
    await putProof(db, USER_B, shareId, JPEG);
    await actOnShare(db, USER_B, shareId, "mark_paid");
    expect((await sharesOf(USER_A))[0]).toMatchObject({ status: "marked_paid", hasProof: true });
    expect(await actOnShare(db, USER_A, shareId, "reject")).toEqual({ ok: true, value: { status: "pending" } });
    expect((await sharesOf(USER_A))[0]).toMatchObject({ status: "pending", hasProof: false });
  });

  it("cancelar un gasto compartido solo si nadie pagó todavía", async () => {
    const id = await create(USER_A, { mode: "equal", participants: [{ userId: USER_B }, { userId: USER_C }] });
    const shareId = (await sharesOf(USER_A)).find((s) => s.debtorEmail === "b@example.com")!.shareId;
    await actOnShare(db, USER_B, shareId, "mark_paid");
    expect(await deleteSharedExpense(db, USER_A, id)).toMatchObject({ ok: false, status: 409 });
    await actOnShare(db, USER_A, shareId, "reject");
    expect((await deleteSharedExpense(db, USER_A, id)).ok).toBe(true);
    expect((await listShared(db, USER_B)).owed).toEqual([]);
  });
});

describe("comprobante (opcional)", () => {
  it("se puede marcar como pagado sin comprobante", async () => {
    await create(USER_A, { mode: "equal", participants: [{ userId: USER_B }] });
    const shareId = (await sharesOf(USER_A))[0]!.shareId;
    expect((await actOnShare(db, USER_B, shareId, "mark_paid")).ok).toBe(true);
    expect(await getProof(db, USER_A, shareId)).toMatchObject({ ok: false, status: 404 });
  });

  it("valida tamaño y tipo por los bytes; lo ven acreedor y deudor", async () => {
    await create(USER_A, { mode: "equal", participants: [{ userId: USER_B }] });
    const shareId = (await sharesOf(USER_A))[0]!.shareId;

    expect(await putProof(db, USER_B, shareId, new Uint8Array(0))).toMatchObject({ ok: false, status: 400 });
    expect(await putProof(db, USER_B, shareId, new Uint8Array(MAX_PROOF_BYTES + 1).fill(0xff))).toMatchObject({ ok: false, status: 413 });
    expect(await putProof(db, USER_B, shareId, new TextEncoder().encode("<svg onload=alert(1)>"))).toMatchObject({ ok: false, status: 415 });
    expect(await putProof(db, USER_A, shareId, JPEG)).toMatchObject({ ok: false, status: 404 }); // el acreedor no sube comprobantes

    expect(await putProof(db, USER_B, shareId, JPEG)).toEqual({ ok: true, value: { size: JPEG.length } });
    for (const u of [USER_A, USER_B]) {
      const got = await getProof(db, u, shareId);
      expect(got.ok && got.value.mime).toBe("image/jpeg");
      expect(got.ok && [...got.value.data]).toEqual([...JPEG]);
    }
    expect((await sharesOf(USER_A))[0]).toMatchObject({ hasProof: true });
    await actOnShare(db, USER_B, shareId, "mark_paid");
    await actOnShare(db, USER_A, shareId, "confirm");
    expect(await putProof(db, USER_B, shareId, JPEG)).toMatchObject({ ok: false, status: 409 }); // saldada: ya no se cambia
  });

  it("detecta PNG y WebP por firma", () => {
    expect(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe("image/png");
    expect(sniffImage(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImage(new TextEncoder().encode("GIF89a"))).toBeNull();
  });
});

describe("buscar usuarios", () => {
  it("mínimo 3 caracteres, sin uno mismo, sin legacy y con tope; los comodines no listan todo", async () => {
    expect(await searchUsers(db, USER_A, "ca")).toEqual([]);
    expect((await searchUsers(db, USER_A, "  CARLA ")).map((u) => u.email)).toEqual(["carla@example.com"]);
    expect((await searchUsers(db, USER_A, "@example")).map((u) => u.email)).toEqual(["b@example.com", "carla@example.com", "dario@example.com"]); // sin a@ (uno mismo)
    expect(await searchUsers(db, USER_A, "legacy")).toEqual([]);
    expect(await searchUsers(db, USER_A, "%%%")).toEqual([]);
    expect(await searchUsers(db, USER_A, "___")).toEqual([]);
  });
});

describe("moneda del alias, aclaración y cotizaciones de referencia", () => {
  it("se guardan al crear y los ven acreedor y deudor; sin datos: el alias cobra en la moneda del gasto", async () => {
    await create(USER_A, { currency: "USD", paymentCurrency: "ARS", paymentNote: "  Banco Galicia - Caja de ahorro  ", rates: { USD: 1250, BRL: 250 }, mode: "equal", participants: [{ userId: USER_B }] });
    const expected = { paymentCurrency: "ARS", paymentNote: "Banco Galicia - Caja de ahorro", rates: { USD: 1250, BRL: 250 } };
    expect((await listShared(db, USER_A)).created[0]).toMatchObject(expected);
    expect((await listShared(db, USER_B)).owed[0]).toMatchObject(expected);

    await ctx.reset();
    await ctx.client.exec(`insert into users(id,email,password_hash) values ('${USER_C}','carla@example.com','!') on conflict do nothing`);
    await create(USER_A, { currency: "BRL", mode: "equal", participants: [{ userId: USER_B }] });
    expect((await listShared(db, USER_B)).owed[0]).toMatchObject({ paymentCurrency: "BRL", paymentNote: null, rates: {} });
  });

  it("valida moneda, aclaración larga y cotizaciones inválidas", async () => {
    const bad = async (extra: Record<string, unknown>) => (await createSharedExpense(db, USER_A, { ...base, mode: "equal", participants: [{ userId: USER_B }], ...extra })).ok;
    expect(await bad({ paymentCurrency: "pesos" })).toBe(false);
    expect(await bad({ paymentNote: "x".repeat(201) })).toBe(false);
    expect(await bad({ rates: { USD: 0 } })).toBe(false);
    expect(await bad({ rates: { USD: -3 } })).toBe(false);
    expect(await bad({ rates: { ARS: 2 } })).toBe(false);
    expect(await bad({ rates: { usd: 1200 } })).toBe(false);
    expect(await bad({ rates: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`MON${i}`, 1])) })).toBe(false);
    expect(await bad({ paymentCurrency: "USD", paymentNote: "ok", rates: { USD: 1250 } })).toBe(true);
  });

  it("solo el creador edita alias, moneda, aclaración y cotizaciones (reemplazando el conjunto); los montos no cambian", async () => {
    const id = await create(USER_A, { currency: "USD", rates: { USD: 1000 }, mode: "equal", participants: [{ userId: USER_B }, { userId: USER_C }] });
    const before = (await listShared(db, USER_B)).owed[0]!.amount;

    expect(await updateSharedExpense(db, USER_B, id, { rates: { USD: 1 } })).toMatchObject({ ok: false, status: 403 }); // deudor: existe pero no es suyo
    expect(await updateSharedExpense(db, USER_D, id, { paymentNote: "x" })).toMatchObject({ ok: false, status: 404 }); // tercero
    expect(await updateSharedExpense(db, USER_A, id, {})).toMatchObject({ ok: false, status: 400 });
    expect(await updateSharedExpense(db, USER_A, id, { rates: { USD: -1 } })).toMatchObject({ ok: false, status: 400 });
    expect(await updateSharedExpense(db, USER_A, "nada", { paymentNote: "x" })).toMatchObject({ ok: false, status: 404 });

    expect((await updateSharedExpense(db, USER_A, id, { rates: { USD: 1250, PYG: 0.2 }, paymentCurrency: "USD", paymentNote: "Acepto efectivo", paymentInfo: "nuevo.alias" })).ok).toBe(true);
    const seen = (await listShared(db, USER_B)).owed[0]!;
    expect(seen).toMatchObject({ rates: { USD: 1250, PYG: 0.2 }, paymentCurrency: "USD", paymentNote: "Acepto efectivo", paymentInfo: "nuevo.alias", amount: before });
    // parcial: solo la aclaración, borrándola; el resto queda igual
    await updateSharedExpense(db, USER_A, id, { paymentNote: "" });
    expect((await listShared(db, USER_C)).owed[0]).toMatchObject({ paymentNote: null, rates: { USD: 1250, PYG: 0.2 }, paymentCurrency: "USD" });
  });

  it("se puede editar mientras haya pagos pendientes y deja de poderse cuando todo está saldado", async () => {
    const id = await create(USER_A, { currency: "USD", mode: "equal", participants: [{ userId: USER_B }, { userId: USER_C }] });
    const shares = await sharesOf(USER_A);
    const b = shares.find((s) => s.debtorEmail === "b@example.com")!.shareId;
    const c = shares.find((s) => s.debtorEmail === "carla@example.com")!.shareId;
    await actOnShare(db, USER_B, b, "mark_paid");
    await actOnShare(db, USER_A, b, "confirm");
    expect((await updateSharedExpense(db, USER_A, id, { rates: { USD: 1300 } })).ok).toBe(true); // Carla todavía debe
    await actOnShare(db, USER_C, c, "mark_paid");
    expect((await updateSharedExpense(db, USER_A, id, { rates: { USD: 1310 } })).ok).toBe(true); // pendiente de aprobación
    await actOnShare(db, USER_A, c, "confirm");
    expect(await updateSharedExpense(db, USER_A, id, { rates: { USD: 1400 } })).toMatchObject({ ok: false, status: 409 });
    expect((await listShared(db, USER_B)).owed[0]!.rates).toEqual({ USD: 1310 }); // el snapshot no cambia solo
  });
});
