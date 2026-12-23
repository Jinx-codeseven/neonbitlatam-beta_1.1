let token = localStorage.getItem('neonbit_token') || '';
let authMode = 'login';
let selectedPhotoId = 1;

// Auto-limpieza: si el HTML tiene secciones duplicadas (mismo id), conserva solo la primera
(function limpiarSeccionesDuplicadas() {
    const vistas = document.querySelectorAll('main > section[id]');
    const contadas = new Set();
    vistas.forEach(function(sec) {
        if (contadas.has(sec.id)) { sec.remove(); return; }
        contadas.add(sec.id);
        if (!sec.classList.contains('hidden') && sec.id !== 'view-dashboard') {
            sec.classList.add('hidden');
        }
    });
})();
let currentUser = null;
let currentPerms = {};
let allProducts = [];
let allContacts = [];
let allHistory = [];
let posCart = [];
let socket = null;

function toast(msg, type = 'info', desc = '') {
    const cont = document.getElementById('toast-container');
    if (!cont) return;
    const estilos = {
        info:    { border: 'rgba(34,211,238,0.55)',  glow: 'rgba(34,211,238,0.25)',  icon: '💎', title: 'text-cyan-300' },
        success: { border: 'rgba(52,211,153,0.55)',  glow: 'rgba(52,211,153,0.25)',  icon: '✅', title: 'text-emerald-300' },
        error:   { border: 'rgba(251,113,133,0.6)',  glow: 'rgba(251,113,133,0.3)',  icon: '❌', title: 'text-rose-300' },
        warn:    { border: 'rgba(251,191,36,0.55)',  glow: 'rgba(251,191,36,0.25)',  icon: '⚠️', title: 'text-amber-300' }
    };
    const e = estilos[type] || estilos.info;
    const el = document.createElement('div');
    el.className = 'nb-toast';
    el.style.borderColor = e.border;
    el.style.boxShadow = '0 6px 24px rgba(0,0,0,0.45), 0 0 18px ' + e.glow;
    el.innerHTML =
        '<span class="nb-toast-icon">' + e.icon + '</span>' +
        '<div class="nb-toast-body">' +
            '<p class="nb-toast-title ' + e.title + '">' + escapeHtmlPanel(msg) + '</p>' +
            (desc ? '<p class="nb-toast-desc">' + escapeHtmlPanel(desc) + '</p>' : '') +
        '</div>';
    cont.appendChild(el);
    while (cont.children.length > 3) {
        cont.removeChild(cont.firstElementChild);
    }
    setTimeout(() => {
        el.classList.add('nb-toast-out');
        setTimeout(() => el.remove(), 300);
    }, 4200);
}

async function api(url, method = 'GET', body = null) {
    const opts = { method, headers: { 'Content-Type': 'application/json' } };
    if (token) opts.headers['Authorization'] = 'Bearer ' + token;
    if (body) opts.body = JSON.stringify(body);
    const res = await fetch(url, opts);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error en servidor');
    return data;
}

function escapeHtmlPanel(val) {
    return String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// ==========================================
// AUTH & FOTOS DE SEGURIDAD
// ==========================================
async function loadSecurityPhotos() {
    const grid = document.getElementById('security-photos-grid');
    if (!grid) return;

    try {
        const photos = await api('/api/security-photos');
        if (!Array.isArray(photos) || photos.length === 0) {
            grid.innerHTML = '<p class="col-span-4 text-xs text-slate-500 text-center py-2">Sin imágenes configuradas</p>';
            return;
        }
        selectedPhotoId = photos[0].id;
        grid.innerHTML = photos.map(p =>
            '<div onclick="selectSecPhoto(' + p.id + ')" id="sec-photo-' + p.id + '" class="cursor-pointer rounded-xl overflow-hidden border-2 ' + (p.id === selectedPhotoId ? 'border-cyan-400 scale-105' : 'border-slate-800 opacity-70') + ' transition">' +
            '<img src="' + p.image_url + '" alt="' + p.label + '" class="w-full h-14 object-cover">' +
            '</div>'
        ).join('');
    } catch (e) {
        grid.innerHTML = '<p class="col-span-4 text-xs text-rose-400 text-center py-2">Error cargando imágenes de seguridad</p>';
    }
}

function selectSecPhoto(id) {
    selectedPhotoId = id;
    document.querySelectorAll('[id^="sec-photo-"]').forEach(el => {
        el.classList.remove('border-cyan-400', 'scale-105');
        el.classList.add('border-slate-800', 'opacity-70');
    });
    const active = document.getElementById('sec-photo-' + id);
    if (active) {
        active.classList.add('border-cyan-400', 'scale-105');
        active.classList.remove('border-slate-800', 'opacity-70');
    }
}

function switchAuthTab(mode) {
    authMode = mode;
    const regFields = document.getElementById('register-fields');
    if (regFields) regFields.classList.toggle('hidden', mode === 'login');
    const btnS = document.getElementById('auth-submit-btn');
    if (btnS) btnS.textContent = mode === 'login' ? '🔓 Entrar al Panel' : '✨ Crear Cuenta y Entrar';
}

let modoRegistroPanel = false;
function toggleModoRegistroDiscreto() {
    modoRegistroPanel = !modoRegistroPanel;
    switchAuthTab(modoRegistroPanel ? 'register' : 'login');
    const link = document.getElementById('toggle-register-link');
    if (link) link.textContent = modoRegistroPanel ? '← Volver a Iniciar Sesión' : '¿Registrar nueva cuenta de tienda?';
}

function mostrarPanelAlert(titulo, mensaje) {
    const modal = document.getElementById('panel-alert-modal');
    if (!modal) return toast(mensaje, 'error');
    document.getElementById('panel-alert-title').textContent = titulo;
    document.getElementById('panel-alert-msg').textContent = mensaje;
    modal.classList.remove('hidden');
}

function cerrarPanelAlert() {
    const modal = document.getElementById('panel-alert-modal');
    if (modal) modal.classList.add('hidden');
}

let pendingTempToken = '';

async function handleLoginStep1(e) {
    e.preventDefault();
    const btn = document.getElementById('btn-step1');
    if (btn) { btn.disabled = true; btn.textContent = 'Validando credenciales...'; }

    try {
        const email = document.getElementById('auth-email').value;
        const password = document.getElementById('auth-password').value;
        const res = await api('/api/auth/login-step1', 'POST', { email, password });

        pendingTempToken = res.tempToken;
        document.getElementById('step2-username').textContent = res.userName || email;
        if (res.questions && res.questions[0]) document.getElementById('label-sec-q1').textContent = '❓ ' + res.questions[0].text;
        if (res.questions && res.questions[1]) document.getElementById('label-sec-q2').textContent = '❓ ' + res.questions[1].text;

        await loadSecurityPhotos();
        document.getElementById('auth-step1-form').classList.add('hidden');
        document.getElementById('auth-step2-form').classList.remove('hidden');
    } catch (err) {
        mostrarPanelAlert('Acceso Denegado', err.message);
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Continuar Verificación →'; }
    }
}

function backToStep1() {
    pendingTempToken = '';
    document.getElementById('auth-step2-form').classList.add('hidden');
    document.getElementById('auth-step1-form').classList.remove('hidden');
}

async function handleLoginStep2(e) {
    e.preventDefault();
    const btn = document.getElementById('btn-step2');
    if (btn) { btn.disabled = true; btn.textContent = 'Verificando identidad...'; }

    try {
        const answer1 = document.getElementById('input-sec-a1').value;
        const answer2 = document.getElementById('input-sec-a2').value;
        const res = await api('/api/auth/login-step2', 'POST', {
            tempToken: pendingTempToken,
            security_photo_id: selectedPhotoId,
            answer1,
            answer2
        });

        token = res.token;
        localStorage.setItem('neonbit_token', token);
        initApp();
    } catch (err) {
        mostrarPanelAlert('Verificación Fallida', err.message);
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = '🔓 Entrar al Panel'; }
    }
}

function logout() {
    localStorage.removeItem('neonbit_token');
    location.reload();
}

// ==========================================
// INICIALIZACIÓN DE LA APLICACIÓN
// ==========================================
async function initApp() {
    if (!token) {
        loadSecurityPhotos();
        return;
    }
    try {
        const me = await api('/api/me');
        currentUser = me.user;
        currentPerms = me.permissions;

        document.getElementById('auth-screen').classList.add('hidden');
        document.getElementById('app-shell').classList.remove('hidden');

        document.getElementById('sidebar-user-name').textContent = currentUser.name;
        document.getElementById('sidebar-business-name').textContent = currentUser.business_name;
        document.getElementById('sidebar-plan-badge').textContent = (currentUser.role === 'superadmin' || currentUser.role === 'owner') ? 'Staff (Admin)' : 'Worker';
        if (currentUser.security_photo) {
            document.getElementById('user-sec-avatar').src = currentUser.security_photo.image_url;
        }

        document.getElementById('set-business-name').value = currentUser.business_name || '';
        document.getElementById('set-ai-prompt').value = currentUser.ai_prompt || '';
        document.getElementById('set-ai-enabled').checked = !!currentUser.ai_enabled;

        async function loadBotConfig() {
            try {
                const cfg = await api('/api/me/bot-config');
                if (document.getElementById('set-pm-banco')) document.getElementById('set-pm-banco').value = cfg.pago_movil_banco || '';
                if (document.getElementById('set-pm-telefono')) document.getElementById('set-pm-telefono').value = cfg.pago_movil_telefono || '';
                if (document.getElementById('set-pm-cedula')) document.getElementById('set-pm-cedula').value = cfg.pago_movil_cedula || '';
                if (document.getElementById('set-binance-id')) document.getElementById('set-binance-id').value = cfg.binance_id || '';
                if (document.getElementById('set-ubi-email')) document.getElementById('set-ubi-email').value = cfg.ubi_email || '';
                if (document.getElementById('set-bot-keywords')) document.getElementById('set-bot-keywords').value = cfg.bot_keywords || '';
            } catch (_) {}
        }
        loadBotConfig();




        document.querySelectorAll('[data-perm]').forEach(btn => {
            const perm = btn.getAttribute('data-perm');
            if (!currentPerms.all && !currentPerms[perm]) {
                btn.classList.add('hidden');
            }
        });

        if (currentUser.role === 'superadmin') {
            document.getElementById('nav-superadmin').classList.remove('hidden');
        }

        connectSocket();
        loadDashboard();
        loadRecargas();
        loadGamesCatalog();
    } catch (e) {
        localStorage.removeItem('neonbit_token');
        loadSecurityPhotos();
    }
}

function connectSocket() {
socket = io();
socket.emit('join_owner', token);
socket.on('wa_qr', () => {
loadWhatsAppAccounts();
toast('Nuevo código QR listo para escanear');
});
socket.on('wa_status', () => {
loadWhatsAppAccounts();
});



    socket.on('wa_message', (data) => {
        toast('WhatsApp (' + data.contactName + '): ' + data.body.slice(0, 40));

        if (activeWaChatJid && data.remoteJid === activeWaChatJid) openWaChatConversation(activeWaChatJid);
        if (!document.getElementById('view-wa-chats')?.classList.contains('hidden')) loadWaChatsList();

    });




socket.on('nueva_recarga_web', (data) => {
toast('💎 Nueva recarga #' + data.id + ': ' + (data.jugador || 'cliente') + ' (' + (data.paquete || 'paquete') + ')');
loadRecargas();
});
}
function toggleMobileSidebar() {
    document.getElementById('sidebar').classList.toggle('translate-x-full');
}

function navigate(view) {
    document.querySelectorAll('main > section').forEach(s => s.classList.add('hidden'));
    const target = document.getElementById('view-' + view);
    if (target) target.classList.remove('hidden');
    document.querySelectorAll('.sidebar-link').forEach(b => b.classList.remove('active'));
    const activeBtn = document.querySelector('[data-nav="' + view + '"]');
    if (activeBtn) activeBtn.classList.add('active');
    document.getElementById('sidebar').classList.add('translate-x-full');

    const invTabs = document.getElementById('inv-big-tabs');
    if (invTabs) invTabs.classList.add('hidden');
    const hubTabs = document.getElementById('adminhub-big-tabs');
    if (hubTabs) hubTabs.classList.add('hidden');

    if (view === 'compras') loadCompras();
    if (view === 'recargas-manuales') {
        populateManualGameSelect();
        syncManualRechargeUI();
    }
    if (view === 'juegos') loadGamesCatalog();

    if (view === 'adminhub') {
        if (hubTabs) hubTabs.classList.remove('hidden');
        switchAdminHubTab('team');
    }

    if (view === 'inventario') {
        if (invTabs) invTabs.classList.remove('hidden');
        switchInventarioTab('catalogo');
    }

    if (view === 'recargas-web') {
        document.getElementById('view-recargas').classList.remove('hidden');
        origenRecargaActual = 'Web';
        const tit = document.getElementById('titulo-seccion-recargas');
        if (tit) tit.textContent = 'Recargas Web';
        loadRecargas();
    }
    if (view === 'recargas-ws') {
        document.getElementById('view-recargas').classList.remove('hidden');
        origenRecargaActual = 'WhatsApp';
        const tit = document.getElementById('titulo-seccion-recargas');
        if (tit) tit.textContent = 'Recargas WhatsApp';
        loadRecargas();
    }
    if (view === 'diseno') loadStoreAppearance();
    if (view === 'recargas') loadRecargas();
    if (view === 'dashboard') loadDashboard();
    if (view === 'pos') loadPOS();
    if (view === 'products') loadProducts();
    if (view === 'whatsapp') loadWhatsAppAccounts();
    if (view === 'contacts') loadContacts();
    if (view === 'history') loadHistory();
    if (view === 'automatizacion') loadAutomationSettings();
    if (view === 'wa-chats') loadWaChatsList();
    if (view === 'team') loadTeam();
    if (view === 'superadmin') loadSuperAdmin();
}

// ==========================================
// RECARGAS MANUALES
// ==========================================
function renderManualResultCard(tipo, titulo, detalle, orden = null) {
    const out = document.getElementById('manual-recharge-result');
    if (!out) return;

    const clase = tipo === 'ok'
        ? 'manual-result-card manual-result-ok'
        : tipo === 'err'
            ? 'manual-result-card manual-result-err'
            : 'manual-result-card manual-result-loading';

    const icono = tipo === 'ok' ? '✅' : tipo === 'err' ? '❌' : '⚡';
    const colorTitulo = tipo === 'ok' ? 'text-emerald-300' : tipo === 'err' ? 'text-rose-300' : 'text-cyan-300';

    const btnRecibo = orden
        ? '<button type="button" onclick="openRecreatedReceiptModal(' + orden.id + ')" class="px-3.5 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/60 text-emerald-200 font-extrabold text-[11px] shrink-0 transition">🧾 Ver Recibo #' + orden.id + '</button>'
        : '';

    out.className = clase;
    out.innerHTML =
        '<div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">' +
            '<div class="flex items-start gap-3">' +
                '<span class="text-xl leading-none mt-0.5">' + icono + '</span>' +
                '<div class="space-y-1">' +
                    '<p class="text-xs font-extrabold ' + colorTitulo + '">' + escapeHtmlPanel(titulo) + '</p>' +
                    '<p class="text-xs text-slate-200 font-mono leading-relaxed">' + escapeHtmlPanel(detalle) + '</p>' +
                '</div>' +
            '</div>' +
            btnRecibo +
        '</div>';
}




async function verifyManualPasses() {
    const playerId = (document.getElementById('manual-player-id')?.value || '').trim();
    if (!playerId || !/^\d+$/.test(playerId)) {
        return toast('Ingresa un ID de jugador numérico válido', 'error');
    }

    renderManualResultCard(
        'loading',
        'Consultando Pagostore + 2Captcha...',
        'Verificando qué pases de nivel tiene disponibles el ID ' + playerId + ' (puede tardar hasta 1 Minuto)...'
    );

    try {
        const res = await api('/api/recargas/manual/verificar-pases', 'POST', { playerId });
        const libres = Array.isArray(res.nivelesLibres) ? res.nivelesLibres : [];

        if (libres.length > 0) {
            renderManualResultCard(
                'ok',
                '✅ Pases Disponibles en Pagostore (ID ' + playerId + ')',
                'Niveles libres para comprar: ' + libres.map(n => 'Nivel ' + n).join(', ')
            );
        } else {
            renderManualResultCard(
                'err',
                'Sin Pases Disponibles (ID ' + playerId + ')',
                'Esta cuenta ya no tiene pases de nivel.'
            );
        }
    } catch (e) {
        renderManualResultCard('err', 'Error verificando en Pagostore', e.message);
        toast(e.message, 'error');
    }
}







async function submitManualRecharge(e) {
    if (e) e.preventDefault();

    const btn = document.getElementById('btn-manual-submit');
    const juego = document.getElementById('manual-juego')?.value || 'Free Fire';
    const diamantesNum = parseInt((document.getElementById('manual-paquete')?.value || '').trim(), 10);
    const paquete = diamantesNum > 0 ? (diamantesNum + ' Diamantes') : '';
    const playerId = (document.getElementById('manual-player-id')?.value || '').trim();
    const nickname = (document.getElementById('manual-nickname')?.value || '').trim();
    const totalBs = (document.getElementById('manual-total-bs')?.value || '').trim() || 'Bs. 0,00';
    const modalidadFF = document.getElementById('manual-modalidad-ff')?.value || 'directo';

    if (!diamantesNum || diamantesNum < 1) {
        return toast('Ingresa la cantidad de diamantes a recargar', 'error');
    }
    if (!playerId) {
        return toast('Ingresa el ID del jugador', 'error');
    }

    if (!nickname) {
        await verificarNicknameManual(true);
        const nickReintento = (document.getElementById('manual-nickname')?.value || '').trim();
        if (!nickReintento) {
            return toast('Primero verifica el ID del jugador para obtener su Nickname', 'error');
        }
    }

    const nicknameFinal = (document.getElementById('manual-nickname')?.value || '').trim();

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span>⏳</span> <span>Procesando...</span>';
    }

    renderManualResultCard('loading', 'Procesando Recarga Manual...', 'Acreditando ' + paquete + ' a ' + nicknameFinal + ' (' + playerId + ')');

    try {
        const res = await api('/api/recargas/manual', 'POST', {
            juego,
            cantidad: 1,
            paquete,
            playerId,
            nickname: nicknameFinal,
            totalBs,
            modalidadFF,
            ejecutarAhora: true
        });

        toast(res.mensaje || 'Recarga manual procesada');
        renderManualResultCard('ok', '¡Recarga Manual Completada!', res.mensaje || 'Recarga registrada con éxito.', res.orden || null);

        await loadRecargas();
        if (res.orden) {
            openRecreatedReceiptModal(res.orden.id, res.orden);
        }
    } catch (err) {
        renderManualResultCard('err', 'No se pudo procesar la recarga', err.message);
        toast(err.message, 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<span>⚡</span> <span>Procesar Recarga Manual</span>';
        }
    }
}

