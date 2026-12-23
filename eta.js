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
        <span class="tag-city">${escapar([b.puerto, b.estado, b.viaje && 'Viaje/UVI ' + b.viaje, b.linea, b.servicio].filter(Boolean).join(' · '))}</span>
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
  buques = Object.values(datos.fuentes).flatMap(f => f.buques);

  [...new Set(buques.map(b => b.puerto))].sort().forEach(p => $('selectPuerto').add(new Option(p, p)));

  $('fuentes').innerHTML = Object.entries(FUENTES).map(([clave, [nombre, url]]) => {
    const f = datos.fuentes[clave];
    const nota = clave === 'tcbuen' ? '' :
      !f || !f.actualizado ? 'sin datos' :
      (f.parcial ? 'lista incompleta, ' : f.error ? 'falló; datos del ' : 'actualizado ') + fecha(f.actualizado);
    return `<a class="source${f && f.error ? ' fail' : ''}" href="${escapar(url)}" target="_blank" rel="noopener">${nombre}${nota ? ` <span>${nota}</span>` : ''}</a>`;
  }).join('');

  if (!buques.length) {
    $('results').innerHTML = '<div class="empty-state">Aún no hay datos. Ejecuta el flujo “Actualizar ETA de buques” en la pestaña Actions de GitHub.</div>';
    return;
  }
  ['inputBuque', 'selectPuerto', 'selectEstado'].forEach(id => $(id).addEventListener('input', pintar));
  pintar();
}

iniciar();
