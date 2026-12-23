// ============================================================
// NEONBIT - REPORTAR PAGO CON IA AUTOMÁTICA (reportar.js)
// ============================================================

let captureBase64 = '';
let captureMimeType = '';
let iaValidado = false;
let datosIACompletos = null;
let ordenActual = null;

function obtenerOrdenGuardada() {
    const claves = [
        'neonbit_orden_pendiente',
        'neonbit_orden',
        'orden_neonbit',
        'ordenPendiente',
        'neonbit_pedido',
        'pedidoNeonBit',
        'datosCompra'
    ];

    for (const k of claves) {
        const raw = sessionStorage.getItem(k) || localStorage.getItem(k);
        if (raw) {
            try {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') return parsed;
            } catch (_) {}
        }
    }

    for (const storage of [sessionStorage, localStorage]) {
        for (let i = 0; i < storage.length; i++) {
            const key = storage.key(i);
            if (/orden|pedido|compra|pago|recarga/i.test(key || '')) {
                try {
                    const parsed = JSON.parse(storage.getItem(key));
                    if (parsed && (parsed.playerId || parsed.idJugador || parsed.paquete || parsed.productoNombre || parsed.totalBs)) {
                        return parsed;
                    }
                } catch (_) {}
            }
        }
    }

    const params = new URLSearchParams(window.location.search);
    if (params.get('playerId') || params.get('paquete') || params.get('totalBs')) {
        return {
            juego: params.get('juego') || 'Free Fire',
            paquete: params.get('paquete') || '',
            productId: params.get('productId') || '',
            cantidad: Number(params.get('cantidad')) || 1,
            totalBs: params.get('totalBs') || '0',
            playerId: params.get('playerId') || '',
            nickname: params.get('nickname') || 'Jugador'
        };
    }

    return null;
}

function mostrarAlertaNeon(titulo, mensaje) {
    const modal = document.getElementById('neon-alert-modal');
    const elTitle = document.getElementById('neon-alert-title');
    const elMsg = document.getElementById('neon-alert-msg');
    if (modal && elTitle && elMsg) {
        elTitle.textContent = titulo;
        elMsg.textContent = mensaje;
        modal.style.display = 'flex';
        modal.classList.add('active');
    } else {
        nbModal(titulo, mensaje);
    }
}

function cerrarAlertaNeon() {
    const modal = document.getElementById('neon-alert-modal');
    if (modal) {
        modal.style.display = 'none';
        modal.classList.remove('active');
    }
}

function abrirModalCapture() {
    const modal = document.getElementById('capture-viewer-modal');
    const img = document.getElementById('capture-viewer-img');
    if (modal && img && captureBase64) {
        img.src = captureBase64;
        modal.style.display = 'flex';
        modal.classList.add('active');
    }
}

function cerrarModalCapture() {
    const modal = document.getElementById('capture-viewer-modal');
    if (modal) {
        modal.style.display = 'none';
        modal.classList.remove('active');
    }
}

function abrirModalFaltaCapture() {
    const modal = document.getElementById('modal-falta-capture');
    if (modal) {
        modal.style.display = 'flex';
        modal.classList.add('active');
    } else {
        mostrarAlertaNeon('Falta el Capture', 'Sube el capture para validar tu pago.');
    }
}

function cerrarModalFaltaCapture() {
    const modal = document.getElementById('modal-falta-capture');
    if (modal) {
        modal.style.display = 'none';
        modal.classList.remove('active');
    }
}

function seleccionarCaptureDesdeModal() {
    cerrarModalFaltaCapture();
    const input = document.getElementById('input-capture');
    if (input) input.click();
}

