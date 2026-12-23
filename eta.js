// Enlaces oficiales de cada fuente. TCBUEN no se recolecta: su sitio bloquea consultas automáticas.
const FUENTES = {
  antioquia: ['Puerto Antioquia', 'https://www.puertoantioquia.com.co/en/situacion'],
  contecar:  ['Contecar', 'https://online.puertocartagena.com/SPRCOnLine/EstPort.nsf/portuario?openagent&L=S&i=0&tip=2&O=E&ter=CNR'],
  sprc:      ['SPRC', 'https://online.puertocartagena.com/SPRCOnLine/EstPort.nsf/portuario?openagent&L=S&i=0&tip=2&O=E&ter=SPC'],
  aguadulce: ['Aguadulce', 'https://www.puertoaguadulce.com/programacion-de-buques/'],
  sprbun:    ['SPRBUN', 'http://portaln4.sprbun.com/portal/#/situacion-portuaria/muelle'],
  tcbuen:    ['TCBUEN (consultar en APM Terminals)', 'https://www.apmterminals.com/track-and-trace/vessel-schedule?terminal=COBUN'],
};
const MAX = 200;
// Letras que Aguadulce publica sin explicar; se muestran como tales.
const nombreEstado = e => /^[A-Z]$/.test(e) ? `Código ${e} del puerto` : e;
// Una ETA a más de un año suele ser un error de digitación del puerto.
const dudosa = iso => Date.parse(iso) - Date.now() > 365 * 86400e3 ? ' · fecha dudosa en la fuente' : '';
const CLAVE = 'eta-cartagena';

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

// '23/12/2026 13:00' -> '2026-12-23T13:00'
function aIso(texto) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}:\d{2})/.exec(texto || '');
  return m ? `${m[3]}-${m[2]}-${m[1]}T${m[4]}` : null;
}

// Recibe los datos que manda el marcador y los guarda en este navegador.
function recibirCartagena() {
  if (!location.hash.startsWith('#cartagena=')) return null;
  const crudo = location.hash.slice('#cartagena='.length);
  history.replaceState(null, '', location.pathname);
  try {
    const entrada = JSON.parse(decodeURIComponent(crudo));
    const actualizado = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 16);
    const fuentes = {};
    for (const [clave, puerto] of [['contecar', 'Cartagena - Contecar'], ['sprc', 'Cartagena - SPRC']]) {
      const buques = entrada[clave].map(([uvi, nave, eta, etd, agencia]) => ({
        puerto, buque: String(nave), eta: aIso(eta), etd: aIso(etd), estado: 'Anunciado',
        viaje: String(uvi), linea: String(agencia), servicio: '',
      })).filter(b => b.buque && b.eta);
      if (buques.length) fuentes[clave] = { actualizado, error: null, propio: true, buques };
    }
    const total = Object.values(fuentes).reduce((n, f) => n + f.buques.length, 0);
    if (!total || !confirm(`¿Guardar ${total} buques de Cartagena en este navegador?`)) return null;
    try { localStorage.setItem(CLAVE, JSON.stringify(fuentes)); } catch (e) { console.warn(e); }
    return fuentes;
  } catch (e) {
    alert('No se pudieron leer los datos de Cartagena.');
    return null;
  }
}
const $ = id => document.getElementById(id);
const normalizar = s => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const escapar = s => (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fecha = iso => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)} ${iso.slice(11, 16)}` : '—';
// "Hoy" en Colombia (UTC-5), sin importar la zona horaria del equipo.
const hoy = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);

let buques = [];

function pintar() {
  const q = normalizar($('inputBuque').value);
  const puerto = $('selectPuerto').value;
  const soloProximos = $('selectEstado').value === 'proximos';
  const lista = buques.filter(b =>
    (!puerto || b.puerto === puerto) &&
    (!soloProximos || (['Anunciado', 'Confirmado'].includes(b.estado) && b.eta.slice(0, 10) >= hoy())) &&
    (!q || normalizar(`${b.buque} ${b.viaje} ${b.linea} ${b.servicio}`).includes(q))
  ).sort((a, b) => a.eta.localeCompare(b.eta));

  $('meta').textContent = `${lista.length} resultado${lista.length === 1 ? '' : 's'}` +
    (lista.length > MAX ? ` · mostrando ${MAX}` : '');
  $('results').innerHTML = lista.slice(0, MAX).map(b => `
    <div class="row">
      <div class="desc">
        <strong>${escapar(b.buque)}</strong>
        <span class="tag-city">${escapar([b.puerto, nombreEstado(b.estado), b.viaje && 'Viaje/UVI ' + b.viaje, b.linea, b.servicio].filter(Boolean).join(' · ') + dudosa(b.eta))}</span>
      </div>
      <div class="dates">
        <div class="code">ETA ${fecha(b.eta)}</div>
        ${b.etd ? `<span class="etd">ETD ${fecha(b.etd)}</span>` : ''}
      </div>
    </div>`).join('') ||
    '<div class="empty-state">Sin coincidencias. Prueba “Todos los estados” o revisa la fuente oficial.</div>';
}

async function iniciar() {
  let datos = { fuentes: {} };
  try {
    const res = await fetch('eta.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    datos = await res.json();
  } catch (err) {
    console.error(err);
  }
  let propios = recibirCartagena();
  if (!propios) {
    try { propios = JSON.parse(localStorage.getItem(CLAVE)); } catch (e) { console.warn(e); }
  }
  // Lo cargado desde tu navegador (lista completa) reemplaza lo del robot si es de los últimos 2 días.
  const limite = new Date(Date.now() - 53 * 3600e3).toISOString().slice(0, 16);
  for (const [clave, f] of Object.entries(propios || {})) {
    if (f.actualizado >= limite) datos.fuentes[clave] = f;
  }
  buques = Object.values(datos.fuentes).flatMap(f => f.buques);

  [...new Set(buques.map(b => b.puerto))].sort().forEach(p => $('selectPuerto').add(new Option(p, p)));

  $('fuentes').innerHTML = Object.entries(FUENTES).map(([clave, [nombre, url]]) => {
    const f = datos.fuentes[clave];
    const nota = clave === 'tcbuen' ? '' :
      !f || !f.actualizado ? 'sin datos' :
      (f.propio ? 'cargado por ti ' : f.parcial ? 'lista incompleta, ' : f.error ? 'falló; datos del ' : 'actualizado ') + fecha(f.actualizado);
    return `<a class="source${f && f.error ? ' fail' : ''}" href="${escapar(url)}" target="_blank" rel="noopener">${nombre}${nota ? ` <span>${nota}</span>` : ''}</a>`;
  }).join('');

  if (!buques.length) {
    $('results').innerHTML = '<div class="empty-state">Aún no hay datos. Ejecuta el flujo “Actualizar ETA de buques” en la pestaña Actions de GitHub.</div>';
    return;
  }
  ['inputBuque', 'selectPuerto', 'selectEstado'].forEach(id => $(id).addEventListener('input', pintar));
  pintar();
}

const marcador = $('marcador');
marcador.href = 'javascript:' + encodeURIComponent(
  `(${leerCartagena})(${JSON.stringify(location.origin + location.pathname)})`);
marcador.addEventListener('click', e => {
  e.preventDefault();
  alert('Arrastra este botón a tu barra de marcadores (Ctrl+Shift+B la muestra). Luego abre la página de Cartagena y púlsalo allí.');
});
// Si el marcador navega a una pestaña que ya estaba en esta página, se recarga para leer los datos.
addEventListener('hashchange', () => { if (location.hash.startsWith('#cartagena=')) location.reload(); });

iniciar();
