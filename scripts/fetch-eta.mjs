#!/usr/bin/env node
/**
 * fetch-eta.mjs — Consulta el itinerario (ETA) de las terminales portuarias
 * que usa la agencia y genera data/eta.json para la pagina buques.html.
 *
 * Requiere Node 20+ (usa fetch y AbortSignal.timeout nativos). Sin dependencias.
 *
 * Uso:
 *   node scripts/fetch-eta.mjs
 *
 * GitHub Pages solo sirve archivos estaticos y ninguna de estas fuentes envia
 * cabeceras CORS, asi que el navegador no puede consultarlas directamente.
 * Por eso este script corre fuera del navegador (GitHub Actions) y deja el
 * resultado ya normalizado en un JSON que la pagina sí puede leer.
 *
 * Si una fuente falla, NO se pierde lo que ya habia: se conserva lo ultimo
 * que se descargo de esa terminal y se marca como desactualizada.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SALIDA = resolve(RAIZ, 'data', 'eta.json');

const UA = 'ETA-Itinerarios/1.0 (consulta automatizada de itinerarios portuarios)';

/** Ventana de datos que se conserva, en dias. */
const DIAS_ATRAS = 20;
const DIAS_ADELANTE = 300;

/** Naves de prueba que los portales dejan en sus listados. */
const RE_PRUEBA = /\b(prueba|dummy|exceso|test)\b|^ci?dummy/i;

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');

const ENTIDADES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú',
  ntilde: 'ñ', Ntilde: 'Ñ', uuml: 'ü', Uuml: 'Ü', ordf: 'ª', ordm: 'º',
  deg: '°', hellip: '…', mdash: '—', ndash: '–',
};

function decodificar(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTIDADES[n] ?? ENTIDADES[n.toLowerCase()] ?? m);
}

/** Convierte un fragmento de HTML en texto plano de una sola linea. */
function texto(html) {
  return decodificar(
    String(html ?? '')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
  )
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const filasDe = (tabla) =>
  [...String(tabla).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);

const celdasDe = (fila) =>
  [...String(fila).matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => texto(m[1]));

/**
 * Normaliza una fecha local colombiana a 'YYYY-MM-DDTHH:MM'.
 * Acepta: 28/12/2026 - 12:00 · 21/12/2026 18:18 · 07/02/2027 1.00 PM · 1/22/27 10:00 AM
 * El cuarto formato (mes/dia/año) solo aparece en la columna "Early Arrival"
 * de Aguadulce, que no se usa, asi que siempre se interpreta dia/mes/año.
 */
function fechaLocal(crudo) {
  if (crudo == null) return null;
  let s = String(crudo).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s || s === '-' || s === '--') return null;

  // "28/12/2026 - 12:00"  ->  "28/12/2026 12:00"
  s = s.replace(/\s*-\s*(?=\d{1,2}\s*[:.]\s*\d{2})/, ' ');

  const m = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\s+(\d{1,2})\s*[:.]\s*(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?/i
  );
  if (!m) return null;

  let [, d, mes, anio, hh, mi, meridiano] = m;
  d = Number(d);
  mes = Number(mes);
  anio = Number(anio);
  if (anio < 100) anio += 2000;

  let h = hh == null ? 0 : Number(hh);
  const min = mi == null ? 0 : Number(mi);

  if (meridiano) {
    const pm = /^p/i.test(meridiano);
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
  }

  if (mes < 1 || mes > 12 || d < 1 || d > 31 || h > 23 || min > 59) return null;
  if (anio < 2000 || anio > 2100) return null;

  return `${anio}-${pad(mes)}-${pad(d)}T${pad(h)}:${pad(min)}`;
}

/**
 * El portal de SPRBUN entrega marcas en UTC y su interfaz las muestra en hora
 * local (su AngularJS formatea con 'dd-MM-yyyy HH:mm' sin zona). Se convierte a
 * America/Bogota (UTC-5, sin horario de verano) para coincidir con lo que ve
 * cualquiera que abra el portal.
 */
