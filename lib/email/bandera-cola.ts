import { BlobNotFoundError, del, head, put } from "@vercel/blob";

// La bandera «hay una tanda en curso», guardada FUERA de Postgres.
//
// 🔑 **Existe para que el cron por minuto no despierte Neon.** La base se paga por
// hora de compute despierto y es compartida con Resorty; preguntarle a ella «¿hay
// tanda?» 1.440 veces por día la dejaría despierta siempre (autosuspend a los 5
// min), que es justo lo que `/api/cron/procesar` se cuida de no hacer.
//
// Se eligió Blob porque ya está en el proyecto (SDK y token): cero servicio nuevo.
// ⚠️ **El estado es el ARCHIVO, no lo que tiene adentro**: existir = hay tanda, y
// la edad sale de `uploadedAt`. Con `head()` alcanza, y `head()` le pregunta a la
// API (no a la CDN), así que un archivo recién apagado no sigue «prendido» por caché.

const RUTA = "cola/tanda-en-curso.txt";

/**
 * Cuánto vive la bandera desde la última vez que un worker la refrescó.
 *
 * 🔴 **Es lo que impide que una bandera huérfana despierte Neon para siempre** (un
 * worker que murió antes de apagarla, un Blob que no contestó al borrar). Cada
 * invocación con trabajo la refresca (~1 por minuto), y si el refresco falla el cron
 * de 15 min la vuelve a prender: 10 min alcanza para no apagarla en medio de una tanda.
 */
export const VIGENCIA_MS = 10 * 60_000;

/** Techo de cada llamada a Blob: nunca le puede comer tiempo a la posta. */
const TIMEOUT_MS = 3_000;

/** ¿Una bandera subida en `subidaEn` sigue valiendo? */
export function vigente(subidaEn: Date, ahora = new Date()): boolean {
  return ahora.getTime() - subidaEn.getTime() < VIGENCIA_MS;
}

/**
 * ¿Hay una tanda en curso? **Es lo ÚNICO que corre el cron cuando no hay tanda.**
 *
 * 🔴 Falla CERRADO: si Blob no contesta, se responde «no». La condición dura es no
 * despertar Neon, y una tanda no se pierde por esto —sigue el cron de 15 min—.
 */
export async function banderaPrendida(): Promise<boolean> {
  try {
    const b = await head(RUTA, { abortSignal: AbortSignal.timeout(TIMEOUT_MS) });
    return vigente(b.uploadedAt);
  } catch (e) {
    if (!(e instanceof BlobNotFoundError)) console.error("bandera-cola: no se pudo leer", e);
    return false;
  }
}

/** Nunca tira: una bandera que no se pudo escribir no puede frenar el envío. */
export async function prenderBandera(): Promise<void> {
  try {
    await put(RUTA, "1", {
      access: "public",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "text/plain",
      abortSignal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    console.error("bandera-cola: no se pudo prender", e);
  }
}

/** Nunca tira. Si falla, la bandera se cae sola a los `VIGENCIA_MS`. */
export async function apagarBandera(): Promise<void> {
  try {
    await del(RUTA, { abortSignal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    console.error("bandera-cola: no se pudo apagar", e);
  }
}

/**
 * Qué hacer con la bandera según cómo terminó una invocación del worker.
 *
 * - **`bloqueado` no refresca**: falta algo que sólo arregla una persona (la marca
 *   sin remitente). Refrescar despertaría Neon cada minuto hasta que alguien mire.
 * - 🔴 **`sin-trabajo` no hace nada**: `tomarCampania` devuelve eso también cuando
 *   la campaña existe pero el lease lo tiene otro worker. Sólo el cron por minuto
 *   lo mira, y pregunta antes de apagar (`hayTandaEnCurso`).
 */
export function accionBandera(r: {
  continuar: boolean;
  motivo: string;
}): "prender" | "revisar" | null {
  if (r.motivo === "bloqueado") return null;
  if (r.continuar) return "prender";
  if (r.motivo === "terminada") return "revisar";
  return null;
}
