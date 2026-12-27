import type { InputHTMLAttributes } from "react";
import { sanitizeDecimalInput } from "@/domain";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "inputMode"> & {
  value: string;
  onValueChange: (value: string) => void;
};

/**
 * Campo numérico para montos y cotizaciones: teclado decimal en el celular y sanitización en cada cambio,
 * así que letras, símbolos o un segundo separador desaparecen al escribir o pegar.
 */
export function DecimalInput({ value, onValueChange, ...rest }: Props) {
  return (
    <input
      {...rest}
      type="text"
      inputMode="decimal"
      pattern="[0-9]*[.,]?[0-9]*"
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      enterKeyHint="done"
      value={value}
      onChange={(event) => onValueChange(sanitizeDecimalInput(event.target.value))}
    />
  );
}
