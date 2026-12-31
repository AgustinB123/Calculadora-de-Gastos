import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const files = readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort();
const run = async (db: PGlite, file: string) => {
  for (const statement of readFileSync(`drizzle/${file}`, "utf8").split("--> statement-breakpoint")) await db.exec(statement);
};
const LEGACY = "00000000-0000-0000-0000-000000000000";

describe("migración 0003: usuarios y aislamiento sobre una base CON datos", () => {
  it("las filas existentes pasan al usuario legacy y nada se pierde", async () => {
    const db = new PGlite();
    for (const f of files.slice(0, 3)) await run(db, f); // estado actual de producción
    const c = "11111111-1111-4111-8111-111111111111", e = "22222222-2222-4222-8222-222222222222";
    await db.exec(`insert into categories(id,name) values('${c}','Comida')`);
    await db.exec(`insert into expenses(id,description,category_id,currency,amount,fx_to_base_snapshot,base_amount_snapshot,spent_at) values('${e}','Cena','${c}','USD',200,1670,334000,now())`);
    await db.exec(`insert into fx_rates(currency,rate_to_base) values('USD',1670)`);
    await db.exec(`insert into sync_queue(op_id,entity,entity_id,operation,payload,sync_status) values('33333333-3333-4333-8333-333333333333','fx_rate','USD','update','{}','synced')`);
    await db.exec(`insert into entity_aliases(entity,alias_id,canonical_id) values('category','44444444-4444-4444-8444-444444444444','${c}')`);

    await run(db, files[3]!);

    for (const table of ["categories", "expenses", "fx_rates", "sync_queue", "entity_aliases"]) {
      const { rows } = await db.query<{ user_id: string }>(`select user_id from ${table}`);
      expect(rows, table).toHaveLength(1);
      expect(rows[0]?.user_id, table).toBe(LEGACY);
    }
    expect((await db.query(`select amount, base_amount_snapshot from expenses`)).rows[0]).toMatchObject({ amount: "200.0000", base_amount_snapshot: "334000.0000" });
  });

  it("después de migrar, una fila sin dueño ya no es posible (user_id es obligatorio y sin default)", async () => {
    const db = new PGlite();
    for (const f of files) await run(db, f);
    await expect(db.exec(`insert into categories(id,name) values('11111111-1111-4111-8111-111111111111','X')`)).rejects.toThrow(/user_id/);
  });

  it("dos usuarios pueden tener la misma categoría y cotización; el legacy no puede iniciar sesión", async () => {
    const db = new PGlite();
    for (const f of files) await run(db, f);
    const a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    await db.exec(`insert into users(id,email,password_hash) values('${a}','a@x.com','h'),('${b}','b@x.com','h')`);
    await db.exec(`insert into categories(id,user_id,name) values('11111111-1111-4111-8111-111111111111','${a}','Comida'),('22222222-2222-4222-8222-222222222222','${b}','Comida')`);
    await db.exec(`insert into fx_rates(user_id,currency,rate_to_base) values('${a}','USD',1670),('${b}','USD',1700)`);
    await expect(db.exec(`insert into categories(id,user_id,name) values('33333333-3333-4333-8333-333333333333','${a}','COMIDA')`)).rejects.toThrow();
    await expect(db.exec(`insert into users(id,email,password_hash) values('cccccccc-cccc-4ccc-8ccc-cccccccccccc','A@X.COM','h')`)).rejects.toThrow(); // email en minúsculas
    expect((await db.query<{ password_hash: string }>(`select password_hash from users where id='${LEGACY}'`)).rows[0]?.password_hash).toBe("!");
  });
});

describe("migración 0005: cobro con moneda, aclaración y cotizaciones sobre gastos compartidos existentes", () => {
  it("los gastos compartidos de la 0004 siguen intactos: cobran en su moneda, sin aclaración ni cotizaciones", async () => {
    const db = new PGlite();
    for (const f of files.slice(0, 5)) await run(db, f); // producción con la 0004
    const u = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", d = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const e = "11111111-1111-4111-8111-111111111111", s = "22222222-2222-4222-8222-222222222222";
    await db.exec(`insert into users(id,email,password_hash) values ('${u}','a@x.com','!'),('${d}','b@x.com','!')`);
    await db.exec(`insert into shared_expenses(id,creator_id,description,total_amount,currency,payment_info) values('${e}','${u}','Asado',100,'USD','mi.alias')`);
    await db.exec(`insert into shared_shares(id,expense_id,debtor_id,amount,status) values('${s}','${e}','${d}',50,'marked_paid')`);

    await run(db, files[5]!);

    expect((await db.query(`select description, total_amount, currency, payment_info, payment_currency, payment_note, rates from shared_expenses`)).rows[0]).toMatchObject({
      description: "Asado", total_amount: "100.0000", currency: "USD", payment_info: "mi.alias", payment_currency: "USD", payment_note: null, rates: {},
    });
    expect((await db.query(`select amount, status from shared_shares`)).rows[0]).toMatchObject({ amount: "50.0000", status: "marked_paid" });
    // restricciones nuevas
    await expect(db.exec(`update shared_expenses set payment_currency = 'pesos'`)).rejects.toThrow();
    await expect(db.exec(`update shared_expenses set rates = '[1]'::jsonb`)).rejects.toThrow();
    await expect(db.exec(`update shared_expenses set payment_note = repeat('x', 201)`)).rejects.toThrow();
  });
});

describe("migración 0006: roles sobre cuentas existentes", () => {
  it("las cuentas de la 0005 quedan como 'user', sin nombre y con todos sus datos; rechaza roles inválidos", async () => {
    const db = new PGlite();
    for (const f of files.slice(0, 6)) await run(db, f); // producción con la 0005
    await db.exec(`insert into users(id,email,password_hash) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','a@x.com','scrypt$x')`);

    await run(db, files[6]!);

    const rows = (await db.query<{ email: string; password_hash: string; role: string; display_name: string | null }>(`select email, password_hash, role, display_name from users`)).rows;
    expect(rows.length).toBeGreaterThanOrEqual(2); // la cuenta y el usuario técnico de la 0003
    expect(rows.every((r) => r.role === "user" && r.display_name === null)).toBe(true);
    expect(rows.find((r) => r.email === "a@x.com")?.password_hash).toBe("scrypt$x");
    await expect(db.exec(`update users set role = 'root'`)).rejects.toThrow();
    await expect(db.exec(`update users set display_name = ''`)).rejects.toThrow();
    await expect(db.exec(`update users set display_name = repeat('x', 81)`)).rejects.toThrow();
  });
});

describe("migración 0007: nombre y apellido sobre cuentas existentes", () => {
  it("las cuentas existentes quedan con '-' y nada más cambia", async () => {
    const db = new PGlite();
    for (const f of files.slice(0, 7)) await run(db, f); // producción con la 0006
    await db.exec(`insert into users(id,email,password_hash,role) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','a@x.com','scrypt$x','user')`);
    await run(db, files[7]!);
    const row = (await db.query<{ email: string; first_name: string; last_name: string; password_hash: string }>(`select email, first_name, last_name, password_hash from users where email='a@x.com'`)).rows[0];
    expect(row).toEqual({ email: "a@x.com", first_name: "-", last_name: "-", password_hash: "scrypt$x" });
    await expect(db.exec(`update users set first_name = ''`)).rejects.toThrow();
    await expect(db.exec(`update users set last_name = repeat('x', 41)`)).rejects.toThrow();
  });
});
