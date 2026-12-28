/* Buscador de llegada de buques (ETA).
   Lee data/eta.json, que genera scripts/fetch-eta.mjs desde GitHub Actions. */

const ESTADOS = {
  anunciado:  { texto: 'Anunciada',  clase: 'b-anunciado' },
  confirmado: { texto: 'Confirmada', clase: 'b-confirmado' },
  atracado:   { texto: 'Atracada',   clase: 'b-atracado' },
  zarpado:    { texto: 'Zarpada',    clase: 'b-zarpado' },
  cancelado:  { texto: 'Cancelada',  clase: 'b-cancelado' },
};

const CLAVE = 'eta-cartagena-v2';
const TERMINALES_CARTAGENA = ['contecar', 'sprc'];

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/* Etiqueta corta de cada terminal: el nombre completo se queda en el selector
   y en la tira de fuentes, donde sí hay sitio. */
const CORTO = {
  antioquia: 'Antioquia',
  contecar: 'Contecar',
  sprc: 'SPRC',
  aguadulce: 'Aguadulce',
  sprbun: 'SPRBUN',
  tcbuen: 'TCBUEN',
};

function normalizar(str) {
  return (str || '').toString().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function escapeHtml(str) {
  return (str == null ? '' : String(str))
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** 'YYYY-MM-DDTHH:MM' (hora de Colombia) -> milisegundos. */
function aMilis(iso) {
  if (!iso) return null;
  const t = Date.parse(`${iso}:00-05:00`);
  return Number.isNaN(t) ? null : t;
}

/** 'YYYY-MM-DDTHH:MM' -> '28 dic · 15:30' */
function formatear(iso) {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(iso);
  if (!m) return iso;
  const [, anio, mes, dia, hh, mi] = m;
  const esteAnio = new Date().getFullYear();
  const sufijo = Number(anio) === esteAnio ? '' : ` ${anio.slice(2)}`;
  return `${dia} ${MESES[Number(mes) - 1]}${sufijo} · ${hh}:${mi}`;
}

/** Formato compacto para las columnas secundarias: '28/12 15:30'. */
function formatearCorto(iso) {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(iso);
  return m ? `${m[3]}/${m[2]} ${m[4]}:${m[5]}` : iso;
}

/** Reloj relativo: 'en 3 h', 'en 2 d', 'hace 5 h'. */
function relativo(ms) {
  if (ms == null) return '';
  const dif = ms - Date.now();
  const abs = Math.abs(dif);
  const horas = Math.round(abs / 36e5);
  const txt = horas < 1 ? 'menos de 1 h'
    : horas < 48 ? `${horas} h`
    : `${Math.round(abs / 864e5)} d`;
  return dif >= 0 ? `en ${txt}` : `hace ${txt}`;
}

/** Urgencia de una ETA, para colorear la celda. */
function urgencia(ms) {
  if (ms == null) return '';
  const dif = ms - Date.now();
  if (dif < 0) return 'eta-pasada';
  if (dif < 24 * 36e5) return 'eta-inminente';
  if (dif < 72 * 36e5) return 'eta-cercana';
  return '';
}

// Este código NO corre en esta página: va dentro del marcador y se ejecuta en el sitio de
// Cartagena, con tu navegador. Lee las mismas páginas que verías pulsando "siguiente".
async function leerCartagena(destino) {
  if (location.hostname !== 'online.puertocartagena.com') {
    if (confirm('Primero hay que abrir la página de Cartagena. ¿Ir ahora? Allí vuelve a pulsar el marcador.'))
      location.href = 'https://online.puertocartagena.com/SPRCOnLine/EstPort.nsf/portuario?openagent&L=S&i=0&tip=2&O=E&ter=CNR';
    return;
  }
  const aviso = document.createElement('div');
  aviso.style.cssText = 'position:fixed;top:0;left:0;right:0;padding:12px;background:#fbbf24;color:#000;font:14px sans-serif;text-align:center';
  document.body.appendChild(aviso);
  try {
    const datos = {};
    for (const [clave, ter] of [['contecar', 'CNR'], ['sprc', 'SPC']]) {
      datos[clave] = [];
      let inicio = 0, siguiente = 21;
      for (let n = 0; n < 15; n++) {
        aviso.textContent = `Leyendo ${clave.toUpperCase()}, página ${n + 1}…`;
        const res = await fetch(`/SPRCOnLine/EstPort.nsf/portuario?openagent&L=S&i=${inicio}&tip=2&O=E&ter=${ter}`);
        if (!res.ok) throw new Error('el sitio respondió ' + res.status);
        const html = new TextDecoder('windows-1252').decode(await res.arrayBuffer());
        const tabla = new DOMParser().parseFromString(html, 'text/html').querySelector('table.tbSumm');
        if (!tabla) throw new Error('no apareció la tabla de naves');
        const filas = [...tabla.rows].slice(1).map(f => [...f.cells].map(c => c.textContent.trim()));
        datos[clave].push(...filas.filter(f => f.length === 5));
        if (!html.includes(`i=${siguiente}&tip=2`)) break;
        inicio = siguiente; siguiente += 20;
        await new Promise(r => setTimeout(r, 1000));
      }
    }
    location.href = destino + '#cartagena=' + encodeURIComponent(JSON.stringify(datos));
  } catch (e) {
    aviso.textContent = 'No se pudo leer Cartagena: ' + e.message;
  }
}

// Hora de Colombia como 'YYYY-MM-DDTHH:MM', desplazada las horas que se pidan.
function ahoraColombia(horas = 0) {
  return new Date(Date.now() + (horas - 5) * 3600e3).toISOString().slice(0, 16);
}

// '23/12/2026 13:00' -> '2026-12-23T13:00'
function aIso(texto) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}:\d{2})/.exec(texto || '');
  return m ? `${m[3]}-${m[2]}-${m[1]}T${m[4]}` : null;
}

