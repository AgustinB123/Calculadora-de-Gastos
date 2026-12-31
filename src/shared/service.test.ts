import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb, USER_A, USER_B } from "@/sync/test-helpers";
import { actOnShare, createSharedExpense, deleteSharedExpense, getProof, listShared, MAX_PROOF_BYTES, putProof, searchUsers, sniffImage } from "./service";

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