document.addEventListener('DOMContentLoaded', async () => {
    ordenActual = obtenerOrdenGuardada();

    if (!ordenActual) {
        await nbModal('Sin orden activa', 'No hay ninguna orden activa. Seras llevado al inicio.');
        window.location.href = 'index.html';
        return;
    }

    if (ordenActual) {
        const rawMonto = ordenActual.totalBs || ordenActual.total_bs || ordenActual.montoBs || '';
        const previewTicket = document.getElementById('preview-monto-ticket');
        if (previewTicket && rawMonto) {
            const num = Number(String(rawMonto).replace(/[^\d.,]/g, '').replace(',', '.'));
            previewTicket.textContent = !isNaN(num) && num > 0
                ? 'Bs. ' + num.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                : String(rawMonto);
        }
    }

    const dropzone = document.getElementById('dropzone-capture');
    const fileInput = document.getElementById('input-capture');
    const placeholder = document.getElementById('upload-placeholder');
    const preview = document.getElementById('upload-preview');
    const imgPreview = document.getElementById('img-capture-preview');
    const nombreArchivo = document.getElementById('nombre-archivo-capture');
    const refSpan = document.getElementById('referencia-pago');
    const btnEnviar = document.getElementById('btn-enviar-comprobante');

    async function procesarArchivo(file) {
        if (!file) return;

        if (!file.type.startsWith('image/')) {
            mostrarAlertaNeon('Archivo inválido', 'Sube una imagen válida (JPG, PNG o WEBP).');
            return;
        }

        if (file.size > 10 * 1024 * 1024) {
            mostrarAlertaNeon('Imagen muy pesada', 'El capture no debe superar los 10 MB.');
            return;
        }

        captureBase64 = '';
        captureMimeType = file.type;
        iaValidado = false;
        datosIACompletos = null;

        const orden = ordenActual || obtenerOrdenGuardada();
        const ticketTxt = document.getElementById('preview-monto-ticket')?.textContent || '';
        const totalBsOrden = orden
            ? String(orden.totalBs || orden.total_bs || orden.montoBs || ticketTxt || '0')
            : String(ticketTxt || '0');
        const paqueteOrden = orden
            ? String(orden.paquete || orden.productoNombre || orden.packageName || '')
            : '';
        const cantidadOrden = orden
            ? Number(orden.cantidad || orden.quantity || 1)
            : 1;

        const reader = new FileReader();
        reader.onload = async (e) => {
            captureBase64 = e.target.result;

            if (imgPreview) imgPreview.src = captureBase64;
            if (placeholder) placeholder.style.display = 'none';
            if (preview) preview.style.display = 'block';
            if (nombreArchivo) nombreArchivo.textContent = '⏳ Analizando con IA...';
            if (refSpan) refSpan.textContent = 'Leyendo IA...';
            if (btnEnviar) btnEnviar.disabled = true;

            try {
                const res = await fetch('/api/leer-comprobante', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        imagenBase64: captureBase64,
                        mimeType: captureMimeType,
                        totalBs: totalBsOrden,
                        paquete: paqueteOrden,
                        cantidad: cantidadOrden
                    })
                });

                const data = await res.json();

                if (!res.ok || !data.exito) {
                    iaValidado = false;
                    if (nombreArchivo) nombreArchivo.textContent = '❌ Rechazado';
                    if (refSpan) refSpan.textContent = 'No válida';
                    if (btnEnviar) btnEnviar.disabled = false;
                    mostrarAlertaNeon('Comprobante no válido', data.mensaje || 'No se pudo validar el comprobante.\nSube una captura nítida.');
                    return;
                }

                iaValidado = true;
                datosIACompletos = data.datos || {};

                const refDigitos = String(datosIACompletos.referencia || '').replace(/\D/g, '');
                const refCorta = refDigitos.length >= 6 ? refDigitos.slice(-6) : refDigitos;

                if (refSpan) refSpan.textContent = refCorta ? '#' + refCorta : 'Detectada';
                if (nombreArchivo) {
                    const banco = datosIACompletos.banco ? ` (${datosIACompletos.banco})` : '';
                    nombreArchivo.textContent = `✨ Verificado por IA${banco}`;
                }
                if (btnEnviar) btnEnviar.disabled = false;
            } catch (err) {
                iaValidado = false;
                if (nombreArchivo) nombreArchivo.textContent = '⚠️ Error al analizar';
                if (refSpan) refSpan.textContent = 'Reintenta';
                if (btnEnviar) btnEnviar.disabled = false;
                mostrarAlertaNeon('Error de conexión', 'No se pudo conectar con el analizador IA.\nIntenta subir la foto de nuevo.');
            }
        };
        reader.readAsDataURL(file);
    }

    if (fileInput) {
        fileInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files[0]) {
                procesarArchivo(e.target.files[0]);
            }
        });
    }

    if (dropzone) {
        dropzone.addEventListener('dragover', (e) => {
            e.preventDefault();
            dropzone.classList.add('drag-over');
        });
        dropzone.addEventListener('dragleave', () => {
            dropzone.classList.remove('drag-over');
        });
        dropzone.addEventListener('drop', (e) => {
            e.preventDefault();
            dropzone.classList.remove('drag-over');
            if (e.dataTransfer.files && e.dataTransfer.files[0]) {
                procesarArchivo(e.target.files[0]);
            }
        });
    }
});

