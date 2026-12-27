"use client";

import { useState } from "react";
import { ValidationError } from "@/offline/repo";
import { ghostBtn, inputClass } from "./ui";

/** Campo + botón para crear una categoría/detalle al vuelo. */
export function NameAdder({
  placeholder,
  onAdd,
  onCancel,
}: {
  placeholder: string;
  onAdd: (name: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    try {
      await onAdd(name);
      setName("");
      setError(null);
    } catch (e) {
      setError(e instanceof ValidationError ? e.message : "No se pudo guardar");
    }
  }

  return (
    <div className="mt-2">
      <div className="flex gap-2">
        <input
          autoFocus
          className={inputClass}
          placeholder={placeholder}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <button type="button" className={ghostBtn} onClick={() => void submit()}>
          Agregar
        </button>
        <button type="button" className={ghostBtn} onClick={onCancel} aria-label="Cancelar">
          ✕
        </button>
      </div>
      {error && <p className="mt-1 text-sm text-bad">{error}</p>}
    </div>
  );
}