// ==========================================
// AJUSTES DE PRODUCTOS (FREE FIRE: PINS VS DIRECTO ID)
// ==========================================



// ==========================================
// CATÁLOGO DE JUEGOS Y PAQUETES (CMS TIENDA)
// ==========================================
const PKG_COLOR_PRESETS = [
    { name: 'Cian Neón', hex: '#22d3ee' },
    { name: 'Esmeralda', hex: '#34d399' },
    { name: 'Morado', hex: '#a855f7' },
    { name: 'Ámbar Oro', hex: '#fbbf24' },
    { name: 'Rosa Neón', hex: '#f472b6' },
    { name: 'Azul Eléctrico', hex: '#3b82f6' },
    { name: 'Rojo Carmesí', hex: '#fb7185' }
];

const DEFAULT_GAMES_CATALOG = [
    {
        id: 'freefire',
        nombre: 'Free Fire',
        logo: 'bin/freefiregoogleplay10-2026.webp',
        descripcion: 'Recarga Diamantes de forma instantánea.',
        paso1_titulo: 'ID DE JUGADOR',
        id_placeholder: 'Escribe tu ID',
        paso2_titulo: 'ELIGE EL PAQUETE',
        guia_tip: 'Entra al juego, toca tu perfil en la esquina superior izquierda y copia los números debajo de tu nombre.',
        soporta_pase: true,
        activo: true,
        paquetes: [
            { cantidad: '100+10', precio: 750, central_id: 'e7d8be5d-de17-4731-a3a0-9c6554c5ca78', logo: '', color: '#22d3ee', bonus_color: '#22d3ee', quantity_color: '#ffffff', price_bar_color: '#22d3ee', price_color: '#34d399' },
            { cantidad: '310+31', precio: 2300, central_id: 'bb0a8212-916e-4c9a-ad22-170fa9732734', logo: '', color: '#22d3ee', bonus_color: '#22d3ee', quantity_color: '#ffffff', price_bar_color: '#22d3ee', price_color: '#34d399' },
            { cantidad: '520+52', precio: 3880, central_id: '0cbc02a5-2e65-41d3-899e-917abd1a2dd1', logo: '', color: '#3b82f6', bonus_color: '#3b82f6', quantity_color: '#ffffff', price_bar_color: '#3b82f6', price_color: '#34d399' },
            { cantidad: '1060+106', precio: 7100, central_id: 'afad588d-54f9-4227-9c0b-9889a9135370', logo: '', color: '#a855f7', bonus_color: '#a855f7', quantity_color: '#ffffff', price_bar_color: '#a855f7', price_color: '#34d399' },
            { cantidad: '2180+218', precio: 14100, central_id: '72b92180-b858-41fc-8e9d-bc402c16db80', logo: '', color: '#f472b6', bonus_color: '#f472b6', quantity_color: '#ffffff', price_bar_color: '#f472b6', price_color: '#34d399' },
            { cantidad: '5600+560', precio: 34000, central_id: 'e839259e-79e5-474e-b6e8-0c83f876ac6a', logo: '', color: '#fbbf24', bonus_color: '#fbbf24', quantity_color: '#ffffff', price_bar_color: '#fbbf24', price_color: '#34d399' }
        ]
    }
];

let gamesCatalogCache = [];
let lastCheckedPlayerKey = '';
let manualNickDebounceTimer = null;

function hexToRgbString(hex) {
    const clean = String(hex || '#22d3ee').replace('#', '').trim();
    const full = clean.length === 3
        ? clean.split('').map(c => c + c).join('')
        : clean.padEnd(6, '0').slice(0, 6);
    const num = parseInt(full, 16);
    if (Number.isNaN(num)) return '34, 211, 238';
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return `${r}, ${g}, ${b}`;
}

function parseCantidadYBonus(rawTexto) {
    const limpio = String(rawTexto || '').trim();
    const matchBonus = limpio.match(/^(\d+(?:[.,]\d+)?)\s*\+\s*(\d+(?:[.,]\d+)?)(.*)$/i);
    if (matchBonus) {
        const baseStr = matchBonus[1];
        const bonusStr = matchBonus[2];
        const sufijo = (matchBonus[3] || '').trim();
        const baseNum = parseInt(baseStr.replace(/\D/g, ''), 10) || 0;
        const bonusNum = parseInt(bonusStr.replace(/\D/g, ''), 10) || 0;
        const totalNum = baseNum + bonusNum;
        return {
            tieneBonus: true,
            baseTexto: baseStr,
            bonusTexto: '+ ' + bonusStr + ' Extra',
            totalNombre: (totalNum > 0 ? totalNum : limpio) + (sufijo ? ' ' + sufijo : ' Diamantes')
        };
    }
    return {
        tieneBonus: false,
        baseTexto: limpio,
        bonusTexto: '',
        totalNombre: limpio
    };
}

function previewGameLogo(url) {
    const img = document.getElementById('juego-logo-preview');
    if (!img) return;
    const clean = (url || '').trim();
    img.src = clean || 'https://placehold.co/80x80/0f172a/22d3ee?text=LOGO';
}

function updatePackageLogoPreview(inputEl) {
    const row = inputEl.closest('.pkg-row');
    if (!row) return;
    const img = row.querySelector('.pkg-logo-preview');
    if (!img) return;
    const gameLogo = (document.getElementById('juego-logo')?.value || '').trim();
    const clean = (inputEl.value || '').trim();
    img.src = clean || gameLogo || 'https://placehold.co/64x64/0f172a/22d3ee?text=PKG';
}

function applyBonusBadgeColor(badge, hexColor) {
    if (!badge) return;
    const hex = /^#[0-9A-Fa-f]{6}$/.test(hexColor || '') ? hexColor.toLowerCase() : '#22d3ee';
    const rgb = hexToRgbString(hex);
    badge.style.color = hex;
    badge.style.borderColor = `rgba(${rgb}, 0.45)`;
    badge.style.backgroundColor = `rgba(${rgb}, 0.12)`;
    badge.style.boxShadow = `0 0 12px rgba(${rgb}, 0.22)`;
}

function setPackageBonusColor(row, hexColor) {
    if (!row) return;
    const hex = /^#[0-9A-Fa-f]{6}$/.test(hexColor || '') ? hexColor.toLowerCase() : '#22d3ee';

    const hiddenBonus = row.querySelector('.pkg-bonus-color');
    const pickerBonus = row.querySelector('.pkg-bonus-color-picker-native');
    if (hiddenBonus) hiddenBonus.value = hex;
    if (pickerBonus) pickerBonus.value = hex;

    row.querySelectorAll('.pkg-bonus-color-dot').forEach(dot => {
        dot.classList.toggle('active', dot.dataset.color.toLowerCase() === hex);
    });

    const badge = row.querySelector('.pkg-bonus-badge');
    applyBonusBadgeColor(badge, hex);
}


function setPackageQuantityColor(row, hexColor) {
    if (!row) return;
    const hex = /^#[0-9A-Fa-f]{6}$/.test(hexColor || '') ? hexColor.toLowerCase() : '#ffffff';

    const hiddenInput = row.querySelector('.pkg-quantity-color');
    const pickerInput = row.querySelector('.pkg-quantity-color-picker-native');
    if (hiddenInput) hiddenInput.value = hex;
    if (pickerInput) pickerInput.value = hex;

    row.querySelectorAll('.pkg-quantity-color-dot').forEach(dot => {
        dot.classList.toggle('active', dot.dataset.color.toLowerCase() === hex);
    });

    const qtyInput = row.querySelector('.pkg-cantidad');
    if (qtyInput) {
        qtyInput.style.setProperty('color', hex, 'important');
    }
}

function setPackagePriceBarColor(row, hexColor) {
    if (!row) return;
    const hex = /^#[0-9A-Fa-f]{6}$/.test(hexColor || '') ? hexColor.toLowerCase() : '#22d3ee';
    const rgb = hexToRgbString(hex);

    const hiddenInput = row.querySelector('.pkg-price-bar-color');
    const pickerInput = row.querySelector('.pkg-price-bar-color-picker-native');
    if (hiddenInput) hiddenInput.value = hex;
    if (pickerInput) pickerInput.value = hex;

    row.querySelectorAll('.pkg-price-bar-color-dot').forEach(dot => {
        dot.classList.toggle('active', dot.dataset.color.toLowerCase() === hex);
    });

    const priceInput = row.querySelector('.pkg-precio');
    if (priceInput) {
        priceInput.style.borderColor = `rgba(${rgb}, 0.65)`;
        priceInput.style.backgroundColor = `rgba(${rgb}, 0.12)`;
    }
}

function setPackagePriceColor(row, hexColor) {
    if (!row) return;
    const hex = /^#[0-9A-Fa-f]{6}$/.test(hexColor || '') ? hexColor.toLowerCase() : '#34d399';

    const hiddenInput = row.querySelector('.pkg-price-color');
    const pickerInput = row.querySelector('.pkg-price-color-picker-native');
    if (hiddenInput) hiddenInput.value = hex;
    if (pickerInput) pickerInput.value = hex;

    row.querySelectorAll('.pkg-price-color-dot').forEach(dot => {
        dot.classList.toggle('active', dot.dataset.color.toLowerCase() === hex);
    });

    const priceInput = row.querySelector('.pkg-precio');
    if (priceInput) {
        priceInput.style.setProperty('color', hex, 'important');
    }
}

function setPackageCardColor(row, hexColor) {
    if (!row) return;
    const hex = /^#[0-9A-Fa-f]{6}$/.test(hexColor || '') ? hexColor.toLowerCase() : '#22d3ee';
    const rgb = hexToRgbString(hex);
    row.style.setProperty('--pkg-rgb', rgb);
    row.style.setProperty('--pkg-hex', hex);

    const hiddenInput = row.querySelector('.pkg-color');
    const pickerInput = row.querySelector('.pkg-color-picker-native');
    if (hiddenInput) hiddenInput.value = hex;
    if (pickerInput) pickerInput.value = hex;

    row.querySelectorAll('.pkg-color-dot').forEach(dot => {
        dot.classList.toggle('active', dot.dataset.color.toLowerCase() === hex);
    });
}

function updatePackageBonusBadge(inputEl) {
    const row = inputEl.closest('.pkg-row');
    if (!row) return;
    const badge = row.querySelector('.pkg-bonus-badge');
    if (!badge) return;
    const info = parseCantidadYBonus(inputEl.value);
    const bonusColor = (row.querySelector('.pkg-bonus-color')?.value || row.querySelector('.pkg-color')?.value || '#22d3ee');
    if (info.tieneBonus) {
        badge.textContent = '🎁 Bonus: ' + info.bonusTexto + ' (' + info.totalNombre + ')';
        applyBonusBadgeColor(badge, bonusColor);
        badge.classList.remove('hidden');
    } else {
        badge.classList.add('hidden');
    }
}

function togglePkgColors(btn) {
    const wrap = btn.closest('.pkg-row')?.querySelector('.pkg-colors-wrap');
    if (!wrap) return;
    const abierto = wrap.classList.toggle('open');
    const chev = btn.querySelector('.pkg-chev');
    if (chev) chev.style.transform = abierto ? 'rotate(180deg)' : 'rotate(0deg)';
    btn.setAttribute('aria-expanded', abierto ? 'true' : 'false');
}

function togglePkgEdit(row) {
    if (!row) return;
    const abierto = row.classList.toggle('open');
    const lbl = row.querySelector('.pkg-mini-edit-text');
    if (lbl) lbl.textContent = abierto ? 'Cerrar edición ✕' : '✏️ Editar';
}

function actualizarTituloPkg(input) {
    const row = input.closest('.pkg-row');
    if (!row) return;
    const info = parseCantidadYBonus(input.value);
    const t = row.querySelector('.pkg-titulo');
    if (t) t.textContent = info.baseTexto || 'Nuevo paquete';
}

function actualizarPrecioPkg(input) {
    const row = input.closest('.pkg-row');
    if (!row) return;
    const chip = row.querySelector('.pkg-mini-precio');
    if (!chip) return;
    const v = (input.value || '').trim();
    chip.textContent = v ? 'Bs. ' + v : 'Sin precio';
}

function addGamePackageRow(pkg = { cantidad: '', precio: '', central_id: '', logo: '', color: '#22d3ee', bonus_color: '', quantity_color: '#ffffff', price_bar_color: '', price_color: '#34d399' }) {
    const list = document.getElementById('juego-paquetes-list');
    if (!list) return;

    const infoInicial = parseCantidadYBonus(pkg.cantidad || '');
    const colorInicial = /^#[0-9A-Fa-f]{6}$/.test(pkg.color || '') ? pkg.color.toLowerCase() : '#22d3ee';
    const bonusColorInicial = /^#[0-9A-Fa-f]{6}$/.test(pkg.bonus_color || '') ? pkg.bonus_color.toLowerCase() : colorInicial;
    const quantityColorInicial = /^#[0-9A-Fa-f]{6}$/.test(pkg.quantity_color || '') ? pkg.quantity_color.toLowerCase() : '#ffffff';
    const priceBarColorInicial = /^#[0-9A-Fa-f]{6}$/.test(pkg.price_bar_color || '') ? pkg.price_bar_color.toLowerCase() : colorInicial;
    const priceColorInicial = /^#[0-9A-Fa-f]{6}$/.test(pkg.price_color || '') ? pkg.price_color.toLowerCase() : '#34d399';
    const gameLogo = (document.getElementById('juego-logo')?.value || '').trim();
    const logoInicial = (pkg.logo || '').trim() || gameLogo || 'https://placehold.co/64x64/0f172a/22d3ee?text=PKG';

    const dotsHtml = PKG_COLOR_PRESETS.map(c =>
        '<button type="button" data-color="' + c.hex + '" onclick="setPackageCardColor(this.closest(\'.pkg-row\'), \'' + c.hex + '\')" ' +
        'class="pkg-color-dot ' + (c.hex.toLowerCase() === colorInicial ? 'active' : '') + '" ' +
        'style="background:' + c.hex + '; color:' + c.hex + ';" title="' + c.name + '"></button>'
    ).join('');

    const bonusDotsHtml = PKG_COLOR_PRESETS.map(c =>
        '<button type="button" data-color="' + c.hex + '" onclick="setPackageBonusColor(this.closest(\'.pkg-row\'), \'' + c.hex + '\')" ' +
        'class="pkg-color-dot pkg-bonus-color-dot ' + (c.hex.toLowerCase() === bonusColorInicial ? 'active' : '') + '" ' +
        'style="background:' + c.hex + '; color:' + c.hex + ';" title="Bonus ' + c.name + '"></button>'
    ).join('');

    const quantityDotsHtml = PKG_COLOR_PRESETS.map(c =>
        '<button type="button" data-color="' + c.hex + '" onclick="setPackageQuantityColor(this.closest(\'.pkg-row\'), \'' + c.hex + '\')" ' +
        'class="pkg-color-dot pkg-quantity-color-dot ' + (c.hex.toLowerCase() === quantityColorInicial ? 'active' : '') + '" ' +
        'style="background:' + c.hex + '; color:' + c.hex + ';" title="Cantidad ' + c.name + '"></button>'
    ).join('');

    const priceBarDotsHtml = PKG_COLOR_PRESETS.map(c =>
        '<button type="button" data-color="' + c.hex + '" onclick="setPackagePriceBarColor(this.closest(\'.pkg-row\'), \'' + c.hex + '\')" ' +
        'class="pkg-color-dot pkg-price-bar-color-dot ' + (c.hex.toLowerCase() === priceBarColorInicial ? 'active' : '') + '" ' +
        'style="background:' + c.hex + '; color:' + c.hex + ';" title="Barra Precio ' + c.name + '"></button>'
    ).join('');

    const priceDotsHtml = PKG_COLOR_PRESETS.map(c =>
        '<button type="button" data-color="' + c.hex + '" onclick="setPackagePriceColor(this.closest(\'.pkg-row\'), \'' + c.hex + '\')" ' +
        'class="pkg-color-dot pkg-price-color-dot ' + (c.hex.toLowerCase() === priceColorInicial ? 'active' : '') + '" ' +
        'style="background:' + c.hex + '; color:' + c.hex + ';" title="Color Precio ' + c.name + '"></button>'
    ).join('');

    const bloqueColor = (titulo, dots, clsPicker, clsHidden, inicial, fnNombre) =>
        '<div class="pkg-color-block">' +
            '<p class="pkg-color-label">' + titulo + '</p>' +
            '<div class="flex items-center gap-1.5 flex-wrap">' +
                dots +
                '<input type="color" value="' + inicial + '" oninput="' + fnNombre + '(this.closest(\'.pkg-row\'), this.value)" class="' + clsPicker + ' w-6 h-6 rounded-md border border-slate-600 bg-slate-950 cursor-pointer shrink-0" title="Color personalizado">' +
                '<input type="hidden" class="' + clsHidden + '" value="' + inicial + '">' +
            '</div>' +
        '</div>';

    const precioMini = String(pkg.precio ?? '').trim();

    const row = document.createElement('div');
    row.className = 'pkg-row pkg-card-v2';
    row.innerHTML =
        '<div class="pkg-card-mini" onclick="togglePkgEdit(this.closest(\'.pkg-row\'))">' +
            '<img src="' + escapeHtmlPanel(logoInicial) + '" onerror="this.src=\'https://placehold.co/64x64/0f172a/22d3ee?text=PKG\'" class="pkg-logo-preview pkg-mini-logo">' +
            '<div class="pkg-mini-info">' +
                '<p class="pkg-titulo">' + escapeHtmlPanel(infoInicial.baseTexto || 'Nuevo paquete') + '</p>' +
                '<p class="pkg-mini-precio">' + (precioMini ? 'Bs. ' + escapeHtmlPanel(precioMini) : 'Sin precio') + '</p>' +
            '</div>' +
            '<span class="pkg-mini-caret">▾</span>' +
            '<button type="button" onclick="event.stopPropagation(); this.closest(\'.pkg-row\').remove()" class="pkg-mini-delete" title="Eliminar paquete">🗑</button>' +
            '<div class="pkg-mini-overlay"><span class="pkg-mini-overlay-text pkg-mini-edit-text">✏️ Editar</span></div>' +
        '</div>' +

        '<div class="pkg-card-body">' +
            '<div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5">' +
                '<div class="sm:col-span-4">' +
                    '<label class="pkg-field-label">Cantidad (ej. 100+10)</label>' +
                    '<input type="text" oninput="updatePackageBonusBadge(this); actualizarTituloPkg(this)" class="pkg-cantidad manual-neon-input w-full rounded-xl px-3.5 py-2.5 text-white font-bold text-xs" placeholder="Ej: 100+10" value="' + escapeHtmlPanel(pkg.cantidad || '') + '" required>' +
                '</div>' +
                '<div class="sm:col-span-3">' +
                    '<label class="pkg-field-label">Precio (Bs.)</label>' +
                    '<input type="number" step="0.01" min="0" oninput="actualizarPrecioPkg(this)" class="pkg-precio manual-neon-input w-full rounded-xl px-3.5 py-2.5 text-emerald-300 font-bold text-xs" placeholder="750" value="' + escapeHtmlPanel(pkg.precio ?? '') + '" required>' +
                '</div>' +
                '<div class="sm:col-span-5">' +
                    '<label class="pkg-field-label">ID de Central (UUID del paquete)</label>' +
                    '<input type="text" class="pkg-central-id manual-neon-input w-full rounded-xl px-3.5 py-2.5 text-purple-300 font-bold text-xs" placeholder="Vacío = entrega manual" value="' + escapeHtmlPanel(pkg.central_id || pkg.productId || '') + '">' +
                '</div>' +
            '</div>' +

            '<div>' +
                '<label class="pkg-field-label">Logo del paquete (opcional)</label>' +
                '<input type="text" oninput="updatePackageLogoPreview(this)" class="pkg-logo manual-neon-input w-full rounded-xl px-3.5 py-2.5 text-slate-200 font-bold text-xs" placeholder="https://... o bin/paquete.webp" value="' + escapeHtmlPanel(pkg.logo || '') + '">' +
            '</div>' +

            '<button type="button" onclick="togglePkgColors(this)" class="pkg-colors-toggle" aria-expanded="false">' +
                '<span>🎨 Colores y diseño del paquete</span>' +
                '<span class="pkg-chev">▾</span>' +
            '</button>' +

            '<div class="pkg-colors-wrap">' +
                bloqueColor('COLOR PAQUETE', dotsHtml, 'pkg-color-picker-native', 'pkg-color', colorInicial, 'setPackageCardColor') +
                bloqueColor('COLOR BONUS', bonusDotsHtml, 'pkg-color-picker-native pkg-bonus-color-picker-native', 'pkg-bonus-color', bonusColorInicial, 'setPackageBonusColor') +
                bloqueColor('COLOR CANTIDAD', quantityDotsHtml, 'pkg-color-picker-native pkg-quantity-color-picker-native', 'pkg-quantity-color', quantityColorInicial, 'setPackageQuantityColor') +
                bloqueColor('BARRA PRECIO', priceBarDotsHtml, 'pkg-color-picker-native pkg-price-bar-color-picker-native', 'pkg-price-bar-color', priceBarColorInicial, 'setPackagePriceBarColor') +
                bloqueColor('COLOR PRECIO', priceDotsHtml, 'pkg-color-picker-native pkg-price-color-picker-native', 'pkg-price-color', priceColorInicial, 'setPackagePriceColor') +
            '</div>' +

            '<div><div class="pkg-bonus-badge ' + (infoInicial.tieneBonus ? '' : 'hidden') + ' text-xs font-extrabold rounded-xl px-3 py-1.5 inline-block"></div></div>' +
        '</div>';

    list.appendChild(row);
    setPackageCardColor(row, colorInicial);
    setPackageBonusColor(row, bonusColorInicial);
    setPackageQuantityColor(row, quantityColorInicial);
    setPackagePriceBarColor(row, priceBarColorInicial);
    setPackagePriceColor(row, priceColorInicial);
    if (infoInicial.tieneBonus) updatePackageBonusBadge(row.querySelector('.pkg-cantidad'));
}

