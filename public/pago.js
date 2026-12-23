        let orden = null;
        let metodoSeleccionado = 'Pago Móvil';

        window.addEventListener('DOMContentLoaded', async () => {
            const datosGuardados = sessionStorage.getItem('ordenNeonBit');
            if (!datosGuardados) {
                await nbModal('Sin orden activa', 'No hay ninguna orden activa. Seras llevado al inicio.');
                window.location.href = 'index.html';
                return;
            }

            orden = JSON.parse(datosGuardados);
            document.getElementById('pago-juego').textContent = orden.juego;
            document.getElementById('pago-jugador').textContent = `${orden.nickname} (${orden.playerId})`;
            document.getElementById('pago-paquete').textContent = `${orden.cantidad} × ${orden.paquete}`;
            document.getElementById('pago-total').textContent = `Bs. ${orden.totalBs}`;
        });

        function cambiarMetodo(metodo, boton) {
            document.querySelectorAll('.metodo-btn').forEach(b => b.classList.remove('activo'));
            boton.classList.add('activo');

            if (metodo === 'pagomovil') {
                metodoSeleccionado = 'Pago Móvil';
                document.getElementById('info-pagomovil').style.display = 'block';
                document.getElementById('info-binance').style.display = 'none';
            } else {
                metodoSeleccionado = 'Binance Pay';
                document.getElementById('info-pagomovil').style.display = 'none';
                document.getElementById('info-binance').style.display = 'block';
            }
        }

        async function copiarDatosJuntos(metodo, boton) {
    let textoACopiar = "";
    const montoActual = orden && orden.totalBs ? orden.totalBs : '0.00';

    if (metodo === 'pagomovil') {
        textoACopiar = `Banco: Venezolano de Credito (0104)\nTeléfono: 04246553002\nCédula: V33472546\nMonto: Bs. ${montoActual}`;
    } else {
        textoACopiar = `Binance Pay ID: 000000000\nCorreo: pagos@neonbit.com\nMoneda: USDT`;
    }

    try {
        await navigator.clipboard.writeText(textoACopiar);
    } catch (err) {
        const temp = document.createElement('textarea');
        temp.value = textoACopiar;
        document.body.appendChild(temp);
        temp.select();
        document.execCommand('copy');
        document.body.removeChild(temp);
    }

    if (boton) {
        const textoOriginal = boton.textContent;
        boton.textContent = "✅ ¡Datos copiados!";
        boton.classList.add('copiado-ok');

        setTimeout(() => {
            boton.textContent = textoOriginal;
            boton.classList.remove('copiado-ok');
        }, 2000);
    }
}

        function abrirModalConfirmacion() {
            document.getElementById('modal-confirmar').style.display = 'flex';
        }

        function cerrarModalConfirmacion() {
            document.getElementById('modal-confirmar').style.display = 'none';
        }

        function irAFormularioReporte() {
            orden.metodo = metodoSeleccionado;
            sessionStorage.setItem('ordenNeonBit', JSON.stringify(orden));
            window.location.href = 'reportar.html';
        }


        function volverABuy(e) {
        e.preventDefault();
            if (document.referrer && document.referrer.includes('buy')) {
                window.history.back();
                return;
        }
            const params = new URLSearchParams(window.location.search);
            const juego = params.get('game') || params.get('juego') || params.get('id') || sessionStorage.getItem('selectedGame') || '';
            window.location.href = juego ? `buy.html?game=${encodeURIComponent(juego)}` : 'buy.html';
        }



        function seleccionarMetodoPago(metodo) {
  const card = document.getElementById('cardDatosPago');
  const tabPm = document.getElementById('tabPagoMovil');
  const tabBn = document.getElementById('tabBinance');
  const panelPm = document.getElementById('panelPagoMovil');
  const panelBn = document.getElementById('panelBinance');

  if (metodo === 'binance') {
    card.classList.add('binance-mode');
    tabPm.className = 'nb-pay-tab';
    tabBn.className = 'nb-pay-tab active-binance';
    panelPm.style.display = 'none';
    panelBn.style.display = 'block';
  } else {
    card.classList.remove('binance-mode');
    tabPm.className = 'nb-pay-tab active-pm';
    tabBn.className = 'nb-pay-tab';
    panelPm.style.display = 'block';
    panelBn.style.display = 'none';
  }
}


function copiarCampo(texto, btn) {
  const confirmar = () => {
    if (!btn) return;
    const orig = btn.innerText;
    btn.innerText = '✓ ¡Copiado!';
    btn.style.background = 'rgba(16, 185, 129, 0.28)';
    btn.style.borderColor = '#10b981';
    setTimeout(() => {
      btn.innerText = orig;
      btn.style.background = '';
      btn.style.borderColor = '';
    }, 1600);
  };

  // 1. Intenta Clipboard API moderna (funciona en HTTPS / localhost)
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
    navigator.clipboard.writeText(texto).then(confirmar).catch(() => copiarRespaldo(texto, confirmar));
  } else {
    // 2. Respaldo compatible con móviles en HTTP / IP local
    copiarRespaldo(texto, confirmar);
  }
}