function guardadoCartagena() {
  try { return JSON.parse(localStorage.getItem(CLAVE)) || {}; } catch (e) { return {}; }
}

// Recibe los datos que manda el marcador y los guarda en este navegador.
function recibirCartagena() {
  if (!location.hash.startsWith('#cartagena=')) return null;
  const crudo = location.hash.slice('#cartagena='.length);
  history.replaceState(null, '', location.pathname);
  try {
    const entrada = JSON.parse(decodeURIComponent(crudo));
    const datos = guardadoCartagena();
    let total = 0;
    for (const id of TERMINALES_CARTAGENA) {
      const naves = (entrada[id] || []).map(([uvi, nave, eta, etd, agencia]) => ({
        f: id, nave: String(nave).toUpperCase(), viaje: `UVI ${uvi}`, servicio: null, linea: null,
        estado: 'anunciado', eta: aIso(eta), etb: null, etd: aIso(etd), cutoff: null,
        agencia: String(agencia), obs: null,
      })).filter((n) => n.nave && n.eta);
      if (naves.length) datos[id] = { actualizado: ahoraColombia(), naves };
      total += naves.length;
    }
    if (!total || !confirm(`¿Guardar ${total} buques de Cartagena en este navegador?`)) return null;
    try { localStorage.setItem(CLAVE, JSON.stringify(datos)); } catch (e) { console.warn(e); }
    return datos;
  } catch (e) {
    alert('No se pudieron leer los datos de Cartagena.');
    return null;
  }
}

function prepararMarcador() {
  const marcador = document.getElementById('marcador');
  marcador.href = 'javascript:' + encodeURIComponent(
    `(${leerCartagena})(${JSON.stringify(location.origin + location.pathname)})`);
  marcador.addEventListener('click', (e) => {
    e.preventDefault();
    alert('Arrastra este botón a tu barra de marcadores (Ctrl+Shift+B la muestra). Luego abre la página de Cartagena y púlsalo allí.');
  });
}

