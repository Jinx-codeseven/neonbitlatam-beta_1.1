const TU_WHATSAPP = '573241237837';
let orden = null;

window.addEventListener('DOMContentLoaded', async () => {
    const datosGuardados = sessionStorage.getItem('ordenNeonBit');

    if (!datosGuardados) {
        await nbModal('Sin orden activa', 'No hay ninguna orden activa. Seras llevado al inicio.');
        window.location.href = 'index.html';
        return;
    }

    orden = JSON.parse(datosGuardados);
    document.getElementById('esp-ref').textContent = '#' + (orden.referencia || '—') + ' (' + (orden.metodo || 'Pago Móvil') + ')';
    document.getElementById('esp-juego').textContent = orden.juego;
    document.getElementById('esp-jugador').textContent = orden.nickname + ' (' + orden.playerId + ')';
    document.getElementById('esp-paquete').textContent = orden.cantidad + ' × ' + orden.paquete;
    document.getElementById('esp-total').textContent = 'Bs. ' + orden.totalBs;

    configurarBotonEstado('pendiente');

    consultarEstadoOrden();
    setInterval(consultarEstadoOrden, 4000);
});

function configurarBotonEstado(estado) {
    const btn = document.querySelector('.btn-whatsapp');
    if (!btn) return;

    if (estado === 'pendiente') {
        btn.disabled = true;
        btn.classList.add('estado-esperando');
        btn.innerHTML = '<span class="mini-spinner-btn"></span><span>Verificando pago, por favor espera...</span>';
    } else if (estado === 'rechazada') {
        btn.disabled = false;
        btn.style.display = 'block';
        btn.classList.remove('estado-esperando');
        btn.innerHTML = '📲 Contactar soporte por WhatsApp';
    } else if (estado === 'completada') {
        btn.style.display = 'none';
    }
}

function formatearFechaVenezuela(fechaIso) {
    const f = fechaIso ? new Date(fechaIso) : new Date();
    if (isNaN(f.getTime())) return fechaIso;
    return f.toLocaleString('es-VE', {
        timeZone: 'America/Caracas',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
    });
}

async function consultarEstadoOrden() {
    if (!orden || !orden.ordenId) return;

    try {
        const resp = await fetch('/api/ordenes/' + orden.ordenId + '/estado');
        const data = await resp.json();
        if (!data.exito) return;

        const card = document.getElementById('status-card');
        const titulo = document.getElementById('titulo-estado');
        const subtitulo = document.getElementById('subtitulo-estado');
        const badge = document.getElementById('tiempo-badge');
        const icono = document.querySelector('.loader-icon');

        if (data.estado === 'completada') {
            configurarBotonEstado('completada');

            if (card) {
                card.classList.remove('estado-rechazada');
                card.classList.add('estado-completada');
            }
            if (titulo) {
                titulo.textContent = '✅ ¡Recarga Enviada!';
                titulo.classList.remove('titulo-rechazada');
                titulo.classList.add('titulo-completada');
            }
            if (subtitulo) {
                subtitulo.textContent = 'Tu pago fue verificado con éxito y los diamantes ya fueron enviados a tu cuenta.';
            }
            if (badge) {
                badge.textContent = '🎉 Orden #' + orden.ordenId + ' Completada';
                badge.classList.remove('badge-rechazada');
                badge.classList.add('badge-completada');
            }
            if (icono) icono.textContent = '💎';

            // Mostrar fecha y hora exacta de aprobación
            const slotFecha = document.getElementById('slot-fecha');
            const espFecha = document.getElementById('esp-fecha');
            if (slotFecha && espFecha) {
                if (!orden.fechaAprobada) {
                    const origenFecha = data.fechaAprobacion || data.updated_at || new Date().toISOString();
                    orden.fechaAprobada = formatearFechaVenezuela(origenFecha);
                    sessionStorage.setItem('ordenNeonBit', JSON.stringify(orden));
                }
                espFecha.textContent = orden.fechaAprobada;
                slotFecha.style.display = 'flex';
            }

            document.querySelectorAll('.paso').forEach(p => {
                p.classList.remove('activo', 'rechazado');
                p.classList.add('completado');
            });
        } else if (data.estado === 'rechazada') {
            configurarBotonEstado('rechazada');

            if (card) {
                card.classList.remove('estado-completada');
                card.classList.add('estado-rechazada');
            }
            if (titulo) {
                titulo.textContent = '❌ Pago Rechazado';
                titulo.classList.remove('titulo-completada');
                titulo.classList.add('titulo-rechazada');
            }
            if (subtitulo) {
                subtitulo.innerHTML = '<span class="motivo-rechazo-texto">Motivo: ' + (data.motivoRechazo || 'No pudimos verificar tu transferencia.') + '</span>Si crees que es un error, escríbenos por WhatsApp con tu comprobante.';
            }
            if (badge) {
                badge.textContent = '⚠️ Orden #' + orden.ordenId + ' Rechazada';
                badge.classList.remove('badge-completada');
                badge.classList.add('badge-rechazada');
            }
            if (icono) icono.textContent = '❌';

            const paso2 = document.getElementById('paso-2');
            if (paso2) {
                paso2.classList.remove('activo', 'completado');
                paso2.classList.add('rechazado');
                const span = paso2.querySelector('span');
                if (span) span.textContent = '❌ Verificación rechazada';
            }
        }
    } catch (e) {}
}

function abrirWhatsAppSoporte() {
    if (!orden) return;

    const mensaje = '¡Hola NeonBit! Necesito ayuda con mi Orden %23' + (orden.ordenId || '') + ':%0A%0A' +
        '🎮 *Juego:* ' + orden.juego + '%0A' +
        '👤 *Jugador:* ' + orden.nickname + ' (' + orden.playerId + ')%0A' +
        '💎 *Paquete:* ' + orden.cantidad + ' x ' + orden.paquete + '%0A' +
        '💰 *Monto:* Bs. ' + orden.totalBs + '%0A' +
        '🧾 *Referencia:* ' + (orden.referencia || '');

    const enlaceWS = ['https:/', '/api.', 'whatsapp.', 'com/send?phone=', TU_WHATSAPP, '&text=', mensaje].join('');
    window.open(enlaceWS, '_blank');
}
