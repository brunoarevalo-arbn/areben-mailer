// GET /api/cron/retomar-cola — lo llama Vercel Cron CADA MINUTO.
//
// 🔑 **Retoma una tanda cuya cadena de relevos se cortó, sin depender de una Mac.** La cadena se
// corta sola cada 4 relevos (medido el 8-nov-2026, ver `arrancarCola`); hasta acá lo único que la
// retomaba sin vigilante era `/api/cron/procesar`, cada 15 min: ~5 h para 30.000 mails.
//
// 🔴 **Sin tanda en curso esta ruta NO toca Postgres.** Lee una bandera en Blob y se va. Neon se
// paga por compute despierto y es compartida con Resorty ⇒ ⛔ no agregar acá ninguna consulta antes
// del `if`, y ⛔ no sumar los otros pasos de `/api/cron/procesar`: tienen que seguir despertando la
// base una vez cada 15 min, no 60.
//
// ⚠️ **Convive con el vigilante y con la cadena por el lease**: esto llama al mismo worker, y
// `tomarCampania` hace que sólo uno se lleve la campaña; el resto devuelve `sin-trabajo` sin mandar.
import { GET as worker } from '@/app/api/campanias/procesar-cola/route';
import { apagarBandera, banderaPrendida } from '@/lib/email/bandera-cola';
import { hayTandaEnCurso, registrarCola, type ResultadoCola } from '@/lib/email/cola';

export const runtime = 'nodejs';
// El techo del worker (`MAX_DURACION_MS`): una invocación de acá también manda y pasa la posta.
export const maxDuration = 60;

export async function GET(req: Request) {
  // 🔴 Falla CERRADO, igual que `/api/cron/procesar`: `/api/cron/` es público en el proxy.
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return new Response('no autorizado', { status: 401 });
  }

  if (!(await banderaPrendida())) return Response.json({ dormido: true });

  const res = await worker(new Request(`https://cron.interno/?secret=${encodeURIComponent(secret)}`));
  if (!res.ok) return Response.json({ error: res.status });
  const r = (await res.json()) as ResultadoCola;

  // 🔴 `sin-trabajo` también quiere decir «el lease lo tiene otro» (una cadena viva, el vigilante):
  // la bandera sólo se apaga si de verdad no queda nada. Si no, una cadena sana la apagaría.
  if (r.motivo === 'sin-trabajo') {
    if (!(await hayTandaEnCurso())) await apagarBandera();
  } else {
    // 🔑 La fila que dice QUIÉN retomó: el oráculo es «después de cada `cadena-cortada`, una
    // `cola` en ≤ ~1 min», y con esta marca se distingue de la que trajo el cron de 15 min.
    await registrarCola('retomada-minuto', r.campaniaId, { motivo: r.motivo, enviados: r.enviados });
  }
  return Response.json(r);
}