function utcABogota(iso) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const d = new Date(t - 5 * 3600 * 1000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function ahoraBogota() {
  const d = new Date(Date.now() - 5 * 3600 * 1000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}-05:00`;
}

async function bajar(url, { json = false, timeout = 45000 } = {}) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      Accept: json ? 'application/json' : 'text/html,application/xhtml+xml',
      'Accept-Language': 'es-CO,es;q=0.9',
    },
    signal: AbortSignal.timeout(timeout),
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  return json ? res.json() : res.text();
}

/** Detecta la pagina de validacion por IP que interpone Puerto Cartagena. */
const esCaptcha = (html) =>
  /captcha|Validaci[oó]n de usuario requerida|Validation request/i.test(html);

// ---------------------------------------------------------------------------
// Catalogo de terminales
// ---------------------------------------------------------------------------

const TERMINALES = [
  { id: 'antioquia', nombre: 'Puerto Antioquia', zona: 'Urabá', url: 'https://www.puertoantioquia.com.co/es/situacion' },
  { id: 'contecar',  nombre: 'Contecar',          zona: 'Cartagena', url: 'https://online.puertocartagena.com/SPRCOnLine/EstPort.nsf/portuario?openagent&L=S&i=0&tip=2&O=E&ter=CNR' },
  { id: 'sprc',      nombre: 'SPRC',              zona: 'Cartagena', url: 'https://online.puertocartagena.com/SPRCOnLine/EstPort.nsf/portuario?openagent&L=S&i=0&tip=2&O=E&ter=SPC',
    // El portal rechaza la consulta automática: se carga desde el navegador (ver buques.js).
    marcador: true, mensaje: 'Se carga con el marcador «Traer Cartagena».' },
  { id: 'aguadulce', nombre: 'Puerto Aguadulce',  zona: 'Buenaventura', url: 'https://www.puertoaguadulce.com/programacion-de-buques/' },
  { id: 'sprbun',    nombre: 'SPRBUN',            zona: 'Buenaventura', url: 'http://portaln4.sprbun.com/portal/#/situacion-portuaria/muelle' },
  {
    id: 'tcbuen',
    nombre: 'TCBUEN · APM Terminals',
    zona: 'Buenaventura',
    url: 'https://www.apmterminals.com/track-and-trace/vessel-schedule?terminal=COBUN',
    soloEnlace: true,
    mensaje: 'El itinerario está protegido contra automatización; se consulta directo en el portal.',
  },
];

// ---------------------------------------------------------------------------
// Adaptadores por terminal
// ---------------------------------------------------------------------------

/**
 * Puerto Antioquia — tabla HTML estatica, tres bloques (anunciados / atracados /
 * zarpados) con 12 columnas fijas.
 */
async function leerAntioquia() {
  const html = await bajar('https://www.puertoantioquia.com.co/es/situacion');
  const naves = [];

  const bloques = [...html.matchAll(
    /port-card-header\s+(anunciados|atracados|zarpados)\b[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/gi
  )];
  if (!bloques.length) throw new Error('no se encontraron los bloques de situación portuaria');

  for (const [, clase, cuerpo] of bloques) {
    const estado = { anunciados: 'anunciado', atracados: 'atracado', zarpados: 'zarpado' }[clase.toLowerCase()];
    for (const fila of filasDe(cuerpo)) {
      const c = celdasDe(fila);
      if (c.length < 12) continue;
      const [viaje, servicio, operacion, nave, eta, etd, cutoff, etb, ata, atd, agencia, obs] = c;
      if (!nave) continue;
      naves.push({
        f: 'antioquia',
        nave: nave.toUpperCase(),
        viaje: viaje || null,
        servicio: servicio || null,
        linea: null,
        estado,
        eta: fechaLocal(eta),
        etb: fechaLocal(etb),
        etd: fechaLocal(etd),
        ata: fechaLocal(ata),
        atd: fechaLocal(atd),
        cutoff: fechaLocal(cutoff),
        agencia: agencia || null,
        obs: [operacion, obs].filter(Boolean).join(' · ') || null,
      });
    }
  }
  return naves;
}

/**
 * Puerto Cartagena (Contecar y SPRC) — agente Domino que devuelve una tabla con
 * etiquetas en mayuscula y <TR>/<TD> sin cerrar, por eso no sirve filasDe().
 * tip=2 es "Naves Anunciadas por ETA"; ter= elige la terminal.
 */
async function leerCartagena(ter) {
  // Solo la primera página: el portal rechaza las consultas automáticas siguientes.
  const url = `https://online.puertocartagena.com/SPRCOnLine/EstPort.nsf/portuario?openagent&L=S&i=0&tip=2&O=E&ter=${ter}`;
  const html = await bajar(url);
  if (esCaptcha(html)) throw new Error('el portal pidió validación por IP (captcha)');

  const tabla = html.match(/<TABLE class=['"]tbSumm['"][\s\S]*?<\/TABLE>/i)?.[0];
  if (!tabla) throw new Error('no se encontró la tabla de naves anunciadas');

  const idTerminal = ter === 'CNR' ? 'contecar' : 'sprc';
  const naves = [];

  for (const trozo of tabla.split(/<TR>/i).slice(1)) {
    const celdas = [...trozo.matchAll(/<TD class=['"]tdSumm['"][^>]*>([\s\S]*?)(?=<TD\b|<TR\b|<\/TABLE>|$)/gi)]
      .map((m) => texto(m[1]));
    if (celdas.length < 5) continue;
    const [uvi, nave, eta, etd, agencia] = celdas;
    if (!nave) continue;
    naves.push({
      f: idTerminal,
      nave: nave.toUpperCase(),
      viaje: uvi ? `UVI ${uvi}` : null,
      servicio: null,
      linea: null,
      estado: 'anunciado',
      eta: fechaLocal(eta),
      etb: null,
      etd: fechaLocal(etd),
      ata: null,
      atd: null,
      cutoff: null,
      agencia: agencia || null,
      obs: null,
    });
  }
  if (!naves.length) throw new Error('la tabla llegó vacía');
  return naves;
}

/**
 * Puerto Aguadulce — varias tablas de WordPress con el mismo encabezado; la
 * columna PHASE ya trae el estado, asi que no hace falta mirar las pestañas.
 */
async function leerAguadulce() {
  const html = await bajar('https://www.puertoaguadulce.com/programacion-de-buques/');
  const naves = [];
  const vistos = new Set();

  const tablas = [...html.matchAll(/<table\b[^>]*>\s*<tbody>([\s\S]*?)<\/tbody>/gi)].map((m) => m[1]);
  if (!tablas.length) throw new Error('no se encontraron tablas de programación');

  for (const cuerpo of tablas) {
    const filas = filasDe(cuerpo);
    if (filas.length < 2) continue;

    // La primera fila hace de encabezado: se mapea por nombre, no por posicion.
    const cabecera = celdasDe(filas[0]).map((h) => h.toUpperCase());
    const col = (...nombres) => {
      for (const n of nombres) {
        const i = cabecera.findIndex((h) => h === n);
        if (i >= 0) return i;
      }
      return -1;
    };
    const iNave = col('VESSEL NAME', 'NOMBRE DE LA NAVE');
    const iEta = col('ETA');
    if (iNave < 0 || iEta < 0) continue;

    const iVisit = col('VISIT');
    const iLinea = col('LINE', 'LINEA');
    const iViaje = col('I/B VYG', 'IB VYG');
    const iServicio = col('SERVICE NAME');
    const iCierre = col('FECHA DE CIERRE DOCUMENTAL');
    const iEtd = col('ETD');
    const iFase = col('PHASE');
    const iFacility = col('FACILITY');

    for (const fila of filas.slice(1)) {
      const c = celdasDe(fila);
      const nave = c[iNave];
      if (!nave || nave.toUpperCase() === 'VESSEL NAME') continue;

      const fase = (iFase >= 0 ? c[iFase] : '').toUpperCase();
      const estado = {
        ANUNCIADO: 'anunciado',
        CONFIRMADO: 'confirmado',
        CANCELADO: 'cancelado',
        ZARPADO: 'zarpado',
        ATRACADO: 'atracado',
      }[fase] ?? (fase ? 'otro' : 'anunciado'); // hay letras (W, T…) que el puerto no explica

      const clave = `${c[iVisit] ?? ''}|${nave}|${c[iEta] ?? ''}`;
      if (vistos.has(clave)) continue;
      vistos.add(clave);

      naves.push({
        f: 'aguadulce',
        nave: nave.toUpperCase(),
        viaje: (iViaje >= 0 ? c[iViaje] : null) || (iVisit >= 0 ? c[iVisit] : null) || null,
        servicio: (iServicio >= 0 ? c[iServicio] : null) || null,
        linea: (iLinea >= 0 ? c[iLinea] : null) || null,
        estado,
        ...(estado === 'otro' && { codigo: fase }),
        eta: fechaLocal(c[iEta]),
        etb: null,
        etd: iEtd >= 0 ? fechaLocal(c[iEtd]) : null,
        ata: null,
        atd: null,
        cutoff: iCierre >= 0 ? fechaLocal(c[iCierre]) : null,
        agencia: null,
        // Aguadulce publica algunos nombres cortados ("CMA CGM" a secas), pero
        // el codigo de visita sí los identifica (2612EXCELL): se guarda aqui
        // para que la busqueda del navegador lo encuentre igual.
        obs: [
          iVisit >= 0 && c[iVisit] ? `Visita ${c[iVisit]}` : null,
          iFacility >= 0 && c[iFacility] ? `Facility ${c[iFacility]}` : null,
        ].filter(Boolean).join(' · ') || null,
      });
    }
  }
  if (!naves.length) throw new Error('no se extrajo ninguna nave');
  return naves;
}

/**
 * SPRBUN — el portal N4 expone dos endpoints JSON publicos: 'proximas'
 * (anunciadas) y 'motonaves' (atracadas).
 */
async function leerSprbun() {
  const base = 'https://portaln4.sprbun.com/portal/externalapi/situacion-portuaria';
  const naves = [];

  const bloques = [
    { ruta: `${base}/proximas?size=200`, porDefecto: 'anunciado' },
    { ruta: `${base}/motonaves?size=200`, porDefecto: 'atracado' },
  ];

  for (const { ruta, porDefecto } of bloques) {
    const datos = await bajar(ruta, { json: true });
    const lista = Array.isArray(datos) ? datos : (datos?.content ?? []);
    for (const v of lista) {
      const nave = String(v.vesselName ?? '').trim();
      if (!nave) continue;

      const estadoN4 = String(v.estado ?? '').toUpperCase();
      const estado =
        estadoN4 === 'CREATED' ? 'anunciado'
        : /WORKING|ARRIVED|BERTHED|FONDEAD/.test(estadoN4) ? 'atracado'
        : /DEPART|SAILED|COMPLETE/.test(estadoN4) ? 'zarpado'
        : porDefecto;

      const lineas = Array.isArray(v.lines)
        // En 'lines' se mezclan siglas de linea con identificadores numericos.
        ? v.lines.filter((l) => /[a-z]/i.test(String(l)))
        : [];

      naves.push({
        f: 'sprbun',
        nave: nave.toUpperCase(),
        viaje: v.vesselId ? `ID ${v.vesselId}` : null,
        servicio: v.serviceId || null,
        linea: lineas.length ? lineas.join(', ') : null,
        estado,
        eta: utcABogota(v.eta),
        etb: null,
        etd: null,
        ata: null,
        atd: null,
        cutoff: utcABogota(v.dryCutoff),
        agencia: null,
        obs: v.cargueDescargue || null,
      });
    }
  }
  if (!naves.length) throw new Error('los endpoints no devolvieron naves');
  return naves;
}

// ---------------------------------------------------------------------------
// Filtrado y armado del JSON
// ---------------------------------------------------------------------------

function dentroDeVentana(nave) {
  if (!nave.eta) return false;
  if (RE_PRUEBA.test(nave.nave)) return false;

  const t = Date.parse(`${nave.eta}:00-05:00`);
  if (Number.isNaN(t)) return false;

  const ahora = Date.now();
  if (t > ahora + DIAS_ADELANTE * 864e5) return false;

  // Una nave atracada sigue siendo relevante por vieja que sea su ETA: hay
  // estadias largas de meses. El resto se recorta, porque los portales dejan
  // anuncios viejos sin depurar que ya no corresponden a ninguna recalada.
  if (nave.estado === 'atracado') return true;
  return t > ahora - DIAS_ATRAS * 864e5;
}

async function anteriorPorFuente() {
  try {
    const previo = JSON.parse(await readFile(SALIDA, 'utf8'));
    const mapa = new Map();
    for (const fuente of previo.fuentes ?? []) {
      mapa.set(fuente.id, {
        naves: (previo.naves ?? []).filter((n) => n.f === fuente.id),
        desde: fuente.datosDe ?? previo.generado ?? null,
      });
    }
    return mapa;
  } catch {
    return new Map();
  }
}

async function main() {
  const lectores = {
    antioquia: leerAntioquia,
    contecar: () => leerCartagena('CNR'),
    aguadulce: leerAguadulce,
    sprbun: leerSprbun,
  };

  const previo = await anteriorPorFuente();
  const generado = ahoraBogota();
  const fuentes = [];
  let naves = [];
  let fallos = 0;

  for (const terminal of TERMINALES) {
    const { id, nombre, zona, url, soloEnlace, mensaje } = terminal;

    if (soloEnlace) {
      fuentes.push({ id, nombre, zona, url, ok: false, soloEnlace: true, mensaje, naves: 0, datosDe: null });
      continue;
    }

    if (terminal.marcador) {
      fuentes.push({ id, nombre, zona, url, ok: false, marcador: true, mensaje, naves: 0, datosDe: null });
      continue;
    }

    try {
      const lista = await lectores[id]();
      const utiles = lista.filter(dentroDeVentana);
      naves = naves.concat(utiles);
      fuentes.push({ id, nombre, zona, url, ok: true, parcial: id === 'contecar', mensaje: null, naves: utiles.length, datosDe: generado });
      console.log(`OK    ${id.padEnd(10)} ${utiles.length} naves (de ${lista.length} filas)`);
    } catch (err) {
      fallos++;
      const guardado = previo.get(id);
      const heredadas = (guardado?.naves ?? []).filter(dentroDeVentana);
      naves = naves.concat(heredadas);
      fuentes.push({
        id, nombre, zona, url,
        ok: false,
        mensaje: String(err.message || err),
        naves: heredadas.length,
        datosDe: heredadas.length ? guardado.desde : null,
      });
      console.error(`FALLO ${id.padEnd(10)} ${err.message || err}` +
        (heredadas.length ? ` — se conservan ${heredadas.length} naves de ${guardado.desde}` : ''));
    }
  }

  // Deduplicar y ordenar por ETA.
  const vistos = new Set();
  naves = naves
    .filter((n) => {
      const clave = `${n.f}|${n.nave}|${n.eta}|${n.viaje ?? ''}`;
      if (vistos.has(clave)) return false;
      vistos.add(clave);
      return true;
    })
    .sort((a, b) => (a.eta < b.eta ? -1 : a.eta > b.eta ? 1 : a.nave.localeCompare(b.nave)));

  const salida = { generado, ventana: { diasAtras: DIAS_ATRAS, diasAdelante: DIAS_ADELANTE }, fuentes, naves };

  await mkdir(dirname(SALIDA), { recursive: true });
  await writeFile(SALIDA, `${JSON.stringify(salida, null, 1)}\n`, 'utf8');

  console.log(`\n${naves.length} naves en data/eta.json · ${fallos} fuente(s) con problemas`);

  // Solo se considera un fracaso si no quedo absolutamente nada que mostrar.
  if (!naves.length) {
    console.error('Ninguna fuente devolvió datos.');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
