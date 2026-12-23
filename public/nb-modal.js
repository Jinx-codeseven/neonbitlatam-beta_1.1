// ============================================================
// NEONBIT - Modal de avisos estilo NeonBit (nb-modal.js)
// Reemplaza los alert() del navegador en toda la tienda.
// Uso: await nbModal('Titulo', 'Mensaje', { tipo: 'info', textoBoton: 'Aceptar' });
// ============================================================

(function () {
    const estilo = document.createElement('style');
    estilo.textContent = `
        .nb-store-modal-overlay {
            position: fixed;
            inset: 0;
            z-index: 99999;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 20px;
            background: rgba(5, 7, 14, 0.85);
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
            animation: nbStoreFade 0.2s ease-out;
        }

        .nb-store-modal-box {
            position: relative;
            background: #101526;
            border: 1.5px solid #ff0095;
            border-radius: 20px;
            max-width: 380px;
            width: 100%;
            padding: 26px 22px;
            text-align: center;
            box-shadow: 0 0 30px rgba(255, 0, 149, 0.35), 0 15px 35px rgba(0, 0, 0, 0.85);
            animation: nbStorePop 0.2s ease-out;
        }

        .nb-store-modal-box.info {
            border-color: #00e5ff;
            box-shadow: 0 0 30px rgba(0, 229, 255, 0.3), 0 15px 35px rgba(0, 0, 0, 0.85);
        }

        .nb-store-modal-icon {
            width: 46px;
            height: 46px;
            margin: 0 auto 12px;
            display: flex;
            align-items: center;
            justify-content: center;
        }

        .nb-store-modal-icon svg {
            width: 46px;
            height: 46px;
        }

        .nb-store-modal-title {
            font-size: 18px;
            font-weight: 800;
            color: #ffffff;
            margin: 0 0 8px;
        }

        .nb-store-modal-msg {
            font-size: 13.5px;
            color: #b0badb;
            line-height: 1.6;
            margin: 0 0 20px;
            white-space: pre-line;
        }

        .nb-store-modal-btn {
            width: 100%;
            padding: 13px;
            border: none;
            border-radius: 12px;
            background: linear-gradient(90deg, #ff0095, #009af3);
            color: #ffffff;
            font-weight: 800;
            font-size: 13.5px;
            text-transform: uppercase;
            letter-spacing: 0.5px;
            cursor: pointer;
            box-shadow: 0 4px 18px rgba(255, 0, 149, 0.4);
            transition: transform 0.15s ease, box-shadow 0.2s ease;
        }

        .nb-store-modal-btn:hover {
            transform: translateY(-2px);
            box-shadow: 0 6px 22px rgba(0, 154, 243, 0.5);
        }

        @keyframes nbStorePop {
            from { transform: scale(0.92); opacity: 0; }
            to { transform: scale(1); opacity: 1; }
        }

        @keyframes nbStoreFade {
            from { opacity: 0; }
            to { opacity: 1; }
        }
    `;
    document.head.appendChild(estilo);

    window.nbModal = function (titulo, mensaje, opciones = {}) {
        return new Promise((resolve) => {
            const overlay = document.createElement('div');
            overlay.className = 'nb-store-modal-overlay';
            const tipo = opciones.tipo === 'info' ? ' info' : '';
            overlay.innerHTML =
                '<div class="nb-store-modal-box' + tipo + '">' +
                    '<div class="nb-store-modal-icon">' +
                        '<svg viewBox="0 0 24 24" fill="none" stroke="' + (opciones.tipo === 'info' ? '#00e5ff' : '#ff3366') + '" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' +
                            '<line x1="5" y1="5" x2="19" y2="19"></line>' +
                            '<line x1="19" y1="5" x2="5" y2="19"></line>' +
                        '</svg>' +
                    '</div>' +
                    '<h3 class="nb-store-modal-title"></h3>' +
                    '<p class="nb-store-modal-msg"></p>' +
                    '<button type="button" class="nb-store-modal-btn"></button>' +
                '</div>';
            overlay.querySelector('.nb-store-modal-title').textContent = titulo;
            overlay.querySelector('.nb-store-modal-msg').textContent = mensaje;
            const btn = overlay.querySelector('.nb-store-modal-btn');
            btn.textContent = opciones.textoBoton || 'Aceptar';

            const cerrar = () => {
                overlay.remove();
                document.removeEventListener('keydown', onKey);
                resolve(true);
            };
            const onKey = (e) => {
                if (e.key === 'Escape' || e.key === 'Enter') cerrar();
            };

            btn.addEventListener('click', cerrar);
            overlay.addEventListener('click', (e) => { if (e.target === overlay) cerrar(); });
            document.addEventListener('keydown', onKey);
            document.body.appendChild(overlay);
        });
    };
})();
