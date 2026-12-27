import Dexie, { type EntityTable } from "dexie";
import type { Budget, Category, Expense, FxRate, Subcategory, SyncQueueItem } from "./types";

export class GastosDB extends Dexie {
  expenses!: EntityTable<Expense, "id">;
  categories!: EntityTable<Category, "id">;
  subcategories!: EntityTable<Subcategory, "id">;
  fx_rates!: EntityTable<FxRate, "currency">;
  sync_queue!: EntityTable<SyncQueueItem, "opId">;
  budgets!: EntityTable<Budget, "id">;

  constructor(name = "gastos-db") {
    super(name);
    // Solo se listan campos indexados; el resto se guarda igual.
    this.version(1).stores({
      expenses: "id, spentAt, currency, categoryId, updatedAt, deletedAt",
      categories: "id, name, deletedAt",
      subcategories: "id, categoryId, deletedAt",
      fx_rates: "currency",
      sync_queue: "opId, syncStatus, createdAt, entityId",
    });
    // v2: solo se agrega `budgets`; las demás tablas y sus datos no se tocan.
    this.version(2).stores({ budgets: "id" });
  }
}

let instance: GastosDB | null = null;

/** Solo usar en el navegador (IndexedDB no existe en el servidor). */
export function getLocalDb(): GastosDB {
  instance ??= new GastosDB();
  return instance;
}