async function procesarReporte(event) {
    if (event) event.preventDefault();

    if (!captureBase64) {
        abrirModalFaltaCapture();
        return;
    }

    if (!iaValidado) {
        mostrarAlertaNeon('Comprobante pendiente', 'Espera a que la IA valide tu comprobante o sube una captura válida.');
        return;
    }

    const orden = ordenActual || obtenerOrdenGuardada();
    if (!orden) {
        mostrarAlertaNeon('Orden no encontrada', 'Vuelve a seleccionar tu paquete antes de reportar el pago.');
        return;
    }

    const btnEnviar = document.getElementById('btn-enviar-comprobante');
    const correoInput = document.getElementById('mail-emisor');
    const textoOriginal = btnEnviar ? btnEnviar.innerHTML : 'Recargar ⚡';

    if (btnEnviar) {
        btnEnviar.disabled = true;
        btnEnviar.innerHTML = '⏳ Enviando...';
    }

    try {
        const payload = {
            origen: 'Web',
            juego: orden.juego || orden.game || 'Free Fire',
            paquete: orden.paquete || orden.productoNombre || orden.packageName || 'Recarga Web',
            productId: orden.productId || orden.productoId || orden.product_id || '',
            cantidad: Number(orden.cantidad || orden.quantity || 1),
            totalBs: String(orden.totalBs || orden.total_bs || orden.montoBs || '0'),
            playerId: String(orden.playerId || orden.idJugador || orden.player_id || orden.uid || ''),
            nickname: orden.nickname || orden.playerName || 'Jugador',
            correoCliente: correoInput ? correoInput.value.trim() : '',
            captureBase64: captureBase64
        };

        const res = await fetch('/api/ordenes', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        const data = await res.json();

        if (!res.ok || !data.exito) {
            throw new Error(data.mensaje || data.error || 'No se pudo registrar el pago.');
        }

        const resumenFinal = {
            ordenId: data.ordenId,
            referencia: data.referencia,
            juego: payload.juego,
            paquete: payload.paquete,
            playerId: payload.playerId,
            nickname: payload.nickname,
            totalBs: payload.totalBs,
            estado: 'pendiente'
        };

        sessionStorage.setItem('neonbit_orden_completada', JSON.stringify(resumenFinal));
        localStorage.setItem('neonbit_orden_completada', JSON.stringify(resumenFinal));
        localStorage.setItem('ultimaOrdenId', String(data.ordenId));

        [
            'neonbit_orden_pendiente',
            'neonbit_orden',
            'orden_neonbit',
            'ordenPendiente',
            'neonbit_pedido',
            'pedidoNeonBit',
            'datosCompra'
        ].forEach((clave) => {
            sessionStorage.removeItem(clave);
            localStorage.removeItem(clave);
        });

        window.location.href = `verificando.html?id=${encodeURIComponent(data.ordenId)}`;
    } catch (err) {
        mostrarAlertaNeon('Reporte no procesado', err.message || 'Ocurrió un error al procesar tu pago.');
        if (btnEnviar) {
            btnEnviar.disabled = false;
            btnEnviar.innerHTML = textoOriginal;
        }
    }
}