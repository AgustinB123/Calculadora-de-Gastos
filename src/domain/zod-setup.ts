import { z } from "zod";

/**
 * En el navegador Zod no debe intentar compilar validadores con `new Function`: nuestro CSP (sin 'unsafe-eval')
 * lo bloquea y Chrome lo reporta como violación aunque Zod lo capture. `jitless` usa el intérprete normal
 * (para los payloads de esta app la diferencia de velocidad es despreciable). En el servidor se mantiene el JIT.
 */
if (typeof window !== "undefined") z.config({ jitless: true });