async function init() {
  const footNote = document.getElementById('footNote');
  const etaEmpty = document.getElementById('etaEmpty');
  const etaTable = document.getElementById('etaTable');

  let DATOS;
  try {
    const res = await fetch('data/eta.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    DATOS = await res.json();
  } catch (err) {
    etaTable.hidden = true;
    etaEmpty.innerHTML = 'No se pudo cargar <code>data/eta.json</code>.<br>' +
      'Si abriste el archivo con doble clic, ábrelo desde un servidor local o desde GitHub Pages. ' +
      'Si acabas de publicar el sitio, ejecuta el workflow <em>Actualizar ETA de buques</em> para generarlo.';
    document.getElementById('actualizado').textContent = 'Sin datos';
    console.error(err);
    return;
  }

  let naves = Array.isArray(DATOS.naves) ? DATOS.naves : [];
  const fuentes = Array.isArray(DATOS.fuentes) ? DATOS.fuentes : [];

  // Lo cargado con el marcador (lista completa) reemplaza lo del robot si tiene menos de 2 días.
  const propios = recibirCartagena() || guardadoCartagena();
  const limite = ahoraColombia(-48);
  for (const id of TERMINALES_CARTAGENA) {
    const propio = propios[id];
    const fuente = fuentes.find((f) => f.id === id);
    if (!fuente || !Array.isArray(propio?.naves) || !(propio.actualizado >= limite)) continue;
    naves = naves.filter((n) => n.f !== id).concat(propio.naves);
    Object.assign(fuente, {
      ok: true, propio: true, parcial: false, marcador: false,
      mensaje: null, naves: propio.naves.length, datosDe: propio.actualizado,
    });
  }
  const porId = new Map(fuentes.map((f) => [f.id, f]));

  // Cada nave guarda su ETA en milisegundos y un texto plano para buscar.
  for (const n of naves) {
    n._eta = aMilis(n.eta);
    n._buscar = normalizar([n.nave, n.viaje, n.servicio, n.linea, n.agencia, n.obs].filter(Boolean).join(' '));
    n._terminal = porId.get(n.f)?.nombre ?? n.f;
  }

  // ---- Cabecera ----
  const generado = DATOS.generado ? Date.parse(DATOS.generado) : null;
  document.getElementById('actualizado').textContent = generado
    ? `Actualizado ${relativo(generado)} · ${formatear(DATOS.generado.slice(0, 16))}`
    : 'Sin fecha de actualización';

  document.getElementById('statNaves').textContent = naves.length;
  document.getElementById('stat48').textContent = naves.filter((n) => {
    const d = n._eta == null ? null : n._eta - Date.now();
    return d != null && d >= 0 && d < 48 * 36e5;
  }).length;
  document.getElementById('statTerminales').textContent = fuentes.filter((f) => f.ok).length;

  // ---- Selector de terminales ----
  const selTerminal = document.getElementById('selTerminal');
  for (const f of fuentes) {
    if (f.soloEnlace) continue;
    const opt = document.createElement('option');
    opt.value = f.id;
    opt.textContent = `${f.nombre} (${f.zona})`;
    selTerminal.appendChild(opt);
  }

  // ---- Estado de las fuentes ----
  document.getElementById('fuentes').innerHTML = fuentes.map((f) => {
    const estado = f.soloEnlace || f.marcador ? 'src-enlace' : f.parcial ? 'src-parcial' : f.ok ? 'src-ok' : 'src-falla';
    const cuantas = `${f.naves} nave${f.naves === 1 ? '' : 's'}`;
    const cuando = formatear((f.datosDe || '').slice(0, 16));
    const detalle = f.soloEnlace ? 'solo consulta directa'
      : f.marcador ? 'usa el marcador'
      : f.propio ? `${cuantas} · cargadas por ti ${cuando}`
      : f.parcial && f.ok ? `${cuantas} · lista incompleta`
      : f.ok ? cuantas
      : f.naves ? `sin conexión · ${cuantas} del ${cuando}`
      : 'sin datos';
    return `
      <a class="src-chip ${estado}" href="${escapeHtml(f.url)}" target="_blank" rel="noopener noreferrer"
         ${f.mensaje ? `title="${escapeHtml(f.mensaje)}"` : ''}>
        <span class="src-dot"></span>
        <span class="src-name">${escapeHtml(f.nombre)}</span>
        <span class="src-meta">${escapeHtml(detalle)}</span>
      </a>`;
  }).join('');

  // ---- Búsqueda, filtros y orden ----
  const inputNave = document.getElementById('inputNave');
  const selEstado = document.getElementById('selEstado');
  const selVentana = document.getElementById('selVentana');
  const etaBody = document.getElementById('etaBody');
  const metaEta = document.getElementById('metaEta');

  let orden = { campo: 'eta', asc: true };

  function filtradas() {
    const q = normalizar(inputNave.value);
    const terminal = selTerminal.value;
    const estado = selEstado.value;
    const dias = Number(selVentana.value);

    // La ventana va de "ahora" hacia adelante: lo que interesa es la llegada
    // que viene, no el historico. Se deja un margen de 48 h hacia atras para
    // que una nave que acaba de llegar no desaparezca de la lista.
    const desde = dias ? Date.now() - 2 * 864e5 : null;
    const hasta = dias ? Date.now() + dias * 864e5 : null;

    return naves.filter((n) => {
      if (q && !n._buscar.includes(q)) return false;
      if (terminal !== 'TODAS' && n.f !== terminal) return false;
      if (estado !== 'TODOS' && n.estado !== estado) return false;
      // Una nave atracada se muestra siempre: sigue en puerto ahora mismo.
      if (hasta && n.estado !== 'atracado' && n._eta != null && (n._eta > hasta || n._eta < desde)) return false;
      return true;
    });
  }

  function ordenar(lista) {
    const { campo, asc } = orden;
    const signo = asc ? 1 : -1;
    return lista.slice().sort((a, b) => {
      let x, y;
      if (campo === 'eta') { x = a._eta ?? Infinity; y = b._eta ?? Infinity; }
      else if (campo === 'f') { x = a._terminal; y = b._terminal; }
      else { x = a[campo] ?? ''; y = b[campo] ?? ''; }
      if (x < y) return -1 * signo;
      if (x > y) return 1 * signo;
      // A igualdad, la ETA manda: es la columna que de verdad interesa.
      return (a._eta ?? Infinity) - (b._eta ?? Infinity);
    });
  }

  function celda(iso) {
    if (!iso) return '<td class="num-col vacio">—</td>';
    return `<td class="num-col" title="${escapeHtml(formatear(iso))}">${escapeHtml(formatearCorto(iso))}</td>`;
  }

  function render() {
    const lista = ordenar(filtradas());

    metaEta.textContent = lista.length === 0
      ? 'Sin resultados'
      : `${lista.length} nave${lista.length === 1 ? '' : 's'} de ${naves.length}`;

    if (lista.length === 0) {
      etaTable.hidden = true;
      etaEmpty.hidden = false;
      etaEmpty.textContent = naves.length
        ? 'Ninguna nave coincide con el filtro'
        : 'No hay itinerarios cargados todavía';
      return;
    }

    etaTable.hidden = false;
    etaEmpty.hidden = true;

    etaBody.innerHTML = lista.map((n) => {
      const est = n.estado === 'otro'
        ? { texto: `Código ${n.codigo}`, clase: 'b-zarpado' }
        : ESTADOS[n.estado] ?? { texto: n.estado ?? '—', clase: '' };
      const detalle = [n.viaje, n.servicio, n.linea].filter(Boolean).join(' · ');
      return `
        <tr>
          <td class="c-nave">
            ${escapeHtml(n.nave)}
            ${detalle ? `<span class="c-detalle">${escapeHtml(detalle)}</span>` : ''}
          </td>
          <td><span class="tag-term t-${escapeHtml(n.f)}">${escapeHtml(CORTO[n.f] ?? n.f)}</span></td>
          <td><span class="badge ${est.clase}">${escapeHtml(est.texto)}</span></td>
          <td class="num-col c-eta ${urgencia(n._eta)}">
            ${escapeHtml(formatear(n.eta))}
            <span class="c-rel">${escapeHtml(relativo(n._eta))}</span>
          </td>
          ${celda(n.etb)}
          ${celda(n.etd)}
          ${celda(n.cutoff)}
          <td class="c-sec" title="${escapeHtml(n.agencia || '')}">${escapeHtml(n.agencia || '—')}</td>
        </tr>`;
    }).join('');
  }

  // Encabezados ordenables.
  for (const th of document.querySelectorAll('.th-sort')) {
    th.addEventListener('click', () => {
      const campo = th.dataset.sort;
      orden = { campo, asc: orden.campo === campo ? !orden.asc : true };
      for (const otro of document.querySelectorAll('.th-sort')) {
        otro.classList.remove('sort-asc', 'sort-desc');
      }
      th.classList.add(orden.asc ? 'sort-asc' : 'sort-desc');
      render();
    });
  }
  document.querySelector('.th-sort[data-sort="eta"]').classList.add('sort-asc');

  inputNave.addEventListener('input', render);
  selTerminal.addEventListener('change', render);
  selEstado.addEventListener('change', render);
  selVentana.addEventListener('change', render);

  document.getElementById('leyenda').innerHTML =
    '<span class="lg lg-inminente">próximas 24 h</span>' +
    '<span class="lg lg-cercana">72 h</span>';

  const conProblema = fuentes.filter((f) => !f.ok && !f.soloEnlace && !f.marcador);
  if (conProblema.length) {
    footNote.textContent = `Última consulta con problemas en: ${conProblema.map((f) => f.nombre).join(', ')}`;
  }

  render();
}

// Si el marcador vuelve a una pestaña que ya estaba aquí, se recarga para leer los datos.
addEventListener('hashchange', () => { if (location.hash.startsWith('#cartagena=')) location.reload(); });
prepararMarcador();
init();