function collectGamePackageRows() {
    const rows = document.querySelectorAll('#juego-paquetes-list .pkg-row');
    const paquetes = [];
    rows.forEach(r => {
        const cantidad = (r.querySelector('.pkg-cantidad')?.value || '').trim();
        const precio = parseFloat(r.querySelector('.pkg-precio')?.value || '0');
        const central_id = (r.querySelector('.pkg-central-id')?.value || '').trim();
        const logo = (r.querySelector('.pkg-logo')?.value || '').trim();
        const color = (r.querySelector('.pkg-color')?.value || '#22d3ee').trim();
        const bonus_color = (r.querySelector('.pkg-bonus-color')?.value || color).trim();
        const quantity_color = (r.querySelector('.pkg-quantity-color')?.value || '#ffffff').trim();
        const price_bar_color = (r.querySelector('.pkg-price-bar-color')?.value || color).trim();
        const price_color = (r.querySelector('.pkg-price-color')?.value || '#34d399').trim();
        if (cantidad && !Number.isNaN(precio)) {
            paquetes.push({ cantidad, precio, central_id, logo, color, bonus_color, quantity_color, price_bar_color, price_color });
        }
    });
    return paquetes;
}

function normalizarJuegoItem(g) {
    let pkgs = g.paquetes;
    if (!Array.isArray(pkgs) && typeof g.paquetes_json === 'string') {
        try { pkgs = JSON.parse(g.paquetes_json); } catch (_) { pkgs = []; }
    }
    return {
        ...g,
        id: g.id,
        nombre: g.nombre || '',
        logo: g.logo || g.icono || '',
        descripcion: g.descripcion || '',
        paso1_titulo: g.paso1_titulo || '',
        id_placeholder: g.id_placeholder || '',
        paso2_titulo: g.paso2_titulo || '',
        guia_tip: g.guia_tip || '',
        soporta_pase: Boolean(Number(g.soporta_pase)),
        activo: g.activo === undefined ? true : Boolean(Number(g.activo)),
        paquetes: Array.isArray(pkgs)
            ? pkgs.map(p => {
                const baseColor = /^#[0-9A-Fa-f]{6}$/.test(p.color || '') ? p.color.toLowerCase() : '#22d3ee';
                const bonusColor = /^#[0-9A-Fa-f]{6}$/.test(p.bonus_color || '') ? p.bonus_color.toLowerCase() : baseColor;
                const quantityColor = /^#[0-9A-Fa-f]{6}$/.test(p.quantity_color || '') ? p.quantity_color.toLowerCase() : '#ffffff';
                const priceBarColor = /^#[0-9A-Fa-f]{6}$/.test(p.price_bar_color || '') ? p.price_bar_color.toLowerCase() : baseColor;
                const priceColor = /^#[0-9A-Fa-f]{6}$/.test(p.price_color || '') ? p.price_color.toLowerCase() : '#34d399';
                return {
                    ...p,
                    logo: p.logo || '',
                    color: baseColor,
                    bonus_color: bonusColor,
                    quantity_color: quantityColor,
                    price_bar_color: priceBarColor,
                    price_color: priceColor
                };
            })
            : []
    };
}

async function loadGamesCatalog() {
    let lista = [];
    try {
        const res = await api('/api/juegos');
        lista = Array.isArray(res) ? res : (res.juegos || []);
    } catch (_) {
        try {
            const resAdmin = await api('/api/admin/juegos');
            lista = Array.isArray(resAdmin) ? resAdmin : (resAdmin.juegos || []);
        } catch (__) {
            try {
                const raw = localStorage.getItem('neonbit_games_catalog');
                lista = raw ? JSON.parse(raw) : [];
            } catch (___) {
                lista = [];
            }
        }
    }

    gamesCatalogCache = lista.length
        ? lista.map(normalizarJuegoItem)
        : DEFAULT_GAMES_CATALOG.map(normalizarJuegoItem);

    localStorage.setItem('neonbit_games_catalog', JSON.stringify(gamesCatalogCache));
    populateManualGameSelect();
    renderGamesCatalogGrid();
    syncManualRechargeUI();

    const list = document.getElementById('juego-paquetes-list');
    if (list && list.children.length === 0) {
        addGamePackageRow();
    }
}

function populateManualGameSelect() {
    const sel = document.getElementById('manual-juego');
    if (!sel) return;
    const prev = sel.value;
    const activos = gamesCatalogCache.filter(g => g.activo !== false);
    const lista = activos.length ? activos : DEFAULT_GAMES_CATALOG;

    sel.innerHTML = lista.map(g =>
        '<option value="' + escapeHtmlPanel(g.nombre) + '">' + escapeHtmlPanel(g.nombre) + '</option>'
    ).join('');

    if (prev && lista.some(g => g.nombre === prev)) sel.value = prev;
}

function getSelectedManualGameConfig() {
    const nombreSel = (document.getElementById('manual-juego')?.value || '').trim().toLowerCase();
    return gamesCatalogCache.find(g => g.nombre.toLowerCase() === nombreSel)
        || gamesCatalogCache[0]
        || DEFAULT_GAMES_CATALOG[0];
}

function renderGamesCatalogGrid() {
    const grid = document.getElementById('juegos-catalogo-grid');
    if (!grid) return;

    if (!gamesCatalogCache.length) {
        grid.innerHTML = '<div class="col-span-full text-center text-xs text-slate-400 py-8">No hay juegos registrados todavía.</div>';
        return;
    }

    grid.innerHTML = gamesCatalogCache.map(g => {
        const pkgs = Array.isArray(g.paquetes) ? g.paquetes : [];
        const safeId = escapeHtmlPanel(String(g.id));
        const pkgsHtml = pkgs.length
            ? pkgs.map(p => {
                const info = parseCantidadYBonus(p.cantidad);
                const cid = p.central_id || p.productId || 'Manual / Sin UUID';
                const pkgColor = /^#[0-9A-Fa-f]{6}$/.test(p.color || '') ? p.color : '#22d3ee';
                const bonusColor = /^#[0-9A-Fa-f]{6}$/.test(p.bonus_color || '') ? p.bonus_color : pkgColor;
                const quantityColor = /^#[0-9A-Fa-f]{6}$/.test(p.quantity_color || '') ? p.quantity_color : '#ffffff';
                const priceBarColor = /^#[0-9A-Fa-f]{6}$/.test(p.price_bar_color || '') ? p.price_bar_color : pkgColor;
                const priceColor = /^#[0-9A-Fa-f]{6}$/.test(p.price_color || '') ? p.price_color : '#34d399';
                const pkgRgb = hexToRgbString(pkgColor);
                const barRgb = hexToRgbString(priceBarColor);
                const pkgImg = (p.logo || '').trim() || g.logo || 'https://placehold.co/48x48/0f172a/22d3ee?text=PKG';

                return (
                    '<div class="pkg-neon-card flex items-center gap-2.5 text-[11px] px-2.5 py-2 rounded-xl" style="--pkg-rgb:' + pkgRgb + '; --pkg-hex:' + pkgColor + ';">' +
                        '<img src="' + escapeHtmlPanel(pkgImg) + '" onerror="this.src=\'https://placehold.co/48x48/0f172a/22d3ee?text=PKG\'" class="w-8 h-8 rounded-lg object-cover border border-white/20 bg-slate-950 shrink-0">' +
                        '<div class="min-w-0 flex-1 flex flex-col gap-0.5">' +
                            '<div class="flex items-center justify-between gap-2">' +
                                '<span class="font-bold truncate" style="color:' + quantityColor + ';">' + escapeHtmlPanel(info.baseTexto) +
                                    (info.tieneBonus ? ' <span class="font-extrabold" style="color:' + bonusColor + ';">' + escapeHtmlPanel(info.bonusTexto) + '</span>' : '') +
                                '</span>' +
                                '<span class="font-mono font-extrabold shrink-0 px-2 py-0.5 rounded-md" style="color:' + priceColor + '; background:rgba(' + barRgb + ', 0.18); border:1px solid rgba(' + barRgb + ', 0.45);">Bs. ' + Number(p.precio).toFixed(2) + '</span>' +
                            '</div>' +
                            '<span class="text-[10px] text-slate-300/80 font-mono truncate">🔌 ' + escapeHtmlPanel(cid) + '</span>' +
                        '</div>' +
                    '</div>'
                );
              }).join('')
            : '<p class="text-[11px] text-slate-500">Sin paquetes cargados</p>';

        return (
            '<div class="manual-field-card flex flex-col justify-between gap-4">' +
                '<div class="space-y-3">' +
                    '<div class="flex items-center gap-3">' +
                        '<img src="' + escapeHtmlPanel(g.logo || '') + '" onerror="this.src=\'https://placehold.co/80x80/0f172a/22d3ee?text=GAME\'" class="w-12 h-12 rounded-2xl object-cover border border-cyan-400/50 bg-slate-950 shrink-0">' +
                        '<div class="min-w-0">' +
                            '<h3 class="text-sm font-black text-white truncate">' + escapeHtmlPanel(g.nombre) + '</h3>' +
                            '<p class="text-[11px] text-slate-400">' + pkgs.length + ' paquete(s) • ' + (g.soporta_pase ? 'Pase + Directo' : 'Solo Directo') + '</p>' +
                        '</div>' +
                    '</div>' +
                    '<div class="space-y-2 max-h-56 overflow-y-auto pr-1">' + pkgsHtml + '</div>' +
                '</div>' +
                '<div class="flex items-center justify-end gap-2 pt-2 border-t border-slate-800/80">' +
                    '<button type="button" onclick="editGameCatalogItem(\'' + safeId + '\')" class="px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/40 text-sky-300 text-[11px] font-bold">Editar</button>' +
                    '<button type="button" onclick="deleteGameCatalogItem(\'' + safeId + '\')" class="px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/40 text-rose-300 text-[11px] font-bold">Eliminar</button>' +
                '</div>' +
            '</div>'
        );
    }).join('');
}

