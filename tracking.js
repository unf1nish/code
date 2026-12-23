const $ = id => document.getElementById(id);
const escapar = s => (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const enlace = (url, texto, clase) => /^https?:\/\//i.test(url || '')
  ? `<a class="${clase}" href="${escapar(url)}" target="_blank" rel="noopener noreferrer">${escapar(texto)}</a>` : '';

let aerolineas = [];

function pintar() {
  // El prefijo son los 3 primeros dígitos, así se puede pegar la guía completa.
  const prefijo = $('inputPrefijo').value.replace(/\D/g, '').slice(0, 3);
  if (!prefijo) {
    $('meta').textContent = '';
    $('results').innerHTML = '<div class="empty-state">Escribe el prefijo para buscar</div>';
    return;
  }
  const lista = aerolineas.filter(a => a.prefix.startsWith(prefijo));
  $('meta').textContent = lista.length ? `${lista.length} resultado${lista.length === 1 ? '' : 's'}` : 'Sin resultados';
  $('results').innerHTML = lista.map(a => {
    const nombre = enlace(a.tracking_url, a.aerolinea + ' ↗', 'airline') ||
      `<span>${escapar(a.aerolinea)}</span><span class="tag-city">Sin enlace de tracking</span>`;
    const otros = (a.tracking_alternativo || [])
      .map((url, i, todos) => enlace(url, 'Alternativo' + (todos.length > 1 ? ' ' + (i + 1) : ''), 'alt-link')).join(' ');
    return `<div class="row"><div class="desc">${nombre}${otros ? `<span class="tag-city">${otros}</span>` : ''}</div><div class="code">${escapar(a.prefix)}</div></div>`;
  }).join('') || '<div class="empty-state">No hay aerolíneas con ese prefijo</div>';
}

async function iniciar() {
  try {
    const res = await fetch('aerolineas_iata.json');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    aerolineas = await res.json();
  } catch (err) {
    console.error(err);
    $('results').innerHTML = '<div class="empty-state">No se pudo cargar la lista de aerolíneas.</div>';
    return;
  }
  $('inputPrefijo').addEventListener('input', pintar);
  pintar();
}

iniciar();