function copiarRespaldo(texto, callback) {
  const area = document.createElement('textarea');
  area.value = texto;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '50%';
  area.style.left = '50%';
  area.style.width = '1px';
  area.style.height = '1px';
  area.style.padding = '0';
  area.style.border = 'none';
  area.style.outline = 'none';
  area.style.boxShadow = 'none';
  area.style.background = 'transparent';
  area.style.fontSize = '16px'; // Evita zoom automático en iPhone
  document.body.appendChild(area);

  area.focus();
  area.select();
  area.setSelectionRange(0, area.value.length);

  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (e) {
    ok = false;
  }
  document.body.removeChild(area);

  if (ok) {
    if (callback) callback();
  } else {
    nbModal('Copiar los datos', texto, { tipo: 'info' });
  }
}



        function seleccionarMetodoPago(metodo) {
  const card = document.getElementById('cardDatosPago');
  const tabPm = document.getElementById('tabPagoMovil');
  const tabBn = document.getElementById('tabBinance');
  const panelPm = document.getElementById('panelPagoMovil');
  const panelBn = document.getElementById('panelBinance');

  if (metodo === 'binance') {
    card.classList.add('binance-mode');
    tabPm.className = 'nb-pay-tab';
    tabBn.className = 'nb-pay-tab active-binance';
    panelPm.style.display = 'none';
    panelBn.style.display = 'block';
  } else {
    card.classList.remove('binance-mode');
    tabPm.className = 'nb-pay-tab active-pm';
    tabBn.className = 'nb-pay-tab';
    panelPm.style.display = 'block';
    panelBn.style.display = 'none';
  }
}


function copiarCampo(texto, btn) {
  const confirmar = () => {
    if (!btn) return;
    const orig = btn.innerText;
    btn.innerText = '✓ ¡Copiado!';
    btn.style.background = 'rgba(16, 185, 129, 0.28)';
    btn.style.borderColor = '#10b981';
    setTimeout(() => {
      btn.innerText = orig;
      btn.style.background = '';
      btn.style.borderColor = '';
    }, 1600);
  };

  // 1. Intenta Clipboard API moderna (funciona en HTTPS / localhost)
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
    navigator.clipboard.writeText(texto).then(confirmar).catch(() => copiarRespaldo(texto, confirmar));
  } else {
    // 2. Respaldo compatible con móviles en HTTP / IP local
    copiarRespaldo(texto, confirmar);
  }
}

function copiarRespaldo(texto, callback) {
  const area = document.createElement('textarea');
  area.value = texto;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '50%';
  area.style.left = '50%';
  area.style.width = '1px';
  area.style.height = '1px';
  area.style.padding = '0';
  area.style.border = 'none';
  area.style.outline = 'none';
  area.style.boxShadow = 'none';
  area.style.background = 'transparent';
  area.style.fontSize = '16px'; // Evita zoom automático en iPhone
  document.body.appendChild(area);

  area.focus();
  area.select();
  area.setSelectionRange(0, area.value.length);

  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (e) {
    ok = false;
  }
  document.body.removeChild(area);

  if (ok) {
    if (callback) callback();
  } else {
    nbModal('Copiar los datos', texto, { tipo: 'info' });
  }
}

        function seleccionarMetodoPago(metodo) {
  const card = document.getElementById('cardDatosPago');
  const tabPm = document.getElementById('tabPagoMovil');
  const tabBn = document.getElementById('tabBinance');
  const panelPm = document.getElementById('panelPagoMovil');
  const panelBn = document.getElementById('panelBinance');

  if (metodo === 'binance') {
    card.classList.add('binance-mode');
    tabPm.className = 'nb-pay-tab';
    tabBn.className = 'nb-pay-tab active-binance';
    panelPm.style.display = 'none';
    panelBn.style.display = 'block';
  } else {
    card.classList.remove('binance-mode');
    tabPm.className = 'nb-pay-tab active-pm';
    tabBn.className = 'nb-pay-tab';
    panelPm.style.display = 'block';
    panelBn.style.display = 'none';
  }
}


function copiarCampo(texto, btn) {
  const confirmar = () => {
    if (!btn) return;
    const orig = btn.innerText;
    btn.innerText = '✓ ¡Copiado!';
    btn.style.background = 'rgba(16, 185, 129, 0.28)';
    btn.style.borderColor = '#10b981';
    setTimeout(() => {
      btn.innerText = orig;
      btn.style.background = '';
      btn.style.borderColor = '';
    }, 1600);
  };

  // 1. Intenta Clipboard API moderna (funciona en HTTPS / localhost)
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
    navigator.clipboard.writeText(texto).then(confirmar).catch(() => copiarRespaldo(texto, confirmar));
  } else {
    // 2. Respaldo compatible con móviles en HTTP / IP local
    copiarRespaldo(texto, confirmar);
  }
}

function copiarRespaldo(texto, callback) {
  const area = document.createElement('textarea');
  area.value = texto;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '50%';
  area.style.left = '50%';
  area.style.width = '1px';
  area.style.height = '1px';
  area.style.padding = '0';
  area.style.border = 'none';
  area.style.outline = 'none';
  area.style.boxShadow = 'none';
  area.style.background = 'transparent';
  area.style.fontSize = '16px'; // Evita zoom automático en iPhone
  document.body.appendChild(area);

  area.focus();
  area.select();
  area.setSelectionRange(0, area.value.length);

  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (e) {
    ok = false;
  }
  document.body.removeChild(area);

  if (ok) {
    if (callback) callback();
  } else {
    nbModal('Copiar los datos', texto, { tipo: 'info' });
  }
}

function copiarTodoPagoMovil(btn) {
  const montoActual = (typeof orden !== 'undefined' && orden && orden.totalBs)
    ? orden.totalBs
    : (document.getElementById('pago-total')?.textContent || '').replace(/^bs\.?\s*/i, '').trim();

  const lineaMonto = montoActual ? `\nMonto: Bs. ${montoActual}` : '';
  const texto = `Banco: Venezolano de Crédito (0104)\nTeléfono: 04246553002\nCédula: V-33472546${lineaMonto}`;

  copiarCampo(texto, btn);
}
