// El cron por minuto: sin tanda ⛔ toca la base, y con el lease ajeno ⛔ apaga la bandera.
//
//   node --import tsx scripts/probar-retomar-cola.ts
//
// 🔑 Corre con un `DATABASE_URL` que no apunta a ningún lado: si la ruta tocara Postgres con la
// bandera apagada, reventaría acá. Sin token de Blob, `head()` falla y la bandera lee «apagada»,
// que además es el caso de falla que hay que fijar (falla CERRADO).
import fs from 'node:fs';

process.env.DATABASE_URL = 'postgresql://nadie:nadie@127.0.0.1:1/ninguna?connect_timeout=1';
process.env.CRON_SECRET = 'secreto-de-prueba';
delete process.env.BLOB_READ_WRITE_TOKEN;

const errores: string[] = [];
const ok = (cond: boolean, msg: string) => {
  console.log(`${cond ? '✅' : '❌'} ${msg}`);
  if (!cond) errores.push(msg);
};

async function main() {
  const { accionBandera, vigente, VIGENCIA_MS } = await import('../lib/email/bandera-cola.ts');
  const { GET } = await import('../app/api/cron/retomar-cola/route.ts');

  const pedir = (auth?: string) =>
    GET(new Request('https://x/api/cron/retomar-cola', auth ? { headers: { authorization: auth } } : {}));

  // — La decisión sobre la bandera
  ok(accionBandera({ continuar: true, motivo: 'sin-tiempo' }) === 'prender', 'queda trabajo ⇒ se refresca');
  ok(accionBandera({ continuar: true, motivo: 'throttled' }) === 'prender', 'throttle ⇒ se refresca');
  ok(accionBandera({ continuar: true, motivo: 'bloqueado' }) === null, '🔴 sin remitente ⇒ NO se refresca (Neon cada minuto hasta que alguien mire)');
  ok(accionBandera({ continuar: false, motivo: 'terminada' }) === 'revisar', 'terminada ⇒ se revisa antes de apagar');
  ok(accionBandera({ continuar: false, motivo: 'sin-trabajo' }) === null, '🔴 sin-trabajo ⇒ el worker no toca la bandera (puede ser lease ajeno)');

  // — La vigencia
  const ahora = new Date('2026-11-09T13:00:00Z');
  ok(vigente(new Date(ahora.getTime() - VIGENCIA_MS + 1000), ahora), 'dentro de la vigencia ⇒ prendida');
  ok(!vigente(new Date(ahora.getTime() - VIGENCIA_MS), ahora), '🔴 pasada la vigencia ⇒ apagada (una bandera huérfana no despierta Neon para siempre)');

  // — La ruta
  ok((await pedir()).status === 401, 'sin Authorization ⇒ 401');
  ok((await pedir('Bearer otro')).status === 401, 'secreto equivocado ⇒ 401');
  const r = await pedir('Bearer secreto-de-prueba');
  ok(r.status === 200, 'sin bandera ⇒ 200');
  ok(JSON.stringify(await r.json()) === '{"dormido":true}', '🔴 sin bandera ⇒ dormido, y sin tocar la base (el DATABASE_URL acá no existe)');

  // — Lo que la ruta NO puede llevar encima
  const fuente = fs.readFileSync(new URL('../app/api/cron/retomar-cola/route.ts', import.meta.url), 'utf8');
  const imports = fuente.split('\n').filter((l) => l.startsWith('import'));
  ok(!imports.some((l) => /automations|carritos/.test(l)), '⛔ el cron por minuto no suma los otros pasos de /api/cron/procesar');
  const antes = fuente.slice(0, fuente.indexOf('banderaPrendida())'));
  ok(!/prisma|registrarCola\(|hayTandaEnCurso\(/.test(antes.replace(/^import.*$/gm, '')), '🔴 nada toca la base ANTES de leer la bandera');

  // — El horario
  const crons = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')).crons as { path: string; schedule: string }[];
  ok(crons.some((c) => c.path === '/api/cron/retomar-cola' && c.schedule === '* * * * *'), 'el cron corre cada minuto');
  ok(crons.filter((c) => c.path === '/api/cron/procesar').length === 2, 'los dos horarios de /api/cron/procesar siguen como estaban');

  console.log(errores.length ? `\n❌ ${errores.length} en rojo` : '\n✅ El cron por minuto no despierta la base sin tanda.');
  process.exit(errores.length ? 1 : 0);
}

main();
