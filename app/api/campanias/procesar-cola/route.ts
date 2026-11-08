import { after } from "next/server";
import { procesarCola, arrancarCola, registrarCola, hayTandaEnCurso } from "@/lib/email/cola";
import { accionBandera, apagarBandera, prenderBandera } from "@/lib/email/bandera-cola";
import { encolarProgramadas } from "@/lib/email/programadas";

export const maxDuration = 60;

// Worker de la cola de envío. Lo llaman el cron (perro guardián, cada 15 min),
// el auto-encadenamiento de la invocación anterior, y `enviarCampania` cuando
// se encola una campaña nueva. Protegido por CRON_SECRET.
export async function POST(req: Request) {
  const secret = new URL(req.url).searchParams.get("secret");
  if (!process.env.CRON_SECRET || secret !== process.env.CRON_SECRET) {
    return new Response("unauthorized", { status: 401 });
  }

  // Las campañas programadas se levantan ACÁ y ANTES de la cola: lo que venza a
  // las 19:00 queda ENVIANDO y sale en esta misma invocación, sin esperar los 15
  // minutos del ciclo siguiente.
  const prog = await encolarProgramadas();
  if (prog.encoladas || prog.canceladas || prog.fallidas) {
    console.log(JSON.stringify({ ev: "programadas", ...prog }));
  }

  const r = await procesarCola();

  // Mientras quede trabajo, la invocación se pasa la posta a la siguiente. Va por
  // `after` a propósito: extiende la vida de la función más allá de la respuesta,
  // que es lo único que hace que la request salga de verdad en serverless.
  // Con el id: así el dispatch puede confirmar que el sucesor tomó el lease, en
  // vez de dar por buena una request que quizá murió en un cold start.
  //
  // 🔑 La bandera del cron por minuto se escribe ACÁ y en ningún otro lado: toda tanda pasa por
  // esta ruta, así que no hay un camino de encolado que se la pueda olvidar. Va EN PARALELO con
  // la posta (`Promise.all`) para no comerle tiempo al presupuesto de la invocación.
  const accion = accionBandera(r);
  if (r.continuar || accion) {
    after(() =>
      Promise.all([
        r.continuar ? arrancarCola(r.campaniaId ?? undefined) : null,
        accion === "prender" ? prenderBandera() : null,
        accion === "revisar" ? hayTandaEnCurso().then((hay) => (hay ? undefined : apagarBandera())) : null,
      ]),
    );
  }

  // La fila de la invocación va ANTES de responder, no en el `after`: es la que
  // dice cuánto tardó el lote de verdad, y es contra ese número que se calibra el
  // presupuesto. Una corrida sin trabajo no deja nada — el cron pasa seguido y
  // llenaría la bitácora de silencio.
  if (r.motivo !== "sin-trabajo") {
    await registrarCola("cola", r.campaniaId, {
      enviados: r.enviados,
      fallidos: r.fallidos,
      restantes: r.restantes,
      lotes: r.lotes,
      motivo: r.motivo,
      ms: r.ms,
    });
  }
  return Response.json(r);
}

// El cron de GitHub Actions pega con curl, que hace GET por default.
export const GET = POST;