function abrirNuevoJuego() {
    resetGameForm();
    const shell = document.getElementById('juego-form-shell');
    const bar = document.getElementById('juego-form-closed-bar');
    const btnCancel = document.getElementById('btn-cancelar-juego');
    if (shell) shell.classList.remove('hidden');
    if (bar) bar.classList.add('hidden');
    if (btnCancel) btnCancel.classList.remove('hidden');
    if (shell) shell.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function editGameCatalogItem(id) {
    const g = gamesCatalogCache.find(x => String(x.id) === String(id));
    if (!g) return;

    document.getElementById('juego-edit-id').value = g.id;
    document.getElementById('juego-nombre').value = g.nombre || '';
    document.getElementById('juego-logo').value = g.logo || '';
    previewGameLogo(g.logo || '');
    document.getElementById('juego-soporta-pase').value = g.soporta_pase ? '1' : '0';
    if (document.getElementById('juego-descripcion')) document.getElementById('juego-descripcion').value = g.descripcion || '';
    if (document.getElementById('juego-guia-tip')) document.getElementById('juego-guia-tip').value = g.guia_tip || '';

    const list = document.getElementById('juego-paquetes-list');
    if (list) {
        list.innerHTML = '';
        const pkgs = Array.isArray(g.paquetes) && g.paquetes.length
            ? g.paquetes
            : [{ cantidad: '', precio: '', central_id: '', logo: '', color: '#22d3ee', bonus_color: '#22d3ee', quantity_color: '#ffffff', price_bar_color: '#22d3ee', price_color: '#34d399' }];
        pkgs.forEach(p => addGamePackageRow(p));
    }

    document.getElementById('juego-form-title').innerHTML = '<span>✏️</span> <span>Editando: ' + escapeHtmlPanel(g.nombre) + '</span>';
    document.getElementById('juego-submit-label').textContent = 'Actualizar Juego';
    document.getElementById('btn-cancelar-juego').classList.remove('hidden');

    const shell = document.getElementById('juego-form-shell');
    const bar = document.getElementById('juego-form-closed-bar');
    if (shell) shell.classList.remove('hidden');
    if (bar) bar.classList.add('hidden');
    if (shell) shell.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function resetGameForm() {
    document.getElementById('juego-edit-id').value = '';
    document.getElementById('form-juego-catalogo')?.reset();
    previewGameLogo('');
    const list = document.getElementById('juego-paquetes-list');
    if (list) {
        list.innerHTML = '';
        addGamePackageRow();
    }
    document.getElementById('juego-form-title').innerHTML = '<span>➕</span> <span>Registrar / Editar Juego</span>';
    document.getElementById('juego-submit-label').textContent = 'Guardar Juego y Paquetes';
    document.getElementById('btn-cancelar-juego').classList.add('hidden');

    const shell = document.getElementById('juego-form-shell');
    const bar = document.getElementById('juego-form-closed-bar');
    if (shell) shell.classList.add('hidden');
    if (bar) bar.classList.remove('hidden');
}

async function saveGameCatalogItem(e) {
    if (e) e.preventDefault();
    const editId = document.getElementById('juego-edit-id').value.trim();
    const nombre = (document.getElementById('juego-nombre').value || '').trim();
    const logo = (document.getElementById('juego-logo').value || '').trim();
    const soporta_pase = document.getElementById('juego-soporta-pase').value === '1';
    const descripcion = (document.getElementById('juego-descripcion')?.value || '').trim();
    const guia_tip = (document.getElementById('juego-guia-tip')?.value || '').trim();
    const paquetes = collectGamePackageRows();

    if (!nombre || !logo) {
        return toast('Completa Nombre y Logo del juego', 'error');
    }
    if (!paquetes.length) {
        return toast('Agrega al menos un paquete con Cantidad y Precio', 'error');
    }

    const slug = nombre
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '') || ('juego' + Date.now());

    const central_id = paquetes[0].central_id || '';
    const payload = {
        id: editId || slug,
        nombre,
        logo,
        icono: logo,
        descripcion,
        guia_tip,
        central_id,
        soporta_pase: soporta_pase ? 1 : 0,
        paquetes,
        activo: 1
    };

    try {
        await api('/api/admin/juegos', 'POST', payload);
        await loadGamesCatalog();
    } catch (_) {
        try {
            if (editId) await api('/api/juegos/' + encodeURIComponent(editId), 'PUT', payload);
            else await api('/api/juegos', 'POST', payload);
            await loadGamesCatalog();
        } catch (__) {
            const itemLocal = normalizarJuegoItem(payload);
            if (editId) {
                const idx = gamesCatalogCache.findIndex(x => String(x.id) === String(editId));
                if (idx !== -1) gamesCatalogCache[idx] = itemLocal;
            } else {
                gamesCatalogCache.push(itemLocal);
            }
            localStorage.setItem('neonbit_games_catalog', JSON.stringify(gamesCatalogCache));
            populateManualGameSelect();
            renderGamesCatalogGrid();
            syncManualRechargeUI();
        }
    }

    resetGameForm();
    toast(editId ? 'Juego y paquetes actualizados' : 'Juego registrado con éxito');
}

function nbConfirm(titulo, mensaje, textoOk = 'Sí, Eliminar') {
    return new Promise(resolve => {
        const modal = document.getElementById('nb-confirm-modal');
        if (!modal) return resolve(window.confirm(mensaje));
        document.getElementById('nb-confirm-title').textContent = titulo;
        document.getElementById('nb-confirm-msg').textContent = mensaje;
        document.getElementById('nb-confirm-ok').textContent = textoOk;
        modal.classList.remove('hidden');
        const ok = document.getElementById('nb-confirm-ok');
        const cancel = document.getElementById('nb-confirm-cancel');
        const cerrar = (val) => {
            modal.classList.add('hidden');
            ok.onclick = null;
            cancel.onclick = null;
            resolve(val);
        };
        ok.onclick = () => cerrar(true);
        cancel.onclick = () => cerrar(false);
        modal.onclick = (e) => { if (e.target === modal) cerrar(false); };
    });
}

async function deleteGameCatalogItem(id) {
    if (!(await nbConfirm('Eliminar Juego', '¿Eliminar este juego y todos sus paquetes?'))) return;
    try {
        await api('/api/admin/juegos/' + encodeURIComponent(id), 'DELETE');
        await loadGamesCatalog();
    } catch (_) {
        try {
            await api('/api/juegos/' + encodeURIComponent(id), 'DELETE');
            await loadGamesCatalog();
        } catch (__) {
            gamesCatalogCache = gamesCatalogCache.filter(x => String(x.id) !== String(id));
            localStorage.setItem('neonbit_games_catalog', JSON.stringify(gamesCatalogCache));
            populateManualGameSelect();
            renderGamesCatalogGrid();
            syncManualRechargeUI();
        }
    }
    toast('Juego eliminado');
}

// ==========================================
// CONTROLES DE RECARGAS MANUALES
// ==========================================
function syncManualRechargeUI() {
    const gameCfg = getSelectedManualGameConfig();
    const modSelect = document.getElementById('manual-modalidad-ff');
    if (!modSelect) return;

    const permitePase = gameCfg.nombre.toLowerCase().includes('free fire');

    if (permitePase) {
        modSelect.innerHTML =
            '<option value="pase">Pasarela</option>' +
            '<option value="directo">Directo por ID</option>';
        modSelect.disabled = false;
    } else {
        modSelect.innerHTML = '<option value="directo">Directo por ID</option>';
        modSelect.value = 'directo';
    }

    syncManualModalidadUI();

    lastCheckedPlayerKey = '';
    const pid = (document.getElementById('manual-player-id')?.value || '').trim();
    if (pid.length >= 5) {
        verificarNicknameManual(false);
    }
}

function syncManualModalidadUI() {
    const gameCfg = getSelectedManualGameConfig();
    const modSelect = document.getElementById('manual-modalidad-ff');
    const btnVerify = document.getElementById('btn-manual-verify-passes');
    if (!modSelect || !btnVerify) return;

    const esFFConPase = gameCfg.nombre.toLowerCase().includes('free fire') && modSelect.value === 'pase';
    btnVerify.classList.toggle('hidden', !esFFConPase);
}

function onManualPlayerIdInput() {
    const pidInput = document.getElementById('manual-player-id');
    const nickInput = document.getElementById('manual-nickname');
    const statusEl = document.getElementById('manual-nick-status');
    if (!pidInput || !nickInput || !statusEl) return;

    const pid = pidInput.value.trim();
    clearTimeout(manualNickDebounceTimer);

    if (!pid) {
        nickInput.value = '';
        lastCheckedPlayerKey = '';
        statusEl.className = 'text-[10px] font-bold text-slate-400';
        statusEl.textContent = 'Esperando ID';
        return;
    }

    statusEl.className = 'text-[10px] font-bold text-cyan-300';
    statusEl.textContent = '⏳ Escribiendo...';

    manualNickDebounceTimer = setTimeout(() => {
        if (pid.length >= 5) {
            verificarNicknameManual(false);
        }
    }, 650);
}

async function verificarNicknameManual(forzar = false) {
    const juego = document.getElementById('manual-juego')?.value || 'Free Fire';
    const pid = (document.getElementById('manual-player-id')?.value || '').trim();
    const nickInput = document.getElementById('manual-nickname');
    const statusEl = document.getElementById('manual-nick-status');
    if (!nickInput || !statusEl) return;

    if (!pid) {
        if (forzar) toast('Escribe primero el ID del jugador', 'error');
        return;
    }

    const cacheKey = juego + ':' + pid;
    if (!forzar && cacheKey === lastCheckedPlayerKey && nickInput.value) return;

    statusEl.className = 'text-[10px] font-bold text-amber-300';
    statusEl.textContent = '🔍 Verificando...';
    nickInput.value = '';

    try {
        let data = null;
        try {
            data = await api('/api/validar-jugador', 'POST', { juego, playerId: pid, id: pid });
        } catch (_) {
            data = await api('/api/verificar-jugador?juego=' + encodeURIComponent(juego) + '&playerId=' + encodeURIComponent(pid));
        }

        const nickname = data?.nickname || data?.nombre || data?.playerName || '';
        if (nickname) {
            nickInput.value = nickname;
            lastCheckedPlayerKey = cacheKey;
            statusEl.className = 'text-[10px] font-extrabold text-emerald-300';
            statusEl.textContent = '✅ Verificado';
        } else {
            lastCheckedPlayerKey = '';
            statusEl.className = 'text-[10px] font-bold text-rose-300';
            statusEl.textContent = '❌ ID no encontrado';
        }
    } catch (e) {
        lastCheckedPlayerKey = '';
        statusEl.className = 'text-[10px] font-bold text-rose-300';
        statusEl.textContent = '⚠️ Sin verificar';
        if (forzar) toast(e.message || 'No se pudo verificar el ID', 'error');
    }
}

// ==========================================
// MODAL RECREADOR DE RECIBO
// ==========================================
function calcularDiamantesEntrega(orden) {
    const qty = Math.max(1, Number(orden.cantidad || 1));
    const paqueteStr = String(orden.paquete || '');
    const match = paqueteStr.match(/(\d[\d.,]*)\s*(?:diamantes?|dia|💎|d)/i);

    if (match) {
        const baseNum = parseInt(match[1].replace(/[.,]/g, ''), 10);
        if (!Number.isNaN(baseNum) && baseNum > 0) {
            return (baseNum * qty) + ' Diamantes';
        }
    }

    const soloNum = paqueteStr.match(/\d[\d.,]*/);
    if (soloNum) {
        const baseNum = parseInt(soloNum[0].replace(/[.,]/g, ''), 10);
        if (!Number.isNaN(baseNum) && baseNum > 0) {
            return (baseNum * qty) + ' Diamantes';
        }
    }

    return qty + ' Diamantes';
}

function formatearFechaReciboVE(fechaIso) {
    const f = fechaIso ? new Date(fechaIso) : new Date();
    if (Number.isNaN(f.getTime())) return String(fechaIso || '');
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

function openRecreatedReceiptModal(ordenId, ordenDirecta = null) {
    const orden = ordenDirecta || recargasCache.find(r => Number(r.id) === Number(ordenId));
    if (!orden) {
        return toast('No se encontró la orden #' + ordenId, 'error');
    }

    const modal = document.getElementById('recreated-receipt-modal');
    if (!modal) return;

    const card = document.getElementById('rec-status-card');
    const iconEl = document.getElementById('rec-loader-icon');
    const titleEl = document.getElementById('rec-receipt-title');
    const subEl = document.getElementById('rec-receipt-subtitle');
    const pillEl = document.getElementById('rec-receipt-order-pill');
    const paso1 = document.getElementById('rec-paso-1');
    const paso2 = document.getElementById('rec-paso-2');
    const paso3 = document.getElementById('rec-paso-3');
    const refEl = document.getElementById('rec-receipt-ref');
    const playerEl = document.getElementById('rec-receipt-player');
    const diamondsEl = document.getElementById('rec-receipt-diamonds');
    const slotFecha = document.getElementById('rec-slot-fecha');
    const espFecha = document.getElementById('rec-esp-fecha');

    const estado = String(orden.estado || 'completada').toLowerCase();

    card.classList.remove('estado-completada', 'estado-rechazada');
    titleEl.classList.remove('titulo-completada', 'titulo-rechazada');
    pillEl.classList.remove('badge-completada', 'badge-rechazada');
    [paso1, paso2, paso3].forEach(p => p && p.classList.remove('completado', 'activo', 'rechazado'));

    if (estado === 'completada') {
        card.classList.add('estado-completada');
        titleEl.classList.add('titulo-completada');
        titleEl.textContent = '✅ ¡Recarga Enviada!';
        subEl.textContent = 'Tu pago fue verificado con éxito y los diamantes ya fueron enviados a tu cuenta.';
        pillEl.classList.add('badge-completada');
        pillEl.textContent = '🎉 Orden #' + orden.id + ' Completada';
        if (iconEl) iconEl.textContent = '💎';

        [paso1, paso2, paso3].forEach(p => p && p.classList.add('completado'));

        if (slotFecha && espFecha) {
            const fechaOrigen = orden.fecha_aprobacion || orden.updated_at || orden.created_at || orden.fecha_pago;
            espFecha.textContent = formatearFechaReciboVE(fechaOrigen);
            slotFecha.style.display = 'flex';
        }
    } else if (estado === 'rechazada') {
        card.classList.add('estado-rechazada');
        titleEl.classList.add('titulo-rechazada');
        titleEl.textContent = '❌ Pago Rechazado';
        subEl.innerHTML = '<span class="rec-motivo-rechazo">Motivo: ' + escapeHtmlPanel(orden.motivo_rechazo || 'No pudimos verificar tu transferencia.') + '</span>Si crees que es un error, escríbenos por WhatsApp con tu comprobante.';
        pillEl.classList.add('badge-rechazada');
        pillEl.textContent = '⚠️ Orden #' + orden.id + ' Rechazada';
        if (iconEl) iconEl.textContent = '❌';

        if (paso1) paso1.classList.add('completado');
        if (paso2) paso2.classList.add('rechazado');
        if (slotFecha) slotFecha.style.display = 'none';
    } else {
        titleEl.textContent = 'VERIFICANDO TU PAGO';
        subEl.textContent = 'Estamos validando tu pago. Al confirmarse, tus diamantes se acreditarán automáticamente.';
        pillEl.textContent = '⏱ Tiempo estimado: 2 a 5 minutos';
        if (iconEl) iconEl.textContent = '⚡';

        if (paso1) paso1.classList.add('completado');
        if (paso2) paso2.classList.add('activo');
        if (slotFecha) slotFecha.style.display = 'none';
    }

    const metodoPago = orden.banco_origen ? (' (' + orden.banco_origen + ')') : ' (Pago Móvil)';
    if (refEl) {
        refEl.textContent = '#' + (orden.referencia || '—') + metodoPago;
    }

    if (playerEl) {
        const nick = orden.nickname || 'Jugador';
        const pid = orden.player_id || '';
        playerEl.textContent = pid ? (nick + ' (' + pid + ')') : nick;
    }

    if (diamondsEl) {
        diamondsEl.textContent = calcularDiamantesEntrega(orden);
    }

    modal.classList.remove('hidden');
}

function closeRecreatedReceiptModal() {
    const modal = document.getElementById('recreated-receipt-modal');
    if (modal) modal.classList.add('hidden');
}

// ==========================================
// RECARGAS WEB & WHATSAPP
// ==========================================
function switchRecargasMode(modo) {
    const btnWeb = document.getElementById('big-tab-web');
    const btnWs = document.getElementById('big-tab-ws');
    const subWeb = document.getElementById('subview-recargas-web');
    const viewWs = document.getElementById('view-whatsapp');

    if (modo === 'web') {
        if (btnWeb) btnWeb.className = 'p-4 rounded-2xl border-2 border-cyan-400 bg-cyan-500/15 text-left flex items-center justify-between transition shadow-lg';
        if (btnWs) btnWs.className = 'p-4 rounded-2xl border border-slate-800 bg-slate-900/80 hover:border-emerald-500/50 text-left flex items-center justify-between transition';
        if (subWeb) subWeb.classList.remove('hidden');
        if (viewWs) viewWs.classList.add('hidden');
        loadRecargas();
    } else {
        if (btnWs) btnWs.className = 'p-4 rounded-2xl border-2 border-emerald-400 bg-emerald-500/15 text-left flex items-center justify-between transition shadow-lg';
        if (btnWeb) btnWeb.className = 'p-4 rounded-2xl border border-slate-800 bg-slate-900/80 hover:border-cyan-500/50 text-left flex items-center justify-between transition';
        if (subWeb) subWeb.classList.add('hidden');
        if (viewWs) viewWs.classList.remove('hidden');
        loadWhatsAppAccounts();
    }
}

let recargasCache = [];
let filtroRecargaActual = 'pendiente';
let origenRecargaActual = 'Web';

async function loadRecargas() {
    try {
        recargasCache = await api('/api/recargas');
        const pendWeb = recargasCache.filter(r => r.estado === 'pendiente' && r.origen !== 'WhatsApp').length;
        const pendWs = recargasCache.filter(r => r.estado === 'pendiente' && r.origen === 'WhatsApp').length;
        const bWeb = document.getElementById('badge-recargas-web');
        const bWs = document.getElementById('badge-recargas-ws');
        if (bWeb) bWeb.textContent = pendWeb;
        if (bWs) bWs.textContent = pendWs;
        renderRecargas();
        renderCompras();
    } catch (e) {}
}

function filtrarRecargas(estado, btn) {
    filtroRecargaActual = estado;
    document.querySelectorAll('.rec-filtro').forEach(b => {
        b.classList.remove(
            'bg-cyan-600', 'text-white',
            'active-pendiente', 'active-esperando_stock', 'active-completada', 'active-rechazada'
        );
    });
    if (btn) {
        btn.classList.add('active-' + estado);
    }
    renderRecargas();
}

let currentReceiptBlobUrl = null;

function revokeReceiptBlobUrl() {
    if (currentReceiptBlobUrl) {
        URL.revokeObjectURL(currentReceiptBlobUrl);
        currentReceiptBlobUrl = null;
    }
}

function obtenerUrlCaptureOrden(o) {
    return o?.capture_url || o?.captureUrl || o?.comprobante_url || '';
}

function normalizarRutaComprobante(rawUrl) {
    const limpia = String(rawUrl || '').trim();
    if (!limpia || limpia === 'null' || limpia === 'undefined') return '';
    if (/^(https?:\/\/|data:|blob:|\/)/i.test(limpia)) return limpia;
    return '/' + limpia.replace(/^\.\//, '');
}

async function openReceiptModal(url, ordenId) {
    const title = document.getElementById('receipt-modal-title');
    const img = document.getElementById('receipt-modal-img');
    const modal = document.getElementById('receipt-modal');
    if (!modal || !img) return;

    revokeReceiptBlobUrl();
    if (title) title.textContent = '🧾 Comprobante • Orden #' + ordenId;

    let fallback = document.getElementById('receipt-modal-fallback');
    if (!fallback) {
        fallback = document.createElement('div');
        fallback.id = 'receipt-modal-fallback';
        fallback.className = 'hidden py-8 px-4 rounded-xl bg-slate-950/90 border border-rose-500/30 text-center space-y-1.5';
        fallback.innerHTML =
            '<p class="text-sm font-extrabold text-rose-300">⚠️ Comprobante no disponible</p>' +
            '<p class="text-xs text-slate-400">No se encontró la imagen del capture para esta orden.</p>';
        img.parentNode.insertBefore(fallback, img.nextSibling);
    }

    const rutaFinal = normalizarRutaComprobante(url);
    img.onerror = null;
    modal.classList.remove('hidden');

    if (!rutaFinal) {
        img.classList.add('hidden');
        img.removeAttribute('src');
        fallback.classList.remove('hidden');
        return;
    }

    if (/^(data:|blob:)/i.test(rutaFinal)) {
        fallback.classList.add('hidden');
        img.classList.remove('hidden');
        img.onerror = function () {
            img.onerror = null;
            img.classList.add('hidden');
            fallback.classList.remove('hidden');
        };
        img.src = rutaFinal;
        return;
    }

    try {
        const headers = {};
        if (token) headers['Authorization'] = 'Bearer ' + token;
        const resp = await fetch(rutaFinal, { headers });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const blob = await resp.blob();
        currentReceiptBlobUrl = URL.createObjectURL(blob);
        fallback.classList.add('hidden');
        img.classList.remove('hidden');
        img.onerror = function () {
            img.onerror = null;
            img.classList.add('hidden');
            fallback.classList.remove('hidden');
        };
        img.src = currentReceiptBlobUrl;
    } catch (_) {
        img.classList.add('hidden');
        img.removeAttribute('src');
        fallback.classList.remove('hidden');
    }
}

function closeReceiptModal() {
    const modal = document.getElementById('receipt-modal');
    const img = document.getElementById('receipt-modal-img');
    const fallback = document.getElementById('receipt-modal-fallback');
    revokeReceiptBlobUrl();
    if (modal) modal.classList.add('hidden');
    if (img) {
        img.onerror = null;
        img.removeAttribute('src');
        img.classList.remove('hidden');
    }
    if (fallback) fallback.classList.add('hidden');
}

function renderRecargas() {
    const cont = document.getElementById('lista-recargas-web');
    if (!cont) return;
    const lista = recargasCache.filter(r =>
        r.estado === filtroRecargaActual &&
        (origenRecargaActual === 'WhatsApp' ? r.origen === 'WhatsApp' : r.origen !== 'WhatsApp')
    );

    if (!lista.length) {
        cont.innerHTML =
            '<div class="recargas-empty col-span-full py-12 px-6 rounded-2xl text-center neon-3d-card neon-3d-cyan flex flex-col items-center justify-center gap-2.5">' +
                '<div class="w-12 h-12 rounded-2xl bg-cyan-500/10 border border-cyan-400/30 flex items-center justify-center text-cyan-400 text-lg">' +
                    '<i class="fa-solid fa-box-open"></i>' +
                '</div>' +
                '<p class="text-sm font-bold text-slate-200">No hay pedidos en esta sección</p>' +
                '<p class="text-xs text-slate-400">Cuando lleguen nuevas solicitudes aparecerán aquí automáticamente.</p>' +
            '</div>';
        return;
    }

    cont.innerHTML = lista.map(o => {
        const isOk = o.estado === 'completada';
        const isRej = o.estado === 'rechazada';
        const isStock = o.estado === 'esperando_stock';

        const card3D = isOk
            ? 'neon-3d-emerald'
            : isRej
                ? 'neon-3d-rose'
                : isStock
                    ? 'neon-3d-purple'
                    : 'neon-3d-cyan';

        const badgeClass = isOk
            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.45)]'
            : isRej
                ? 'bg-rose-500/20 text-rose-300 border-rose-400 shadow-[0_0_12px_rgba(251,113,133,0.45)]'
                : isStock
                    ? 'bg-purple-500/20 text-purple-300 border-purple-400 shadow-[0_0_12px_rgba(192,132,252,0.45)]'
                    : 'bg-amber-500/20 text-amber-300 border-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.45)]';

        const origenTag = o.origen === 'WhatsApp'
            ? '<span class="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 border border-emerald-400/50 text-[10px] font-extrabold shadow-sm">📱 WS</span>'
            : '<span class="px-2 py-0.5 rounded-md bg-cyan-500/20 text-cyan-300 border border-cyan-400/50 text-[10px] font-extrabold shadow-sm">🌐 Web</span>';

        const detallesInfo = o.desglose_pases || o.pase_usado || o.metodo_entrega || (o.solo_manual ? 'Entrega Manual' : 'Pendiente por procesar');
        const aprobadorInfo = o.aprobado_por ? ' • <span class="text-cyan-300 font-bold">' + escapeHtmlPanel(o.aprobado_por) + '</span>' : '';

        const refTexto = o.referencia ? ('#' + escapeHtmlPanel(o.referencia)) : '—';
        const montoTexto = o.monto_leido_ia
            ? escapeHtmlPanel(o.monto_leido_ia)
            : (o.total_bs !== undefined && o.total_bs !== null && String(o.total_bs) !== '' ? ('Bs. ' + escapeHtmlPanel(o.total_bs)) : '—');
        const bancoTexto = escapeHtmlPanel(o.banco_origen || o.metodo_entrega || 'Pago Móvil');
        const fechaTexto = escapeHtmlPanel(o.fecha_aprobacion || o.created_at || o.fecha_pago || '');

        const capUrl = obtenerUrlCaptureOrden(o);
        const btnCapRapido = capUrl
            ? '<button type="button" data-url="' + escapeHtmlPanel(capUrl) + '" data-id="' + escapeHtmlPanel(o.id) + '" onclick="openReceiptModal(this.dataset.url, this.dataset.id)" class="w-full py-2.5 rounded-xl bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-400/40 text-cyan-200 font-bold text-xs transition flex items-center justify-center gap-2">' +
                '<i class="fa-regular fa-image"></i> <span>Ver Capture</span>' +
              '</button>'
            : '';

        const panelDetalles = '<div id="order-details-' + o.id + '" class="hidden p-3.5 rounded-xl bg-slate-950/90 border border-cyan-500/35 space-y-2.5 text-xs shadow-inner">' +
            '<div class="flex items-start justify-between gap-2">' +
                '<span class="text-slate-400 font-semibold shrink-0">⚙️ Cómo se hizo:</span>' +
                '<span class="text-emerald-300 font-extrabold text-right">' + escapeHtmlPanel(detallesInfo) + aprobadorInfo + '</span>' +
            '</div>' +
            (fechaTexto
                ? '<div class="flex items-center justify-between gap-2"><span class="text-slate-400 font-semibold">🕒 Fecha:</span><span class="text-slate-200 font-bold text-right">' + fechaTexto + '</span></div>'
                : '') +
            (o.motivo_rechazo
                ? '<div class="diamond-slot-rose px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-xs"><span class="text-rose-200 font-bold">⚠️ Motivo</span><span class="font-extrabold text-rose-300 text-right">' + escapeHtmlPanel(o.motivo_rechazo) + '</span></div>'
                : '') +
        '</div>';

        const btnDetalles = '<button type="button" onclick="toggleOrderDetails(' + o.id + ', this)" class="btn-neon-3d w-full py-2.5 rounded-xl text-white font-extrabold text-xs flex items-center justify-center gap-2">' +
            '<i class="fa-solid fa-sliders"></i> <span>Ver Detalles</span> <i class="fa-solid fa-chevron-down text-[10px] transition-transform"></i>' +
        '</button>';

        const btnApi = !o.solo_manual
            ? '<button type="button" onclick="aprobarRecargaAPI(' + o.id + ')" class="flex-1 py-2.5 px-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/50 text-emerald-300 font-bold text-xs transition">' +
                '⚡Enviar API' +
              '</button>'
            : '';

        const acciones = (o.estado === 'pendiente' || o.estado === 'esperando_stock')
            ? '<div class="flex gap-2 pt-1">' +
                btnApi +
                '<button type="button" onclick="aprobarRecargaManual(' + o.id + ')" class="flex-1 py-2.5 px-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/50 text-amber-300 font-bold text-xs transition">' +
                    '🛠️Manual' +
                '</button>' +
                '<button type="button" onclick="rechazarRecarga(' + o.id + ')" class="py-2.5 px-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/50 text-rose-300 font-bold text-xs transition">' +
                    '✕' +
                '</button>' +
              '</div>'
            : '';

        const paqueteLabel = (o.cantidad && Number(o.cantidad) > 1 ? (escapeHtmlPanel(o.cantidad) + ' × ') : '') +
            escapeHtmlPanel(o.paquete || o.producto || '');

        return '<div class="neon-3d-card ' + card3D + ' p-5 space-y-3.5">' +
            '<div class="flex items-center justify-between gap-2 border-b border-cyan-500/20 pb-3">' +
                '<div class="flex items-center gap-2 flex-wrap">' +
                    '<span class="font-extrabold text-sm text-cyan-300 drop-shadow-[0_0_8px_rgba(34,211,238,0.6)]">Orden #' + o.id + '</span>' +
                    '<span class="text-xs font-bold text-white">• ' + escapeHtmlPanel(o.juego || '') + '</span>' +
                    origenTag +
                '</div>' +
                '<span class="text-[10px] font-extrabold px-2.5 py-1 rounded-full border uppercase tracking-wider ' + badgeClass + '">' + escapeHtmlPanel(o.estado) + '</span>' +
            '</div>' +

            '<div class="space-y-2 text-xs">' +
                '<div class="diamond-slot-emerald px-3 py-2.5 rounded-xl flex items-center justify-between gap-2">' +
                    '<span class="text-emerald-200 font-bold">Jugador</span>' +
                    '<span class="font-extrabold text-emerald-300 drop-shadow-[0_0_6px_rgba(52,211,153,0.45)] truncate">' + escapeHtmlPanel(o.nickname || 'Jugador') + ' <span class="text-emerald-200/70 font-normal">(' + escapeHtmlPanel(o.player_id || '') + ')</span></span>' +
                '</div>' +

                '<div class="diamond-slot-cyan px-3 py-2.5 rounded-xl flex items-center justify-between gap-2">' +
                    '<span class="text-cyan-200 font-bold">Paquete</span>' +
                    '<span class="font-extrabold text-cyan-300 text-right">' + paqueteLabel + '</span>' +
                '</div>' +

                '<div class="px-3 py-2.5 rounded-xl bg-amber-500/10 border border-amber-400/35 flex items-center justify-between gap-2">' +
                    '<span class="text-amber-200 font-bold">Referencia</span>' +
                    '<span class="font-extrabold text-amber-300 font-mono text-right">' + refTexto + '</span>' +
                '</div>' +

                '<div class="px-3 py-2.5 rounded-xl bg-purple-500/10 border border-purple-400/35 flex items-center justify-between gap-2">' +
                    '<span class="text-purple-200 font-bold">Monto</span>' +
                    '<span class="font-extrabold text-purple-300 text-right">' + montoTexto + '</span>' +
                '</div>' +

                '<div class="grid grid-cols-1 sm:grid-cols-2 gap-2">' +
                    '<div class="px-3 py-2 rounded-xl bg-sky-500/10 border border-sky-400/35 flex items-center justify-center gap-2">' +
                        '<span class="text-sky-200 font-bold truncate">' + bancoTexto + '</span>' +
                    '</div>' +
                    '<div class="px-3 py-2 rounded-xl bg-pink-500/10 border border-pink-400/35 flex items-center justify-center gap-2">' +
                        '<span class="text-pink-200 font-bold truncate">' + (fechaTexto || '—') + '</span>' +
                    '</div>' +
                '</div>' +
            '</div>' +

            btnCapRapido +
            btnDetalles +
            panelDetalles +
            acciones +
        '</div>';
    }).join('');
}

function toggleOrderDetails(orderId, btn) {
    const panel = document.getElementById('order-details-' + orderId);
    if (!panel) return;
    const isHidden = panel.classList.toggle('hidden');
    const label = btn.querySelector('span');
    const chevron = btn.querySelector('.fa-chevron-down');
    if (label) label.textContent = isHidden ? 'Ver Detalles' : 'Ocultar Detalles';
    if (chevron) chevron.style.transform = isHidden ? 'rotate(0deg)' : 'rotate(180deg)';
}

function aprobarRecargaAPI(id) { aprobarRecarga(id, 'api'); }
function aprobarRecargaManual(id) { aprobarRecarga(id, 'manual'); }
async function aprobarRecarga(id, modo) {
    try {
        toast('Procesando orden #' + id + '...');
        const res = await api('/api/recargas/' + id + '/aprobar', 'POST', { modo });
        toast(res.mensaje);
        loadRecargas();
    } catch (e) { toast(e.message, 'error'); }
}

function rechazarRecarga(id) {
    document.getElementById('reject-order-id').value = id;
    document.getElementById('reject-modal-title').textContent = '❌ Rechazar Orden #' + id;
    document.getElementById('reject-reason-input').value = 'Pago no recibido en cuenta';
    document.getElementById('reject-modal').classList.remove('hidden');
}

function closeRejectModal() {
    document.getElementById('reject-modal').classList.add('hidden');
}

function setRejectReason(texto) {
    document.getElementById('reject-reason-input').value = texto;
}

async function confirmarRechazoModal() {
    const id = document.getElementById('reject-order-id').value;
    const motivo = document.getElementById('reject-reason-input').value.trim() || 'Pago no recibido en cuenta';
    try {
        await api('/api/recargas/' + id + '/rechazar', 'POST', { motivo });
        closeRejectModal();
        toast('Orden #' + id + ' rechazada', 'error', 'El pago no pasó la verificación.');
        loadRecargas();
    } catch (e) { toast(e.message, 'error'); }
}

// ==========================================
// HISTORIAL DE COMPRAS (WEB & WHATSAPP)
// ==========================================
async function loadCompras() {
    try {
        recargasCache = await api('/api/recargas');
        renderCompras();
    } catch (e) {}
}

function renderCompras() {
    const tbody = document.getElementById('compras-table-body');
    if (!tbody) return;

    const q = (document.getElementById('compras-search')?.value || '').toLowerCase().trim();
    const fOrigen = document.getElementById('compras-filtro-origen')?.value || 'all';
    const fEstado = document.getElementById('compras-filtro-estado')?.value || 'all';

    const totalEl = document.getElementById('compras-stat-total');
    const okEl = document.getElementById('compras-stat-ok');
    const pendEl = document.getElementById('compras-stat-pend');
    if (totalEl) totalEl.textContent = 'Total: ' + recargasCache.length;
    if (okEl) okEl.textContent = '✅ ' + recargasCache.filter(r => r.estado === 'completada').length;
    if (pendEl) pendEl.textContent = '⏳ ' + recargasCache.filter(r => r.estado === 'pendiente' || r.estado === 'esperando_stock').length;

    const filtradas = recargasCache.filter(o => {
        const matchOrigen = fOrigen === 'all' || (fOrigen === 'WhatsApp' ? o.origen === 'WhatsApp' : o.origen !== 'WhatsApp');
        const matchEstado = fEstado === 'all' || o.estado === fEstado;
        const texto = ('#' + o.id + ' ' + o.player_id + ' ' + o.nickname + ' ' + o.referencia + ' ' + o.paquete).toLowerCase();
        const matchQuery = !q || texto.includes(q);
        return matchOrigen && matchEstado && matchQuery;
    });

    if (!filtradas.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="p-8 text-center text-slate-400">No se encontraron compras con esos filtros.</td></tr>';
        return;
    }

    tbody.innerHTML = filtradas.map(o => {
        const origenBadge = o.origen === 'WhatsApp'
            ? '<span class="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 text-[10px] font-bold">📱 WS</span>'
            : '<span class="px-2 py-0.5 rounded-md bg-cyan-500/15 text-cyan-400 border border-cyan-500/30 text-[10px] font-bold">🌐 Web</span>';

        const estadoBadge = o.estado === 'completada'
            ? '<span class="px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 text-[10px] font-extrabold uppercase">Completada</span>'
            : o.estado === 'rechazada'
                ? '<span class="px-2.5 py-1 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/30 text-[10px] font-extrabold uppercase">Rechazada</span>'
                : '<span class="px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-400 border border-amber-500/30 text-[10px] font-extrabold uppercase">' + o.estado + '</span>';

        const capUrlCompra = obtenerUrlCaptureOrden(o);
        const btnCap = capUrlCompra
            ? '<button type="button" data-url="' + escapeHtmlPanel(capUrlCompra) + '" data-id="' + escapeHtmlPanel(o.id) + '" onclick="openReceiptModal(this.dataset.url, this.dataset.id)" class="px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-300 font-bold text-[11px]">Ver</button>'
            : '<span class="text-slate-600 text-[11px]">—</span>';

        const btnRecrear = '<button type="button" onclick="openRecreatedReceiptModal(' + o.id + ')" class="px-2.5 py-1.5 rounded-lg bg-purple-500/15 hover:bg-purple-500/25 border border-purple-500/40 text-purple-300 font-bold text-[11px]">Recrear</button>';

        const accionesCapture = '<div class="inline-flex items-center justify-end gap-1.5">' + btnCap + btnRecrear + '</div>';

        const textoEntrega = o.estado === 'rechazada'
            ? '<span class="text-rose-400">❌ ' + (o.motivo_rechazo || 'Rechazada') + '</span>'
            : (o.metodo_entrega || '⏳ Sin procesar');
        const textoActor = o.aprobado_por
            ? 'Por: ' + o.aprobado_por.replace('(superadmin)', '(Admin)').replace('(owner)', '(Admin)')
            : '';

        return '<tr class="hover:bg-slate-900/60 transition">' +
            '<td class="p-3.5"><p class="font-extrabold text-cyan-400">#' + o.id + ' ' + origenBadge + '</p><p class="text-[10px] text-slate-500 mt-0.5">' + (o.created_at || o.fecha_pago || '') + '</p></td>' +
            '<td class="p-3.5"><p class="font-bold text-emerald-400">' + o.nickname + '</p><p class="text-[11px] text-slate-400">ID: ' + o.player_id + '</p></td>' +
            '<td class="p-3.5"><p class="font-bold text-white">' + o.cantidad + ' × ' + o.paquete + '</p><p class="text-[11px] text-slate-400">' + o.juego + '</p></td>' +
            '<td class="p-3.5"><p class="font-bold text-amber-400">#' + o.referencia + '</p><p class="text-[11px] text-slate-300">' + (o.monto_leido_ia || ('Bs. ' + o.total_bs)) + ' • ' + (o.banco_origen || '') + '</p></td>' +
            '<td class="p-3.5"><p class="text-slate-200 font-semibold">' + textoEntrega + '</p><p class="text-[10px] text-slate-400">' + textoActor + '</p></td>' +
            '<td class="p-3.5">' + estadoBadge + '</td>' +
            '<td class="p-3.5 text-right">' + accionesCapture + '</td>' +
        '</tr>';
    }).join('');
}

// ==========================================
// DASHBOARD, POS E INVENTARIO
// ==========================================
async function loadDashboard() {
    const s = await api('/api/dashboard/stats');
    document.getElementById('stat-sales').textContent = '$' + Number(s.totalSales).toFixed(2);
    document.getElementById('stat-orders').textContent = s.countOrders + ' órdenes registradas';
    document.getElementById('stat-products').textContent = s.totalProducts;
    document.getElementById('stat-contacts').textContent = s.totalContacts;
    document.getElementById('stat-messages').textContent = s.totalMessages;
}

function switchAdminHubTab(modo) {
    const tabs = ['team', 'settings', 'whatsapp'];
    tabs.forEach(t => {
        const btn = document.getElementById('big-tab-' + t);
        const sec = document.getElementById('view-' + t);
        if (btn) {
            btn.className = (t === modo)
                ? 'p-4 rounded-2xl border-2 border-cyan-400 bg-cyan-500/15 text-left flex items-center justify-between transition shadow-lg'
                : 'p-4 rounded-2xl border border-slate-800 bg-slate-900/80 hover:border-cyan-500/40 text-left flex items-center justify-between transition';
        }
        if (sec) sec.classList.toggle('hidden', t !== modo);
    });
    const sup = document.getElementById('view-superadmin');
    if (sup && modo !== 'superadmin') sup.classList.add('hidden');
    if (modo === 'team') loadTeam();
if (modo === 'settings') loadBotConfig();
    if (modo === 'whatsapp') loadWhatsAppAccounts();
}

function switchInventarioTab(modo) {
    const btnCat = document.getElementById('big-tab-catalogo');
    const btnPos = document.getElementById('big-tab-pos');
    const secCat = document.getElementById('view-products');
    const secPos = document.getElementById('view-pos');

    if (modo === 'catalogo') {
        if (btnCat) btnCat.className = 'p-4 sm:p-5 rounded-2xl border-2 border-cyan-400 bg-gradient-to-r from-cyan-500/20 via-slate-900/90 to-slate-900/95 text-left flex items-center justify-between shadow-lg shadow-cyan-500/15 transition';
        if (btnPos) btnPos.className = 'p-4 sm:p-5 rounded-2xl border border-slate-800 bg-slate-900/85 hover:border-emerald-400/60 text-left flex items-center justify-between transition';
        if (secCat) secCat.classList.remove('hidden');
        if (secPos) secPos.classList.add('hidden');
        loadProducts();
    } else {
        if (btnPos) btnPos.className = 'p-4 sm:p-5 rounded-2xl border-2 border-emerald-400 bg-gradient-to-r from-emerald-500/20 via-slate-900/90 to-slate-900/95 text-left flex items-center justify-between shadow-lg shadow-emerald-500/15 transition';
        if (btnCat) btnCat.className = 'p-4 sm:p-5 rounded-2xl border border-slate-800 bg-slate-900/85 hover:border-cyan-400/60 text-left flex items-center justify-between transition';
        if (secPos) secPos.classList.remove('hidden');
        if (secCat) secCat.classList.add('hidden');
        loadPOS();
    }
}

async function loadProducts() {
    allProducts = await api('/api/products');
    const tbody = document.getElementById('products-table-body');
    if (!tbody) return;
    if (!allProducts.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="p-6 text-center text-slate-400">No hay productos cargados todavía.</td></tr>';
        return;
    }
    tbody.innerHTML = allProducts.map(p =>
        '<tr class="hover:bg-slate-900/60 transition">' +
            '<td class="p-3 font-semibold text-white">' + p.name + '</td>' +
            '<td class="p-3 text-slate-400">' + (p.sku || '-') + '</td>' +
            '<td class="p-3 text-emerald-400 font-bold">$' + Number(p.price).toFixed(2) + '</td>' +
            '<td class="p-3 text-slate-200">' + p.stock + '</td>' +
            '<td class="p-3"><span class="px-2 py-0.5 rounded bg-slate-800 text-slate-300">' + (p.category || 'General') + '</span></td>' +
            '<td class="p-3 text-right space-x-3">' +
                '<button type="button" onclick="editProduct(' + p.id + ')" class="text-cyan-400 hover:underline font-semibold">Editar</button>' +
                '<button type="button" onclick="deleteProduct(' + p.id + ')" class="text-rose-400 hover:underline font-semibold">Eliminar</button>' +
            '</td>' +
        '</tr>'
    ).join('');
}

function openProductModal() {
    document.getElementById('prod-id').value = '';
    document.getElementById('prod-name').value = '';
    document.getElementById('prod-sku').value = '';
    document.getElementById('prod-category').value = 'General';
    document.getElementById('prod-price').value = '';
    document.getElementById('prod-stock').value = '';
    document.getElementById('prod-desc').value = '';
    document.getElementById('product-modal').classList.remove('hidden');
}

function closeProductModal() {
    document.getElementById('product-modal').classList.add('hidden');
}

function editProduct(id) {
    const p = allProducts.find(x => x.id === id);
    if (!p) return;
    document.getElementById('prod-id').value = p.id;
    document.getElementById('prod-name').value = p.name;
    document.getElementById('prod-sku').value = p.sku || '';
    document.getElementById('prod-category').value = p.category || 'General';
    document.getElementById('prod-price').value = p.price;
    document.getElementById('prod-stock').value = p.stock;
    document.getElementById('prod-desc').value = p.description || '';
    document.getElementById('product-modal').classList.remove('hidden');
}

async function saveProduct() {
    try {
        const id = document.getElementById('prod-id').value;
        const payload = {
            name: document.getElementById('prod-name').value,
            sku: document.getElementById('prod-sku').value,
            category: document.getElementById('prod-category').value,
            price: document.getElementById('prod-price').value,
            stock: document.getElementById('prod-stock').value,
            description: document.getElementById('prod-desc').value
        };
        if (id) await api('/api/products/' + id, 'PUT', payload);
        else await api('/api/products', 'POST', payload);
        closeProductModal();
        loadProducts();
        toast('Producto guardado');
    } catch (e) { toast(e.message, 'error'); }
}

async function deleteProduct(id) {
    if (!(await nbConfirm('Eliminar Producto', '¿Eliminar este producto?'))) return;
    await api('/api/products/' + id, 'DELETE');
    loadProducts();
    toast('Producto eliminado');
}

async function loadPOS() {
    allProducts = await api('/api/products');
    renderPosProducts();
    renderPosCart();
}

function renderPosProducts() {
    const q = (document.getElementById('pos-search').value || '').toLowerCase();
    const filtered = allProducts.filter(p => p.name.toLowerCase().includes(q) || (p.sku || '').toLowerCase().includes(q));
    document.getElementById('pos-products-grid').innerHTML = filtered.map(p =>
        '<div onclick="addToCart(' + p.id + ')" class="p-4 rounded-2xl bg-[#0d1323] border border-slate-800 hover:border-emerald-400/60 cursor-pointer transition space-y-2.5">' +
            '<div>' +
                '<p class="font-extrabold text-white text-xs truncate">' + p.name + '</p>' +
                '<p class="text-[10px] text-slate-500 font-mono mt-0.5">' + (p.sku || 'SIN-SKU') + '</p>' +
            '</div>' +
            '<div class="flex justify-between items-center pt-1 border-t border-slate-800/80">' +
                '<span class="text-emerald-400 font-black text-sm">$' + Number(p.price).toFixed(2) + '</span>' +
                '<span class="px-2 py-0.5 rounded-md bg-slate-900 border border-slate-700 text-[10px] font-bold text-slate-300">Stock: ' + p.stock + '</span>' +
            '</div>' +
        '</div>'
    ).join('');
}

function addToCart(id) {
    const p = allProducts.find(x => x.id === id);
    if (!p) return;
    const existing = posCart.find(c => c.id === id);
    if (existing) existing.qty++;
    else posCart.push({ id: p.id, name: p.name, price: Number(p.price), qty: 1 });
    renderPosCart();
    toast('Agregado: ' + p.name);
}

function renderPosCart() {
    let total = 0;
    const cont = document.getElementById('pos-cart-items');
    if (!cont) return;
    cont.innerHTML = posCart.map((c, idx) => {
        total += c.price * c.qty;
        return '<div class="flex justify-between items-center bg-slate-900/90 border border-slate-800 p-2.5 rounded-xl">' +
            '<div><p class="text-white font-semibold">' + c.name + '</p><p class="text-slate-400">$' + c.price.toFixed(2) + ' × ' + c.qty + '</p></div>' +
            '<button type="button" onclick="posCart.splice(' + idx + ',1);renderPosCart()" class="text-rose-400 hover:text-rose-300 px-2"><i class="fa-solid fa-trash"></i></button>' +
        '</div>';
    }).join('');
    document.getElementById('pos-total').textContent = '$' + total.toFixed(2);
}

async function checkoutPOS() {
    if (!posCart.length) return toast('Agrega productos al ticket', 'error');
    const total = posCart.reduce((acc, i) => acc + i.price * i.qty, 0);
    try {
        await api('/api/orders', 'POST', {
            customer_name: document.getElementById('pos-customer-name').value,
            customer_phone: document.getElementById('pos-customer-phone').value,
            payment_method: document.getElementById('pos-payment').value,
            items: posCart,
            total
        });
        posCart = [];
        renderPosCart();
        loadPOS();
        toast('¡Venta registrada con éxito!');
    } catch (e) { toast(e.message, 'error'); }
}

// ==========================================
// WHATSAPP MULTI-SESIÓN
// ==========================================
async function loadWhatsAppAccounts() {
    const accounts = await api('/api/whatsapp/accounts');
    const grid = document.getElementById('wa-accounts-grid');
    const select = document.getElementById('bulk-session-select');

    if (grid) {
        grid.innerHTML = accounts.map(acc => {
            const statusReal = acc.live_status || acc.status || 'disconnected';
            const isConnected = statusReal === 'connected';
            const estadoTexto = String(statusReal).toUpperCase();
            const qrSrc = acc.qr || acc.qr_data_url || '';

            let bloqueCentro = '';
            if (isConnected) {
                bloqueCentro =
                    '<div class="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-center text-xs text-emerald-300 min-h-[180px] flex flex-col items-center justify-center gap-1">' +
                        '<span><i class="fa-solid fa-robot mr-1"></i> Bot IA Activo y Escuchando</span>' +
                    '</div>';
            } else if (qrSrc) {
                bloqueCentro =
                    '<div class="bg-white p-3 rounded-xl flex items-center justify-center min-h-[180px]">' +
                        '<img id="qr-img-' + escapeHtmlPanel(acc.session_key) + '" src="' + escapeHtmlPanel(qrSrc) + '" alt="QR WhatsApp" class="w-40 h-40 object-contain">' +
                    '</div>';
            } else {
                bloqueCentro =
                    '<div id="qr-box-' + escapeHtmlPanel(acc.session_key) + '" class="p-4 rounded-xl bg-slate-900/90 border border-slate-700/70 flex flex-col items-center justify-center min-h-[180px] text-slate-400 text-xs font-bold gap-2">' +
                        '<span class="animate-pulse text-cyan-400 text-lg">⏳</span>' +
                        '<span>Esperando...</span>' +
                    '</div>';
            }

            return '<div class="neon-card p-5 rounded-2xl border border-slate-800 flex flex-col justify-between space-y-4">' +
                '<div class="flex justify-between items-start">' +
                    '<div><h4 class="font-bold text-white text-sm">' + escapeHtmlPanel(acc.label) + '</h4>' +
                    '<p class="text-xs text-slate-400">' + escapeHtmlPanel(acc.phone_number || 'Sin vincular') + '</p></div>' +
                    '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold ' + (isConnected ? 'bg-emerald-500/20 text-emerald-400' : 'bg-amber-500/20 text-amber-400') + '">' + escapeHtmlPanel(estadoTexto) + '</span>' +
                '</div>' +
                bloqueCentro +
                '<div class="flex gap-2">' +
                    '<button type="button" data-key="' + escapeHtmlPanel(acc.session_key) + '" onclick="reconnectWA(this.dataset.key)" class="flex-1 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-cyan-400 font-semibold">Generar QR</button>' +
                    '<button type="button" data-key="' + escapeHtmlPanel(acc.session_key) + '" onclick="deleteWA(this.dataset.key)" class="py-2 px-3 rounded-xl bg-rose-500/10 text-rose-400 text-xs"><i class="fa-solid fa-trash"></i></button>' +
                '</div>' +
            '</div>';
        }).join('');
    }

    if (select) {
        const connectedAccounts = accounts.filter(a => (a.live_status || a.status) === 'connected');
        select.innerHTML = connectedAccounts.length
            ? connectedAccounts.map(a => '<option value="' + escapeHtmlPanel(a.session_key) + '">' + escapeHtmlPanel(a.label) + ' (' + escapeHtmlPanel(a.phone_number || '') + ')</option>').join('')
            : '<option value="">Sin líneas conectadas</option>';
    }
}

async function createWhatsAppAccount() {
    const label = prompt('Nombre para esta línea (ej. Ventas Principal):', 'Línea Comercial');
    if (!label) return;
    try {
        await api('/api/whatsapp/accounts', 'POST', { label });
        loadWhatsAppAccounts();
        toast('Sesión creada. Espera 3 segundos para el QR...');
    } catch (e) { toast(e.message, 'error'); }
}

async function reconnectWA(sessionKey) {
    await api('/api/whatsapp/connect/' + sessionKey, 'POST');
    toast('Solicitando código QR...');
}

async function deleteWA(sessionKey) {
    if (!(await nbConfirm('Desconectar Sesión', '¿Desconectar y eliminar esta sesión de WhatsApp?'))) return;
    await api('/api/whatsapp/accounts/' + sessionKey, 'DELETE');
    loadWhatsAppAccounts();
}

async function fillPhonesFromContacts() {
    const contacts = await api('/api/contacts');
    document.getElementById('bulk-phones').value = contacts.map(c => c.phone).join('\n');
    toast(contacts.length + ' números cargados');
}

async function sendBulkWhatsApp() {
    const sessionKey = document.getElementById('bulk-session-select').value;
    if (!sessionKey) return toast('Conecta una línea de WhatsApp antes de enviar', 'error');
    const phones = document.getElementById('bulk-phones').value.split('\n').map(s => s.trim()).filter(Boolean);
    const message = document.getElementById('bulk-message').value;
    const delaySeconds = document.getElementById('bulk-delay').value;
    try {
        const res = await api('/api/whatsapp/bulk', 'POST', { sessionKey, phones, message, delaySeconds });
        toast('Campaña iniciada en segundo plano para ' + res.queued + ' contactos');
    } catch (e) { toast(e.message, 'error'); }
}

// ==========================================
// CONTACTOS, HISTORIAL, EQUIPO Y SUPER ADMIN
// ==========================================
async function loadContacts() {
    allContacts = await api('/api/contacts');
    const tbody = document.getElementById('contacts-table-body');
    if (!tbody) return;
    tbody.innerHTML = allContacts.map(c =>
        '<tr class="hover:bg-slate-900/50">' +
            '<td class="p-3 text-white font-medium">' + c.name + '</td>' +
            '<td class="p-3 text-emerald-400">+' + c.phone + '</td>' +
            '<td class="p-3"><span class="px-2 py-0.5 rounded bg-slate-800 text-slate-300">' + c.tag + '</span></td>' +
            '<td class="p-3 text-slate-400">' + new Date(c.created_at).toLocaleDateString() + '</td>' +
        '</tr>'
    ).join('');
}

async function addContact(e) {
    e.preventDefault();
    try {
        await api('/api/contacts', 'POST', {
            name: document.getElementById('contact-name').value,
            phone: document.getElementById('contact-phone').value,
            tag: document.getElementById('contact-tag').value
        });
        e.target.reset();
        loadContacts();
        toast('Cliente guardado');
    } catch (err) { toast(err.message, 'error'); }
}

async function loadHistory() {
    allHistory = await api('/api/history/general');
    filterHistory('all');
}

function filterHistory(type) {
    const list = type === 'all' ? allHistory : allHistory.filter(h => h.type === type);
    document.getElementById('history-feed').innerHTML = list.map(item => {
        const badgeColor = item.type === 'sale'
            ? 'text-emerald-300 bg-emerald-500/15 border border-emerald-500/30'
            : item.type === 'whatsapp'
                ? 'text-cyan-300 bg-cyan-500/15 border border-cyan-500/30'
                : 'text-amber-300 bg-amber-500/15 border border-amber-500/30';
        return '<div class="neon-feed-item p-4 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-2">' +
            '<div><div class="flex items-center gap-2">' +
                '<span class="px-2.5 py-0.5 rounded-lg text-[10px] font-extrabold ' + badgeColor + '">' + item.category + '</span>' +
                '<span class="font-bold text-white text-xs">' + item.title + '</span></div>' +
                '<p class="text-xs text-slate-400 mt-1">' + item.description + '</p></div>' +
            '<span class="text-[11px] text-slate-500 shrink-0">' + new Date(item.created_at).toLocaleString() + '</span>' +
        '</div>';
    }).join('');
}

let selectedNewWorkerPhotoId = null;
let editingWorkerIdForPhoto = null;

function resetNewWorkerPhotoBox() {
    selectedNewWorkerPhotoId = null;
    const box = document.getElementById('new-worker-photo-box');
    if (box) {
        box.className = 'w-16 h-16 shrink-0 rounded-2xl border-2 border-dashed border-cyan-500/50 bg-slate-900/90 hover:border-cyan-400 hover:bg-cyan-500/10 flex items-center justify-center overflow-hidden transition group';
        box.innerHTML = '<div class="relative text-cyan-400/80 group-hover:text-cyan-300"><i class="fa-regular fa-image text-xl"></i><i class="fa-solid fa-plus text-[10px] absolute -top-1 -right-2 bg-slate-950 rounded-full px-0.5"></i></div>';
    }
}

async function openWorkerPhotoModal(workerId = null) {
    editingWorkerIdForPhoto = workerId;
    const modal = document.getElementById('worker-photo-modal');
    const grid = document.getElementById('worker-photo-modal-grid');
    const title = document.getElementById('worker-photo-modal-title');
    if (!modal || !grid) return;

    if (title) {
        title.textContent = workerId ? '🖼️ Cambiar Foto de Seguridad' : '🛡️ Asignar Foto de Seguridad';
    }
    modal.classList.remove('hidden');
    grid.innerHTML = '<p class="col-span-full text-center text-xs text-slate-400 py-4">Cargando imágenes...</p>';

    try {
        const photos = await api('/api/security-photos');
        if (!photos.length) {
            grid.innerHTML = '<p class="col-span-full text-center text-xs text-slate-400 py-4">No hay fotos configuradas en Panel Admin.</p>';
            return;
        }
        grid.innerHTML = photos.map(p =>
            '<div onclick="selectWorkerSecurityPhoto(' + p.id + ', \'' + p.image_url + '\')" class="cursor-pointer rounded-xl overflow-hidden border-2 border-slate-800 hover:border-cyan-400 bg-slate-900 transition">' +
                '<img src="' + p.image_url + '" alt="' + p.label + '" class="w-full h-16 object-cover">' +
            '</div>'
        ).join('');
    } catch (e) {
        grid.innerHTML = '<p class="col-span-full text-center text-xs text-rose-400 py-4">Error cargando fotos</p>';
    }
}

function closeWorkerPhotoModal() {
    const modal = document.getElementById('worker-photo-modal');
    if (modal) modal.classList.add('hidden');
}

async function selectWorkerSecurityPhoto(photoId, imageUrl) {
    if (editingWorkerIdForPhoto) {
        try {
            await api('/api/team/' + editingWorkerIdForPhoto + '/permissions', 'PUT', { security_photo_id: photoId });
            toast('🖼️ Foto de seguridad actualizada');
            closeWorkerPhotoModal();
            loadTeam();
        } catch (e) {
            toast(e.message, 'error');
        }
        return;
    }

    selectedNewWorkerPhotoId = photoId;
    const box = document.getElementById('new-worker-photo-box');
    if (box) {
        box.className = 'w-16 h-16 shrink-0 rounded-2xl border-2 border-cyan-400 bg-slate-900 flex items-center justify-center overflow-hidden shadow-lg shadow-cyan-500/20 transition';
        box.innerHTML = '<img src="' + imageUrl + '" class="w-full h-full object-cover">';
    }
    closeWorkerPhotoModal();
}

let teamCache = [];

async function loadTeam() {
    const team = await api('/api/team');
    teamCache = team;
    const etiquetas = {
        manage_recargas: '💎 Recargas',
        manage_pos: '🧾 POS',
        manage_products: '📦 Catálogo',
        use_whatsapp: '🤖 WhatsBot',
        configure_ai: '🧠 IA',
        manage_team: '👑 Equipo'
    };
    document.getElementById('team-list').innerHTML = team.map(w => {
        const badges = Object.keys(etiquetas)
            .filter(k => w.permissions && w.permissions[k])
            .map(k => '<span class="px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-[10px] font-semibold">' + etiquetas[k] + '</span>')
            .join('');

        const avatarHtml = w.security_photo_url
            ? '<img src="' + w.security_photo_url + '" class="w-10 h-10 rounded-xl object-cover border border-cyan-500/40 shrink-0">'
            : '<div class="w-10 h-10 rounded-xl bg-slate-900 border border-slate-700 flex items-center justify-center text-slate-500 shrink-0"><i class="fa-regular fa-image"></i></div>';

        return '<div class="p-5 rounded-2xl space-y-3 bg-[#0d1323] border border-cyan-500/30">' +
            '<div class="flex justify-between items-start gap-3">' +
                '<div class="flex items-center gap-3">' +
                    avatarHtml +
                    '<div><h4 class="font-extrabold text-white text-sm">👤 ' + w.name + '</h4><p class="text-xs text-slate-400">' + w.email + '</p></div>' +
                '</div>' +
                '<span class="px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase ' + (w.status === 'active' ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400') + '">' + (w.status === 'active' ? 'Activo' : 'Suspendido') + '</span>' +
            '</div>' +
            '<div class="flex flex-wrap gap-1.5 pt-1">' + (badges || '<span class="text-[11px] text-slate-500">Sin permisos activos</span>') + '</div>' +
            '<div class="pt-3 border-t border-slate-800/80 flex flex-wrap justify-end gap-2">' +
                '<button type="button" onclick="openWorkerPhotoModal(' + w.id + ')" class="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-amber-400">🖼️ Cambiar Foto</button>' +
                '<button type="button" onclick="openWorkerQuestionsModal(' + w.id + ')" class="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-purple-400">🔑 Preguntas</button>' +
                '<button type="button" data-id="' + w.id + '" data-next="' + (w.status === 'active' ? 'suspended' : 'active') + '" onclick="toggleWorkerStatus(this.dataset.id, this.dataset.next)" class="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-cyan-400">' +
                    (w.status === 'active' ? '⏸️ Suspender' : '▶️ Activar') +
                '</button>' +
                '<button type="button" onclick="deleteWorker(' + w.id + ', \'' + w.name.replace(/'/g, '') + '\')" class="px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-xs font-bold text-rose-300">🗑️ Eliminar</button>' +
            '</div>' +
        '</div>';
    }).join('');
}

async function createWorker(e) {
    e.preventDefault();
    if (!selectedNewWorkerPhotoId) {
        mostrarPanelAlert('Falta Llave Visual', 'Selecciona una foto de seguridad.');
        return;
    }
    const permissions = {
        manage_recargas: document.getElementById('perm-manage_recargas').checked,
        manage_pos: document.getElementById('perm-manage_pos').checked,
        manage_products: document.getElementById('perm-manage_products').checked,
        use_whatsapp: document.getElementById('perm-use_whatsapp').checked,
        configure_ai: document.getElementById('perm-configure_ai').checked,
        manage_team: document.getElementById('perm-manage_team').checked
    };
    try {
        await api('/api/team', 'POST', {
            name: document.getElementById('worker-name').value,
            email: document.getElementById('worker-email').value,
            password: document.getElementById('worker-pass').value,
            security_photo_id: selectedNewWorkerPhotoId,
            sec_q1: document.getElementById('worker-q1').value,
            sec_a1: document.getElementById('worker-a1').value,
            sec_q2: document.getElementById('worker-q2').value,
            sec_a2: document.getElementById('worker-a2').value,
            permissions
        });
        e.target.reset();
        resetNewWorkerPhotoBox();
        loadTeam();
        toast('Worker creado con éxito');
    } catch (err) {
        mostrarPanelAlert('Error al crear Worker', err.message);
    }
}

function openWorkerQuestionsModal(workerId) {
    const w = teamCache.find(x => x.id === workerId);
    if (!w) return;
    document.getElementById('edit-q-worker-id').value = w.id;
    document.getElementById('edit-worker-q1').value = w.sec_q1 || '¿Cuál es el nombre de tu primera mascota?';
    document.getElementById('edit-worker-a1').value = w.sec_a1 || '';
    document.getElementById('edit-worker-q2').value = w.sec_q2 || '¿En qué ciudad naciste?';
    document.getElementById('edit-worker-a2').value = w.sec_a2 || '';
    document.getElementById('worker-questions-modal').classList.remove('hidden');
}

function closeWorkerQuestionsModal() {
    document.getElementById('worker-questions-modal').classList.add('hidden');
}

async function saveWorkerQuestions() {
    const id = document.getElementById('edit-q-worker-id').value;
    const sec_q1 = document.getElementById('edit-worker-q1').value;
    const sec_a1 = document.getElementById('edit-worker-a1').value;
    const sec_q2 = document.getElementById('edit-worker-q2').value;
    const sec_a2 = document.getElementById('edit-worker-a2').value;
    if (!sec_q1 || !sec_a1 || !sec_q2 || !sec_a2) {
        return mostrarPanelAlert('Campos incompletos', 'Debes llenar ambas preguntas y sus respuestas.');
    }
    try {
        await api('/api/team/' + id + '/permissions', 'PUT', { sec_q1, sec_a1, sec_q2, sec_a2 });
        closeWorkerQuestionsModal();
        loadTeam();
        toast('🔑 Preguntas de seguridad actualizadas');
    } catch (err) {
        mostrarPanelAlert('Error', err.message);
    }
}

let pendingDeleteWorkerId = null;

function deleteWorker(workerId, workerName) {
    pendingDeleteWorkerId = workerId;
    const modal = document.getElementById('panel-confirm-modal');
    const msg = document.getElementById('panel-confirm-msg');
    const btnOk = document.getElementById('btn-confirm-delete');
    if (!modal || !msg || !btnOk) return;

    msg.textContent = '¿Seguro que deseas eliminar a ' + workerName + '?';
    modal.classList.remove('hidden');

    btnOk.onclick = async function () {
        if (!pendingDeleteWorkerId) return;
        btnOk.disabled = true;
        btnOk.textContent = 'Eliminando...';
        try {
            await api('/api/team/' + pendingDeleteWorkerId, 'DELETE');
            cerrarConfirmModal();
            loadTeam();
            toast('🗑️ Trabajador eliminado');
        } catch (err) {
            cerrarConfirmModal();
            mostrarPanelAlert('Error', err.message);
        } finally {
            btnOk.disabled = false;
            btnOk.textContent = 'Sí, Eliminar';
        }
    };
}

function cerrarConfirmModal() {
    pendingDeleteWorkerId = null;
    const modal = document.getElementById('panel-confirm-modal');
    if (modal) modal.classList.add('hidden');
}

async function toggleWorkerStatus(id, status) {
    await api('/api/team/' + id + '/permissions', 'PUT', { status });
    loadTeam();
}

async function saveSettings() {
    try {
        await api('/api/me/settings', 'PUT', {
            business_name: document.getElementById('set-business-name').value,
            ai_prompt: document.getElementById('set-ai-prompt').value,
            ai_enabled: document.getElementById('set-ai-enabled').checked ? 1 : 0
        });

        await api('/api/me/bot-config', 'PUT', {
            pago_movil_banco: document.getElementById('set-pm-banco')?.value || '',
            pago_movil_telefono: document.getElementById('set-pm-telefono')?.value || '',
            pago_movil_cedula: document.getElementById('set-pm-cedula')?.value || '',
            binance_id: document.getElementById('set-binance-id')?.value || '',
            ubi_email: document.getElementById('set-ubi-email')?.value || '',
            bot_keywords: document.getElementById('set-bot-keywords')?.value || ''
        });

        toast('✅ Ajustes, Pago Móvil y reglas del Bot IA guardados');
    } catch (e) {
        toast(e.message || 'Error guardando configuración', 'error');
    }
}

let adminSelectedMyPhoto = 1;

async function loadSuperAdmin() {
    const data = await api('/api/admin/overview');

    if (currentUser) {
        document.getElementById('admin-cred-name').value = currentUser.name || '';
        document.getElementById('admin-cred-email').value = currentUser.email || '';
        document.getElementById('admin-cred-pass').value = '';
        adminSelectedMyPhoto = Number(currentUser.security_photo_id || 1);
    }

    const mySelector = document.getElementById('admin-my-photo-selector');
    if (mySelector) {
        mySelector.innerHTML = data.photos.map(p => {
            const active = Number(p.id) === adminSelectedMyPhoto;
            return '<div onclick="selectAdminMyPhoto(' + p.id + ')" id="admin-my-photo-' + p.id + '" class="cursor-pointer p-2 rounded-2xl border-2 ' + (active ? 'border-amber-400 bg-amber-500/15 scale-105' : 'border-slate-800 bg-slate-950/70 opacity-70 hover:opacity-100') + ' text-center transition">' +
                '<img src="' + p.image_url + '" class="w-full h-16 object-cover rounded-xl mb-1.5">' +
                '<p class="text-[11px] font-bold text-white truncate">' + p.label + '</p>' +
            '</div>';
        }).join('');
    }

    document.getElementById('admin-photos-grid').innerHTML = data.photos.map(p =>
        '<div class="p-3 rounded-2xl bg-slate-950/80 border border-slate-800 hover:border-cyan-500/40 transition flex flex-col justify-between space-y-2.5">' +
            '<div class="aspect-video w-full overflow-hidden rounded-xl bg-slate-900">' +
                '<img src="' + p.image_url + '" class="w-full h-full object-cover">' +
            '</div>' +
            '<div class="flex items-center justify-between gap-2 pt-1">' +
                '<p class="text-xs font-bold text-white truncate">' + p.label + '</p>' +
                '<button type="button" onclick="deleteSecPhoto(' + p.id + ')" class="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-[10px] font-bold text-rose-300">🗑️ Borrar</button>' +
            '</div>' +
        '</div>'
    ).join('');
}

function selectAdminMyPhoto(id) {
    adminSelectedMyPhoto = Number(id);
    document.querySelectorAll('[id^="admin-my-photo-"]').forEach(el => {
        el.classList.remove('border-amber-400', 'bg-amber-500/15', 'scale-105');
        el.classList.add('border-slate-800', 'bg-slate-950/70', 'opacity-70');
    });
    const active = document.getElementById('admin-my-photo-' + id);
    if (active) {
        active.classList.add('border-amber-400', 'bg-amber-500/15', 'scale-105');
        active.classList.remove('border-slate-800', 'bg-slate-950/70', 'opacity-70');
    }
}

async function saveAdminCredentials(e) {
    e.preventDefault();
    try {
        const name = document.getElementById('admin-cred-name').value;
        const email = document.getElementById('admin-cred-email').value;
        const new_password = document.getElementById('admin-cred-pass').value;
        await api('/api/admin/credentials', 'PUT', {
            name,
            email,
            new_password,
            security_photo_id: adminSelectedMyPhoto
        });
        toast('✅ Credenciales de Admin actualizadas');
        initApp();
    } catch (err) {
        toast(err.message, 'error');
    }
}

async function addSecurityPhoto(e) {
    e.preventDefault();
    await api('/api/admin/security-photos', 'POST', {
        label: document.getElementById('sec-photo-label').value,
        image_url: document.getElementById('sec-photo-url').value
    });
    e.target.reset();
    loadSuperAdmin();
    toast('Foto agregada');
}

async function deleteSecPhoto(id) {
    if (!(await nbConfirm('Eliminar Imagen', '¿Eliminar esta imagen de seguridad?'))) return;
    await api('/api/admin/security-photos/' + id, 'DELETE');
    loadSuperAdmin();
}

async function updateTenant(id, status, plan_id) {
    await api('/api/admin/tenants/' + id, 'PUT', { status, plan_id });
    loadSuperAdmin();
    toast('Cuenta actualizada');
}

// ==========================================
// CUSTOM NEON SELECT
// ==========================================
function initCustomNeonSelects() {
    document.querySelectorAll('select.manual-neon-input').forEach(select => {
        if (select.dataset.neonEnhanced === '1') {
            refreshCustomNeonSelect(select);
            return;
        }

        select.dataset.neonEnhanced = '1';
        select.style.display = 'none';

        const wrapper = document.createElement('div');
        wrapper.className = 'neon-select-wrapper';

        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'neon-select-trigger';

        const menu = document.createElement('div');
        menu.className = 'neon-select-menu';

        select.parentNode.insertBefore(wrapper, select.nextSibling);
        wrapper.appendChild(trigger);
        wrapper.appendChild(menu);

        trigger.addEventListener('click', (e) => {
            e.stopPropagation();
            const isOpen = wrapper.classList.contains('open');
            document.querySelectorAll('.neon-select-wrapper.open').forEach(w => w.classList.remove('open'));
            if (!isOpen && !select.disabled) wrapper.classList.add('open');
        });

        const observer = new MutationObserver(() => refreshCustomNeonSelect(select));
        observer.observe(select, { childList: true, subtree: true, attributes: true });

        select.addEventListener('change', () => refreshCustomNeonSelect(select));
        refreshCustomNeonSelect(select);
    });
}

function refreshCustomNeonSelect(select) {
    const wrapper = select.nextElementSibling;
    if (!wrapper || !wrapper.classList.contains('neon-select-wrapper')) return;

    const trigger = wrapper.querySelector('.neon-select-trigger');
    const menu = wrapper.querySelector('.neon-select-menu');
    const options = Array.from(select.options);
    const selectedOpt = options[select.selectedIndex] || options[0];

    trigger.textContent = selectedOpt ? selectedOpt.textContent : 'Seleccionar...';
    trigger.style.opacity = select.disabled ? '0.6' : '1';
    trigger.style.cursor = select.disabled ? 'not-allowed' : 'pointer';

    menu.innerHTML = options.map(opt =>
        '<div class="neon-select-option ' + (opt.value === select.value ? 'selected' : '') + '" data-val="' + escapeHtmlPanel(opt.value) + '">' +
            '<span>' + escapeHtmlPanel(opt.textContent) + '</span>' +
        '</div>'
    ).join('');

    menu.querySelectorAll('.neon-select-option').forEach(item => {
        item.addEventListener('click', (e) => {
            e.stopPropagation();
            select.value = item.dataset.val;
            select.dispatchEvent(new Event('change', { bubbles: true }));
            wrapper.classList.remove('open');
            refreshCustomNeonSelect(select);
        });
    });
}

document.addEventListener('click', () => {
    document.querySelectorAll('.neon-select-wrapper.open').forEach(w => w.classList.remove('open'));
});

function initNeonSelects(root = document) {
    const selects = root.querySelectorAll('select:not([data-no-neon])');

    selects.forEach((select) => {
        let next = select.nextElementSibling;
        while (next && next.classList.contains('neon-select-wrapper')) {
            const toRemove = next;
            next = next.nextElementSibling;
            toRemove.remove();
        }

        delete select.dataset.neonReady;
        select.dataset.neonReady = '1';
        select.classList.add('neon-select-hidden');

        const wrapper = document.createElement('div');
        wrapper.className = 'neon-select-wrapper';
        if (select.id) wrapper.dataset.for = select.id;

        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'neon-select-trigger';

        const label = document.createElement('span');
        label.className = 'neon-select-label';

        const arrow = document.createElement('span');
        arrow.className = 'neon-select-arrow';
        arrow.innerHTML = `
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
               stroke="currentColor" stroke-width="2.6"
               stroke-linecap="round" stroke-linejoin="round">
            <polyline points="6 9 12 15 18 9"></polyline>
          </svg>
        `;

        trigger.appendChild(label);
        trigger.appendChild(arrow);

        const menu = document.createElement('div');
        menu.className = 'neon-select-menu';

        wrapper.appendChild(trigger);
        wrapper.appendChild(menu);

        select.parentNode.insertBefore(wrapper, select.nextSibling);

        trigger.addEventListener('click', (e) => {
            e.stopPropagation();
            const isOpen = wrapper.classList.contains('open');

            document.querySelectorAll('.neon-select-wrapper.open').forEach((w) => {
                w.classList.remove('open');
            });

            if (!isOpen) {
                wrapper.classList.add('open');
            }
        });

        const observer = new MutationObserver(() => {
            syncNeonSelectOptions(select);
        });
        observer.observe(select, { childList: true, subtree: true, attributes: true });

        select.addEventListener('change', () => {
            syncNeonSelectOptions(select);
        });

        syncNeonSelectOptions(select);
    });
}

function syncNeonSelectOptions(select) {
    const wrapper = select.nextElementSibling;
    if (!wrapper || !wrapper.classList.contains('neon-select-wrapper')) return;

    const label = wrapper.querySelector('.neon-select-label');
    const menu = wrapper.querySelector('.neon-select-menu');
    const options = Array.from(select.options);

    const selectedOption = options[select.selectedIndex] || options[0];
    label.textContent = selectedOption ? selectedOption.textContent.trim() : 'Seleccionar...';

    menu.innerHTML = '';
    options.forEach((opt, idx) => {
        const item = document.createElement('div');
        item.className = 'neon-select-option';
        if (idx === select.selectedIndex) {
            item.classList.add('selected');
        }
        item.textContent = opt.textContent.trim();

        if (opt.disabled) {
            item.style.opacity = '0.45';
            item.style.pointerEvents = 'none';
        }

        item.addEventListener('click', (e) => {
            e.stopPropagation();
            select.value = opt.value;
            select.dispatchEvent(new Event('change', { bubbles: true }));
            wrapper.classList.remove('open');
        });

        menu.appendChild(item);
    });
}

document.addEventListener('click', () => {
    document.querySelectorAll('.neon-select-wrapper.open').forEach((w) => {
        w.classList.remove('open');
    });
});

document.addEventListener('DOMContentLoaded', () => {
    initNeonSelects();
});




// ==========================================
// DISEÑO WEB (FONDO Y BANNERS DE TIENDA)
// ==========================================
async function loadStoreAppearance() {
    const defaultBanners = [{
        id: 'banner_naruto',
        fondo: 'bin/naruto2.png',
        logo: 'bin/titulofreefireblank.png',
        etiqueta: '🔥 REGRESA NARUTO',
        enlace: 'buy.html?juego=freefire'
    }];

    let ap = {
        fondo_tipo: 'imagen',
        fondo_url: 'bin/fondo3.png',
        fondo_color: '#070b14',
        gradiente_inicio: '#070b14',
        gradiente_fin: '#131b36',
        banner_tiempo: 5,
        banner_efecto: 'fade',
        banners: defaultBanners
    };

    try {
        const res = await api('/api/tienda/apariencia');

        if (res && res.apariencia) {
            ap = { ...ap, ...res.apariencia };
        }
    } catch (_) {}

    const tipo = document.getElementById('diseno-fondo-tipo');
    const fondoInput = document.getElementById('diseno-fondo-url');
    const fondoColor = document.getElementById('diseno-fondo-color');
    const gradienteInicio = document.getElementById('diseno-gradiente-inicio');
    const gradienteFin = document.getElementById('diseno-gradiente-fin');
    const fondoPrev = document.getElementById('diseno-fondo-preview');
    const tiempoInput = document.getElementById('diseno-banner-tiempo');
    const efectoSelect = document.getElementById('diseno-banner-efecto');

    if (tipo) tipo.value = ap.fondo_tipo || 'imagen';
    if (fondoInput) fondoInput.value = ap.fondo_url || 'bin/fondo3.png';
    if (fondoColor) fondoColor.value = ap.fondo_color || '#070b14';
    if (gradienteInicio) gradienteInicio.value = ap.gradiente_inicio || '#070b14';
    if (gradienteFin) gradienteFin.value = ap.gradiente_fin || '#131b36';
    if (tiempoInput) tiempoInput.value = ap.banner_tiempo || 5;

    if (efectoSelect) {
        efectoSelect.value = ap.banner_efecto || 'fade';
        efectoSelect.dispatchEvent(new Event('change'));
    }

    cambiarTipoFondo();
    actualizarPreviewFondo();

    if (!fondoPrev && !document.getElementById('fondo-preview-box')) {
        console.warn('Falta el elemento de vista previa del fondo.');
    }

    const list = document.getElementById('diseno-banners-list');
    if (!list) return;

    list.innerHTML = '';

    const banners = Array.isArray(ap.banners) && ap.banners.length
        ? ap.banners
        : defaultBanners;

    banners.forEach(b => addStoreBannerRow(b));
}


function toggleBannerEdit(row) {
    if (!row) return;
    const abierto = row.classList.toggle('open');
    const lbl = row.querySelector('.bn-mini-edit-text');
    if (lbl) lbl.textContent = abierto ? 'Cerrar edición ✕' : '✏️ Editar';
}

function actualizarEtiquetaBanner(input) {
    const row = input.closest('.banner-item-row');
    const t = row?.querySelector('.bn-mini-titulo');
    if (t) t.textContent = (input.value || '').trim() || 'Banner sin etiqueta';
}

function actualizarSubBanner(input) {
    const row = input.closest('.banner-item-row');
    const t = row?.querySelector('.bn-mini-sub');
    if (t) t.textContent = (input.value || '').trim() || 'Sin fondo';
}

function addStoreBannerRow(b = { fondo: '', logo: '', etiqueta: '', enlace: '' }) {
    const list = document.getElementById('diseno-banners-list');
    if (!list) return;

    const fondoPrev = (b.fondo || '').trim() || 'https://placehold.co';
    const logoPrev = (b.logo || '').trim() || 'https://placehold.co';

    const row = document.createElement('div');
    row.className = 'banner-item-row bn-card';
    row.innerHTML =
        '<div class="bn-card-mini" onclick="toggleBannerEdit(this.closest(\'.banner-item-row\'))">' +
            '<img src="' + escapeHtmlPanel(fondoPrev) + '" onerror="this.src=\'https://placehold.co\'" class="bn-mini-fondo">' +
            '<div class="bn-mini-info">' +
                '<p class="bn-mini-titulo">' + escapeHtmlPanel((b.etiqueta || '').trim() || 'Banner sin etiqueta') + '</p>' +
                '<p class="bn-mini-sub">' + escapeHtmlPanel((b.fondo || '').trim() || 'Sin fondo') + '</p>' +
            '</div>' +
            '<span class="bn-mini-caret">▾</span>' +
            '<button type="button" onclick="event.stopPropagation(); this.closest(\'.banner-item-row\').remove()" class="bn-mini-delete" title="Eliminar banner">🗑</button>' +
            '<div class="bn-mini-overlay"><span class="bn-mini-overlay-text bn-mini-edit-text">✏️ Editar</span></div>' +
        '</div>' +

        '<div class="bn-card-body">' +
            '<div class="grid grid-cols-1 sm:grid-cols-2 gap-4">' +
                '<div class="space-y-1.5">' +
                    '<label class="bn-field-label">Imagen de Fondo del Banner (URL o bin/...)</label>' +
                    '<div class="flex items-center gap-2.5">' +
                        '<img src="' + escapeHtmlPanel(fondoPrev) + '" onerror="this.src=\'https://placehold.co\'" class="bn-fondo-prev w-16 h-10 rounded-lg object-cover border border-pink-400/40 bg-slate-950 shrink-0">' +
                        '<input type="text" oninput="this.previousElementSibling.src = this.value || \'https://placehold.co\'; actualizarSubBanner(this)" class="bn-fondo manual-neon-input w-full rounded-xl px-3 py-2 text-xs font-bold text-white" placeholder="Ej: bin/bannernaruto.webp" value="' + escapeHtmlPanel(b.fondo || '') + '">' +
                    '</div>' +
                '</div>' +

                '<div class="space-y-1.5">' +
                    '<label class="bn-field-label">Logo Flotante (opcional)</label>' +
                    '<div class="flex items-center gap-2.5">' +
                        '<img src="' + escapeHtmlPanel(logoPrev) + '" onerror="this.src=\'https://placehold.co\'" class="bn-logo-prev w-10 h-10 rounded-lg object-contain border border-cyan-400/40 bg-slate-950 p-1 shrink-0">' +
                        '<input type="text" oninput="this.previousElementSibling.src = this.value || \'https://placehold.co\'" class="bn-logo manual-neon-input w-full rounded-xl px-3 py-2 text-xs font-bold text-white" placeholder="Ej: bin/freefirelogo.png" value="' + escapeHtmlPanel(b.logo || '') + '">' +
                    '</div>' +
                '</div>' +

                '<div class="space-y-1.5">' +
                    '<label class="bn-field-label">Texto / Etiqueta Verde</label>' +
                    '<input type="text" oninput="actualizarEtiquetaBanner(this)" class="bn-etiqueta manual-neon-input w-full rounded-xl px-3 py-2 text-xs font-bold text-emerald-300" placeholder="Ej: 🔥 REGRESA NARUTO" value="' + escapeHtmlPanel(b.etiqueta || '') + '">' +
                '</div>' +

                '<div class="space-y-1.5">' +
                    '<label class="bn-field-label">Enlace al hacer clic (opcional)</label>' +
                    '<input type="text" class="bn-enlace manual-neon-input w-full rounded-xl px-3 py-2 text-xs font-bold text-cyan-300" placeholder="Ej: buy.html?juego=freefire" value="' + escapeHtmlPanel(b.enlace || '') + '">' +
                '</div>' +
            '</div>' +
        '</div>';

    list.appendChild(row);
}

async function saveStoreAppearance() {
    const fondo_tipo =
    document.getElementById('diseno-fondo-tipo')?.value || 'imagen';

const fondo_color =
    document.getElementById('diseno-fondo-color')?.value || '#070b14';

const gradiente_inicio =
    document.getElementById('diseno-gradiente-inicio')?.value || '#070b14';

const gradiente_fin =
    document.getElementById('diseno-gradiente-fin')?.value || '#131b36';

    const fondo_url = (document.getElementById('diseno-fondo-url')?.value || 'bin/fondo3.png').trim();
    const banner_tiempo = Math.max(1, Math.min(60, Number(document.getElementById('diseno-banner-tiempo')?.value) || 5));
    const banner_efecto = (document.getElementById('diseno-banner-efecto')?.value || 'fade').trim();
    const banners = [];

    document.querySelectorAll('#diseno-banners-list .banner-item-row').forEach(r => {
        const fondo = (r.querySelector('.bn-fondo')?.value || '').trim();
        const logo = (r.querySelector('.bn-logo')?.value || '').trim();
        const etiqueta = (r.querySelector('.bn-etiqueta')?.value || '').trim();
        const enlace = (r.querySelector('.bn-enlace')?.value || '').trim();
        if (fondo || etiqueta) {
            banners.push({ fondo, logo, etiqueta, enlace });
        }
    });

    try {
            await api('/api/admin/tienda/apariencia', 'POST', {
                fondo_tipo,
                fondo_url,
                fondo_color,
                gradiente_inicio,
                gradiente_fin,
                banner_tiempo,
                banner_efecto,
                banners
            });

        toast('✅ Diseño, tiempo (' + banner_tiempo + 's) y banners actualizados');
    } catch (e) {
        toast(e.message, 'error');
    }
}

function actualizarBadgesAutomatizacion(autoWeb, autoWs) {
    const bWeb = document.getElementById('badge-auto-web');
    const bWs = document.getElementById('badge-auto-ws');
    if (bWeb) {
        bWeb.textContent = autoWeb ? '⚡ ACTIVO (Automático)' : 'APAGADO (Manual)';
        bWeb.className = autoWeb
            ? 'inline-block mt-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-cyan-500/20 text-cyan-300 border border-cyan-400/40'
            : 'inline-block mt-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-slate-800 text-slate-400';
    }
    if (bWs) {
        bWs.textContent = autoWs ? '⚡ ACTIVO (Automático)' : 'APAGADO (Manual)';
        bWs.className = autoWs
            ? 'inline-block mt-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-500/20 text-emerald-300 border border-emerald-400/40'
            : 'inline-block mt-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-slate-800 text-slate-400';
    }
}

async function loadAutomationSettings() {
    try {
        const res = await api('/api/me/automation');
        const chkWeb = document.getElementById('toggle-auto-web');
        const chkWs = document.getElementById('toggle-auto-ws');
        if (chkWeb) chkWeb.checked = !!res.auto_web;
        if (chkWs) chkWs.checked = !!res.auto_ws;
        actualizarBadgesAutomatizacion(!!res.auto_web, !!res.auto_ws);
    } catch (e) {
        toast(e.message || 'Error cargando automatización', 'error');
    }
}

async function saveAutomationSettings() {
    try {
        const autoWeb = !!document.getElementById('toggle-auto-web')?.checked;
        const autoWs = !!document.getElementById('toggle-auto-ws')?.checked;
        await api('/api/me/automation', 'PUT', { auto_web: autoWeb, auto_ws: autoWs });
        actualizarBadgesAutomatizacion(autoWeb, autoWs);
        toast('⚡ Automatización actualizada');
    } catch (e) {
        toast(e.message || 'Error guardando automatización', 'error');
    }
}

let activeWaChatJid = '';

async function loadWaChatsList() {
    const box = document.getElementById('wa-chats-sidebar');
    if (!box) return;
    try {
        const res = await api('/api/whatsapp/chats');
        const chats = res.chats || [];
        if (!chats.length) {
            box.innerHTML = '<p class="text-xs text-slate-500 text-center py-8">Aún no hay mensajes de clientes en WhatsApp.</p>';
            return;
        }
        box.innerHTML = chats.map(c => {
            const active = c.remote_jid === activeWaChatJid;
            const phone = String(c.remote_jid || '').split('@')[0];
            return '<div onclick="openWaChatConversation(\'' + escapeHtmlPanel(c.remote_jid) + '\', \'' + escapeHtmlPanel(c.contact_name || phone) + '\')" class="cursor-pointer p-3 rounded-xl border transition ' +
                (active ? 'border-emerald-400 bg-emerald-500/15' : 'border-slate-800 bg-slate-900/80 hover:border-cyan-500/40') + '">' +
                '<div class="flex items-center justify-between gap-2">' +
                    '<p class="text-xs font-extrabold text-white truncate">👤 ' + escapeHtmlPanel(c.contact_name || phone) + '</p>' +
                    (Number(c.captures_count) > 0 ? '<span class="px-2 py-0.5 rounded-full bg-cyan-500/20 text-cyan-300 text-[10px] font-bold">🧾 ' + c.captures_count + '</span>' : '') +
                '</div>' +
                '<p class="text-[10px] text-slate-400 font-mono">+' + escapeHtmlPanel(phone) + (c.last_player_id ? (' • ID: ' + escapeHtmlPanel(c.last_player_id)) : '') + '</p>' +
                '<p class="text-[11px] text-slate-300 truncate mt-1">' + escapeHtmlPanel(c.last_message || '') + '</p>' +
            '</div>';
        }).join('');
    } catch (e) {
        box.innerHTML = '<p class="text-xs text-rose-400 text-center py-6">Error cargando chats</p>';
    }
}

async function openWaChatConversation(jid, nombre = '') {
    activeWaChatJid = jid;
    const header = document.getElementById('wa-chat-header');
    const ordersBar = document.getElementById('wa-chat-orders-bar');
    const msgBox = document.getElementById('wa-chat-messages-box');
    const form = document.getElementById('wa-chat-reply-form');
    if (!msgBox) return;

    const phone = String(jid).split('@')[0];
    if (header) {
        header.innerHTML = '<div><h3 class="text-sm font-black text-white">💬 ' + escapeHtmlPanel(nombre || phone) + '</h3><p class="text-[11px] text-emerald-300 font-mono">+' + escapeHtmlPanel(phone) + '</p></div>';
    }
    if (form) form.classList.remove('hidden');

    try {
        const res = await api('/api/whatsapp/chats/' + encodeURIComponent(jid) + '/messages');
        const msgs = res.messages || [];
        const orders = res.orders || [];

        if (ordersBar) {
            if (orders.length) {
                ordersBar.classList.remove('hidden');
                ordersBar.innerHTML = orders.map(o =>
                    '<span class="px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-400/40 text-amber-200 text-[10px] font-bold">' +
                        '🧾 Orden #' + o.id + ' • Ref #' + escapeHtmlPanel(o.referencia || '') + ' • ' + escapeHtmlPanel(o.paquete || '') + ' (' + escapeHtmlPanel(o.estado) + ')' +
                    '</span>'
                ).join('');
            } else {
                ordersBar.classList.add('hidden');
            }
        }

        msgBox.innerHTML = msgs.map(m => {
            const isOut = m.direction === 'out';
            const align = isOut ? 'ml-auto bg-emerald-500/15 border-emerald-500/40 text-emerald-100' : 'mr-auto bg-slate-900 border-slate-700 text-slate-200';
            const tag = isOut ? (m.is_ai ? '🤖 Equipo NeonBit' : '👤 Tú') : '📱 Cliente';
            const imgHtml = m.media_url
                ? '<button type="button" onclick="openReceiptModal(\'' + escapeHtmlPanel(m.media_url) + '\', \'WS\')" class="mt-2 block px-3 py-1.5 rounded-lg bg-cyan-500/20 border border-cyan-400/50 text-cyan-300 text-[11px] font-bold">🖼️ Ver Capture Enviado</button>'
                : '';
            return '<div class="max-w-[82%] p-3 rounded-2xl border text-xs space-y-1 ' + align + '">' +
                '<div class="flex justify-between gap-3 text-[10px] opacity-75 font-bold"><span>' + tag + '</span><span>' + new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '</span></div>' +
                '<p class="whitespace-pre-line leading-relaxed">' + escapeHtmlPanel(m.body || '') + '</p>' +
                imgHtml +
            '</div>';
        }).join('');

        msgBox.scrollTop = msgBox.scrollHeight;
        loadWaChatsList();
    } catch (e) {
        toast('Error cargando mensajes del chat', 'error');
    }
}

async function sendManualWaChatReply(e) {
    if (e) e.preventDefault();
    if (!activeWaChatJid) return;
    const inp = document.getElementById('wa-chat-reply-input');
    const text = (inp?.value || '').trim();
    if (!text) return;

    inp.value = '';
    try {
        await api('/api/whatsapp/chats/' + encodeURIComponent(activeWaChatJid) + '/reply', 'POST', { text });
        openWaChatConversation(activeWaChatJid);
    } catch (err) {
        toast(err.message, 'error');
    }
}




function cambiarTipoFondo() {
    const tipo = document.getElementById('diseno-fondo-tipo').value;

    document.getElementById('fondo-config-imagen')
        .classList.toggle('hidden', tipo !== 'imagen');

    document.getElementById('fondo-config-solido')
        .classList.toggle('hidden', tipo !== 'solido');

    document.getElementById('fondo-config-degradado')
        .classList.toggle('hidden', tipo !== 'degradado');

    actualizarPreviewFondo();
}

function actualizarPreviewFondo() {
    const tipo = document.getElementById('diseno-fondo-tipo')?.value;
    const preview = document.getElementById('diseno-fondo-preview');

    if (!preview) return;

    if (tipo === 'solido') {
        preview.src = 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';
        preview.style.background =
            document.getElementById('diseno-fondo-color')?.value || '#070b14';
    } else if (tipo === 'degradado') {
        const inicio =
            document.getElementById('diseno-gradiente-inicio')?.value || '#070b14';

        const fin =
            document.getElementById('diseno-gradiente-fin')?.value || '#131b36';

        preview.src = 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';
        preview.style.background = `linear-gradient(135deg, ${inicio}, ${fin})`;
    } else {
        preview.style.background = '';
        preview.src =
            document.getElementById('diseno-fondo-url')?.value || 'bin/fondo3.png';
    }
}







initApp();