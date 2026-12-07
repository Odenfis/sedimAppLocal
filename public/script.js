let appData = null;
let reportPage = 1;
let reportFilters = {};
let reportDebounceTimer;

// Variables Modales
let currentSedeIdForComp = null;
let currentCompId = null;
let currentAreaIdForSede = null;
let currentSedeId = null;

//variables globales
let prodPage = 1;
let GLOBAL_IGV_PCT = 18;
let GLOBAL_IGVV_PCT = 10;
let APP_FEATURES = { printerEnabled: true, barPrinterEnabled: false, closuresEnabled: true };
let appSessionBootstrapFailed = false;

function applyFeatureFlags(features = {}) {
    APP_FEATURES = { ...APP_FEATURES, ...features };
    const closuresMenu = document.querySelector('[data-module="cierres"]');
    if (closuresMenu) closuresMenu.classList.toggle('feature-disabled', !APP_FEATURES.closuresEnabled);
    for (const destination of PRINT_DESTINATIONS) {
        const printButton = document.getElementById(`cocina-ticket-print-${destination}`);
        if (printButton) printButton.classList.toggle('feature-disabled', !printDestinationEnabled(destination));
    }
    document.body.classList.toggle('printing-disabled', !APP_FEATURES.printerEnabled);
}

function redondear2(x) {
    return Math.round((x + Number.EPSILON) * 100) / 100;
}

function factorIgv(afecto) {
    return (afecto === 1 || afecto === true) ? (1 + GLOBAL_IGVV_PCT / 100) : 1;
}

function precioFinalUnitario(precioBase, afecto, manualFinal = null) {
    return orderUnitPrice(precioBase, afecto, GLOBAL_IGVV_PCT, manualFinal);
}

//variables reporte cargos caja
let reportCargosPage = 1;
let reportCargosFilters = {};
let reportCargosDebounceTimer;

// Variables Recetas
let recetaItems = []; // Array temporal de la receta actual
let debounceReceta;

// ==========================================
//  INICIO
// ==========================================
document.addEventListener("DOMContentLoaded", async () => {
    const savedTheme = localStorage.getItem('theme') || 'light';
    document.documentElement.setAttribute('data-theme', savedTheme);
    updateIcon(savedTheme);

    const today = new Date().toISOString().split('T')[0];
    document.querySelectorAll('input[type="date"]').forEach(input => input.value = today);

    // Año reporte
    const yearSelect = document.getElementById('rep-anio');
    const audAnioSelect = document.getElementById('aud-anio');

    if (yearSelect) {
        const currentYear = new Date().getFullYear();
        for (let i = 0; i < 5; i++) {
            const opt = document.createElement('option');
            opt.value = currentYear - i; opt.innerText = currentYear - i;
            yearSelect.appendChild(opt);
        }
    }

    if (audAnioSelect) {
        const currentYear = new Date().getFullYear();
        for (let i = 0; i < 5; i++) {
            const opt = document.createElement('option');
            opt.value = currentYear - i;
            opt.innerText = currentYear - i;
            audAnioSelect.appendChild(opt);
        }
    }

    // Llenar combo de empresas para la nueva vista
    cargarEmpresasAuditoria();
    // Llenar selector de año para la nueva vista
    const audDocAnio = document.getElementById('aud-doc-anio');
    if (audDocAnio) {
        const currentYear = new Date().getFullYear();
        for (let i = 0; i < 5; i++) {
            const opt = document.createElement('option');
            opt.value = currentYear - i; opt.innerText = currentYear - i;
            audDocAnio.appendChild(opt);
        }
    }

    // Llenar select año Cargos Caja
    const yearSelectC = document.getElementById('repc-anio');
    if (yearSelectC) {
        const currentYear = new Date().getFullYear();
        for (let i = 0; i < 5; i++) {
            const opt = document.createElement('option');
            opt.value = currentYear - i; opt.innerText = currentYear - i;
            yearSelectC.appendChild(opt);
        }
    }

    posConnectivity.start(session => {
        if (!appSessionBootstrapFailed) { storeOfflineIdentity(session); return; }
        if (appOfflineMode) leaveOfflineMode(session); else window.location.reload();
    });
    try {
        const data = await posConnectivity.check();
        if (!data) {
            appSessionBootstrapFailed = !sessionRedirecting;
            if (appSessionBootstrapFailed) enterOfflineMode();
        }
        else {
            const user = data.user;
            storeOfflineIdentity(data);
            requestPersistentStorage();
            offlineOrders.setUser(user.usuario);
            orderSyncQueued().catch(error => console.warn('Sincronización offline:', error.message));
            startOfflineAutoPrepare();
            applyFeatureFlags(data.features || {});
            if (user.permisos) aplicarPermisos(user.permisos);
            if (user.permisos && user.permisos.includes('equipos')) fetchData();
            if (user.permisos && user.permisos.includes('reportes')) {
                cargarReporte(1);
                cargarEmpresasReporte();
            }
            if (user.usuario) {
                document.getElementById('sidebar-user-name').innerText = toTitleCase(user.usuario);
                const info = document.querySelector('.sidebar-footer .user-info');
                if (info) { info.title = user.usuario; info.setAttribute('aria-label', `Usuario: ${user.usuario}`); }
            }
            const companyPreselected = preselectPOSCompanyFromBrand();
            if (document.getElementById('view-pos-tables').style.display !== 'none') {
                if (companyPreselected) onEmpresaOrTurnoChange();
                else loadPOSTables();
            }
        }
    } catch (e) { appSessionBootstrapFailed = true; posConnectivity.failure(); console.warn('Inicio: no se pudo verificar la sesión:', e.message); enterOfflineMode(); }

    // Eventos Filtros Reporte
    document.querySelectorAll('.col-filter').forEach(input => {
        input.addEventListener('keyup', (e) => {
            clearTimeout(reportDebounceTimer);
            reportFilters[e.target.dataset.col] = e.target.value;
            reportDebounceTimer = setTimeout(() => cargarReporte(1), 500);
        });
    });

    // Listener Filtros Cargos Caja
    document.querySelectorAll('.col-filter-cargos').forEach(input => {
        input.addEventListener('keyup', (e) => {
            clearTimeout(reportCargosDebounceTimer);
            reportCargosFilters[e.target.dataset.col] = e.target.value;
            reportCargosDebounceTimer = setTimeout(() => cargarReporteCargos(1), 500);
        });
    });

});

// ==========================================
//  NAVEGACIÓN
// ==========================================
function aplicarPermisos(permisos) {
    const menuItems = document.querySelectorAll('.sidebar li[data-module]');
    menuItems.forEach(item => item.style.display = 'none');

    const permisosUsuario = permisos || [];
    menuItems.forEach(item => {
        const mod = item.getAttribute('data-module');
        // Forzamos la visibilidad del módulo POS para asegurar que el usuario lo vea
        if (mod === 'pos' || mod === 'configuraciones' || permisosUsuario.includes(mod)) item.style.display = 'block';
    });
}

// ==========================================
//  NAVEGACIÓN (ACTUALIZADA PARA SUBMENÚS)
// ==========================================
function showView(viewName) {
    if (viewName !== 'pos-order') {
        resetMobilePOSSearch();
        resetMobilePOSHeader();
        resetPOSAddFeedback();
    }
    // 1. PASO CRUCIAL: Ocultar TODAS las secciones por su clase CSS
    // Esto asegura que 'view-recetas' y cualquier futura vista se puedan ocultar
    document.querySelectorAll('.view-section').forEach(el => {
        el.style.display = 'none';
    });

    // 2. Resetear 'active' del menú principal
    document.querySelectorAll('.sidebar li').forEach(li => li.classList.remove('active'));

    // 3. Mostrar la vista deseada
    const target = document.getElementById(`view-${viewName}`);
    if (target) {
        target.style.display = 'block';
    } else {
        console.warn(`La vista view-${viewName} no fue encontrada.`);
    }

    // 4. Activar visualmente el ítem del menú correspondiente
    // Buscamos el LI específico que llama a esta vista
    const activeLink = document.querySelector(`.sidebar li[onclick="showView('${viewName}')"]`);

    if (activeLink) {
        activeLink.classList.add('active');

        // Si el ítem está dentro de un submenú, aseguramos que el padre esté abierto
        const parentUl = activeLink.closest('ul.submenu');
        if (parentUl) {
            parentUl.classList.add('open');
            // Rotar la flecha del padre si es necesario
            const parentLi = parentUl.parentElement;
            const arrow = parentLi.querySelector('.arrow-icon');
            if (arrow) arrow.style.transform = 'rotate(180deg)';
        }
    }
}
/*
function showView(viewName) {
    // 1. Ocultar todas las vistas
    const views = ['view-equipos', 'view-usuarios', 'view-precios', 'view-revision', 'view-reportes-salida', 'view-reportes-cargos', 'view-prod-almacen'];
    views.forEach(v => {
        const el = document.getElementById(v);
        if (el) el.style.display = 'none';
    });

    // 2. Resetear 'active' de todos los items del menú (padres e hijos)
    document.querySelectorAll('.sidebar li').forEach(li => li.classList.remove('active'));

    // 3. Mostrar vista deseada
    const target = document.getElementById(`view-${viewName}`);
    if (target) {
        target.style.display = 'block';

        // LOGICA ESPECIFICA DE CARGA
        if (viewName === 'prod-almacen') buscarProductos();
    }

    // 4. Activar visualmente el ítem del menú correspondiente
    // Buscamos el LI que tiene el onclick exacto que acabamos de llamar
    const activeLink = document.querySelector(`.sidebar li[onclick="showView('${viewName}')"]`);

    if (activeLink) {
        // Activamos el item
        activeLink.classList.add('active');

        // Si el item está dentro de un submenú, abrimos el padre
        const parentUl = activeLink.closest('ul.submenu');
        if (parentUl) {
            parentUl.classList.add('open');
            // Rotamos la flecha del padre
            const parentLi = parentUl.parentElement;
            const arrow = parentLi.querySelector('.arrow-icon');
            if (arrow) arrow.style.transform = 'rotate(180deg)';
        }
    }
}*/

function toggleSubmenu(element) {
    const submenu = element.nextElementSibling;
    const arrow = element.querySelector('.arrow-icon');
    submenu.classList.toggle('open');
    if (arrow) arrow.style.transform = submenu.classList.contains('open') ? 'rotate(180deg)' : 'rotate(0deg)';
}

const compactPOSMedia = window.matchMedia('(max-width: 1200px), (max-width: 1400px) and (pointer: coarse)');

function toggleSidebar() {
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('mobile-overlay');
    const isCompact = compactPOSMedia.matches;
    if (isCompact) { sidebar.classList.toggle('open'); overlay.classList.toggle('active'); }
    else {
        sidebar.classList.toggle('collapsed');
        const icon = document.querySelector('.toggle-btn i');
        if (sidebar.classList.contains('collapsed')) { icon.classList.remove('fa-bars'); icon.classList.add('fa-arrow-right'); }
        else { icon.classList.remove('fa-arrow-right'); icon.classList.add('fa-bars'); }
    }
}
let lastViewportWidth = window.innerWidth;
let lastScreenAngle = window.screen.orientation?.angle;
let lastTableMapCompact = compactPOSMedia.matches;
window.addEventListener('resize', () => {
    const screenAngle = window.screen.orientation?.angle;
    // Keyboard resizing changes height; it must never dismiss the focused search.
    const layoutChanged = window.innerWidth !== lastViewportWidth || screenAngle !== lastScreenAngle;
    const tableMapCompact = compactPOSMedia.matches;
    if (!tableMapCompact || layoutChanged) {
        document.getElementById('sidebar').classList.remove('open');
        document.getElementById('mobile-overlay').classList.remove('active');
    }
    if (!tableMapCompact) closeCartSheet();
    else syncCartSheetAccessibility();
    if (layoutChanged) {
        resetMobilePOSSearch();
        resetMobilePOSHeader();
    }
    if ((tableMapCompact && !lastTableMapCompact) || layoutChanged) {
        closePOSTableGroups();
    } else {
        syncPOSTableGroupDisclosure();
    }
    lastTableMapCompact = tableMapCompact;
    lastViewportWidth = window.innerWidth;
    lastScreenAngle = screenAngle;
});
// ... existing code ...
async function logout() { clearOfflineIdentity(); await fetch('/api/logout', { method: 'POST' }); window.location.href = '/login.html'; }

// ==========================================
//  Fase 82: MODO SIN CONEXIÓN TRAS RECARGAR
// ==========================================
// Si la app abre sin servidor, usa la identidad del último usuario verificado en este dispositivo
// para mostrar sus borradores y la preparación offline. Nunca habilita operaciones del servidor.
const OFFLINE_IDENTITY_KEY = 'sedim-offline-identity';
const OFFLINE_IDENTITY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
let appOfflineMode = false;

function storeOfflineIdentity(session) {
    try {
        const user = session?.user;
        if (!user?.usuario) return;
        localStorage.setItem(OFFLINE_IDENTITY_KEY, JSON.stringify({ usuario: user.usuario, permisos: user.permisos || [],
            features: session.features || {}, at: Date.now() }));
    } catch { /* sin almacenamiento: no habrá modo sin conexión tras recargar */ }
}
function readOfflineIdentity() {
    try {
        const identity = JSON.parse(localStorage.getItem(OFFLINE_IDENTITY_KEY) || 'null');
        return identity?.usuario && Date.now() - Number(identity.at) < OFFLINE_IDENTITY_MAX_AGE_MS ? identity : null;
    } catch { return null; }
}
function clearOfflineIdentity() { try { localStorage.removeItem(OFFLINE_IDENTITY_KEY); } catch {} }
function rememberPOSCompany(value) { try { if (value) localStorage.setItem('sedim-last-company', value); } catch {} }
function lastPOSCompany() { try { return localStorage.getItem('sedim-last-company'); } catch { return null; } }
function requestPersistentStorage() {
    try { navigator.storage?.persist?.().catch(() => {}); } catch { /* no disponible en HTTP */ }
}

function enterOfflineMode() {
    if (appOfflineMode || sessionRedirecting) return;
    const identity = readOfflineIdentity();
    if (!identity) return;
    appOfflineMode = true;
    document.documentElement.dataset.offlineMode = 'true';
    offlineOrders.setUser(identity.usuario);
    applyFeatureFlags(identity.features || {});
    aplicarPermisos(identity.permisos);
    const name = document.getElementById('sidebar-user-name');
    if (name) name.innerText = `${toTitleCase(identity.usuario)} · sin conexión`;
    try { const igvv = Number(localStorage.getItem('sedim-igvv')); if (igvv > 0) GLOBAL_IGVV_PCT = igvv; } catch {}
    const label = document.getElementById('offline-preparation-status');
    if (label) label.textContent = `Modo sin conexión: se usan los datos guardados de ${toTitleCase(identity.usuario)} en este dispositivo.`;
    const select = document.getElementById('pos-empresa-select');
    const company = lastPOSCompany();
    if (select && !select.value && company && select.querySelector(`option[value="${company}"]`)) select.value = company;
    else preselectPOSCompanyFromBrand();
    if (select?.value && document.getElementById('view-pos-tables').style.display !== 'none') onEmpresaOrTurnoChange();
}

// Al volver el servidor se sale del modo sin conexión en el lugar, sin recargar ni perder el pedido abierto.
function leaveOfflineMode(session) {
    const user = session?.user;
    if (!user?.usuario || user.usuario !== offlineOrders.userName()) { window.location.reload(); return; }
    appOfflineMode = false; appSessionBootstrapFailed = false;
    delete document.documentElement.dataset.offlineMode;
    storeOfflineIdentity(session);
    requestPersistentStorage();
    applyFeatureFlags(session.features || {});
    if (user.permisos) aplicarPermisos(user.permisos);
    const name = document.getElementById('sidebar-user-name');
    if (name) name.innerText = toTitleCase(user.usuario);
    orderSyncQueued().catch(error => console.warn('Sincronización offline:', error.message));
    startOfflineAutoPrepare();
    renderOfflinePreparation();
    scheduleAppResumeSync(0);
}

// ==========================================
//  MÓDULO: POS DE VENTAS
// ==========================================
let posCurrentTable = null;
let posCart = [];
let posProducts = [];
let posCatalogReady = false;
let posAllTables = [];
let posCurrentTableGroup = 'all';
let posTableGroupsExpanded = false;
let posCurrentCategory = null;
let posSearchTerm = '';
let posIsReadOnly = false;
let posOrderLoadGeneration = 0;
let posOrderAbortController = null;

const POS_NORMAL_TABLE_VISUAL = Object.freeze({
    key: 'normal',
    label: 'Atención normal',
    icon: 'fa-chair'
});
const POS_BREAKFAST_TABLE_VISUAL = Object.freeze({
    key: 'breakfast',
    label: 'Desayunos',
    icons: Object.freeze(['fa-mug-hot', 'fa-bread-slice'])
});
const POS_SPECIAL_TABLE_VISUALS = Object.freeze([
    Object.freeze({ key: 'delivery', min: 201, max: 209, label: 'Delivery', icon: 'fa-motorcycle' }),
    Object.freeze({ key: 'takeaway', min: 210, max: 219, label: 'Para llevar', icon: 'fa-bag-shopping' }),
    Object.freeze({
        key: 'marketplaces',
        min: 220,
        max: 230,
        label: 'PedidosYa | Rappi',
        brands: Object.freeze([
            Object.freeze({ name: 'PedidosYa', src: '/icons/order-channels/pedidosya.svg', fallback: 'PY' }),
            Object.freeze({ name: 'Rappi', src: '/icons/order-channels/rappi.svg', fallback: 'R' })
        ])
    }),
    Object.freeze({
        key: 'discard-gifts',
        min: 231,
        max: 235,
        label: 'Descarte y obsequios',
        icons: Object.freeze(['fa-trash-can', 'fa-gift'])
    }),
    Object.freeze({ key: 'misc', min: 236, max: Infinity, label: 'Varios', icon: 'fa-boxes-stacked' })
]);
const POS_TABLE_GROUP_FILTERS = Object.freeze([
    POS_NORMAL_TABLE_VISUAL,
    ...POS_SPECIAL_TABLE_VISUALS
]);

function isCompactTableMapView() {
    return compactPOSMedia.matches;
}

function getPOSTableGroupLabel() {
    if (posCurrentTableGroup === 'all') return 'Todos';
    const group = [POS_NORMAL_TABLE_VISUAL, POS_BREAKFAST_TABLE_VISUAL, ...POS_SPECIAL_TABLE_VISUALS]
        .find(item => item.key === posCurrentTableGroup);
    return group?.label || 'Todos';
}

function syncPOSTableGroupDisclosure() {
    const toggle = document.getElementById('pos-table-group-toggle');
    const container = document.getElementById('pos-table-group-filters');
    const current = document.getElementById('pos-table-group-current');
    if (!toggle || !container || !current) return;

    const compact = isCompactTableMapView();
    const expanded = compact ? posTableGroupsExpanded : true;
    toggle.setAttribute('aria-expanded', String(expanded));
    container.hidden = !expanded;
    current.innerText = getPOSTableGroupLabel();
}

function closePOSTableGroups() {
    posTableGroupsExpanded = false;
    syncPOSTableGroupDisclosure();
}

function togglePOSTableGroups() {
    if (!isCompactTableMapView()) return;
    posTableGroupsExpanded = !posTableGroupsExpanded;
    syncPOSTableGroupDisclosure();
}

function isCocineria(empresa) {
    return Number(empresa) === 2;
}

function normalizePOSCompany(value) {
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    const raw = typeof value === 'string' ? value.trim() : String(value);
    if (!/^(?:2|02|4|04|6|06)$/.test(raw)) return null;
    return Number(raw);
}

function invalidatePOSCompanyContext(message = 'La empresa del pedido no es válida. Seleccione nuevamente la empresa y pulse Reintentar.') {
    clearTimeout(posAutoSaveTimer);
    orderCompanyContextError = true;
    orderLoadError = message;
    orderSaveError = '';
    posIsReadOnly = true;
    renderOrderStatus();
    updatePOSViewMode();
}

function getPOSTableVisual(numero, empresa) {
    const tableNumber = Number(numero);
    if (isCocineria(empresa) && tableNumber >= 81 && tableNumber <= 120) {
        return POS_BREAKFAST_TABLE_VISUAL;
    }
    return POS_SPECIAL_TABLE_VISUALS.find(type => tableNumber >= type.min && tableNumber <= type.max)
        || POS_NORMAL_TABLE_VISUAL;
}

function renderPOSTableVisual(visual) {
    if (visual.brands) {
        const brands = visual.brands.map(brand => `
            <span class="pos-brand-logo" title="${brand.name}">
                <img src="${brand.src}" alt="">
                <span class="pos-brand-fallback">${brand.fallback}</span>
            </span>
        `).join('');
        return `<div class="pos-table-icon pos-table-icon--brands" aria-hidden="true">${brands}</div>`;
    }

    const icons = visual.icons || [visual.icon];
    return `
        <div class="pos-table-icon${visual.key === 'normal' ? '' : ' pos-table-icon--special'}" aria-hidden="true">
            ${icons.map(icon => `<i class="fas ${icon}"></i>`).join('')}
        </div>
    `;
}

// Búsqueda móvil: usa el viewport visual real para no quedar detrás del
// teclado virtual. No depende del navegador ni del sistema operativo.
const mobilePOSSearchMedia = window.matchMedia('(max-width: 480px)');
let posSearchKeyboardSeen = false;
let posSearchViewportBaseline = window.innerHeight;
let posSearchBlurTimer = null;
let posSearchPointerId = null;
let posSearchActivationFrame = null;
let posSearchSuppressProductClickUntil = 0;
let posAddFeedbackTimer = null;
let posCartFeedbackTimer = null;
const posCardFeedbackTimers = new Map();

function setMobilePOSHeaderExpanded(expanded) {
    const header = document.querySelector('.pos-order-header');
    const toggle = document.getElementById('pos-header-toggle');
    if (!header || !toggle) return;
    header.classList.toggle('mobile-expanded', expanded);
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.setAttribute('aria-label', expanded ? 'Ocultar acciones de la mesa' : 'Mostrar acciones de la mesa');
}

function toggleMobilePOSHeader() {
    if (!mobilePOSSearchMedia.matches || posIsReadOnly) return;
    const header = document.querySelector('.pos-order-header');
    setMobilePOSHeaderExpanded(!header?.classList.contains('mobile-expanded'));
}

function resetMobilePOSHeader() {
    const toggle = document.getElementById('pos-header-toggle');
    if (toggle) {
        toggle.hidden = false;
        delete toggle.dataset.forcedOpen;
    }
    setMobilePOSHeaderExpanded(false);
}

function syncMobilePOSHeaderReadOnly(readOnly) {
    const toggle = document.getElementById('pos-header-toggle');
    if (!toggle) return;
    if (readOnly) {
        toggle.dataset.forcedOpen = 'true';
        toggle.hidden = true;
        setMobilePOSHeaderExpanded(true);
        return;
    }
    const wasForced = toggle.dataset.forcedOpen === 'true';
    toggle.hidden = false;
    delete toggle.dataset.forcedOpen;
    if (wasForced) setMobilePOSHeaderExpanded(false);
}

function resetPOSAddFeedback() {
    clearTimeout(posAddFeedbackTimer);
    clearTimeout(posCartFeedbackTimer);
    const feedback = document.getElementById('pos-add-feedback');
    if (feedback) {
        feedback.hidden = true;
        feedback.classList.remove('is-visible');
        feedback.textContent = '';
    }
    document.getElementById('pos-cart-fab')?.classList.remove('is-bumping');
    document.querySelectorAll('.pos-product-card.is-added').forEach(card => card.classList.remove('is-added'));
    posCardFeedbackTimers.forEach(timer => clearTimeout(timer));
    posCardFeedbackTimers.clear();
}

function showPOSAddFeedback(product, card) {
    const codPro = String(product.CodPro || '').trim();
    const quantity = posCart.reduce((total, item) => total + (String(item.codPro || '').trim() === codPro ? Number(item.cantidad) || 0 : 0), 0);
    const feedback = document.getElementById('pos-add-feedback');
    if (feedback) {
        clearTimeout(posAddFeedbackTimer);
        feedback.textContent = `Agregado al pedido: ${String(product.Nombre || 'Producto').trim()} · Cantidad ${quantity}`;
        feedback.hidden = false;
        feedback.classList.add('is-visible');
        posAddFeedbackTimer = setTimeout(() => {
            feedback.hidden = true;
            feedback.classList.remove('is-visible');
        }, 1400);
    }

    if (card?.isConnected) {
        clearTimeout(posCardFeedbackTimers.get(card));
        card.classList.add('is-added');
        posCardFeedbackTimers.set(card, setTimeout(() => {
            card.classList.remove('is-added');
            posCardFeedbackTimers.delete(card);
        }, 450));
    }

    const cart = document.getElementById('pos-cart-fab');
    if (cart) {
        clearTimeout(posCartFeedbackTimer);
        cart.classList.add('is-bumping');
        posCartFeedbackTimer = setTimeout(() => cart.classList.remove('is-bumping'), 450);
    }
}

function updatePOSSearchClear() {
    const input = document.getElementById('pos-product-search');
    const clear = document.getElementById('pos-search-clear');
    if (clear) clear.hidden = !input?.value;
}

function syncPOSVisualViewport() {
    const viewport = window.visualViewport;
    const height = Math.round(viewport?.height || window.innerHeight);
    const offsetTop = Math.round(viewport?.offsetTop || 0);
    document.documentElement.style.setProperty('--pos-visual-viewport-height', `${height}px`);
    document.documentElement.style.setProperty('--pos-visual-viewport-offset-top', `${offsetTop}px`);

    const view = document.getElementById('view-pos-order');
    if (!view?.classList.contains('pos-mobile-search-mode')) return;
    if (posSearchViewportBaseline - height > 120) posSearchKeyboardSeen = true;
    else if (posSearchKeyboardSeen && height >= posSearchViewportBaseline - 80) finishPOSProductSearch();
}

function startPOSProductSearch() {
    if (!mobilePOSSearchMedia.matches || posIsReadOnly) return;
    clearTimeout(posSearchBlurTimer);
    posSearchViewportBaseline = Math.max(window.innerHeight, window.visualViewport?.height || 0);
    posSearchKeyboardSeen = false;
    document.getElementById('view-pos-order')?.classList.add('pos-mobile-search-mode');
    syncPOSVisualViewport();
}

function finishPOSSearchPointerGesture(event) {
    if (posSearchPointerId == null || event.pointerId !== posSearchPointerId) return;
    posSearchPointerId = null;
    posSearchSuppressProductClickUntil = performance.now() + 150;
    cancelAnimationFrame(posSearchActivationFrame);
    posSearchActivationFrame = requestAnimationFrame(() => {
        posSearchActivationFrame = null;
        if (document.activeElement === posProductSearchInput) startPOSProductSearch();
    });
}

function finishPOSProductSearch() {
    clearTimeout(posSearchBlurTimer);
    cancelAnimationFrame(posSearchActivationFrame);
    posSearchActivationFrame = null;
    posSearchPointerId = null;
    const input = document.getElementById('pos-product-search');
    if (document.activeElement === input) input.blur();
    document.getElementById('view-pos-order')?.classList.remove('pos-mobile-search-mode');
    posSearchKeyboardSeen = false;
}

function resetMobilePOSSearch() {
    finishPOSProductSearch();
    document.documentElement.style.removeProperty('--pos-visual-viewport-height');
    document.documentElement.style.removeProperty('--pos-visual-viewport-offset-top');
}

function clearPOSProductSearch() {
    const input = document.getElementById('pos-product-search');
    if (!input) return;
    input.value = '';
    searchPOSProducts();
    input.focus({ preventScroll: true });
}

function retainMobilePOSSearchFocus() {
    const view = document.getElementById('view-pos-order');
    const input = document.getElementById('pos-product-search');
    if (!view?.classList.contains('pos-mobile-search-mode') || !input || posIsReadOnly) return;
    requestAnimationFrame(() => input.focus({ preventScroll: true }));
}

const posProductSearchInput = document.getElementById('pos-product-search');
if (posProductSearchInput) {
    posProductSearchInput.addEventListener('focus', () => {
        if (posSearchPointerId == null) startPOSProductSearch();
    });
    posProductSearchInput.addEventListener('pointerdown', event => {
        if (!mobilePOSSearchMedia.matches || posIsReadOnly) return;
        posSearchPointerId = event.pointerId;
        posSearchSuppressProductClickUntil = performance.now() + 500;
    });
    posProductSearchInput.addEventListener('blur', () => {
        clearTimeout(posSearchBlurTimer);
        posSearchBlurTimer = setTimeout(() => {
            if (document.activeElement !== posProductSearchInput) finishPOSProductSearch();
        }, 160);
    });
    posProductSearchInput.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        finishPOSProductSearch();
    });
}
window.addEventListener('pointerup', finishPOSSearchPointerGesture, true);
window.addEventListener('pointercancel', finishPOSSearchPointerGesture, true);
if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncPOSVisualViewport);
    window.visualViewport.addEventListener('scroll', syncPOSVisualViewport);
}
if (mobilePOSSearchMedia.addEventListener) mobilePOSSearchMedia.addEventListener('change', event => {
    if (!event.matches) resetMobilePOSSearch();
});
else mobilePOSSearchMedia.addListener(event => {
    if (!event.matches) resetMobilePOSSearch();
});
syncPOSVisualViewport();
let posCurrentTurnoLabel = null;
let posAutoSaveTimer = null;
let posCartGroupMembers = new Map();
let posTablesLoadGeneration = 0;
let posTablesLoadPromise = null;
let posTablesRefreshPending = false;
let posTablesAbortController = null;
let posTablesActiveKey = '';
let posConfigPromise = null;
let posConfigLoaded = false;
const POS_AUTOSAVE_DEBOUNCE_MS = 700;

// Fase 78: etiqueta visible -> número de turno grabado. Mantener igual a TURN_LABELS en lib/active-shift.js.
const POS_TURN_LABELS = {
    2: { manana: 2, 'tarde-noche': 1 },
    4: { manana: 1, 'tarde-noche': 2 },
    6: { manana: 1, 'tarde-noche': 2 }
};
const POS_TURN_TEXT = { manana: 'Mañana', 'tarde-noche': 'Tarde-Noche' };
const POS_ACTIVE_SHIFT_TTL_MS = 60000;
const posActiveShifts = new Map(); // empresa -> { shift, at, promise }

function getTurnoValue(empresa, turnoLabel) {
    const emp = parseInt(empresa);
    return (POS_TURN_LABELS[emp] && POS_TURN_LABELS[emp][turnoLabel]) || 1;
}

function getTurnoLabel(empresa, turno) {
    const labels = POS_TURN_LABELS[parseInt(empresa)] || {};
    return Object.keys(labels).find(label => labels[label] === Number(turno)) || null;
}

function posCompanyName(empresa) {
    const option = document.querySelector(`#pos-empresa-select option[value="${String(empresa).padStart(2, '0')}"]`);
    return option ? option.textContent.trim() : 'la empresa';
}

function renderTurnoButtons(allowedLabel) {
    posCurrentTurnoLabel = allowedLabel || null;
    document.querySelectorAll('.turno-btn').forEach(btn => {
        const allowed = Boolean(allowedLabel) && btn.dataset.turno === allowedLabel;
        btn.classList.toggle('active', allowed);
        btn.setAttribute('aria-pressed', String(allowed));
        if (allowedLabel && !allowed) btn.setAttribute('aria-disabled', 'true');
        else btn.removeAttribute('aria-disabled');
    });
}

function readStoredActiveShift(empresa) {
    try {
        const stored = JSON.parse(localStorage.getItem(`sedim-active-shift:${Number(empresa)}`) || 'null');
        return stored && getTurnoLabel(empresa, stored.turno) === stored.etiqueta ? stored : null;
    } catch { return null; }
}

function storeActiveShift(shift) {
    try { localStorage.setItem(`sedim-active-shift:${Number(shift.empresa)}`, JSON.stringify({ empresa: shift.empresa, turno: shift.turno, etiqueta: shift.etiqueta, at: Date.now() })); } catch {}
}

// Devuelve el turno activo de la empresa o null si no puede determinarse (falla cerrado).
async function ensurePOSActiveShift(empresa, force = false, notify = true) {
    const key = Number(empresa);
    if (!key) return null;
    const entry = posActiveShifts.get(key) || {};
    if (!force && entry.shift && Date.now() - entry.at < POS_ACTIVE_SHIFT_TTL_MS) return entry.shift;
    if (entry.promise) return entry.promise;
    const previousLabel = entry.shift?.etiqueta || null;
    entry.promise = (async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
            const res = await fetch(`/api/pos/turno-activo?empresa=${encodeURIComponent(empresa)}`, { cache: 'no-store', signal: controller.signal });
            const body = await res.json().catch(() => ({}));
            if (!res.ok || body.success !== true) {
                const error = new Error(body.message || 'No se pudo determinar el turno activo.');
                error.status = res.status; throw error;
            }
            const shift = { empresa: key, turno: Number(body.turno), etiqueta: body.etiqueta };
            if (getTurnoLabel(key, shift.turno) !== shift.etiqueta) throw new Error('Respuesta de turno no válida.');
            posActiveShifts.set(key, { shift, at: Date.now() });
            storeActiveShift(shift);
            if (notify && previousLabel && previousLabel !== shift.etiqueta) {
                alert(`El turno activo de ${posCompanyName(key)} cambió a ${POS_TURN_TEXT[shift.etiqueta]}. Los pedidos nuevos se registrarán en ese turno.`);
            }
            return shift;
        } catch (error) {
            // Sin conexión: usar el último turno conocido. Un rechazo del servidor no se reemplaza con datos guardados.
            const offline = !error.status;
            const stored = offline ? (entry.shift || readStoredActiveShift(key)) : null;
            posActiveShifts.set(key, { shift: stored || null, at: stored ? entry.at || 0 : 0 });
            if (!stored) { const failure = new Error(error.status ? error.message : 'No se pudo determinar el turno activo. Reintente.'); failure.status = error.status; throw failure; }
            return stored;
        } finally { clearTimeout(timer); }
    })();
    posActiveShifts.set(key, entry);
    try { return await entry.promise; } finally { const current = posActiveShifts.get(key); if (current) delete current.promise; }
}

function activePOSShiftLabel(empresa) {
    return posActiveShifts.get(Number(empresa))?.shift?.etiqueta || null;
}

function selectTurno(label) {
    const empresa = document.getElementById('pos-empresa-select')?.value;
    if (!empresa) { alert('Seleccione primero una empresa.'); return; }
    const allowed = activePOSShiftLabel(empresa);
    if (!allowed) { loadPOSTables(); return; }
    if (label !== allowed) {
        alert(`El turno activo de ${posCompanyName(empresa)} es ${POS_TURN_TEXT[allowed]}. No se puede cambiar de turno.`);
        renderTurnoButtons(allowed);
        return;
    }
    renderTurnoButtons(allowed);
}

// Un borrador local rechazado por turno solo se reenvía si el mesero lo acepta en el turno activo.
async function confirmShiftDraft(draft, tableNum) {
    let shift = null;
    try { shift = await ensurePOSActiveShift(draft.empresa, true, false); } catch (error) { alert(error.message); return false; }
    const text = POS_TURN_TEXT[shift.etiqueta];
    if (!confirm(`${draft.error || 'El turno activo cambió.'}\n\nLa mesa ${tableNum} tiene un pedido guardado en este dispositivo que aún no se registró. ¿Registrarlo en el turno activo (${text})?`)) return false;
    if (draft.snapshot) draft.snapshot.turno = shift.turno;
    draft.pending = null; draft.status = 'local'; draft.error = null;
    await offlineOrders.put(draft);
    return true;
}

// Se invoca al cambiar de turno por un 409 SHIFT_NOT_ACTIVE del servidor.
async function handlePOSShiftRejected(error, empresa) {
    let shift = null;
    try { shift = await ensurePOSActiveShift(empresa, true, false); } catch {}
    if (shift && Number(document.getElementById('pos-empresa-select')?.value) === Number(empresa)) renderTurnoButtons(shift.etiqueta);
    alert(error.message);
}

// Fase 78: la empresa elegida en el login (SedimBrand) se preselecciona solo en el Mapa de Mesas.
function preselectPOSCompanyFromBrand() {
    const select = document.getElementById('pos-empresa-select');
    if (!select || select.value) return false;
    let code = null;
    try { code = window.SedimBrand?.get()?.code || null; } catch { code = null; }
    if (!code || !select.querySelector(`option[value="${code}"]`)) return false;
    select.value = code;
    return true;
}

function onEmpresaOrTurnoChange() {
    rememberPOSCompany(document.getElementById('pos-empresa-select')?.value);
    renderTurnoButtons(activePOSShiftLabel(document.getElementById('pos-empresa-select')?.value));
    loadHolidayConfig(document.getElementById('pos-empresa-select')?.value);
    if (typeof isPOSOrderViewVisible === 'function' && isPOSOrderViewVisible()) {
        const selectedCompany = normalizePOSCompany(document.getElementById('pos-empresa-select')?.value);
        if (!selectedCompany || selectedCompany !== normalizePOSCompany(posCurrentTableEmpresa)) {
            invalidatePOSCompanyContext('La empresa seleccionada cambió mientras el pedido estaba abierto. El carrito se conservó; restaure la empresa original o regrese al mapa.');
            return;
        }
    }
    closePOSTableGroups();
    if (typeof tableWatchUI !== 'undefined') tableWatchUI.companyChanged();
    loadPOSTables();
}

async function loadPOSConfig() {
    if (posConfigLoaded) return;
    if (posConfigPromise) return posConfigPromise;
    posConfigPromise = (async () => {
        try {
            const res = await fetch('/api/pos/config');
            const config = await res.json();
            if (!res.ok) throw new Error(config.message || 'No se pudo cargar la configuración POS');
            if (config.igvv !== undefined) { GLOBAL_IGVV_PCT = config.igvv; try { localStorage.setItem('sedim-igvv', String(config.igvv)); } catch {} }
            posConfigLoaded = true;
        } catch (e) { console.error('Error cargando configuración POS:', e); }
        finally { posConfigPromise = null; }
    })();
    return posConfigPromise;
}

function setLoadNotice(key, host, message, retry) {
    const id = `load-notice-${key}`;
    const view = host?.closest('.view-section');
    if (!view) return;
    let notice = view.querySelector(`#${id}`);
    if (!message) { notice?.remove(); return; }
    if (!notice) {
        notice = document.createElement('div'); notice.id = id; notice.className = 'load-notice';
        notice.setAttribute('role', 'status'); host.before(notice);
    }
    notice.replaceChildren(document.createTextNode(message));
    if (retry) {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Reintentar'; button.onclick = retry;
        notice.appendChild(button);
    }
}

function waitForRetry(ms, signal) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('Solicitud cancelada', 'AbortError'));
        }, { once: true });
    });
}

async function fetchViewJson(url, signal) {
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const res = await fetch(url, { signal, cache: 'no-store' });
            const body = await res.json().catch(() => ({}));
            if (res.ok) return body;
            const fallback = res.status === 401 ? 'Sesión expirada. Vuelva a iniciar sesión.'
                : res.status === 400 ? 'La solicitud contiene datos inválidos.'
                    : res.status === 404 ? 'No se encontró la configuración solicitada.'
                        : res.status === 503 ? 'El servidor de datos no está disponible temporalmente.'
                            : res.status === 504 ? 'La consulta excedió el tiempo de espera.'
                                : `Error servidor: ${res.status}`;
            const error = new Error(body.message || fallback);
            error.status = res.status;
            error.diagnosticId = body.diagnosticId;
            error.retryable = body.retryable === true;
            if (attempt === 0 && error.retryable) {
                await waitForRetry(200 + Math.floor(Math.random() * 250), signal);
                continue;
            }
            throw error;
        } catch (error) {
            if (error.name === 'AbortError') throw error;
            if (attempt === 0 && error.status == null) {
                await waitForRetry(200 + Math.floor(Math.random() * 250), signal);
                continue;
            }
            throw error;
        }
    }
}

async function loadPOSTablesOnce() {
    console.log("POS: Iniciando loadPOSTables...");
    const generation = ++posTablesLoadGeneration;
    const empresaSelect = document.getElementById('pos-empresa-select');
    const empresa = empresaSelect ? empresaSelect.value : null;
    const grid = document.getElementById('pos-tables-grid');
    // Fase 78: el turno no se elige; se toma de Tablas 201 (con respaldo local sin conexión).
    if (empresa && grid) {
        let shift = null, shiftError = null;
        try { shift = await ensurePOSActiveShift(empresa); } catch (error) { shiftError = error; }
        if (generation !== posTablesLoadGeneration || empresaSelect?.value !== empresa) return;
        if (!shift) {
            renderTurnoButtons(null);
            grid.innerHTML = '';
            setLoadNotice('tables', grid, shiftError?.message || 'No se pudo determinar el turno activo. Reintente.', () => loadPOSTables());
            return;
        }
        renderTurnoButtons(shift.etiqueta);
    }
    const turno = posCurrentTurnoLabel;
    let controller = null;
    console.log(`POS: Empresa seleccionada: ${empresa}`);
    
    if (!grid) {
        console.error("POS: Error - No se encontró el elemento 'pos-tables-grid'");
        return;
    }

    if (!empresa || !turno) {
        const msg = !empresa && !turno
            ? 'Seleccione una empresa y un turno para ver las mesas.'
            : !empresa
                ? 'Seleccione una empresa para ver las mesas.'
                : 'Seleccione un turno para ver las mesas.';
        console.warn("POS: Faltan selecciones", { empresa, turno });
        grid.innerHTML = `<div style="text-align:center; width:100%; padding:20px;">${msg}</div>`;
        return;
    }

    if (!posAllTables.length) grid.innerHTML = '<div style="text-align:center; width:100%;">Cargando mesas...</div>';
    
    try {
        loadPOSConfig();
        controller = new AbortController();
        posTablesAbortController = controller;
        console.log(`POS: Fetching /api/pos/tables?empresa=${empresa}`);
        const tables = await fetchViewJson(`/api/pos/tables?empresa=${encodeURIComponent(empresa)}`, controller.signal);
        if (generation !== posTablesLoadGeneration || empresaSelect?.value !== empresa || posCurrentTurnoLabel !== turno) return;
        posAllTables = tables;
        renderOfflinePreparation();
        setLoadNotice('tables', grid, '');
        console.log(`POS: Mesas recibidas: ${posAllTables.length}`);
        
        renderTableGroupFilters(empresa);
        renderPOSTables(posAllTables);
    } catch (e) {
        if (e.name === 'AbortError') return;
        console.error("POS: Error en loadPOSTables:", e);
        if (generation === posTablesLoadGeneration) {
            const cached = await offlineOrders.prepared(empresa).catch(() => null);
            if (cached) {
                posAllTables = cached.tables;
                renderTableGroupFilters(empresa);
                renderPOSTables(posAllTables);
                renderOfflinePreparation();
                return;
            }
            const ref = e.diagnosticId ? ` Referencia: ${e.diagnosticId}.` : '';
            setLoadNotice('tables', grid, `No se pudieron actualizar las mesas. ${e.message}${ref}`, () => loadPOSTables());
            if (!posAllTables.length) grid.innerHTML = '<div class="pos-tables-empty">No hay datos de mesas disponibles.</div>';
        }
    } finally {
        if (controller && posTablesAbortController === controller) posTablesAbortController = null;
    }
}

function loadPOSTables() {
    const empresa = document.getElementById('pos-empresa-select')?.value || '';
    const key = `${empresa}:${posCurrentTurnoLabel || ''}`;
    posTablesRefreshPending = true;
    if (posTablesLoadPromise) {
        if (key !== posTablesActiveKey) posTablesAbortController?.abort();
        return posTablesLoadPromise;
    }
    posTablesActiveKey = key;
    posTablesLoadPromise = (async () => {
        while (posTablesRefreshPending) {
            posTablesRefreshPending = false;
            await loadPOSTablesOnce();
            posTablesActiveKey = `${document.getElementById('pos-empresa-select')?.value || ''}:${posCurrentTurnoLabel || ''}`;
        }
    })().finally(() => { posTablesLoadPromise = null; });
    return posTablesLoadPromise;
}

// Fase 79: la preparación offline se ejecuta sola y guarda también las mesas ocupadas.
const OFFLINE_AUTO_PREPARE_FIRST_MS = Number(window.POS_OFFLINE_AUTO_PREPARE_FIRST_MS ?? 30000);
const OFFLINE_AUTO_PREPARE_EVERY_MS = Number(window.POS_OFFLINE_AUTO_PREPARE_EVERY_MS ?? 10 * 60 * 1000);
const OFFLINE_OCCUPIED_STATES = [2, 3, 4, 5, 6];
let offlinePreparePromise = null, offlineAutoPrepareStarted = false;

async function prepareOfflineData(report = () => {}) {
    if (offlinePreparePromise) return offlinePreparePromise;
    offlinePreparePromise = (async () => {
        const companies = [...document.getElementById('pos-empresa-select').options].filter(option => option.value);
        const occupied = [], free = [];
        for (const option of companies) {
            report(`Preparando ${option.textContent}…`);
            const response = await fetch(`/api/pos/tables?empresa=${encodeURIComponent(option.value)}`, { cache: 'no-store' });
            if (!response.ok) throw new Error(`No se pudieron leer las mesas de ${option.textContent}`);
            const tables = await response.json();
            await offlineOrders.prepare(option.value, tables);
            for (const table of tables) {
                const target = { empresa: Number(option.value), mesa: Number(table.Numero) };
                (OFFLINE_OCCUPIED_STATES.includes(Number(table.Estado)) ? occupied : free).push(target);
            }
        }
        // Una mesa libre no debe abrir offline un pedido antiguo guardado en este dispositivo.
        for (const table of free) await offlineOrders.dropIfClean(table.empresa, table.mesa).catch(() => false);
        let cached = 0;
        for (const [index, table] of occupied.entries()) {
            // La mesa abierta tiene estado en memoria más reciente que el servidor.
            if (Number(posCurrentTable) === table.mesa && Number(posCurrentTableEmpresa) === table.empresa && isViewVisible('view-pos-order')) continue;
            report(`Guardando mesas ocupadas ${index + 1}/${occupied.length}…`);
            try {
                const data = await orderRequest(`/api/pos/pedido?mesa=${table.mesa}&empresa=${table.empresa}`);
                await orderCacheServerSnapshot(data, table.empresa, table.mesa);
                cached++;
            } catch (error) {
                // En serie y deteniéndose ante fallos del servidor para no sumar carga a SQL.
                if (!error.status || error.status >= 500) break;
            }
        }
        return { companies: companies.length, occupied: occupied.length, cached };
    })().finally(() => { offlinePreparePromise = null; });
    return offlinePreparePromise;
}

async function prepareOfflineShift() {
    const button = document.getElementById('offline-prepare-button');
    const label = document.getElementById('offline-preparation-status');
    if (!navigator.onLine || !offlineOrders.userName()) { label.textContent = 'Conéctese e inicie sesión para preparar el turno.'; return; }
    button.disabled = true;
    button.textContent = 'Preparando…';
    try {
        const result = await prepareOfflineData(message => { label.textContent = message; });
        label.textContent = `Tres empresas preparadas en este dispositivo · ${result.cached} de ${result.occupied} mesas ocupadas guardadas.`;
    } catch (error) { label.textContent = `Preparación incompleta: ${error.message}`; }
    finally { button.disabled = false; renderOfflinePreparation(label.textContent); }
}

async function offlinePreparationStale() {
    const companies = [...(document.getElementById('pos-empresa-select')?.options || [])].filter(option => option.value);
    if (!companies.length) return false;
    const prepared = await Promise.all(companies.map(option => offlineOrders.prepared(option.value).catch(() => null)));
    return prepared.some(data => !data || Date.now() - data.at >= OFFLINE_AUTO_PREPARE_EVERY_MS);
}

async function autoPrepareOffline() {
    if (!appCanUseNetwork() || !offlineOrders.userName() || document.visibilityState !== 'visible') return;
    if (offlinePreparePromise || orderSavePromise || offlineOrders.syncing()) return;
    if (!await offlinePreparationStale()) return;
    try { await prepareOfflineData(); renderOfflinePreparation(); }
    catch (error) { console.warn('Preparación offline automática:', error.message); }
}

function startOfflineAutoPrepare() {
    if (offlineAutoPrepareStarted) return;
    offlineAutoPrepareStarted = true;
    setTimeout(() => {
        autoPrepareOffline();
        setInterval(autoPrepareOffline, Math.min(60000, OFFLINE_AUTO_PREPARE_EVERY_MS));
    }, OFFLINE_AUTO_PREPARE_FIRST_MS);
}

function renderTableGroupFilters(empresa) {
    const container = document.getElementById('pos-table-group-filters');
    if (!container) return;

    container.innerHTML = '';
    const availableGroups = isCocineria(empresa)
        ? [POS_NORMAL_TABLE_VISUAL, POS_BREAKFAST_TABLE_VISUAL, ...POS_SPECIAL_TABLE_VISUALS]
        : POS_TABLE_GROUP_FILTERS;
    if (posCurrentTableGroup !== 'all' && !availableGroups.some(group => group.key === posCurrentTableGroup)) {
        posCurrentTableGroup = 'all';
    }
    const filters = [{ key: 'all', label: 'Todos' }, ...availableGroups];
    filters.forEach(filter => {
        const btn = document.createElement('button');
        btn.className = `table-group-btn ${posCurrentTableGroup === filter.key ? 'active' : ''}`;
        btn.type = 'button';
        btn.dataset.tableGroup = filter.key;
        btn.innerText = filter.label;
        btn.onclick = () => {
            posCurrentTableGroup = filter.key;
            container.querySelectorAll('.table-group-btn').forEach(button => button.classList.remove('active'));
            btn.classList.add('active');
            renderPOSTables(posAllTables);
            closePOSTableGroups();
        };
        container.appendChild(btn);
    });
    syncPOSTableGroupDisclosure();
}

function renderPOSTables(tables) {
    const grid = document.getElementById('pos-tables-grid');
    grid.innerHTML = '';

    const filteredTables = tables.filter(table => {
        const visual = getPOSTableVisual(table.Numero, table.Empresa);
        return posCurrentTableGroup === 'all' || visual.key === posCurrentTableGroup;
    });

    if (filteredTables.length === 0) {
        grid.innerHTML = '<div class="pos-tables-empty">No hay mesas para los filtros seleccionados.</div>';
        return;
    }

    filteredTables.forEach(t => {
        const card = document.createElement('div');
        const visual = getPOSTableVisual(t.Numero, t.Empresa);
        let stateClass = 'available';
        let stateText = 'Libre';
        const state = Number(t.Estado);
        
        // Mapeo basado en Tablas n_codtabla = 530
        if (state === 2) { stateClass = 'occupied'; stateText = 'Ocupada'; }
        else if (state === 3) { stateClass = 'reserved'; stateText = 'Reservada'; }
        else if (state === 4) { stateClass = 'merged'; stateText = 'Unida'; }
        else if (state === 5) { stateClass = 'preventa'; stateText = 'Preventa'; }
        else if (state === 6) { stateClass = 'unavailable'; stateText = 'No disponible'; }
        else { stateClass = 'available'; stateText = 'Libre'; }

        card.className = `pos-table-card ${stateClass}${visual.key === 'normal' ? '' : ' pos-table-card--special'}`;
        card.dataset.tableNumber = String(t.Numero);
        card.dataset.tableType = visual.key;
        card.setAttribute('aria-label', `Mesa ${t.Numero}, ${visual.label}, ${stateText}`);
        card.innerHTML = `
            ${visual.key === 'normal' ? '' : `<span class="pos-table-type">${visual.label}</span>`}
            ${renderPOSTableVisual(visual)}
            <span class="pos-table-number">${visual.key === 'normal' ? '' : '<span class="pos-table-number-prefix">Mesa</span> '}${t.Numero}</span>
            <span class="pos-table-info">${stateText}</span>
        `;
        card.querySelectorAll('.pos-brand-logo img').forEach(img => {
            img.addEventListener('error', () => img.closest('.pos-brand-logo')?.classList.add('is-fallback'));
        });
        card.onclick = () => openPOSOrder(t.Numero, t.Empresa);
        grid.appendChild(card);
    });
    const renderedCompany = Number(document.getElementById('pos-empresa-select')?.value);
    offlineOrders.list().then(drafts => {
        if (Number(document.getElementById('pos-empresa-select')?.value) !== renderedCompany) return;
        for (const draft of drafts.filter(d => d.empresa === renderedCompany && (d.dirty || d.send || d.pending))) {
            const card = grid.querySelector(`[data-table-number="${draft.mesa}"] .pos-table-info`);
            if (card) card.textContent = 'Pendiente de sincronizar';
        }
    }).catch(() => {});
    // Fase 86: tiempo y avisos de comanda; independiente de esta carga y sin efecto si no hay vigilancia.
    if (typeof tableWatchUI !== 'undefined') tableWatchUI.decorate();
}

// Opt-in, session-local performance diagnostics. Never retain payloads or URLs.
const posPerformanceRecords = [];
const posInteractionRecords = [];
const posInteractionFrames = new Map();
let posPerformanceOpening = null;
let posEventTimingObserver = null;
let posEventTimingSupported = false;
function isPOSPerformanceEnabled() {
    try { return sessionStorage.getItem('pos-performance') === '1'; } catch { return false; }
}
function stopPOSInteractionObservation() {
    posEventTimingObserver?.disconnect();
    posEventTimingObserver = null;
    posInteractionFrames.forEach(frame => cancelAnimationFrame(frame));
    posInteractionFrames.clear();
}
function observePOSInteractionTiming() {
    if (posEventTimingObserver || !isPOSPerformanceEnabled()) return;
    posEventTimingSupported = typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('event') === true;
    if (!posEventTimingSupported) return;
    try {
        posEventTimingObserver = new PerformanceObserver(list => {
            for (const entry of list.getEntries()) {
                let record;
                for (let i = posInteractionRecords.length - 1; i >= 0; i--) {
                    const item = posInteractionRecords[i];
                    if (item.eventStartMs !== null && item.eventName === entry.name && Math.abs(item.eventStartMs - entry.startTime) < 1) { record = item; break; }
                }
                if (!record) continue;
                record.eventTiming = {
                    durationMs: entry.duration,
                    inputDelayMs: entry.processingStart - entry.startTime,
                    processingMs: entry.processingEnd - entry.processingStart,
                    presentationDelayMs: Math.max(0, entry.startTime + entry.duration - entry.processingEnd)
                };
            }
        });
        posEventTimingObserver.observe({ type: 'event', durationThreshold: 16 });
    } catch {
        posEventTimingObserver?.disconnect();
        posEventTimingObserver = null;
        posEventTimingSupported = false;
    }
}
function beginPOSInteraction(event, inputType) {
    if (!isPOSPerformanceEnabled()) return null;
    observePOSInteractionTiming();
    const started = performance.now();
    const eventStart = event?.timeStamp;
    const validTime = Number.isFinite(eventStart) && eventStart >= 0 && eventStart <= started;
    const record = {
        inputType: inputType || (event?.type === 'keydown' ? 'keyboard' : event?.pointerType || (event?.isTrusted ? 'keyboard' : 'programmatic')),
        eventName: event?.type || null, eventStartMs: validTime ? eventStart : null,
        eventQueueMs: validTime ? started - eventStart : null,
        productCount: posProducts.length,
        renderedProductCount: document.getElementById('pos-products-grid').children.length,
        cartLineCount: posCart.length,
        searchActive: Boolean(posSearchTerm), categoryActive: Boolean(posCurrentCategory),
        cartMs: null, feedbackMs: null, handlerMs: null,
        twoFrameApproxMs: null, eventTiming: null
    };
    posInteractionRecords.push(record);
    if (posInteractionRecords.length > 200) {
        const oldest = posInteractionRecords.shift();
        cancelAnimationFrame(posInteractionFrames.get(oldest));
        posInteractionFrames.delete(oldest);
    }
    return { record, started, generation: posOrderLoadGeneration };
}
function finishPOSInteraction(sample) {
    if (!sample) return;
    const { record, started, generation } = sample;
    record.handlerMs = performance.now() - started;
    const current = () => generation === posOrderLoadGeneration && !document.hidden && isViewVisible('view-pos-order');
    // Two frames are only an approximation; Event Timing is reported separately.
    posInteractionFrames.set(record, requestAnimationFrame(() => {
        if (!current()) { posInteractionFrames.delete(record); return; }
        posInteractionFrames.set(record, requestAnimationFrame(() => {
            if (current()) record.twoFrameApproxMs = performance.now() - (record.eventStartMs ?? started);
            posInteractionFrames.delete(record);
        }));
    }));
}
window.posPerformance = {
    enable() { sessionStorage.setItem('pos-performance', '1'); observePOSInteractionTiming(); },
    disable() { sessionStorage.removeItem('pos-performance'); finishPOSPerformance('cancelled'); posPerformanceOpening = null; stopPOSInteractionObservation(); },
    clear() { posPerformanceRecords.length = 0; posPerformanceOpening = null; posInteractionRecords.length = 0; stopPOSInteractionObservation(); observePOSInteractionTiming(); },
    export() { return JSON.stringify({ resourceVersion: 66, openings: posPerformanceRecords, interactions: posInteractionRecords, eventTimingSupported: posEventTimingSupported }, null, 2); }
};
observePOSInteractionTiming();
function beginPOSPerformance(generation, empresa, started = performance.now()) {
    const enabled = isPOSPerformanceEnabled();
    posPerformanceOpening = enabled ? { generation, empresa, started,
        timestamp: new Date().toISOString(), requests: [], renderMs: 0, outcome: 'loading' } : null;
    if (posPerformanceOpening) {
        posPerformanceRecords.push(posPerformanceOpening);
        if (posPerformanceRecords.length > 100) posPerformanceRecords.shift();
    }
}
function finishPOSPerformance(outcome) {
    const record = posPerformanceOpening;
    if (!record || record.outcome !== 'loading') return;
    record.outcome = outcome; record.totalMs = performance.now() - record.started;
}
async function fetchPOSData(stage, url, options = {}, generation = posOrderLoadGeneration, tolerateInvalidJSON = false) {
    const record = posPerformanceOpening?.generation === generation && posPerformanceOpening.outcome === 'loading' ? posPerformanceOpening : null;
    const timing = record ? { stage, startMs: performance.now() - record.started } : null;
    if (timing) record.requests.push(timing);
    const start = performance.now();
    try {
        const response = await fetch(url, options);
        if (timing) Object.assign(timing, { responseMs: performance.now() - start,
            status: response.status, requestId: response.headers.get('X-Request-Id') });
        const jsonStart = performance.now();
        let data;
        try { data = await response.json(); }
        catch (error) { if (!tolerateInvalidJSON) throw error; data = {}; }
        if (timing) timing.jsonMs = performance.now() - jsonStart;
        return { response, data };
    } catch (error) {
        if (timing) timing.outcome = error.name === 'AbortError' ? 'cancelled' : 'error';
        throw error;
    } finally { if (timing) timing.totalMs = performance.now() - start; }
}
function markPOSCatalogUsable() {
    const record = posPerformanceOpening;
    if (!record || record.outcome !== 'loading') return;
    requestAnimationFrame(() => {
        if (record !== posPerformanceOpening || record.generation !== posOrderLoadGeneration ||
            !isViewVisible('view-pos-order') || posIsReadOnly || posWaiterLoading || !posCatalogReady) return;
        // Mandatory selection on a new special table is expected, not a load failure.
        if (posWaiterError && (posCurrentNroTicket || !posMozosList.length)) { finishPOSPerformance('employees_error'); return; }
        record.catalogUsableMs = performance.now() - record.started;
        finishPOSPerformance('usable');
    });
}

function cancelPOSOrderLoad() {
    finishPOSPerformance('cancelled');
    posOrderLoadGeneration++;
    posProductsAbortController?.abort();
    posOrderAbortController?.abort();
    posOrderAbortController = null;
}

async function openPOSOrder(tableNum, tableEmpresa = null, { preserveUI = false } = {}) {
    const openingStarted = performance.now();
    const selectedCompany = normalizePOSCompany(document.getElementById('pos-empresa-select')?.value);
    const rowCompany = tableEmpresa == null ? selectedCompany : normalizePOSCompany(tableEmpresa);
    const tableGrid = document.getElementById('pos-tables-grid');
    if (!selectedCompany) {
        setLoadNotice('tables', tableGrid, 'Seleccione una empresa válida antes de abrir la mesa.', () => loadPOSTables());
        return;
    }
    if (!rowCompany || rowCompany !== selectedCompany) {
        setLoadNotice('tables', tableGrid, 'La mesa no corresponde a la empresa seleccionada. Actualice el mapa antes de continuar.', () => loadPOSTables());
        return;
    }
    let localDraft = await offlineOrders.get(selectedCompany, tableNum).catch(() => null);
    // Fase 83: un borrador de un día anterior no puede registrarse; se ofrece descartarlo y abrir la mesa con su pedido real.
    if (offlineOrders.expired(localDraft)) {
        const lines = (localDraft.snapshot?.cart || []).filter(orderLinePending)
            .map(line => `• ${orderBackupQuantity(line.cantidad)} x ${line.nombre}`).join('\n');
        if (!confirm(`La mesa ${tableNum} tiene un borrador del ${orderDraftDayLabel(localDraft)} que no llegó al servidor y ya no puede registrarse.\n\n` +
            `${lines || 'Sin productos sin registrar.'}\n\n¿Descartarlo y abrir la mesa con su pedido actual?`)) return;
        await offlineOrders.remove(selectedCompany, tableNum);
        localDraft = null;
    }
    if (localDraft?.status === 'shift' && !await confirmShiftDraft(localDraft, tableNum)) return;
    if (localDraft?.dirty || localDraft?.pending || localDraft?.send) {
        const prepared = await offlineOrders.prepared(selectedCompany).catch(() => null);
        if (prepared) {
            await openOfflinePOSOrder(tableNum, selectedCompany);
            orderSyncQueued().catch(() => {});
            return;
        }
        // Preserve the draft while attempting its normal, idempotent reconciliation.
        // A missing preparation must not prevent opening a table when SQL is reachable.
        await orderSyncQueued().catch(() => {});
        const remaining = await offlineOrders.get(selectedCompany, tableNum).catch(() => localDraft);
        if (remaining?.dirty || remaining?.pending || remaining?.send) {
            setLoadNotice('offline-table', tableGrid,
                `La mesa ${tableNum} conserva cambios locales que necesitan revisión. Conéctese para sincronizarlos; no se abrirá otro pedido encima.`,
                () => openPOSOrder(tableNum, selectedCompany));
            return;
        }
    }
    setLoadNotice('offline-table', tableGrid, '');
    if (!await orderBeforeOpen(tableNum, selectedCompany)) return;
    preserveUI = preserveUI && Number(posCurrentTable) === Number(tableNum) && posCurrentTableEmpresa === selectedCompany && isViewVisible('view-pos-order');
    const refreshCatalog = !preserveUI || posIsReadOnly || !posCatalogReady;
    cancelPOSOrderLoad();
    const generation = posOrderLoadGeneration;
    const controller = new AbortController();
    posOrderAbortController = controller;
    beginPOSPerformance(generation, selectedCompany, openingStarted);
    if (!preserveUI) { resetMobilePOSSearch(); resetMobilePOSHeader(); resetPOSAddFeedback(); }
    closePOSEmployeeSearch(false);
    orderReset();
    posIsReadOnly = true;
    posCurrentTable = tableNum;
    posCurrentTableEmpresa = selectedCompany;
    document.getElementById('pos-current-table').innerText = tableNum;
    showView('pos-order');
    if (typeof tableWatchUI !== 'undefined') tableWatchUI.decorate();
    if (!preserveUI) {
        closeCartSheet();
        posCart = [];
        posCurrentNroTicket = null;
    }
    if (refreshCatalog) {
        posProducts = []; posCatalogReady = false; posProductCards.clear();
        document.getElementById('pos-products-grid').textContent = 'Cargando productos…';
        document.getElementById('pos-categories-container').replaceChildren();
    }
    if (!preserveUI) updateCartUI();
    updateStateButtons();
    
    if (!preserveUI) {
        posSearchTerm = '';
        posCurrentCategory = null;
        const searchInput = document.getElementById('pos-product-search');
        if (searchInput) searchInput.value = '';
        updatePOSSearchClear();
        document.querySelectorAll('.cat-btn').forEach(b => b.classList.remove('active'));
    }
    setPOSWaiterLoading();
    
    const empresa = selectedCompany;
    if (empresa) {
        let loadTimedOut = false;
        const loadTimeout = setTimeout(() => { loadTimedOut = true; controller.abort(); }, 8000);
        try {
            const [employeesLoaded, { response: res, data }] = await Promise.all([
                loadMozos(empresa, tableNum, generation, controller.signal),
                fetchPOSData('pedido', `/api/pos/pedido?mesa=${encodeURIComponent(tableNum)}&empresa=${encodeURIComponent(empresa)}`,
                    { signal: controller.signal, cache: 'no-store' }, generation, true)
            ]);
            if (generation !== posOrderLoadGeneration || !isViewVisible('view-pos-order') ||
                Number(posCurrentTable) !== Number(tableNum) || posCurrentTableEmpresa !== empresa) return;
            if (!res.ok) {
                const ref = data.diagnosticId ? ` Referencia: ${data.diagnosticId}.` : '';
                const error = new Error(`${data.message || 'No se pudo cargar el pedido'}${ref}`);
                error.status = res.status; error.errorCode = data.errorCode; error.diagnosticId = data.diagnosticId;
                if (['INVALID_COMPANY', 'COMPANY_CONTEXT_MISMATCH'].includes(error.errorCode)) invalidatePOSCompanyContext(error.message);
                throw error;
            }
            if (generation !== posOrderLoadGeneration || !isViewVisible('view-pos-order') || Number(posCurrentTable) !== Number(tableNum)) return;
            if (data.success && data.pedido) {
                if (data.pedido.NroMesa != null && Number(data.pedido.NroMesa) !== Number(tableNum)) {
                    await openPOSOrder(data.pedido.NroMesa, empresa); return;
                }
                posCurrentNroTicket = data.pedido.NroTicket;
                document.getElementById('pos-guests').value = data.pedido.Comensales || 1;
                
                resolvePOSWaiter(data.pedido.Mozo, true, employeesLoaded);

                posCart = (data.items || []).map(item => ({
                    lineaId: item.lineaId, codPro: item.Codpro.trim(), nombre: item.Descripcion.trim(),
                    precioManualFinal: item.precioManualFinal ?? null, precioOrigen: item.precioOrigen || null, precioVersion: item.precioVersion, precioPersistido: true,
                    precioBase: Number(item.Precio), precio: precioFinalUnitario(Number(item.Precio), item.Afecto, item.precioManualFinal),
                    cantidad: Number(item.Cantidad), afecto: item.Afecto, descuento: 0,
                    notasRapidas: item.notasRapidas || [], nota: item.nota || '', enviada: item.enviada,
                    pendienteId: item.pendienteId, pendienteEnvio: item.pendienteEnvio, estadoCocina: item.estadoCocina,
                    anulada: item.anulada
                }));
                orderAccept(data);
                posIsReadOnly = data.pedido.Estado === 2 || data.conciliacionComercial?.status === 'conflict';
                document.getElementById('btn-guardar-mesa').classList.add('active-state');
                updatePOSViewMode();
                orderCacheServerSnapshot(data, empresa, tableNum).catch(() => {});
            } else {
                resolvePOSWaiter(null, false, employeesLoaded);
                posCart = []; posCurrentNroTicket = null;
                posIsReadOnly = false;
                updatePOSViewMode();
                orderCacheServerSnapshot(data, empresa, tableNum).catch(() => {});
            }
        } catch (e) {
            if ((e.name === 'AbortError' && !loadTimedOut) || generation !== posOrderLoadGeneration) return;
            if (loadTimedOut) e = new Error('Sin respuesta del servidor en 8 segundos. Reintente la apertura de la mesa.');
            if (!e.status || e.status >= 500) {
                const prepared = await offlineOrders.prepared(empresa).catch(() => null);
                if (prepared) { controller.abort(); return openOfflinePOSOrder(tableNum, empresa); }
            }
            console.error('Error al cargar pedido:', e);
            orderConflict = false; orderSaveError = ''; orderLoadError = e.message;
            posIsReadOnly = true;
            updatePOSViewMode();
            finishPOSPerformance('error');
            controller.abort();
        } finally {
            clearTimeout(loadTimeout);
        }
    } else {
        posIsReadOnly = false;
        updatePOSViewMode();
    }
    
    recoverTransferAttempt();
    renderOrderStatus();
    if (generation !== posOrderLoadGeneration || !isViewVisible('view-pos-order')) return;
    if (!posIsReadOnly && refreshCatalog) {
        await Promise.all([loadPOSCategories(generation, controller.signal), loadPOSProducts(generation)]);
    }
    if (generation !== posOrderLoadGeneration || !isViewVisible('view-pos-order')) return;
    if (posIsReadOnly) finishPOSPerformance(orderLoadError ? 'error' : 'readonly');
    else if (posCatalogReady) markPOSCatalogUsable();
    else if (!posProductsAbortController) finishPOSPerformance('catalog_error');
}

let posCurrentTableEmpresa = null;
let posCurrentNroTicket = null;

function updatePOSViewMode() {
    const payBtn = document.querySelector('.btn-pay-now');
    const borrarBtn = document.getElementById('btn-borrar-comanda');
    const guardarBtn = document.getElementById('btn-guardar-mesa');
    const reservarBtn = document.getElementById('btn-reservar-mesa');
    const liberarBtn = document.getElementById('btn-liberar-mesa');
    const guestsInput = document.getElementById('pos-guests');
    const mozoBadge = document.querySelector('.pos-mojo-badge');
    const categories = document.getElementById('pos-categories-container');
    const searchBox = document.getElementById('pos-search-container');
    const productsGrid = document.getElementById('pos-products-grid');
    const sidebarHeader = document.querySelector('.pos-sidebar-header');
    const badge = document.getElementById('pos-preventa-badge');
    const reabrirBtn = document.getElementById('btn-reabrir-pedido');

    document.querySelector('.pos-mojo-badge')?.setAttribute('aria-disabled', String(posIsReadOnly || posWaiterLoading));
    if (posIsReadOnly) {
        closePOSEmployeeSearch(false);
        resetMobilePOSSearch();
        syncMobilePOSHeaderReadOnly(true);
        if (payBtn) {
            payBtn.disabled = true;
            payBtn.innerHTML = orderCommercialConflict
                ? '<i class="fas fa-triangle-exclamation"></i> <span>PEDIDO EN CONFLICTO</span>'
                : '<i class="fas fa-check-circle"></i> <span>PREVENTA REALIZADA</span>';
            payBtn.style.background = '#9ca3af';
            payBtn.style.cursor = 'not-allowed';
            payBtn.style.boxShadow = 'none';
        }
        if (borrarBtn) borrarBtn.disabled = !orderCommercialConflict;
        if (guardarBtn) guardarBtn.disabled = true;
        if (reservarBtn) reservarBtn.disabled = true;
        if (liberarBtn) liberarBtn.disabled = true;
        if (guestsInput) guestsInput.readOnly = true;
        if (mozoBadge) mozoBadge.style.pointerEvents = 'none';
        if (categories) categories.style.display = 'none';
        if (searchBox) searchBox.style.display = 'none';
        if (productsGrid) productsGrid.style.display = 'none';
        if (sidebarHeader) {
            const clearBtn = sidebarHeader.querySelector('.btn-clear');
            if (clearBtn) clearBtn.disabled = !orderCommercialConflict;
        }
        if (badge) badge.style.display = orderCommercialConflict ? 'none' : 'inline-flex';
        if (reabrirBtn) reabrirBtn.style.display = orderCommercialConflict ? 'none' : 'inline-flex';
    } else {
        syncMobilePOSHeaderReadOnly(false);
        if (payBtn) {
            payBtn.disabled = false;
            payBtn.innerHTML = '<i class="fas fa-file-invoice"></i> <span>GENERAR PREVENTA</span>';
            payBtn.style.background = '';
            payBtn.style.cursor = 'pointer';
            payBtn.style.boxShadow = '';
        }
        if (borrarBtn) borrarBtn.disabled = false;
        if (guardarBtn) guardarBtn.disabled = false;
        if (reservarBtn) reservarBtn.disabled = false;
        if (liberarBtn) liberarBtn.disabled = false;
        if (guestsInput) guestsInput.readOnly = false;
        if (mozoBadge) mozoBadge.style.pointerEvents = '';
        if (categories) categories.style.display = '';
        if (searchBox) searchBox.style.display = '';
        if (productsGrid) productsGrid.style.display = '';
        if (sidebarHeader) {
            const clearBtn = sidebarHeader.querySelector('.btn-clear');
            if (clearBtn) clearBtn.disabled = false;
        }
        if (badge) badge.style.display = 'none';
        if (reabrirBtn) reabrirBtn.style.display = 'none';
    }
    updateCartUI();
}

function isPOSDiscardGiftsTable() {
    return [2, 4, 6].includes(Number(posCurrentTableEmpresa)) && Number.isInteger(Number(posCurrentTable)) && Number(posCurrentTable) >= 231 && Number(posCurrentTable) <= 235;
}

let employeeSearchContext = null;
let employeeSearchReturnFocus = null;
let employeeSearchRestoreFocus = true;
function normalizeEmployeeSearch(value) {
    return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}
function employeeSearchContextValid() {
    return employeeSearchContext && employeeSearchContext.generation === posOrderLoadGeneration
        && employeeSearchContext.empresa === posCurrentTableEmpresa && employeeSearchContext.mesa === posCurrentTable
        && isViewVisible('view-pos-order') && isPOSDiscardGiftsTable();
}
function openPOSEmployeeSearch() {
    if (posWaiterLoading || posIsReadOnly || orderBusy || orderConflict || !isPOSDiscardGiftsTable()) return;
    const dialog = document.getElementById('employee-search-dialog');
    if (dialog.open) return;
    employeeSearchContext = { generation: posOrderLoadGeneration, empresa: posCurrentTableEmpresa, mesa: posCurrentTable };
    employeeSearchReturnFocus = document.querySelector('.pos-mojo-badge');
    employeeSearchRestoreFocus = true;
    document.getElementById('employee-search-input').value = '';
    renderPOSEmployeeResults();
    dialog.showModal();
    document.getElementById('employee-search-input').focus({ preventScroll: true });
}
function closePOSEmployeeSearch(restoreFocus = true) {
    employeeSearchRestoreFocus = restoreFocus;
    employeeSearchContext = null;
    const dialog = document.getElementById('employee-search-dialog');
    if (dialog?.open) dialog.close();
}
function clearPOSEmployeeSearch() {
    const input = document.getElementById('employee-search-input');
    input.value = ''; renderPOSEmployeeResults(); input.focus({ preventScroll: true });
}
function selectPOSEmployeeResult(code) {
    if (!employeeSearchContextValid() || posWaiterLoading || posIsReadOnly || orderBusy || orderConflict) return closePOSEmployeeSearch(false);
    const employee = posMozosList.find(item => Number(item.Codemp) === Number(code));
    if (!employee) return renderPOSEmployeeResults();
    selectMozo(employee.Codemp, employee.Nombre);
    closePOSEmployeeSearch();
}
function selectFirstPOSEmployeeResult() {
    const result = document.querySelector('#employee-search-results button');
    if (result) selectPOSEmployeeResult(result.dataset.employeeCode);
}
function renderPOSEmployeeResults() {
    const container = document.getElementById('employee-search-results');
    const input = document.getElementById('employee-search-input');
    const term = normalizeEmployeeSearch(input.value);
    const employees = posMozosList.filter(item => String(item.Codemp).includes(term) || normalizeEmployeeSearch(item.Nombre).includes(term));
    employees.sort((a, b) => Number(String(b.Codemp) === term) - Number(String(a.Codemp) === term));
    const status = document.getElementById('employee-search-status');
    const unavailable = !posWaiterLoading && !posMozosList.length;
    document.getElementById('employee-search-retry').hidden = !unavailable;
    document.getElementById('employee-search-clear').disabled = !input.value;
    input.disabled = posWaiterLoading;
    status.textContent = posWaiterLoading ? 'Cargando empleados…' : unavailable ? posWaiterError || 'No hay empleados disponibles.'
        : !employees.length ? 'No se encontraron empleados.' : `${employees.length} empleado${employees.length === 1 ? '' : 's'} disponible${employees.length === 1 ? '' : 's'}`;
    const fragment = document.createDocumentFragment();
    if (!posWaiterLoading) for (const employee of employees) {
        const button = document.createElement('button'); button.type = 'button';
        button.className = 'employee-search-result'; button.dataset.employeeCode = employee.Codemp;
        button.setAttribute('aria-pressed', String(String(employee.Codemp) === document.getElementById('pos-mojo-select').value));
        button.setAttribute('aria-label', `Código ${employee.Codemp}: ${String(employee.Nombre || '').trim()}`);
        const code = document.createElement('strong'); code.textContent = employee.Codemp;
        const name = document.createElement('span'); name.textContent = String(employee.Nombre || '').trim();
        button.append(code, name); fragment.appendChild(button);
    }
    container.replaceChildren(fragment); container.scrollTop = 0;
}
const employeeSearchDialog = document.getElementById('employee-search-dialog');
employeeSearchDialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePOSEmployeeSearch(); }
}, true);
employeeSearchDialog.addEventListener('cancel', event => { event.preventDefault(); closePOSEmployeeSearch(); });
employeeSearchDialog.addEventListener('close', () => {
    if (employeeSearchRestoreFocus && employeeSearchReturnFocus?.isConnected) employeeSearchReturnFocus.focus({ preventScroll: true });
    employeeSearchReturnFocus = null; employeeSearchContext = null;
});
employeeSearchDialog.addEventListener('click', event => {
    if (event.target !== employeeSearchDialog) return;
    const bounds = employeeSearchDialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closePOSEmployeeSearch();
});
document.getElementById('employee-search-results').addEventListener('click', event => {
    const button = event.target.closest('button[data-employee-code]');
    if (button) selectPOSEmployeeResult(button.dataset.employeeCode);
});

let posWaiterLoading = false;
let posWaiterError = '';
let posSavedWaiterCode = null;
function setPOSWaiterLoading() {
    posWaiterLoading = true; posWaiterError = '';
    document.getElementById('pos-mojo-select').value = '';
    document.getElementById('pos-mojo-select').disabled = true;
    const badge = document.querySelector('.pos-mojo-badge');
    badge.setAttribute('aria-disabled', 'true');
    badge.setAttribute('aria-label', isPOSDiscardGiftsTable() ? 'Seleccionar empleado' : 'Seleccionar mesero');
    document.getElementById('pos-mojo-name').textContent = isPOSDiscardGiftsTable() ? 'Cargando empleado…' : 'Cargando mesero…';
    if (employeeSearchDialog.open) renderPOSEmployeeResults();
}
function resolvePOSWaiter(savedCode, existingOrder, employeesLoaded) {
    posSavedWaiterCode = existingOrder ? savedCode : null;
    const select = document.getElementById('pos-mojo-select');
    const marketplace = Number(posCurrentTableEmpresa) === 2 && getPOSTableVisual(posCurrentTable, posCurrentTableEmpresa).key === 'marketplaces';
    const special = isPOSDiscardGiftsTable();
    const employee = existingOrder ? posMozosList.find(m => Number(m.Codemp) === Number(savedCode)) : marketplace || special ? null : posMozosList[0];
    posWaiterLoading = false; select.disabled = false;
    document.querySelector('.pos-mojo-badge').setAttribute('aria-disabled', 'false');
    select.value = employee ? employee.Codemp : '';
    posWaiterError = '';
    if (!employee) {
        if (!employeesLoaded) posWaiterError = 'Empleados no disponibles. Reintente la carga del pedido.';
        else if (existingOrder) posWaiterError = special ? 'Empleado asignado no disponible. Seleccione un empleado válido.' : 'Mesero asignado no disponible. Seleccione un mesero válido.';
        else if (!posMozosList.length) posWaiterError = special ? 'No hay empleados disponibles. Reintente la carga del pedido.' : 'No hay meseros disponibles. Reintente la carga del pedido.';
        else if (special) posWaiterError = 'Seleccione un empleado antes de guardar.';
    }
    document.getElementById('pos-mojo-name').textContent = employee ? employee.Nombre : special ? 'Seleccione empleado' : posWaiterError || (marketplace ? 'Seleccione plataforma' : 'Sin mozos');
    if (employeeSearchDialog.open) renderPOSEmployeeResults();
}
async function retryPOSWaiterLoad() {
    if (posWaiterLoading || orderBusy) return;
    const generation = posOrderLoadGeneration;
    const savedCode = posSavedWaiterCode;
    const existingOrder = Boolean(posCurrentNroTicket);
    setPOSWaiterLoading(); renderOrderStatus();
    const loaded = await loadMozos(posCurrentTableEmpresa, posCurrentTable, generation);
    if (generation !== posOrderLoadGeneration || !isViewVisible('view-pos-order')) return;
    resolvePOSWaiter(savedCode, existingOrder, loaded);
    renderOrderStatus();
    if (orderDirty && !posWaiterError) scheduleAutoSave();
}

async function loadMozos(empresa, mesa, generation = posOrderLoadGeneration, signal = posOrderAbortController?.signal) {
    const current = () => generation === posOrderLoadGeneration && isViewVisible('view-pos-order') && Number(posCurrentTable) === Number(mesa) && Number(posCurrentTableEmpresa) === Number(empresa);
    try {
        const { response: res, data: mozos } = await fetchPOSData('empleados', `/api/pos/mozos?empresa=${encodeURIComponent(empresa)}&mesa=${encodeURIComponent(mesa)}`, { cache: 'no-store', signal }, generation);
        if (!res.ok) throw new Error('No se pudo cargar la lista de empleados');
        if (!current()) return false;
        posMozosList = mozos;
        document.querySelector('.pos-mojo-badge').classList.toggle('has-mozos', mozos.length > 0);
        return true;
    } catch (e) {
        if (e.name === 'AbortError') return false;
        const cached = await offlineOrders.prepared(empresa).catch(() => null);
        if (cached && current()) {
            posMozosList = offlineOrders.mozos(cached, empresa, mesa);
            return true;
        }
        console.error('Error al cargar mozos:', e);
        if (current()) posMozosList = [];
        return false;
    }
}

let posMozosList = [];

function openMozoModal() {
    if (posWaiterLoading || posIsReadOnly || orderBusy) return;
    if (isPOSDiscardGiftsTable()) return openPOSEmployeeSearch();
    const container = document.getElementById('mozo-list');
    container.innerHTML = '';
    
    if (posMozosList.length === 0) {
        container.innerHTML = '<div style="text-align:center; padding:20px;">No hay mozos disponibles</div>';
    } else {
        const currentMozo = document.getElementById('pos-mojo-select').value;
        posMozosList.forEach(m => {
            const div = document.createElement('div');
            div.className = 'mozo-option';
            if (m.Codemp == currentMozo) div.classList.add('selected');
            div.innerHTML = `<i class="fas fa-user"></i> <span>${m.Nombre}</span>`;
            div.onclick = () => selectMozo(m.Codemp, m.Nombre);
            container.appendChild(div);
        });
    }
    
    const modal = document.getElementById('modal-mozo');
    modal.style.display = 'block';
    modal.onclick = (e) => {
        if (e.target === modal) closeModal('modal-mozo');
    };
}

function selectMozo(codemp, nombre) {
    if (orderBusy || posIsReadOnly || posWaiterLoading || (isPOSDiscardGiftsTable() && orderConflict) || !posMozosList.some(m => Number(m.Codemp) === Number(codemp))) return;
    posWaiterError = '';
    document.getElementById('pos-mojo-select').value = codemp;
    document.getElementById('pos-mojo-name').innerText = nombre;
    document.querySelector('.pos-mojo-badge').classList.add('has-mozos');
    closeModal('modal-mozo');
    if (posCurrentNroTicket || posCart.length) scheduleAutoSave();
    else renderOrderStatus();
}

function updateStateButtons() {
    if (posCurrentTableEmpresa == null) posCurrentTableEmpresa = normalizePOSCompany(document.getElementById('pos-empresa-select')?.value);
}

function buildPosPedidoPayload() { return orderPayload(); }

function isPOSOrderViewVisible() {
    const view = document.getElementById('view-pos-order');
    return view && view.style.display !== 'none';
}

function scheduleAutoSave() { orderSchedule(); }
async function runAutoSave() { return orderFlush(); }
async function guardarMesa() {
    try { await orderFlush(); } catch (e) { alert(e.message); }
}

async function reservarMesa() {
    if (!navigator.onLine || orderOfflinePending || posIsReadOnly) return;
    if (!posCurrentTable || !posCurrentTableEmpresa) {
        alert('Error: No se ha seleccionado una mesa');
        return;
    }
    
    try {
        const res = await fetch(`/api/pos/tables/${posCurrentTable}/estado`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ estado: 3, empresa: posCurrentTableEmpresa })
        });
        
        if (res.ok) {
            alert('Mesa RESERVADA');
            document.getElementById('btn-reservar-mesa').classList.add('active-state');
            document.getElementById('btn-guardar-mesa').classList.remove('active-state');
            loadPOSTables();
        } else {
            alert('Error al reservar mesa');
        }
    } catch (e) {
        alert('Error de conexión');
    }
}

async function liberarMesa() {
    if (!navigator.onLine || orderOfflinePending || posIsReadOnly) return;
    if (!posCurrentTable || !posCurrentTableEmpresa) {
        alert('Error: No se ha seleccionado una mesa');
        return;
    }

    if (!confirm('¿Está seguro de liberar esta mesa? Volverá a estado Libre.')) return;

    try {
        const res = await fetch(`/api/pos/tables/${posCurrentTable}/liberar-reservada`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ empresa: posCurrentTableEmpresa, version: orderVersion, operacionId: orderOperation() })
        });

        const data = await res.json();

        if (res.ok) {
            alert('Mesa LIBERADA');
            document.getElementById('btn-guardar-mesa').classList.remove('active-state');
            document.getElementById('btn-reservar-mesa').classList.remove('active-state');
            document.getElementById('btn-liberar-mesa').classList.remove('active-state');
            showView('pos-tables');
            loadPOSTables();
        } else {
            alert(data.message || 'Error al liberar mesa');
        }
    } catch (e) {
        alert('Error de conexión');
    }
}

async function borrarComanda() { return orderDelete(); }

async function loadPOSCategories(generation = posOrderLoadGeneration, signal = posOrderAbortController?.signal) {
    console.log("POS: Cargando categorías...");
    const empresaSelect = document.getElementById('pos-empresa-select');
    const empresa = empresaSelect ? empresaSelect.value : null;
    const container = document.getElementById('pos-categories-container');
    
    if (!container) {
        console.error("POS: Error - No se encontró el contenedor de categorías");
        return;
    }
    
    if (!empresa) {
        container.innerHTML = '<div style="padding:10px;">Seleccione una empresa primero</div>';
        return;
    }
    
    try {
        const { response: res, data: categories } = await fetchPOSData('categorias', `/api/pos/categories?empresa=${encodeURIComponent(empresa)}`, { signal, cache: 'no-store' }, generation);
        if (!res.ok) throw new Error(`Error servidor: ${res.status}`);
        if (generation !== posOrderLoadGeneration || !isViewVisible('view-pos-order')) return;
        console.log(`POS: Categorías recibidas: ${categories.length}`, categories);
        
        renderPOSCategories(categories);
    } catch (e) {
        if (e.name === 'AbortError' || generation !== posOrderLoadGeneration || !isViewVisible('view-pos-order')) return;
        const cached = await offlineOrders.prepared(empresa).catch(() => null);
        if (cached) { renderPOSCategories(cached.categories); return; }
        console.error("POS: Error cargando categorías:", e);
        container.innerHTML = `<div style="color:red; padding:10px;">Error: ${e.message}</div>`;
    }
}

function renderPOSCategories(categories) {
    const container = document.getElementById('pos-categories-container');
    if (!container) return;
    
    container.innerHTML = '';
    
    const btnTodos = document.createElement('button');
    if (posCurrentCategory && !categories?.includes(posCurrentCategory)) posCurrentCategory = null;
    btnTodos.className = `cat-btn${posCurrentCategory ? '' : ' active'}`;
    btnTodos.innerText = 'Todos';
    btnTodos.onclick = (e) => {
        document.querySelectorAll('.cat-btn').forEach(b => b.classList.remove('active'));
        e.target.classList.add('active');
        posCurrentCategory = null;
        searchPOSProducts();
    };
    container.appendChild(btnTodos);
    
    if (!categories || categories.length === 0) {
        return;
    }
    
    categories.forEach((cat) => {
        const btn = document.createElement('button');
        btn.className = `cat-btn${posCurrentCategory === cat ? ' active' : ''}`;
        btn.innerText = cat;
        btn.onclick = (e) => {
            document.querySelectorAll('.cat-btn').forEach(b => b.classList.remove('active'));
            e.target.classList.add('active');
            posCurrentCategory = cat;
            searchPOSProducts();
        };
        container.appendChild(btn);
    });
    
    searchPOSProducts();
}

let posProductsLoadSequence = 0;
let posProductsAbortController = null;
async function loadPOSProducts(generation = posOrderLoadGeneration) {
    const sequence = ++posProductsLoadSequence;
    posProductsAbortController?.abort();
    const controller = new AbortController();
    posProductsAbortController = controller;
    posCatalogReady = false;
    renderHolidayIndicators();
    console.log("POS: Iniciando carga de productos...");
    const empresaSelect = document.getElementById('pos-empresa-select');
    const empresa = empresaSelect ? empresaSelect.value : null;
    const grid = document.getElementById('pos-products-grid');
    
    if (!grid) {
        console.error("POS: Error crítico - No se encontró el elemento 'pos-products-grid' en el DOM");
        return;
    }

    if (!empresa) {
        console.warn("POS: No hay empresa seleccionada");
        grid.innerHTML = '<div style="text-align:center; width:100%; padding:20px;">Por favor, seleccione una empresa primero en el mapa de mesas.</div>';
        return;
    }

    const parentSignal = posOrderAbortController?.signal;
    const abort = () => controller.abort();
    if (parentSignal?.aborted) controller.abort();
    else parentSignal?.addEventListener('abort', abort, { once: true });

    console.log(`POS: Solicitando productos para la empresa: ${empresa}`);
    grid.innerHTML = '<div style="text-align:center; width:100%;">Cargando productos...</div>';
    
    try {
        const { response: res, data: products } = await fetchPOSData('productos', `/api/pos/products?empresa=${encodeURIComponent(empresa)}`, { signal: controller.signal, cache: 'no-store' }, generation);
        if (!res.ok) throw new Error(`Error servidor (${res.status})`);
        if (sequence !== posProductsLoadSequence || generation !== posOrderLoadGeneration || !isViewVisible('view-pos-order') || normalizePOSCompany(empresa) !== normalizePOSCompany(posCurrentTableEmpresa)) return;
        posProducts = products;
        if (posPerformanceOpening?.generation === generation && posPerformanceOpening.outcome === 'loading')
            posPerformanceOpening.productCount = products.length;
        posCatalogReady = true;
        posProductCards.clear();
        console.log(`POS: Productos recibidos: ${posProducts.length} ítems`);
        
        searchPOSProducts();
        markPOSCatalogUsable();
    } catch (e) {
        if (e.name === 'AbortError' || sequence !== posProductsLoadSequence || generation !== posOrderLoadGeneration || !isViewVisible('view-pos-order')) return;
        const cached = await offlineOrders.prepared(empresa).catch(() => null);
        if (cached) {
            posProducts = cached.products; posCatalogReady = true; posProductCards.clear();
            searchPOSProducts(); markPOSCatalogUsable(); return;
        }
        finishPOSPerformance('catalog_error');
        console.error("POS: Error detallando la carga de productos:", e);
        grid.innerHTML = `<div style="color:red; text-align:center; width:100%; padding:20px;">
            <strong>Error al cargar productos</strong><br>
            ${e.message}
        </div>`;
    } finally {
        parentSignal?.removeEventListener('abort', abort);
        if (posProductsAbortController === controller) posProductsAbortController = null;
    }
}

const posProductCards = new Map();
const posCardProducts = new WeakMap();
let posProductDelegationBound = false;
function bindPOSProductDelegation(grid) {
    if (posProductDelegationBound) return;
    posProductDelegationBound = true;
    let pointerCard = null;
    let pointerType = null;
    grid.addEventListener('pointerdown', event => { pointerCard = event.target.closest('.pos-product-card'); pointerType = event.pointerType; });
    grid.addEventListener('pointercancel', () => { pointerCard = null; pointerType = null; });
    grid.addEventListener('click', event => {
        const card = event.target.closest('.pos-product-card');
        const allowed = event.detail === 0 || pointerCard === card;
        const inputType = event.detail === 0 ? null : pointerType;
        pointerCard = null;
        pointerType = null;
        if (!card || !grid.contains(card) || !allowed || performance.now() < posSearchSuppressProductClickUntil) return;
        const product = posCardProducts.get(card);
        if (product) addToCart(product, card, event, inputType);
    });
    grid.addEventListener('keydown', event => {
        const card = event.target.closest('.pos-product-card');
        if (!card || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        if (performance.now() < posSearchSuppressProductClickUntil) return;
        const product = posCardProducts.get(card);
        if (product) addToCart(product, card, event, 'keyboard');
    });
}

function renderPOSProducts(products) {
    console.log(`POS: Renderizando ${products ? products.length : 0} productos`);
    const grid = document.getElementById('pos-products-grid');
    if (!grid) {
        console.error("POS: Error - No se encontró el grid para renderizar productos");
        return;
    }
    bindPOSProductDelegation(grid);
    
    if (!products || products.length === 0) {
        console.log("POS: No hay productos para renderizar");
        grid.innerHTML = '<div style="text-align:center; width:100%; padding:20px;">No se encontraron productos para esta empresa en la categoría seleccionada.</div>';
        return;
    }

    try {
        const cards = [];
        products.forEach(p => {
            const key = String(p.CodPro || '').trim();
            const cached = posProductCards.get(key);
            if (cached && posCardProducts.get(cached) === p) { cards.push(cached); return; }
            const card = document.createElement('div');
            card.className = 'pos-product-card';
            card.tabIndex = 0;
            card.setAttribute('role', 'button');
            card.setAttribute('aria-label', `Agregar ${String(p.Nombre || 'producto').trim()} al pedido`);
            
            const lineColors = {
                'Entradas': '#ffeb3b',
                'Platos de Fondo': '#ff9800',
                'Bebidas': '#2196f3',
                'Postres': '#e91e63'
            };
            const color = lineColors[p.Linea] || '#ccc';
            
            // Aseguramos que el precio sea un número válido
            let precioBase = p.PrecioBaseEfectivo ?? p.PventaMa;
            if (typeof precioBase !== 'number') {
                precioBase = parseFloat(precioBase) || 0;
            }
            const esAfecto = p.Afecto === 1 || p.Afecto === true;
            const precioConIgv = precioFinalUnitario(precioBase, esAfecto);
            const priceFormatted = precioConIgv.toFixed(2);

            card.innerHTML = `
                <div class="pos-product-accent" style="background-color: ${color}"></div>
                <div class="pos-product-content">
                    <div class="pos-product-cat">${p.Linea || 'General'}</div>
                    <div class="pos-product-name">${p.Nombre || 'Producto sin nombre'}</div>
                    <div class="pos-product-price">S/ ${priceFormatted}</div>
                    ${esAfecto ? '<div class="pos-product-igv">(inc. IGV)</div>' : ''}
                </div>
            `;
            posCardProducts.set(card, p);
            posProductCards.set(key, card);
            cards.push(card);
        });
        if (cards.length !== grid.children.length || cards.some((card, index) => grid.children[index] !== card)) {
            const fragment = document.createDocumentFragment();
            cards.forEach(card => fragment.appendChild(card));
            grid.replaceChildren(fragment);
        }
    } catch (err) {
        console.error("POS: Error durante el bucle de renderizado:", err);
        grid.innerHTML = `<div style="color:red; text-align:center; width:100%;">Error al renderizar la lista de productos.</div>`;
    }
}

function filterPosProducts(category, btnElement = null) {
    if (btnElement) {
        document.querySelectorAll('.cat-btn').forEach(b => b.classList.remove('active'));
        btnElement.classList.add('active');
    }
    
    posCurrentCategory = category;
    searchPOSProducts();
}

function searchPOSProducts() {
    const searchInput = document.getElementById('pos-product-search');
    posSearchTerm = searchInput ? searchInput.value.toLowerCase().trim() : '';
    updatePOSSearchClear();
    
    let filtered = posProducts;
    
    // Filtrar por categoría si hay una seleccionada
    if (posCurrentCategory) {
        filtered = filtered.filter(p => p.Linea === posCurrentCategory);
    }
    
    // Filtrar por término de búsqueda
    if (posSearchTerm) {
        filtered = filtered.filter(p => {
            const nombre = (p.Nombre || '').toLowerCase();
            return nombre.includes(posSearchTerm);
        });
    }
    
    const start = performance.now();
    renderPOSProducts(filtered);
    if (posPerformanceOpening?.outcome === 'loading') posPerformanceOpening.renderMs += performance.now() - start;
}

function addToCart(product, card = null, event = null, inputType = null) {
    if (posIsReadOnly || orderBusy) return;
    if (!posCatalogReady || orderPriceConflict || orderConflict || orderLoadError || orderCompanyContextError) return;
    const sample = beginPOSInteraction(event, inputType);
    const precioBase = Number(product.PrecioBaseEfectivo ?? product.PventaMa) || 0;
    const existing = posCart.find(item => (item.precioBase ?? item.precio) === precioBase && JSON.stringify(item.precioOrigen || null) === JSON.stringify(product.precioOrigen || null) && item.codPro === product.CodPro.trim() && !item.enviada && !item.pendienteId && !orderNotes(item) && item.precioManualFinal == null);
    const esAfecto = product.Afecto === 1 || product.Afecto === true;
    if (existing) {
        existing.cantidad++;
    } else {
        posCart.push({
            lineaId: newOrderId(), precioOrigen: product.precioOrigen || null, precioVersion: product.precioVersion ?? 0, precioPersistido: false, codPro: product.CodPro.trim(), notasRapidas: [], nota: '', enviada: null,
            nombre: product.Nombre,
            precio: precioFinalUnitario(precioBase, esAfecto),
            precioBase: precioBase,
            cantidad: 1,
            descuento: 0,
            afecto: esAfecto
        });
    }
    scheduleAutoSave();
    if (sample) sample.record.cartMs = performance.now() - sample.started;
    const feedbackStart = sample ? performance.now() : 0;
    showPOSAddFeedback(product, card);
    if (sample) sample.record.feedbackMs = performance.now() - feedbackStart;
    retainMobilePOSSearchFocus();
    finishPOSInteraction(sample);
}

let cartDelegationBound = false;
function bindCartDelegation(container) {
    if (cartDelegationBound) return;
    cartDelegationBound = true;
    container.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-action]');
        if (!btn || posIsReadOnly || orderBusy) return;
        const memberIds = posCartGroupMembers.get(btn.dataset.cod) || [btn.dataset.cod];
        const indexes = memberIds.map(id => posCart.findIndex(i => i.lineaId === id)).filter(i => i >= 0);
        if (!indexes.length) return;
        if (btn.dataset.action === 'price') return openManualPrice(memberIds);
        const editable = indexes.filter(i => !posCart[i].pendienteId);
        if (!editable.length) return;
        const pending = editable.find(i => !posCart[i].enviada);
        const idx = pending ?? editable[0];
        if (btn.dataset.action === 'notes') return openOrderNotes(idx);
        if (btn.dataset.action === 'split') return splitOrderLine(idx);
        if (btn.dataset.action === 'inc') changeQty(idx, 1);
        else if (btn.dataset.action === 'dec') changeQty(idx, -1);
        else if (btn.dataset.action === 'del') removeCartGroup(memberIds);
    });
}

function setPOSTotalText(id, amount) {
    const element = document.getElementById(id);
    const text = `S/ ${amount.toFixed(2)}`;
    if (element.textContent !== text) element.textContent = text;
}

function updateCartUI() {
    const container = document.getElementById('pos-cart-items');
    if (!container) return;
    bindCartDelegation(container);

    let subtotal = 0;
    let totalIgv = 0;
    let total = 0;
    let count = 0;

    const allocatedAmounts = orderAmounts(posCart, GLOBAL_IGVV_PCT);
    const grouped = new Map();
    posCart.forEach((item, index) => {
        count += item.cantidad;
        const precioBase = item.precioBase != null ? item.precioBase : item.precio;
        const key = JSON.stringify([item.codPro, precioBase, item.precioOrigen || null, item.precioManualFinal ?? null, item.afecto ? 1 : 0, item.notasRapidas || [], item.nota || '']);
        if (!grouped.has(key)) grouped.set(key, { item, indexes: [], cod: item.lineaId });
        grouped.get(key).indexes.push(index);
    });
    posCartGroupMembers = new Map([...grouped.values()].map(g => [g.cod, g.indexes.map(i => posCart[i].lineaId)]));

    const filas = [...grouped.values()].map(group => {
        const item = group.item;
        const esAfecto = item.afecto === 1 || item.afecto === true;
        const precioBaseUnit = item.precioBase != null ? item.precioBase : (item.precio / factorIgv(esAfecto));
        const cantidad = redondear2(group.indexes.reduce((sum, index) => sum + posCart[index].cantidad, 0));
        const importe = redondear2(group.indexes.reduce((sum, index) => sum + allocatedAmounts[index], 0));
        const subtotalLinea = redondear2(group.indexes.reduce((sum, index) => {
            const line = posCart[index], base = line.precioBase != null ? line.precioBase : precioBaseUnit;
            return sum + redondear2((line.precioManualFinal != null ? line.precioManualFinal / factorIgv(esAfecto) : base) * line.cantidad);
        }, 0));
        const igvLinea = importe - subtotalLinea;
        subtotal += subtotalLinea;
        totalIgv += igvLinea;
        total += importe;

        const hasSent = group.indexes.some(index => !!posCart[index].enviada);
        const pendingAdded = redondear2(group.indexes.reduce((sum, index) => sum + (!posCart[index].enviada ? posCart[index].cantidad : 0), 0));
        const pendingLabel = hasSent && pendingAdded > 0 ? `<span class="order-quantity-pending">+${pendingAdded} pendiente de enviar</span>` : '';
        const pendingRecognition = group.indexes.some(index => posCart[index].pendienteId);
        const changesPending = group.indexes.some(index => orderLinePending(posCart[index]));
        const kitchenStatus = orderKitchenStatus(group.indexes.map(index => posCart[index]));
        const statusPrefix = pendingRecognition ? 'Cocina debe reconocer el cambio' : changesPending && hasSent ? 'Cambios pendientes' : '';
        const lineStatus = statusPrefix && kitchenStatus !== 'Sin enviar' ? `${statusPrefix} · ${kitchenStatus}` : statusPrefix || kitchenStatus;
        const canSplit = group.indexes.length === 1 && !item.enviada && item.cantidad > 0.01;
        const controles = (posIsReadOnly || pendingRecognition)
            ? `<div style="font-weight:bold; white-space:nowrap;">S/ ${importe.toFixed(2)}</div>`
            : `<div class="cart-item-controls">
                    <button type="button" class="qty-btn" data-action="dec" data-cod="${item.lineaId}">-</button>
                    <span>${cantidad}</span>
                    <button type="button" class="qty-btn" data-action="inc" data-cod="${item.lineaId}">+</button>
                    <button type="button" class="qty-btn" style="color:red" data-action="del" aria-label="Eliminar ${escapeOrderText(item.nombre)} del pedido" data-cod="${item.lineaId}"><i class="fas fa-times"></i></button>
                </div>
                <div style="font-weight:bold; margin-left:10px;">S/ ${importe.toFixed(2)}</div>`;

        return {
            cod: group.cod,
            html: `
                <div class="cart-item-info">
                    <span class="cart-item-name">${escapeOrderText(item.nombre)}</span>
                    <span class="cart-item-details">S/ ${item.precio.toFixed(2)} x ${cantidad}</span>
                    ${pendingLabel}
                    <span class="order-line-notes">${escapeOrderText(orderNotes(item))}</span>
                    <small class="order-kitchen-line-status">${escapeOrderText(lineStatus)}</small>
                    ${!posIsReadOnly ? `<span class="order-line-tools"><button type="button" data-action="notes" data-cod="${group.cod}" ${pendingRecognition ? 'disabled' : ''}>✎ Notas</button>
                    ${orderCodeEligible() ? `<button type="button" data-action="price" data-cod="${group.cod}" ${manualPriceEditable() ? '' : 'disabled'}>Precio</button>` : ''}
                    ${canSplit ? `<button type="button" data-action="split" data-cod="${group.cod}">Separar</button>` : ''}</span>` : ''}
                </div>${controles}`
        };
    });

    const claseEsperada = `cart-item ${posIsReadOnly ? 'read-only' : ''}`;
    const previosPorCod = {};
    container.querySelectorAll('.cart-item[data-cod]').forEach(el => {
        previosPorCod[el.dataset.cod] = el;
    });
    const codsActuales = new Set(filas.map(f => f.cod));

    filas.forEach((f, position) => {
        let el = previosPorCod[f.cod];
        if (!el) {
            el = document.createElement('div');
            el.dataset.cod = f.cod;
            el.innerHTML = f.html;
            container.appendChild(el);
        } else if (el.dataset.sig !== f.html) {
            el.innerHTML = f.html;
        }
        if (el.className !== claseEsperada) el.className = claseEsperada;
        if (el.dataset.sig !== f.html) el.dataset.sig = f.html;
        if (container.children[position] !== el) container.insertBefore(el, container.children[position] || null);
    });

    Object.entries(previosPorCod).forEach(([cod, el]) => {
        if (!codsActuales.has(cod)) el.remove();
    });

    // The scroll owner is .pos-cart-scroll-region, not this list. Retaining its
    // node and disabling scroll anchoring preserves the offset without forcing
    // synchronous layout on every selection. The browser clamps on deletion.

    const cancellations = document.getElementById('order-pending-cancellations');
    if (cancellations) {
        const signature = JSON.stringify(orderPendingCancellations.map(line => [line.cantidad, line.nombre, orderNotes(line)]));
        if (cancellations.dataset.sig !== signature) {
            cancellations.dataset.sig = signature;
            cancellations.hidden = !orderPendingCancellations.length;
            cancellations.replaceChildren();
            if (orderPendingCancellations.length) {
                const title = document.createElement('strong'); title.textContent = 'Anulaciones pendientes de enviar'; cancellations.appendChild(title);
                for (const line of orderPendingCancellations) {
                    const row = document.createElement('div');
                    row.textContent = `${fmtCantCocina(line.cantidad)} × ${line.nombre}${orderNotes(line) ? ` · ${orderNotes(line)}` : ''}`;
                    cancellations.appendChild(row);
                }
            }
        }
    }

    const emptyState = document.getElementById('pos-cart-empty');
    if (emptyState) emptyState.hidden = filas.length > 0 || orderPendingCancellations.length > 0;

    setPOSTotalText('pos-subtotal', subtotal);
    setPOSTotalText('pos-igv', totalIgv);
    setPOSTotalText('pos-total', total);
    updateCartFab(count, total);
    renderOrderStatus();
}

let pendingProductRemoval = null;
function removalFingerprint(lines) {
    return JSON.stringify(lines.map(line => [line.lineaId, line.cantidad, line.nombre, line.nota, line.notasRapidas, line.enviada, line.pendienteId]));
}
function closeProductRemoval(restoreFocus = true) {
    const pending = pendingProductRemoval;
    pendingProductRemoval = null;
    const dialog = document.getElementById('order-remove-dialog');
    if (dialog?.open) dialog.close();
    if (restoreFocus && pending) {
        const control = pending.trigger?.isConnected ? pending.trigger : document.querySelector('#pos-cart-items button') || document.getElementById('pos-order-sidebar');
        control?.focus();
    }
}
function requestProductRemoval(memberIds) {
    if (pendingProductRemoval || posIsReadOnly || orderBusy || orderConflict || orderCompanyContextError || orderLoadError) return;
    const lines = posCart.filter(line => memberIds.includes(line.lineaId));
    if (!lines.length || lines.some(line => line.pendienteId)) return;
    pendingProductRemoval = {
        ids: lines.map(line => line.lineaId), fingerprint: removalFingerprint(lines),
        company: posCurrentTableEmpresa, table: posCurrentTable, generation: posOrderLoadGeneration,
        trigger: document.activeElement
    };
    const quantity = redondear2(lines.reduce((sum, line) => sum + line.cantidad, 0));
    document.getElementById('order-remove-product').textContent = `¿Eliminar “${lines[0].nombre}” del pedido?`;
    document.getElementById('order-remove-description').textContent = `Se eliminarán ${quantity} ${quantity === 1 ? 'unidad' : 'unidades'} de esta fila.`;
    document.getElementById('order-remove-empty').hidden = lines.length !== posCart.length;
    document.getElementById('order-remove-sent').hidden = !lines.some(line => line.enviada);
    document.getElementById('order-remove-dialog').showModal();
    document.getElementById('order-remove-cancel').focus();
}
async function confirmProductRemoval() {
    const pending = pendingProductRemoval;
    if (!pending) return;
    const lines = posCart.filter(line => pending.ids.includes(line.lineaId));
    const valid = pending.company === posCurrentTableEmpresa && pending.table === posCurrentTable
        && pending.generation === posOrderLoadGeneration && !posIsReadOnly && !orderBusy
        && !orderConflict && !orderCompanyContextError && !orderLoadError
        && lines.length === pending.ids.length && !lines.some(line => line.pendienteId)
        && pending.fingerprint === removalFingerprint(lines);
    closeProductRemoval();
    if (!valid) {
        orderNavigationMessage = 'El pedido cambió. Vuelva a seleccionar el producto que desea eliminar.';
        renderOrderStatus(); return;
    }
    if (lines.length === posCart.length && posCurrentNroTicket) {
        await deleteCurrentOrder({ ask: false }); return;
    }
    const ids = new Set(pending.ids);
    posCart = posCart.filter(line => !ids.has(line.lineaId));
    updateCartUI(); scheduleAutoSave();
    document.querySelector('#pos-cart-items button')?.focus();
}
function removeCartGroup(memberIds) { requestProductRemoval(memberIds); }

function changeQty(index, delta) {
    if (posIsReadOnly || orderBusy || posCart[index].pendienteId) return;
    if (delta > 0 && posCart[index].enviada) {
        const l = posCart[index]; posCart.push({ ...l, lineaId: newOrderId(), precioPersistido: false, precioDerivadaDe: l.lineaId, cantidad: delta, enviada: null, pendienteId: null, pendienteEnvio: true });
        updateCartUI(); scheduleAutoSave(); return;
    }
    if (posCart[index].cantidad + delta <= 0) {
        removeFromCart(index);
    } else {
        posCart[index].cantidad += delta;
        updateCartUI();
        scheduleAutoSave();
    }
}

function removeFromCart(index) {
    const line = posCart[index];
    if (line) requestProductRemoval([line.lineaId]);
}

function clearCurrentOrder() {
    if ((posIsReadOnly && !orderCommercialConflict) || orderBusy) return;
    if (posCart.some(l => l.pendienteId)) return alert('Cocina debe reconocer los cambios pendientes primero.');
    return orderClear();
}

async function processPOSPayment() { return orderPay(); }

async function reabrirPedido() {
    if (!posCurrentNroTicket) return;
    if (!confirm('¿Reabrir este pedido? El ticket volverá a estado Guardada y la mesa a Ocupada.')) return;

    try {
        const res = await fetch(`/api/pos/pedido/${posCurrentNroTicket}/reabrir`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ empresa: posCurrentTableEmpresa, version: orderVersion, operacionId: orderOperation() })
        });
        const data = await res.json();

        if (data.success) {
            alert('Pedido reabierto - Mesa Ocupada');
            await openPOSOrder(posCurrentTable, posCurrentTableEmpresa);
        } else {
            alert(data.message);
        }
    } catch (e) {
        alert('Error de conexión');
    }
}

// Modificar showView para cargar POS
const originalShowView = showView;
function navigateView(viewName) {
    if (viewName !== 'pos-tables') {
        posTablesRefreshPending = false;
        posTablesAbortController?.abort();
        posTablesLoadGeneration++;
    }
    if (viewName !== 'cocina') cancelCocinaLoad();
    originalShowView(viewName);
    const cartTrigger = document.getElementById('pos-cart-fab');
    if (cartTrigger) cartTrigger.hidden = viewName !== 'pos-order';
    if (viewName !== 'pos-order') closeCartSheet();
    if (viewName === 'pos-tables') {
        closePOSTableGroups();
        loadPOSTables();
    }
    if (viewName === 'configuraciones') {
        document.getElementById('sidebar').classList.remove('open');
        document.getElementById('mobile-overlay').classList.remove('active');
        openHolidaySettings();
    }
    if (viewName === 'pos-order') loadHolidayConfig(posCurrentTableEmpresa);
    if (viewName === 'cocina') loadCocinaPedidos();
    if (viewName === 'cierres') loadShiftClosurePreview();
}

function retryPOSOrderLoad() {
    if (orderBusy || posCurrentTable == null) return;
    const selectedCompany = normalizePOSCompany(document.getElementById('pos-empresa-select')?.value);
    if (!selectedCompany) return invalidatePOSCompanyContext();
    const currentCompany = normalizePOSCompany(posCurrentTableEmpresa);
    if (currentCompany && currentCompany !== selectedCompany) {
        return invalidatePOSCompanyContext('La empresa seleccionada cambió mientras el pedido estaba abierto. Regrese al mapa y descarte el borrador únicamente si corresponde.');
    }
    posCurrentTableEmpresa = currentCompany || selectedCompany;
    if (posWaiterError && !orderLoadError && !posMozosList.length) return retryPOSWaiterLoad();
    orderCompanyContextError = false;
    posIsReadOnly = false;
    orderLoadError = '';
    orderNavigationMessage = '';
    renderOrderStatus();
    updatePOSViewMode();
    if (orderDirty) return orderFlush();
    return openPOSOrder(posCurrentTable, posCurrentTableEmpresa);
}

async function leavePOSOrder(viewName = 'pos-tables') {
    orderNavigationMessage = '';
    if (orderBusy) {
        orderNavigationMessage = 'Espere a que termine la operación antes de regresar.';
        renderOrderStatus();
        return false;
    }
    const pendingCancellations = orderUnsentCancellations();
    if (pendingCancellations.length) {
        const names = pendingCancellations.map(line => `${line.cantidad} × ${line.nombre}`).join(', ');
        orderNavigationMessage = `Hay anulaciones pendientes de enviar: ${names}. Envíe los cambios a Cocina antes de salir. Si no hay conexión, espere a recuperarla.`;
        renderOrderStatus();
        alert(orderNavigationMessage);
        return false;
    }
    if (orderCompanyContextError && orderDirty) {
        if (!confirm('La empresa del pedido cambió o no es válida. ¿Descartar únicamente este borrador local y regresar al mapa?')) {
            orderNavigationMessage = 'El borrador local continúa abierto.';
            renderOrderStatus();
            return false;
        }
        orderDirty = false;
        orderCompanyContextError = false;
        orderLoadError = '';
    } else if (orderConflict && orderDirty) {
        if (!confirm('El pedido cambió en otro dispositivo. ¿Descartar únicamente este borrador local y regresar?')) {
            orderNavigationMessage = 'El borrador local continúa abierto.';
            renderOrderStatus();
            return false;
        }
        orderDirty = false;
        orderConflict = false;
        orderSaveError = '';
    } else if (orderDirty || orderSavePromise) {
        try { await orderFlush(); }
        catch (error) {
            orderNavigationMessage = `No se pudo salir: ${error.message}`;
            renderOrderStatus();
            return false;
        }
    }

    cancelPOSOrderLoad();
    for (const id of ['order-notes-dialog', 'order-conflict-dialog', 'order-history-dialog', 'employee-search-dialog', 'order-price-dialog']) {
        const dialog = document.getElementById(id);
        if (dialog?.open) dialog.close();
    }
    orderReset();
    posCart = [];
    posCurrentNroTicket = null;
    posCurrentTable = null;
    posCurrentTableEmpresa = null;
    posIsReadOnly = false;
    updateCartUI();
    updatePOSViewMode();
    navigateView(viewName);
    return true;
}

showView = function(viewName) {
    if (viewName !== 'pos-order' && isViewVisible('view-pos-order')) return leavePOSOrder(viewName);
    return navigateView(viewName);
};

// ==========================================
//  RESPONSIVE: DRAWER DEL CARRITO (MÓVIL Y TABLET)
// ==========================================
const compactOrderMedia = compactPOSMedia;
let cartSheetReturnFocus = null;
let cartSheetFocusTimer = null;

function isCompactOrderView() { return compactOrderMedia.matches; }

function syncCartSheetAccessibility() {
    const sheet = document.getElementById('pos-order-sidebar');
    const trigger = document.getElementById('pos-cart-fab');
    if (!sheet || !trigger) return;
    const compact = isCompactOrderView();
    const open = sheet.classList.contains('open') && compact;
    sheet.setAttribute('aria-hidden', String(compact && !open));
    sheet.setAttribute('aria-modal', String(open));
    trigger.setAttribute('aria-expanded', String(open));
    const totals = document.getElementById('pos-totals-details');
    if (totals && !compact) totals.open = true;
}

function toggleCartSheet(force) {
    const sheet = document.getElementById('pos-order-sidebar');
    const backdrop = document.getElementById('cart-sheet-backdrop');
    if (!sheet || !backdrop || !isCompactOrderView()) return;
    const abrir = force !== undefined ? force : !sheet.classList.contains('open');
    clearTimeout(cartSheetFocusTimer);
    if (abrir && !sheet.classList.contains('open')) cartSheetReturnFocus = document.activeElement;
    sheet.classList.toggle('open', abrir);
    backdrop.classList.toggle('active', abrir);
    document.body.classList.toggle('cart-drawer-open', abrir);
    syncCartSheetAccessibility();
    if (abrir) cartSheetFocusTimer = setTimeout(() => {
        if (sheet.classList.contains('open') && isCompactOrderView() && !document.querySelector('dialog[open]')) document.getElementById('pos-cart-close')?.focus();
    }, 300);
    else {
        document.getElementById('pos-totals-details')?.removeAttribute('open');
        if (cartSheetReturnFocus?.isConnected) cartSheetReturnFocus.focus();
        cartSheetReturnFocus = null;
    }
}

function closeCartSheet() {
    const sheet = document.getElementById('pos-order-sidebar');
    const backdrop = document.getElementById('cart-sheet-backdrop');
    const wasOpen = sheet?.classList.contains('open');
    clearTimeout(cartSheetFocusTimer);
    if (sheet) sheet.classList.remove('open');
    if (backdrop) backdrop.classList.remove('active');
    document.body.classList.remove('cart-drawer-open');
    document.getElementById('pos-totals-details')?.removeAttribute('open');
    syncCartSheetAccessibility();
    if (wasOpen && cartSheetReturnFocus?.isConnected) cartSheetReturnFocus.focus();
    cartSheetReturnFocus = null;
}

compactOrderMedia.addEventListener('change', closeCartSheet);
document.addEventListener('keydown', event => {
    const sheet = document.getElementById('pos-order-sidebar');
    if (!sheet?.classList.contains('open') || !isCompactOrderView()) return;
    if (document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        closeCartSheet();
        return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...sheet.querySelectorAll('button:not([disabled]):not([hidden]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])')]
        .filter(element => element.getClientRects().length);
    if (!focusable.length) { event.preventDefault(); sheet.focus(); return; }
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});
syncCartSheetAccessibility();

function updateCartFab(count, total) {
    const countEl = document.getElementById('pos-cart-fab-count');
    const totalEl = document.getElementById('pos-cart-fab-total');
    if (!countEl || !totalEl) return;
    const countText = String(count), totalText = `S/ ${total.toFixed(2)}`;
    if (countEl.textContent !== countText) countEl.textContent = countText;
    if (totalEl.textContent !== totalText) totalEl.textContent = totalText;
}

// ==========================================
//  REAL-TIME: SERVER-SENT EVENTS
// ==========================================
let sseConnection = null;
let sseRetryTimer = null;
let sessionRedirecting = false;
let appResumeTimer = null;
let appResumePromise = null;
let appResumePending = false;
let lastAppResumeAt = 0;
let tableSSERefreshTimer = null;
let kitchenSSERefreshTimer = null;
const APP_RESUME_DEBOUNCE_MS = 250;
const APP_RESUME_COOLDOWN_MS = 1200;

function scheduleTableSSERefresh() {
    clearTimeout(tableSSERefreshTimer);
    tableSSERefreshTimer = setTimeout(() => { tableSSERefreshTimer = null; loadPOSTables(); }, 200);
}

function scheduleKitchenSSERefresh() {
    clearTimeout(kitchenSSERefreshTimer);
    kitchenSSERefreshTimer = setTimeout(() => { kitchenSSERefreshTimer = null; loadCocinaPedidos(true); }, 200);
}

function appCanUseNetwork() {
    return document.visibilityState !== 'hidden' && navigator.onLine !== false;
}

function closeSSE() {
    clearTimeout(sseRetryTimer);
    sseRetryTimer = null;
    if (!sseConnection) return;
    sseConnection.onopen = null;
    sseConnection.onmessage = null;
    sseConnection.onerror = null;
    sseConnection.close();
    sseConnection = null;
}

function redirectExpiredSession() {
    if (sessionRedirecting) return;
    clearOfflineIdentity();
    sessionRedirecting = true;
    closeSSE();
    window.location.replace('/login.html');
}

async function verifyActiveSession() {
    const session = await posConnectivity.check();
    return Boolean(session && !appSessionBootstrapFailed);
}

function scheduleSSEReconnect() {
    if (sseRetryTimer || !appCanUseNetwork() || sessionRedirecting) return;
    sseRetryTimer = setTimeout(async () => {
        sseRetryTimer = null;
        if (!appCanUseNetwork()) return;
        if (!await verifyActiveSession()) {
            if (!sessionRedirecting) scheduleSSEReconnect();
            return;
        }
        connectSSE();
    }, 3000);
}

function connectSSE(force = false) {
    if (!appCanUseNetwork() || sessionRedirecting) return;
    if (sseConnection && !force) return;
    closeSSE();

    const connection = new EventSource('/api/events');
    sseConnection = connection;

    connection.onopen = () => { if (sseConnection === connection) syncHolidayPrices(); };
    connection.onmessage = (event) => {
        try {
            const data = JSON.parse(event.data);
            handleSSEEvent(data);
        } catch (e) {
            console.error('SSE: Error parseando evento:', e);
        }
    };

    connection.onerror = () => {
        if (sseConnection !== connection) return;
        console.warn('SSE: Conexión perdida. Reconectando en 3s...');
        closeSSE();
        scheduleSSEReconnect();
    };
}

function isViewVisible(id) {
    const view = document.getElementById(id);
    return Boolean(view && view.style.display !== 'none');
}

async function reconcileActiveOrder() {
    if (!posCurrentTable || !posCurrentTableEmpresa) return;
    try { if (await reconcileOrderLocation()) return; } catch (e) { console.warn('No se pudo verificar la ubicación del pedido:', e.message); return; }
    const hasProtectedWork = orderDirty || orderSavePromise || orderBusy || document.querySelector('dialog[open]');
    if (!hasProtectedWork) {
        await openPOSOrder(posCurrentTable, posCurrentTableEmpresa, { preserveUI: true });
        return;
    }

    const generation = posOrderLoadGeneration;
    const table = posCurrentTable;
    const empresa = posCurrentTableEmpresa;
    try {
        const data = await orderRequest(`/api/pos/pedido?mesa=${table}&empresa=${empresa}`);
        if (generation !== posOrderLoadGeneration || !isViewVisible('view-pos-order') ||
            Number(posCurrentTable) !== Number(table) || Number(posCurrentTableEmpresa) !== Number(empresa)) return;
        if (data.conciliacionComercial?.status === 'conflict') {
            orderCommercialConflict = true;
            orderConflict = true;
            posIsReadOnly = true;
            orderSaveError = 'El detalle comercial fue modificado mientras el dispositivo estaba en reposo. El borrador se conserva para revisión.';
            updatePOSViewMode();
            renderOrderStatus();
        } else if (Number(data.version || 0) !== Number(orderVersion || 0)) {
            orderConflict = true;
            orderSaveError = 'El pedido cambió mientras el dispositivo estaba en reposo. Revise la versión actual.';
            renderOrderStatus();
        }
    } catch (error) {
        if (error.status === 401) redirectExpiredSession();
        else console.warn('No se pudo reconciliar el pedido al reactivar:', error.message);
    }
}

async function reconcileActiveView() {
    syncHolidayPrices();
    if (isViewVisible('view-pos-tables')) {
        await loadPOSTables();
        return;
    }
    if (isViewVisible('view-pos-order')) {
        await reconcileActiveOrder();
        return;
    }
    if (isViewVisible('view-cocina')) await loadCocinaPedidos(true);
}

async function runAppResumeSync() {
    if (!appCanUseNetwork() || sessionRedirecting) return;
    if (appResumePromise) {
        appResumePending = true;
        return appResumePromise;
    }

    appResumePromise = (async () => {
        if (!await verifyActiveSession()) {
            if (!sessionRedirecting) scheduleAppResumeSync(3000);
            return;
        }
        await orderSyncQueued();
        connectSSE(true);
        await reconcileActiveView();
        lastAppResumeAt = Date.now();
    })().catch(error => console.warn('Reactivación: no se pudo actualizar la vista:', error.message))
        .finally(() => {
            appResumePromise = null;
            if (appResumePending) {
                appResumePending = false;
                scheduleAppResumeSync();
            }
        });
    return appResumePromise;
}

function scheduleAppResumeSync(delayOverride = null) {
    if (!appCanUseNetwork() || sessionRedirecting) return;
    clearTimeout(appResumeTimer);
    const cooldown = Math.max(0, APP_RESUME_COOLDOWN_MS - (Date.now() - lastAppResumeAt));
    appResumeTimer = setTimeout(() => {
        appResumeTimer = null;
        runAppResumeSync();
    }, delayOverride ?? Math.max(APP_RESUME_DEBOUNCE_MS, cooldown));
}

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { posActiveShifts.forEach(entry => { entry.at = 0; }); scheduleAppResumeSync(); }
    else {
        clearTimeout(sseRetryTimer);
        sseRetryTimer = null;
        clearCocinaRecovery(false);
    }
});
window.addEventListener('pageshow', event => { if (event.persisted) scheduleAppResumeSync(); });
window.addEventListener('online', () => scheduleAppResumeSync());
window.addEventListener('offline', () => { closeSSE(); clearCocinaRecovery(false); });
window.addEventListener('focus', () => scheduleAppResumeSync());
setInterval(() => {
    if (!appCanUseNetwork() || orderSyncWaiting()) return;
    orderSyncQueued().catch(() => {});
}, 15000);

function handleSSEEvent(data) {
    if (data.type === 'precios_feriado_updated') { syncHolidayPrices(data.empresa); return; }
    if (typeof tableWatchUI !== 'undefined') tableWatchUI.handleEvent(data);
    console.log('SSE: Evento recibido:', data);

    if (data.type === 'mesa_updated' && data.destino && !ownOrderOperations.has(data.operacionId)
        && Number(data.empresa) === Number(posCurrentTableEmpresa) && data.nroTicket?.trim() === posCurrentNroTicket?.trim()
        && Number(data.destino) !== Number(posCurrentTable) && isViewVisible('view-pos-order')) {
        if (Number(data.version) >= orderVersion) reconcileOrderLocation().catch(e => console.warn('No se pudo verificar el traslado:', e.message));
        return;
    }
    if (data.type === 'mesa_updated') {
        const empresaSelect = document.getElementById('pos-empresa-select');
        const empresaActual = empresaSelect ? empresaSelect.value : null;

        const tableView = document.getElementById('view-pos-tables');
        const isTableView = tableView && tableView.style.display !== 'none';

        if (isTableView && empresaActual && parseInt(data.empresa) === parseInt(empresaActual)) {
            console.log('SSE: Actualizando mapa de mesas...');
            scheduleTableSSERefresh();
        }

        if (posCurrentTable && parseInt(data.numero) === parseInt(posCurrentTable) &&
            Number(data.empresa) === Number(posCurrentTableEmpresa)) {
            const orderView = document.getElementById('view-pos-order');
            if (orderView && orderView.style.display !== 'none') {
                if (ownOrderOperations.has(data.operacionId)) {
                    console.log('SSE: Evento propio (eco del guardado), se omite recarga del pedido');
                    return;
                }
                if (orderDirty || orderSavePromise || orderBusy || document.querySelector('dialog[open]')) {
                    if (data.version !== orderVersion) { orderConflict = true; orderSaveError = 'El pedido cambió en otro dispositivo. Revise la versión actual.'; renderOrderStatus(); }
                    return;
                }
                console.log('SSE: Mesa asignada cambió, recargando pedido...');
                // The controller now spans the catalog too; waiter loading covers initial reconciliation.
                if (!orderLoadError && !posWaiterLoading) openPOSOrder(posCurrentTable, posCurrentTableEmpresa, { preserveUI: true });
            }
        }
    }

    if (data.type === 'impresion_updated') warnCancellationPrint(data);
    if (data.type === 'impresion_updated' && posCurrentNroTicket && !orderDirty && !orderBusy && !orderLoadError) {
        const generation = posOrderLoadGeneration;
        const table = posCurrentTable;
        const empresa = posCurrentTableEmpresa;
        orderRequest(`/api/pos/pedido?mesa=${table}&empresa=${empresa}`).then(response => {
            if (generation === posOrderLoadGeneration && isViewVisible('view-pos-order') &&
                Number(posCurrentTable) === Number(table) && Number(posCurrentTableEmpresa) === Number(empresa)) orderAccept(response);
        }).catch(() => {});
    }
    if (data.type === 'impresion_updated' && typeof cocinaTicketActual !== 'undefined' && cocinaTicketActual?.EnvioId === data.envioId) {
        const destination = data.destino || 'cocina';
        cocinaTicketActual.Impresiones ||= cocinaTicketActual.Impresion ? [{ ...cocinaTicketActual.Impresion, destino: 'cocina' }] : [];
        const current = cocinaTicketActual.Impresiones.find(item => (item.destino || 'cocina') === destination);
        if (current) current.estado = data.estado;
        else cocinaTicketActual.Impresiones.push({ estado: data.estado, destino: destination });
        if (destination === 'cocina') cocinaTicketActual.Impresion = { estado: data.estado, destino: 'cocina' };
        const status = document.getElementById('cocina-ticket-print-status');
        if (status) status.textContent = cocinaTicketActual.Impresiones.map(item => estadoImpresionCocina(item, item.destino)).join(' · ');
        const button = document.getElementById(`cocina-ticket-print-${destination}`);
        if (button) button.disabled = ['en_cola','procesando'].includes(data.estado);
    }
    if (data.type === 'cocina_updated') {
        if (posCurrentNroTicket && data.nroTicket === posCurrentNroTicket &&
            Number(data.empresa) === Number(posCurrentTableEmpresa) && isPOSOrderViewVisible()) syncPOSKitchenStatuses();
        const cocinaView = document.getElementById('view-cocina');
        if (cocinaView && cocinaView.style.display !== 'none') {
            console.log('SSE: Actualizando tablero de cocina...');
            cocinaUpdateExpected = true;
            scheduleKitchenSSERefresh();
        }
    }
}

let kitchenStatusSync = null;
async function syncPOSKitchenStatuses() {
    if (!posCurrentNroTicket || kitchenStatusSync) return kitchenStatusSync;
    const nro = posCurrentNroTicket;
    kitchenStatusSync = orderRequest(`/api/pos/pedido/${encodeURIComponent(nro)}/estados-cocina?empresa=${posCurrentTableEmpresa}`)
        .then(data => {
            if (posCurrentNroTicket !== nro) return;
            const byId = new Map((data.estados || []).map(state => [state.lineaId, state]));
            for (const line of posCart) {
                const state = byId.get(line.lineaId);
                if (state) { line.estadoCocina = state.estadoCocina; line.pendienteId = state.pendienteId; line.anulada = state.anulada; }
            }
            if (!orderDirty && !orderSummary.pendientes) orderSummary.estado = orderKitchenHeadline(posCart);
            updateCartUI(); renderOrderStatus();
        }).catch(error => console.warn('No se pudieron sincronizar estados de Cocina:', error.message))
        .finally(() => { kitchenStatusSync = null; });
    return kitchenStatusSync;
}

connectSSE();

// ==========================================
//  FASE 21: PEDIDO COCINA (KDS)
// ==========================================
let cocinaFiltro = 'todas';
let cocinaSoundOn = false;
const cocinaEnviosVistos = new Map();
let cocinaFetchTime = null;
let cocinaData = [];
let cocinaAudioCtx = null;
let cocinaBellBuffer = null;
let cocinaBellPromise = null;
let cocinaBellFailed = false;
let cocinaBellPending = false;
let cocinaSoundGeneration = 0;
const cocinaBellSources = new Set();
let cocinaLoadPromise = null;
let cocinaRefreshPending = false;
let cocinaAbortController = null;
let cocinaActiveKey = '';
let cocinaLoadGeneration = 0;
let cocinaUpdateExpected = false;
let cocinaRetryTimer = null;
let cocinaRetryAttempt = 0;
const COCINA_RETRY_DELAYS_MS = [2000, 5000, 10000, 15000];

function cancelCocinaLoad() {
    cocinaRefreshPending = false;
    cocinaLoadGeneration++;
    cocinaAbortController?.abort();
    clearCocinaRecovery();
}

async function unlockCocinaAudio() {
    try {
        if (!cocinaAudioCtx) {
            cocinaAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (cocinaAudioCtx.state === 'suspended') await cocinaAudioCtx.resume();
        return cocinaAudioCtx.state === 'running';
    } catch (e) { return false; }
}

function setCocinaSoundStatus(message) {
    const status = document.getElementById('cocina-sound-status');
    if (status) status.textContent = message;
}

function loadCocinaBell() {
    if (cocinaBellBuffer || cocinaBellFailed) return Promise.resolve();
    if (!cocinaBellPromise) {
        setCocinaSoundStatus('Cargando sonido…');
        cocinaBellPromise = fetch('/sounds/universfield-ringtone-072-496297.mp3')
            .then(response => {
                if (!response.ok) throw new Error('Archivo de sonido no disponible');
                return response.arrayBuffer();
            })
            .then(bytes => cocinaAudioCtx.decodeAudioData(bytes))
            .then(buffer => {
                cocinaBellBuffer = buffer;
                setCocinaSoundStatus('');
            })
            .catch(() => {
                cocinaBellFailed = true;
                setCocinaSoundStatus('MP3 no disponible; se usará la alarma de respaldo.');
            });
    }
    return cocinaBellPromise;
}

function renderCocinaSound() {
    const icon = document.getElementById('cocina-sound-icon');
    if (icon) icon.className = cocinaSoundOn ? 'fas fa-volume-high' : 'fas fa-volume-xmark';
    const button = document.getElementById('cocina-sound-btn');
    const text = cocinaSoundOn ? 'Sonido activo' : 'Activar sonido';
    if (button) { button.setAttribute('aria-pressed', String(cocinaSoundOn)); button.setAttribute('aria-label', text); }
    const label = document.getElementById('cocina-sound-label');
    if (label) label.textContent = text;
}

// Fase 77: en celular el nivel y «Probar sonido» se pliegan tras un botón de ajustes.
function toggleCocinaSoundExtra(force) {
    const controls = document.querySelector('.cocina-sound-controls');
    const button = document.getElementById('cocina-sound-more');
    if (!controls || !button) return;
    const open = typeof force === 'boolean' ? force : !controls.classList.contains('is-open');
    controls.classList.toggle('is-open', open);
    button.setAttribute('aria-expanded', String(open));
}

async function toggleCocinaSound() {
    if (cocinaSoundOn) {
        cocinaSoundOn = false;
        cocinaSoundGeneration++;
        cocinaBellPending = false;
        for (const source of cocinaBellSources) {
            source.onended = null;
            source.stop();
            source.disconnect();
            source.cocinaGain?.disconnect();
        }
        cocinaBellSources.clear();
    } else {
        cocinaSoundOn = await unlockCocinaAudio();
        if (cocinaSoundOn) void loadCocinaBell();
        else setCocinaSoundStatus('Audio bloqueado. Toque Activar sonido nuevamente.');
    }
    renderCocinaSound();
}

// Both MP3 and fallback nodes share the same cancellable, bounded queue.
function trackCocinaSource(source, gain) {
    source.cocinaGain = gain;
    cocinaBellSources.add(source);
    source.onended = () => {
        cocinaBellSources.delete(source);
        source.disconnect();
        gain.disconnect();
        if (!cocinaBellSources.size && cocinaBellPending) {
            cocinaBellPending = false;
            playCocinaBeep();
        }
    };
}

function playTonoCocina(frecuencia, inicio, duracion, level) {
    const ctx = cocinaAudioCtx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = 'square';
    osc.frequency.value = frecuencia;
    const t0 = ctx.currentTime + inicio;
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(level, t0 + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + duracion);
    trackCocinaSource(osc, gain);
    osc.start(t0);
    osc.stop(t0 + duracion);
}

function playCocinaFallback(level) {
    [0, 0.45, 0.9].forEach(start => {
        playTonoCocina(1050, start, 0.22, level * 0.18);
        playTonoCocina(740, start + 0.23, 0.2, level * 0.18);
    });
}

function playCocinaBeep() {
    if (!cocinaSoundOn) return;
    try {
        const volume = Number(document.getElementById('cocina-volume')?.value ?? 80) / 100;
        const level = Math.max(0, Math.min(1, volume));
        const ctx = cocinaAudioCtx;
        if (!level || ctx?.state !== 'running') return;
        if (cocinaBellSources.size) {
            cocinaBellPending = true;
            return;
        }
        if (!cocinaBellBuffer) return playCocinaFallback(level);
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        source.buffer = cocinaBellBuffer;
        gain.gain.value = level;
        source.connect(gain);
        gain.connect(ctx.destination);
        trackCocinaSource(source, gain);
        source.start();
    } catch (e) { /* audio no disponible */ }
}

async function testCocinaSound() {
    if (!cocinaSoundOn) cocinaSoundOn = await unlockCocinaAudio();
    renderCocinaSound();
    if (!cocinaSoundOn) {
        setCocinaSoundStatus('Audio bloqueado. Toque Probar sonido nuevamente.');
        return;
    }
    const generation = cocinaSoundGeneration;
    await loadCocinaBell();
    if (generation === cocinaSoundGeneration && cocinaSoundOn) playCocinaBeep();
}

function observeCocinaEnvios(empresa, pedidos, stale) {
    if (stale) return false;
    const current = new Set(pedidos.map(p => p.envioId).filter(Boolean));
    const previous = cocinaEnviosVistos.get(empresa);
    cocinaEnviosVistos.set(empresa, new Set([...(previous || []), ...current]));
    return Boolean(previous && [...current].some(id => !previous.has(id)));
}

function setCocinaFiltro(f) {
    cocinaFiltro = f;
    document.querySelectorAll('#cocina-chips .cocina-chip').forEach(c => c.classList.toggle('active', c.dataset.filtro === f));
    renderCocinaBoard();
}

function cocinaColorCategoria(nombre) {
    if (!nombre) return '#94a3b8';
    let hash = 0;
    for (let i = 0; i < nombre.length; i++) hash = nombre.charCodeAt(i) + ((hash << 5) - hash);
    const paleta = ['#ef4444', '#f97316', '#d97706', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#db2777'];
    return paleta[Math.abs(hash) % paleta.length];
}

function fmtCantCocina(c) {
    const n = parseFloat(c);
    return Number.isInteger(n) ? n : n.toFixed(2).replace(/\.?0+$/, '');
}

function semaforoCocina(minutos) {
    if (minutos >= 20) return 'tarde';
    if (minutos >= 10) return 'por-vencer';
    return 'a-tiempo';
}

function isCocinaViewVisible() {
    const v = document.getElementById('view-cocina');
    return v && v.style.display !== 'none';
}

function clearCocinaRecovery(resetAttempt = true) {
    clearTimeout(cocinaRetryTimer);
    cocinaRetryTimer = null;
    if (resetAttempt) cocinaRetryAttempt = 0;
}

function scheduleCocinaRecovery() {
    if (cocinaRetryTimer || !isCocinaViewVisible() || !appCanUseNetwork()) return;
    const delay = COCINA_RETRY_DELAYS_MS[Math.min(cocinaRetryAttempt, COCINA_RETRY_DELAYS_MS.length - 1)];
    cocinaRetryAttempt = Math.min(cocinaRetryAttempt + 1, COCINA_RETRY_DELAYS_MS.length - 1);
    cocinaRetryTimer = setTimeout(() => {
        cocinaRetryTimer = null;
        if (isCocinaViewVisible() && appCanUseNetwork()) loadCocinaPedidos();
    }, delay);
}

function retryCocinaNow() {
    clearCocinaRecovery();
    return loadCocinaPedidos();
}

function cocinaSyncTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.valueOf())) return 'hora desconocida';
    const seconds = Math.max(0, Math.floor((Date.now() - date.valueOf()) / 1000));
    const age = seconds < 60 ? `hace ${seconds} s`
        : seconds < 3600 ? `hace ${Math.floor(seconds / 60)} min`
            : `hace ${Math.floor(seconds / 3600)} h`;
    return `${date.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', second: '2-digit' })} (${age})`;
}
let cocinaSnapshotStale = true, cocinaVisibilityBusy = false;

async function loadCocinaPedidosOnce() {
    const empresaSelect = document.getElementById('cocina-empresa-select');
    const board = document.getElementById('cocina-board');
    const generation = ++cocinaLoadGeneration;
    let controller = null;
    if (!empresaSelect || !board) return;
    if (typeof cocinaVista !== 'undefined' && cocinaVista === 'historial') return loadCocinaHistorial(1);
    if (!empresaSelect.value) {
        cocinaSnapshotStale = true;
        cocinaData = [];
        setLoadNotice('kitchen', board, '');
        renderCocinaBoard();
        return;
    }

    try {
        const company = empresaSelect.value;
        cocinaSnapshotStale = true; renderCocinaBoard();
        controller = new AbortController();
        cocinaAbortController = controller;
        const data = await fetchViewJson(`/api/cocina/pedidos?empresa=${company}`, controller.signal);
        if (generation !== cocinaLoadGeneration || empresaSelect.value !== company || !isCocinaViewVisible()) return;
        const synchronization = data.sincronizacion || { desactualizado: false, actualizadaEn: new Date().toISOString() };
        cocinaSnapshotStale = Boolean(synchronization.desactualizado);
        // Normaliza el contrato agrupado de la API al modelo interno del tablero.
        cocinaData = (data.pedidos || []).flatMap(p => (p.lineas || []).map(l => ({
            Traslado: p.traslado, NroTicket: p.nroTicket, NroMesa: p.mesa, EnvioId: p.envioId, NumeroEnvio: p.numeroEnvio, Mozo: p.mozo,
            FechaTicket: p.fechaEnvio, MinutosEspera: p.minutosEspera, Documento: p.documento,
            Impresion: p.impresion, Impresiones: p.impresiones || (p.impresion ? [{ ...p.impresion, destino: 'cocina' }] : []),
            EstadoCocina: l.estado, LineaId: l.lineaId, Codpro: l.codPro, Cantidad: l.cantidad,
            Descripcion: l.nombre, notasRapidas: l.notasRapidas || [], nota: l.nota || '',
            Categoria: l.Categoria, datosIncompletos: Boolean(l.datosIncompletos), pendiente: l.correccionPendiente || null,
            oculta: Boolean(l.oculta), revisionEnvio: l.revisionEnvio || null
        })));
        const synchronizedAt = new Date(synchronization.actualizadaEn).valueOf();
        cocinaFetchTime = Number.isNaN(synchronizedAt) ? Date.now() : synchronizedAt;

        if (observeCocinaEnvios(company, data.pedidos || [], synchronization.desactualizado)) playCocinaBeep();
        if (synchronization.desactualizado) {
            const ref = synchronization.diagnosticId ? ` Referencia: ${synchronization.diagnosticId}.` : '';
            setLoadNotice('kitchen', board,
                `Mostrando el último tablero válido. Última actualización: ${cocinaSyncTime(synchronization.actualizadaEn)}. Reintentando automáticamente.${ref}`,
                retryCocinaNow);
            scheduleCocinaRecovery();
        } else {
            cocinaUpdateExpected = false;
            clearCocinaRecovery();
            setLoadNotice('kitchen', board, '');
        }
        renderCocinaBoard();
    } catch (e) {
        if (e.name === 'AbortError') return;
        console.error(e);
        if (generation === cocinaLoadGeneration && isCocinaViewVisible()) {
            cocinaSnapshotStale = true; renderCocinaBoard();
            const ref = e.diagnosticId ? ` Referencia: ${e.diagnosticId}.` : '';
            const prefix = cocinaUpdateExpected ? 'Envío registrado, actualización pendiente. ' : 'No se pudo actualizar Cocina. ';
            const retrying = e.retryable === true || e.status == null;
            setLoadNotice('kitchen', board, `${prefix}${e.message}${ref}${retrying ? ' Reintentando automáticamente.' : ''}`, retryCocinaNow);
            if (retrying) scheduleCocinaRecovery();
        }
    } finally {
        if (controller && cocinaAbortController === controller) cocinaAbortController = null;
    }
}

function loadCocinaPedidos() {
    const key = `${document.getElementById('cocina-empresa-select')?.value || ''}:${typeof cocinaVista === 'undefined' ? 'tablero' : cocinaVista}`;
    cocinaRefreshPending = true;
    if (cocinaLoadPromise) {
        if (key !== cocinaActiveKey) cocinaAbortController?.abort();
        return cocinaLoadPromise;
    }
    cocinaActiveKey = key;
    cocinaLoadPromise = (async () => {
        while (cocinaRefreshPending) {
            cocinaRefreshPending = false;
            await loadCocinaPedidosOnce();
            cocinaActiveKey = `${document.getElementById('cocina-empresa-select')?.value || ''}:${typeof cocinaVista === 'undefined' ? 'tablero' : cocinaVista}`;
        }
    })().finally(() => { cocinaLoadPromise = null; });
    return cocinaLoadPromise;
}

function agruparCocinaPorTicket() {
    const mapa = new Map();
    cocinaData.filter(r => !r.oculta || r.pendiente).forEach(r => {
        if (!mapa.has(r.NroTicket)) {
            mapa.set(r.NroTicket, {
                NroTicket: r.NroTicket,
                Traslado: r.Traslado, NroMesa: r.NroMesa,
                FechaTicket: r.FechaTicket,
                MinutosEspera: r.MinutosEspera || 0,
                EnvioId: r.EnvioId, NumeroEnvio: r.NumeroEnvio, Mozo: r.Mozo, Documento: r.Documento, Impresion: r.Impresion, Impresiones: r.Impresiones,
                lineas: []
            });
        }
        mapa.get(r.NroTicket).lineas.push(r);
    });
    return Array.from(mapa.values()).sort((a, b) =>
        new Date(a.FechaTicket) - new Date(b.FechaTicket));
}

function columnaDeTicket(t) {
    if (t.lineas.some(l => l.pendiente)) return 'pendiente';
    const estados = t.lineas.map(l => l.EstadoCocina);
    if (estados.every(e => e === 3)) return 'listo';
    if (estados.every(e => e >= 2)) return 'preparacion';
    return 'pendiente';
}

function renderCocinaBoard() {
    const board = document.getElementById('cocina-board');
    if (!board) return;

    const columnas = {
        pendiente: board.querySelector('[data-col="pendiente"] .cocina-col-body'),
        preparacion: board.querySelector('[data-col="preparacion"] .cocina-col-body'),
        listo: board.querySelector('[data-col="listo"] .cocina-col-body')
    };
    Object.values(columnas).forEach(b => { if (b) b.innerHTML = ''; });

    const tickets = agruparCocinaPorTicket();
    const hidden = document.getElementById('cocina-hidden');
    if (hidden) {
        hidden.replaceChildren();
        const rows = cocinaData.filter(line => line.oculta && !line.pendiente);
        if (!rows.length) hidden.textContent = 'No hay platos ocultos activos en esta empresa.';
        for (const line of rows) {
            const card = document.createElement('article'); card.className = 'cocina-history-card';
            const label = document.createElement('p');
            label.textContent = `Mesa ${line.NroMesa} · ${line.NroTicket} · ${fmtCantCocina(line.Cantidad)} × ${line.Descripcion}`;
            const restore = document.createElement('button'); restore.type = 'button'; restore.textContent = 'Restaurar';
            restore.disabled = cocinaVisibilityBusy || cocinaSnapshotStale;
            restore.onclick = () => changeKitchenVisibility('restaurar', [line]);
            card.append(label, restore); hidden.append(card);
        }
    }
    const clear = document.getElementById('cocina-clear-board');
    if (clear) { clear.hidden = cocinaVista !== 'tablero'; clear.disabled = cocinaVisibilityBusy || cocinaSnapshotStale || !document.getElementById('cocina-empresa-select')?.value; }
    const retry = document.getElementById('cocina-visibility-retry');
    if (retry) {
        let pending = null; try { pending = JSON.parse(sessionStorage.getItem('sedim-kitchen-visibility') || 'null'); } catch {}
        retry.hidden = !pending;
        retry.disabled = cocinaVisibilityBusy || cocinaSnapshotStale || Number(document.getElementById('cocina-empresa-select')?.value) !== pending?.empresa;
    }

    document.querySelectorAll('.cocina-columna').forEach(col => {
        const colKey = col.dataset.col;
        const count = tickets.filter(t => columnaDeTicket(t) === colKey &&
            (cocinaFiltro === 'todas' || cocinaFiltro === colKey)).length;
        const countEl = col.querySelector('.cocina-col-count');
        if (countEl) countEl.innerText = count;
    });
    // Fase 77: conteo por estado en los chips de filtro (vista móvil).
    const chipCounts = { todas: tickets.length, pendiente: 0, preparacion: 0, listo: 0 };
    tickets.forEach(t => { chipCounts[columnaDeTicket(t)]++; });
    document.querySelectorAll('#cocina-chips .cocina-chip-count').forEach(el => {
        el.textContent = String(chipCounts[el.dataset.countFor] || 0);
    });
    board.classList.toggle('cocina-board--vacio', !tickets.length);

    const vacio = texto => `<div class="cocina-vacio"><i class="fas fa-mug-hot"></i><p>${texto}</p></div>`;
    if (!tickets.length) {
        columnas.pendiente.innerHTML = vacio('Sin comandas activas');
    } else {
        tickets.forEach(t => {
            const colKey = columnaDeTicket(t);
            if (cocinaFiltro !== 'todas' && cocinaFiltro !== colKey) return;
            const card = construirTarjetaCocina(t);
            columnas[colKey].appendChild(card);
        });
        if (cocinaFiltro !== 'todas' && columnas[cocinaFiltro] && !columnas[cocinaFiltro].children.length) {
            columnas[cocinaFiltro].innerHTML = vacio('Sin comandas en este estado');
        }
    }

    // Se aplica también en el caso vacío para no dejar columnas en cero visibles en móvil.
    document.querySelectorAll('.cocina-columna').forEach(col => {
        const body = col.querySelector('.cocina-col-body');
        col.classList.toggle('sin-tarjetas', !body || body.children.length === 0);
    });
}

function construirTarjetaCocina(t) {
    const minutos = (t.MinutosEspera || 0) +
        (cocinaFetchTime ? Math.floor((Date.now() - cocinaFetchTime) / 60000) : 0);
    const todosListos = t.lineas.every(l => l.EstadoCocina >= 3 && !l.pendiente);

    const card = document.createElement('div');
    card.className = `cocina-card ${semaforoCocina(minutos)} ${todosListos ? 'todos-listos' : ''}`;
    card.dataset.minutos = t.MinutosEspera || 0;
    card.dataset.ticket = t.NroTicket;

    const head = document.createElement('div');
    head.className = 'cocina-card-head';
        head.innerHTML = `
        <span class="cocina-ticket">${t.NroTicket}</span>
        <span class="cocina-mesa">Mesa ${t.NroMesa}</span>
        ${t.Traslado ? `<span class="transfer-kitchen-label">Trasladado: Mesa ${escapeOrderText(t.Traslado.origen)} → Mesa ${escapeOrderText(t.Traslado.destino)}</span>` : ''}
        <span class="cocina-envio">Envío ${t.NumeroEnvio || '—'}</span>
        <span class="cocina-mozo">${escapeOrderText(t.Mozo || '')}</span>
        <span class="cocina-timer"><i class="fas fa-stopwatch"></i> ${minutos}'</span>
    `;
    card.appendChild(head);

    const items = document.createElement('div');
    items.className = 'cocina-items';
    t.lineas.forEach(l => {
        const item = document.createElement('div');
        item.className = `cocina-item estado-${l.EstadoCocina}`;
        item.onclick = () => l.pendiente ? null : ciclarCocinaLinea(t.NroTicket, l.LineaId, l.EstadoCocina);
        item.innerHTML = `
            <span class="cocina-item-chip" style="background:${cocinaColorCategoria(l.Categoria)}"></span>
            <span class="cocina-item-cant">${fmtCantCocina(l.Cantidad)}×</span>
            <span class="cocina-item-nombre">${escapeOrderText(l.Descripcion)}<small class="order-line-notes">${escapeOrderText(orderNotes(l))}</small></span>
            <i class="fas fa-check cocina-item-check"></i>
        `;
        if (l.pendiente) {
            const notice = document.createElement('div'); notice.className = 'kitchen-correction';
            const m = l.pendiente;
            const text = document.createElement('p');
            text.textContent = m.datosIncompletos
                ? 'Corrección pendiente con datos auxiliares no legibles. Informe el ticket para conciliación.'
                : `${m.tipo} · ANTES: ${m.anterior?.cantidad || 0} × ${m.anterior?.nombre || ''} ${orderNotes(m.anterior || {})} → AHORA: ${m.nueva ? `${m.nueva.cantidad} × ${m.nueva.nombre} ${orderNotes(m.nueva)}` : 'ANULADO'}`;
            notice.append(text);
            if (!m.datosIncompletos) {
                const ack = document.createElement('button'); ack.textContent = 'Reconocer cambio';
                ack.onclick = e => { e.stopPropagation(); acknowledgeKitchenLine(t.NroTicket, l.LineaId); };
                notice.append(ack);
            }
            item.append(notice);
        }
        items.appendChild(item);
    });
    card.appendChild(items);

    const actions = document.createElement('div');
    actions.className = 'cocina-card-actions';
    if (cocinaData.some(line => line.NroTicket === t.NroTicket && line.oculta && !line.pendiente)) {
        const note = document.createElement('span'); note.textContent = 'Restaure los platos ocultos para completar el pedido.'; actions.append(note);
    } else if (todosListos) {
        actions.innerHTML = `<button type="button" class="cocina-btn-entregar" onclick="entregarCocina('${t.NroTicket}')">
            <i class="fas fa-check-double"></i> ENTREGAR</button>`;
    } else {
        actions.innerHTML = `<button type="button" class="cocina-btn-listo" onclick="todoListoCocina('${t.NroTicket}')">
            <i class="fas fa-bell-concierge"></i> TODO LISTO</button>`;
    }
    card.appendChild(actions);

    const ticketBtn = document.createElement('button');
    ticketBtn.type = 'button'; ticketBtn.className = 'cocina-btn-ticket'; ticketBtn.textContent = 'Ver ticket';
    ticketBtn.onclick = e => { e.stopPropagation(); abrirTicketCocina(t); };
    actions.appendChild(ticketBtn);

    return card;
}

let cocinaTicketActual = null;
let cocinaPrintAttempt = {};
function estadoImpresionCocina(impresion, destination = 'cocina') {
    const name = printDestinationName(destination);
    const featureEnabled = printDestinationEnabled(destination);
    if (!featureEnabled) return `${name}: impresión deshabilitada.`;
    if (!impresion) return `${name}: sin comanda para este envío.`;
    const labels = { en_cola:'En cola de impresión', procesando:'Transmitiendo a impresora', enviado:'Enviado a impresora', error:'Error de impresión', incierto:'Impresión incierta: revise el papel antes de reimprimir' };
    const estado = impresion.estado || impresion.Estado;
    const error = impresion.error || impresion.Error;
    return `${name}: ${labels[estado] || estado}${error ? `: ${error}` : ''}`;
}
function abrirTicketCocina(t) {
    const dialog = document.getElementById('cocina-ticket-dialog');
    const pre = document.getElementById('cocina-ticket-documento');
    if (!dialog || !pre) return;
    cocinaTicketActual = t;
    cocinaPrintAttempt = {};
    t.Impresiones ||= t.Impresion ? [{ ...t.Impresion, destino: 'cocina' }] : [];
    for (const destination of PRINT_DESTINATIONS) {
        const printButton = document.getElementById(`cocina-ticket-print-${destination}`);
        const printing = t.Impresiones.find(item => (item.destino || item.Destino || 'cocina') === destination);
        const estado = printing?.estado || printing?.Estado;
        const featureEnabled = printDestinationEnabled(destination);
        if (printButton) {
            printButton.hidden = !printing;
            printButton.classList.toggle('feature-disabled', !featureEnabled);
            printButton.disabled = !featureEnabled || !t.EnvioId || ['en_cola','procesando'].includes(estado);
        }
    }
    if (t.Documento) {
        pre.textContent = t.Documento;
        const status = document.getElementById('cocina-ticket-print-status');
        if (status) status.textContent = t.Impresiones.map(item => estadoImpresionCocina(item, item.destino || item.Destino)).join(' · ');
        dialog.showModal(); return;
    }
    const fecha = t.FechaTicket ? new Date(t.FechaTicket).toLocaleString('es-PE', { timeZone: 'America/Lima', hour12: false }) : '';
    const lines = ['COMANDA DE COCINA', `Ticket: ${t.NroTicket}`, `Envío: ${t.NumeroEnvio || '—'}`, `Mesa: ${t.NroMesa}`, `Mozo: ${t.Mozo || ''}`, `Fecha: ${fecha}`, '------------------------------'];
    t.lineas.forEach(l => {
        const movement = l.pendiente;
        lines.push(movement ? movement.tipo : 'ADICIÓN');
        const render = x => { if (!x) return; lines.push(`${fmtCantCocina(x.cantidad)} x ${x.nombre}`); [...(x.notasRapidas || []), x.nota || ''].filter(Boolean).forEach(n => lines.push(`  NOTA: ${n}`)); };
        if (movement?.anterior) { lines.push('ANTES:'); render(movement.anterior); }
        lines.push(movement ? 'AHORA:' : ''); render(movement?.nueva || l);
        lines.push('------------------------------');
    });
    pre.textContent = lines.filter(Boolean).join('\n');
    const status = document.getElementById('cocina-ticket-print-status');
    if (status) status.textContent = t.Documento ? 'Documento registrado en la cola de impresión.' : 'Documento aún no disponible.';
    dialog.showModal();
}

async function imprimirTicketCocina(destination = 'cocina') {
    const t = cocinaTicketActual, button = document.getElementById(`cocina-ticket-print-${destination}`);
    const status = document.getElementById('cocina-ticket-print-status');
    const featureEnabled = printDestinationEnabled(destination);
    if (!featureEnabled || !t?.EnvioId || !t?.NroTicket || button?.disabled) return;
    button.disabled = true;
    if (status) status.textContent = 'Solicitando impresión…';
    try {
        cocinaPrintAttempt[destination] ||= newOrderId();
        await orderRequest(`/api/pos/pedido/${encodeURIComponent(t.NroTicket)}/envios/${encodeURIComponent(t.EnvioId)}/reimprimir`, 'POST',
            { empresa: kitchenCompany(), clave: cocinaPrintAttempt[destination], destino: destination });
        if (status) status.textContent = `Reimpresión de ${printDestinationName(destination)} en cola.`;
    } catch (e) {
        if (status) status.textContent = e.message;
        button.disabled = false;
    }
}

let cocinaVista = 'tablero';
function limaDateInput() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
}
function setKitchenVisibilityStatus(message, scope = 'global') {
    const status = document.getElementById('cocina-visibility-status');
    status.textContent = message;
    status.dataset.scope = scope;
    status.hidden = scope === 'tablero' && cocinaVista !== 'tablero';
}
function setCocinaVista(vista) {
    cocinaVista = ['historial','ocultos'].includes(vista) ? vista : 'tablero';
    document.querySelectorAll('.cocina-view-tab').forEach(b => b.classList.toggle('active', b.dataset.vista === cocinaVista));
    document.getElementById('cocina-board').hidden = cocinaVista !== 'tablero';
    document.getElementById('cocina-chips').hidden = cocinaVista !== 'tablero';
    document.getElementById('cocina-history').hidden = cocinaVista !== 'historial';
    document.getElementById('cocina-hidden').hidden = cocinaVista !== 'ocultos';
    document.getElementById('cocina-clear-board').hidden = cocinaVista !== 'tablero';
    const visibilityStatus = document.getElementById('cocina-visibility-status');
    visibilityStatus.hidden = visibilityStatus.dataset.scope === 'tablero' && cocinaVista !== 'tablero';
    if (cocinaVista === 'historial') {
        const from = document.getElementById('cocina-history-from'), to = document.getElementById('cocina-history-to');
        if (!from.value) from.value = limaDateInput();
        if (!to.value) to.value = limaDateInput();
        loadCocinaHistorial(1);
    } else loadCocinaPedidos();
}
async function changeKitchenVisibility(accion, selected = null) {
    const empresa = Number(document.getElementById('cocina-empresa-select')?.value);
    if (!empresa || cocinaVisibilityBusy || cocinaSnapshotStale) return;
    let attempt;
    try { attempt = JSON.parse(sessionStorage.getItem('sedim-kitchen-visibility') || 'null'); } catch { attempt = null; }
    if (attempt && (attempt.empresa !== empresa || attempt.accion !== accion)) {
        setKitchenVisibilityStatus('Hay una operación sin confirmar. Vuelva a la empresa y acción anteriores para reintentar.'); return;
    }
    if (attempt && selected && (selected.length !== attempt.lineas.length || selected.some(line => !attempt.lineas.some(item => item.lineaId === line.LineaId)))) {
        setKitchenVisibilityStatus('Hay una operación sin confirmar. Use «Reintentar operación de Cocina» antes de continuar.'); return;
    }
    if (!attempt) {
        const lines = selected || cocinaData.filter(line => !line.oculta && !line.pendiente);
        const pending = cocinaData.filter(line => line.pendiente).length;
        if (!lines.length) { setKitchenVisibilityStatus('No hay platos disponibles para esta acción.', 'tablero'); return; }
        const message = accion === 'ocultar'
            ? `Se ocultarán ${lines.length} platos de esta empresa sin marcarlos entregados. ${pending} avisos pendientes permanecerán visibles. ¿Continuar?`
            : `¿Restaurar ${lines.length} plato(s) al tablero?`;
        if (!confirm(message)) return;
        attempt = { empresa, accion, clave: newOrderId(), lineas: lines.map(line => ({ nroTicket: line.NroTicket, lineaId: line.LineaId, revisionEnvio: line.revisionEnvio })) };
        try { sessionStorage.setItem('sedim-kitchen-visibility', JSON.stringify(attempt)); }
        catch { setKitchenVisibilityStatus('No se pudo guardar la operación para un reintento seguro en este dispositivo.'); return; }
    }
    cocinaVisibilityBusy = true; renderCocinaBoard();
    try {
        const result = await orderRequest('/api/cocina/visibilidad', 'POST', attempt);
        sessionStorage.removeItem('sedim-kitchen-visibility');
        const omitted = (result.noModificadas || []).map(item => {
            const line = cocinaData.find(row => row.LineaId === item.lineaId);
            return `${item.nroTicket}${line ? `: ${line.Descripcion}` : ''}`;
        }).join(', ');
        setKitchenVisibilityStatus(`${result.procesadas} plato(s) ${accion === 'ocultar' ? 'ocultados' : 'restaurados'}; ${result.omitidas} no se modificaron porque cambiaron o ya no estaban disponibles.${omitted ? ` Revise: ${omitted}.` : ''}`, result.omitidas ? 'global' : (accion === 'ocultar' ? 'tablero' : 'global'));
        await loadCocinaPedidos();
    } catch (error) {
        if (error.status && error.status < 500) sessionStorage.removeItem('sedim-kitchen-visibility');
        setKitchenVisibilityStatus(`No se confirmó la operación. Reintente la misma acción. ${error.message}`);
    } finally { cocinaVisibilityBusy = false; renderCocinaBoard(); }
}
function retryKitchenVisibility() {
    let attempt; try { attempt = JSON.parse(sessionStorage.getItem('sedim-kitchen-visibility') || 'null'); } catch { return; }
    if (attempt) return changeKitchenVisibility(attempt.accion);
}
async function loadCocinaHistorial(page = 1) {
    const empresa = document.getElementById('cocina-empresa-select').value;
    const results = document.getElementById('cocina-history-results');
    if (!empresa) { results.dataset.state = 'empty'; results.textContent = 'Seleccione una empresa.'; document.getElementById('cocina-history-pagination').replaceChildren(); return; }
    const params = new URLSearchParams({ empresa, pagina: page, tamano: 20,
        desde: document.getElementById('cocina-history-from').value,
        hasta: document.getElementById('cocina-history-to').value,
        mesa: document.getElementById('cocina-history-table').value,
        ticket: document.getElementById('cocina-history-ticket').value,
        estado: document.getElementById('cocina-history-state').value });
    results.dataset.state = 'loading'; results.textContent = 'Cargando historial…';
    document.getElementById('cocina-history-pagination').replaceChildren();
    try {
        const data = await orderRequest(`/api/cocina/historial?${params}`);
        results.replaceChildren();
        results.dataset.state = data.envios.length ? 'results' : 'empty';
        if (!data.envios.length) results.textContent = 'No hay envíos para estos filtros.';
        for (const envio of data.envios) {
            const article = document.createElement('article'); article.className = 'cocina-history-card';
            const heading = document.createElement('h3'); heading.textContent = `${envio.nroTicket} · Envío ${envio.Numero}`;
            const meta = document.createElement('p');
            meta.textContent = `Mesa ${envio.NroMesa} · ${new Date(envio.Fecha).toLocaleString('es-PE', { timeZone: 'America/Lima', hour12: false })} · ${envio.estadoPedido}`;
            const audit = document.createElement('p'); audit.textContent = `${envio.Movimientos} movimiento(s) · ${envio.Reconocidos} reconocimiento(s)`;
            const printing = document.createElement('p');
            printing.textContent = PRINT_DESTINATIONS.map(destination => {
                const job = [...envio.trabajos].reverse().find(item => (item.Destino || 'cocina') === destination);
                return job ? estadoImpresionCocina(job, destination) : '';
            }).filter(Boolean).join(' · ') || 'Sin trabajos de impresión para este envío.';
            const actions = document.createElement('div'); actions.className = 'cocina-history-actions';
            const view = document.createElement('button'); view.type = 'button'; view.textContent = 'Ver ticket';
            const latestKitchenJob = [...envio.trabajos].reverse().find(j => (j.Destino || 'cocina') === 'cocina') || null;
            view.onclick = () => abrirTicketCocina({ Documento: envio.Documento, NroTicket: envio.nroTicket,
                EnvioId: envio.Id, Impresion: latestKitchenJob, Impresiones: PRINT_DESTINATIONS.map(destination => {
                    const item = [...envio.trabajos].reverse().find(j => (j.Destino || 'cocina') === destination);
                    return item ? { ...item, destino: destination } : null;
                }).filter(Boolean) }); actions.appendChild(view);
            for (const destination of PRINT_DESTINATIONS) {
                const featureEnabled = printDestinationEnabled(destination);
                const jobs = envio.trabajos.filter(j => (j.Destino || 'cocina') === destination);
                if (!featureEnabled || !jobs.length) continue;
                const reprint = document.createElement('button'); reprint.type = 'button'; reprint.textContent = `Reimprimir ${printDestinationName(destination)}`;
                reprint.disabled = jobs.some(j => ['en_cola','procesando'].includes(j.Estado));
                reprint.onclick = async () => {
                    if (!confirm('Revise si el ticket ya salió. Se imprimirá una copia marcada REIMPRESIÓN.')) return;
                    reprint.disabled = true;
                    try { await orderRequest(`/api/pos/pedido/${encodeURIComponent(envio.nroTicket)}/envios/${envio.Id}/reimprimir`, 'POST', { empresa: Number(empresa), clave: newOrderId(), destino: destination }); await loadCocinaHistorial(page); }
                    catch (e) { alert(e.message); reprint.disabled = false; }
                };
                actions.appendChild(reprint);
            }
            article.append(heading, meta, audit, printing, actions); results.appendChild(article);
        }
        const pages = Math.max(1, Math.ceil(data.total / data.tamano));
        const pager = document.getElementById('cocina-history-pagination'); pager.replaceChildren();
        const previous = document.createElement('button'); previous.textContent = 'Anterior'; previous.disabled = data.pagina <= 1; previous.onclick = () => loadCocinaHistorial(data.pagina - 1);
        const label = document.createElement('span'); label.textContent = `Página ${data.pagina} de ${pages}`;
        const next = document.createElement('button'); next.textContent = 'Siguiente'; next.disabled = data.pagina >= pages; next.onclick = () => loadCocinaHistorial(data.pagina + 1);
        pager.append(previous, label, next);
    } catch (e) { results.dataset.state = 'error'; results.textContent = e.message; }
}

async function ciclarCocinaLinea(nroTicket, lineaId, estadoActual) {
    const siguiente = estadoActual < 3 ? estadoActual + 1 : null;
    if (!siguiente) return;
    try {
        const res = await fetch('/api/cocina/linea', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ nroTicket, lineaId, empresa: kitchenCompany(), estado: siguiente })
        });
        if (!res.ok) throw new Error(await res.text());
        const fila = cocinaData.find(r => r.NroTicket === nroTicket && r.LineaId === lineaId);
        if (fila) fila.EstadoCocina = siguiente;
        renderCocinaBoard();
    } catch (e) {
        console.error(e);
        alert('Error al actualizar el plato: ' + e.message);
    }
}

async function todoListoCocina(nroTicket) {
    try {
        await orderRequest(`/api/cocina/ticket/${encodeURIComponent(nroTicket)}/todo-listo`, 'PUT', { empresa: kitchenCompany() });
        await loadCocinaPedidos(true);
    } catch (e) {
        console.error(e);
        alert('Error: ' + e.message);
    }
}

async function entregarCocina(nroTicket) {
    try {
        await orderRequest(`/api/cocina/ticket/${encodeURIComponent(nroTicket)}/entregado`, 'PUT', { empresa: kitchenCompany() });
        cocinaData = cocinaData.filter(r => r.NroTicket !== nroTicket);
        renderCocinaBoard();
    } catch (e) {
        console.error(e);
        alert('Error: ' + e.message);
    }
}

setInterval(() => {
    if (!isCocinaViewVisible() || !cocinaData.length || !cocinaFetchTime) return;
    const transcurrido = Math.floor((Date.now() - cocinaFetchTime) / 60000);
    document.querySelectorAll('.cocina-card').forEach(card => {
        const base = parseInt(card.dataset.minutos) || 0;
        const minutos = base + transcurrido;
        const timer = card.querySelector('.cocina-timer');
        if (timer) timer.innerHTML = `<i class="fas fa-stopwatch"></i> ${minutos}'`;
        ['a-tiempo', 'por-vencer', 'tarde'].forEach(c => card.classList.remove(c));
        card.classList.add(semaforoCocina(minutos));
    });
}, 30000);

// ==========================================
// FASE 24: CIERRE Y RETENCION DE TURNOS
// ==========================================
let selectedShiftClosure = null;
function shiftCloseScope() {
    const date = document.getElementById('shift-close-date');
    if (date && !date.value) date.value = limaDateInput();
    return { empresa: Number(document.getElementById('shift-close-company').value),
        turno: Number(document.getElementById('shift-close-turn').value), fechaNegocio: date.value };
}
function renderShiftClosurePreview(data) {
    const container = document.getElementById('shift-close-preview');
    if (!container) return;
    selectedShiftClosure = data.cierre || null;
    container.replaceChildren();
    const summary = document.createElement('div'); summary.className = 'shift-close-summary';
    const metrics = [
        ['Tickets identificados', data.totalTickets], ['Pedidos activos', data.bloqueos.pedidosActivos],
        ['Cocina pendiente', data.bloqueos.cocinaPendiente], ['Correcciones', data.bloqueos.correccionesPendientes],
        ['Impresiones activas', data.bloqueos.impresionesActivas]
    ];
    for (const [label, value] of metrics) {
        const metric = document.createElement('div'); metric.className = 'shift-close-metric';
        const strong = document.createElement('strong'); strong.textContent = value;
        metric.append(strong, document.createTextNode(label)); summary.append(metric);
    }
    container.append(summary);
    const status = document.createElement('p'); status.className = data.elegible ? 'shift-close-ok' : 'shift-close-warning';
    status.textContent = data.elegible ? 'El alcance no tiene operaciones pendientes.' : 'Resuelva los bloqueos antes de cerrar.'; container.append(status);
    if (data.registrosSinTurno) {
        const warning = document.createElement('p'); warning.className = 'shift-close-warning';
        warning.textContent = `${data.registrosSinTurno} registro(s) históricos de la empresa no tienen turno/fecha verificables y no serán purgados.`; container.append(warning);
    }
    if (selectedShiftClosure) {
        const existing = document.createElement('p'); existing.textContent = `Cierre: ${selectedShiftClosure.estado}. Purga prevista: ${selectedShiftClosure.purgaProgramada ? new Date(selectedShiftClosure.purgaProgramada).toLocaleString('es-PE') : '—'}`;
        container.append(existing);
    }
    const canClose = data.elegible && (!selectedShiftClosure || selectedShiftClosure.estado === 'reabierto');
    document.getElementById('shift-close-submit').disabled = !canClose;
    document.getElementById('shift-reopen-submit').disabled = !selectedShiftClosure || !['cerrado','error'].includes(selectedShiftClosure.estado);
    document.getElementById('shift-purge-submit').disabled = !selectedShiftClosure || !['cerrado','error'].includes(selectedShiftClosure.estado) || new Date(selectedShiftClosure.purgaProgramada) > new Date();
}
async function loadShiftClosurePreview() {
    const container = document.getElementById('shift-close-preview'); if (!container) return;
    const params = new URLSearchParams(shiftCloseScope()); container.textContent = 'Revisando datos del turno…';
    try { renderShiftClosurePreview(await orderRequest(`/api/admin/cierres/preview?${params}`)); }
    catch (error) { selectedShiftClosure = null; container.textContent = error.message; }
}
async function shiftClosureAction(url, confirmacion, question) {
    const pin = document.getElementById('shift-close-pin');
    if (!pin.value) return alert('Ingrese el PIN de mantenimiento.');
    if (!confirm(question)) return;
    const buttons = document.querySelectorAll('.shift-close-actions button'); buttons.forEach(button => { button.disabled = true; });
    try { await orderRequest(url, 'POST', { ...shiftCloseScope(), pin: pin.value, confirmacion, clave: newOrderId() }); await loadShiftClosurePreview(); }
    catch (error) { alert(error.message); }
    finally { pin.value = ''; }
}
function closeSelectedShift() {
    return shiftClosureAction('/api/admin/cierres', 'CERRAR TURNO', 'El turno quedará cerrado y sus datos se archivarán. ¿Continuar?');
}
function reopenSelectedShift() {
    if (!selectedShiftClosure) return;
    return shiftClosureAction(`/api/admin/cierres/${selectedShiftClosure.id}/reabrir`, 'REABRIR TURNO', '¿Reabrir este turno y retirar su archivo pendiente?');
}
function purgeSelectedShift() {
    if (!selectedShiftClosure) return;
    return shiftClosureAction(`/api/admin/cierres/${selectedShiftClosure.id}/purgar`, 'PURGAR DATOS', 'La retención venció. Se borrarán los auxiliares ya archivados. ¿Continuar?');
}

function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || 'light';
    const target = current === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', target);
    localStorage.setItem('theme', target);
    updateIcon(target);
}
function updateIcon(theme) {
    const icon = document.getElementById('theme-icon');
    if (icon) icon.className = theme === 'light' ? 'fas fa-moon' : 'fas fa-sun';
}
function closeModal(id) { document.getElementById(id).style.display = "none"; }

function toTitleCase(str) {
    return str.replace(/\w\S*/g, txt => txt.charAt(0).toUpperCase() + txt.substr(1).toLowerCase());
}

// ==========================================
//  MÓDULO: PRODUCTOS ALMACÉN (CRUD)
// ==========================================
async function cargarListasProductos() {
    /*
    if (document.getElementById('p-linea').options.length > 1) return;
    try {
        const res = await fetch('/api/productos/listas');
        const data = await res.json();
        llenarSelect('p-linea', data.lineas, 'CodLinea', 'Descripcion');
        llenarSelect('p-proveedor', data.proveedores, 'CodProv', 'Razon');
        llenarSelect('p-unimed', data.unidades, 'n_numero', 'c_describe');
        llenarSelect('p-tipo', data.tipos, 'id', 'nombre');
    } catch (e) { console.error(e); }*/
    try {
        const res = await fetch('/api/productos/listas');
        const data = await res.json();

        // Llenar selects
        llenarSelect('p-linea', data.lineas, 'CodLinea', 'Descripcion');
        llenarSelect('p-proveedor', data.proveedores, 'CodProv', 'Razon');
        llenarSelect('p-unimed', data.unidades, 'n_numero', 'c_describe');
        llenarSelect('p-tipo', data.tipos, 'id', 'nombre');

        // --- NUEVO: LEER VALORES DE TABLA ---
        if (data.valores) {
            const valIgv = data.valores.find(v => v.c_valor.trim() === 'Igv');
            const valIgvv = data.valores.find(v => v.c_valor.trim() === 'Igvv');

            if (valIgv) GLOBAL_IGV_PCT = valIgv.n_valor;
            if (valIgvv) GLOBAL_IGVV_PCT = valIgvv.n_valor;

            console.log("Valores cargados:", GLOBAL_IGV_PCT, GLOBAL_IGVV_PCT);
        }

    } catch (e) { console.error(e); }
}

function llenarSelect(id, lista, valKey, textKey) {
    const sel = document.getElementById(id);
    sel.innerHTML = '<option value="" disabled selected>Seleccione</option>';
    lista.forEach(item => {
        const opt = document.createElement('option');
        opt.value = item[valKey]; opt.innerText = item[textKey];
        sel.appendChild(opt);
    });
}
async function cargarClases(codLinea, selectedClase = null) {
    const sel = document.getElementById('p-clase');
    sel.innerHTML = '<option>Cargando...</option>';
    try {
        const res = await fetch(`/api/productos/clases/${codLinea}`);
        const data = await res.json();
        sel.innerHTML = '<option value="" disabled selected>Seleccione</option>';
        data.forEach(item => {
            const opt = document.createElement('option');
            opt.value = item.CodClase; opt.innerText = item.Descripcion;
            sel.appendChild(opt);
        });
        if (selectedClase) sel.value = selectedClase;
    } catch (e) { console.error(e); }
}
async function generarCodigoProducto() {
    const empresa = document.getElementById('p-empresa-gen').value;
    if (!empresa) return;
    if (document.getElementById('p-codigo').readOnly && document.getElementById('p-codigo').value !== '') {
        if (document.getElementById('modal-producto-title').innerText.includes('Editar')) return;
    }
    try {
        const res = await fetch(`/api/productos/nuevo-codigo/${empresa}`);
        const data = await res.json();
        document.getElementById('p-codigo').value = data.codigo;
    } catch (e) { console.error(e); }
}
const IGV_FACTOR = 1.18;

function calcularPrecios() {
    /*
    const costo = parseFloat(document.getElementById('p-costo').value) || 0;
    const afecto = document.getElementById('p-afecto').checked;
    let costoReal = costo;
    if (afecto) costoReal = costo * IGV_FACTOR;
    document.getElementById('p-costoreal').value = costoReal.toFixed(2);*/

    // Ahora el usuario ingresa el COSTO REAL (Con IGV)
    const costoReal = parseFloat(document.getElementById('p-costoreal').value) || 0;
    const afecto = document.getElementById('p-afecto').checked;

    let costoSinIgv = costoReal;

    if (afecto) {
        // Fórmula: Base = Total / (1 + (Porcentaje/100))
        const factor = 1 + (GLOBAL_IGV_PCT / 100);
        costoSinIgv = costoReal / factor;
    }

    // Llenamos el input readonly P. Costo
    document.getElementById('p-costo').value = costoSinIgv.toFixed(2);
}

function calcularVenta() {
    // El usuario ingresa PRECIO FINAL
    const precioFinal = parseFloat(document.getElementById('p-preciofinal').value) || 0;
    const afecto = document.getElementById('p-afecto').checked;

    let valorVenta = precioFinal;

    // Regla: Siempre dividir entre 1.10 para hallar el valor de venta base
    // Usamos la constante 1.10 directamente o la variable global si prefieres
    // Como pediste explícitamente 1.10 (10%), usaremos esa lógica dura o la variable GLOBAL_IGVV_PCT.

    if (afecto) {
        // Usamos la variable global cargada de la BD (que debería ser 10)
        // Factor = 1 + (10 / 100) = 1.10
        const factor = 1 + (GLOBAL_IGVV_PCT / 100);
        valorVenta = precioFinal / factor;
    }

    document.getElementById('p-pventa').value = valorVenta.toFixed(2);
}

// 5. CRUD: Buscar y Listar (BLINDADO Y CORREGIDO PAGINACIÓN)
async function buscarProductos(resetPage = false) {
    // CORRECCIÓN: Usamos 'prodPage' en lugar de 'productPage'
    if (resetPage) prodPage = 1;

    const inputSearch = document.getElementById('prod-search');
    const selectEmpresa = document.getElementById('prod-filter-empresa');

    if (!selectEmpresa) return;

    let empresa = selectEmpresa.value;

    if (!empresa || empresa === "") {
        if (selectEmpresa.options.length > 0) {
            empresa = selectEmpresa.options[0].value;
            selectEmpresa.value = empresa;
        } else {
            empresa = "02";
        }
    }

    const q = inputSearch ? inputSearch.value.trim() : '';

    const tbody = document.querySelector('#productos-table tbody');
    if (tbody) tbody.innerHTML = '<tr><td colspan="7" style="text-align:center">Cargando...</td></tr>';

    try {
        // CORRECCIÓN: Usamos 'prodPage' en la URL
        const url = `/api/productos/buscar?q=${encodeURIComponent(q)}&empresa=${encodeURIComponent(empresa)}&page=${prodPage}`;

        const res = await fetch(url);

        if (!res.ok) throw new Error('Error en petición');
        const data = await res.json();

        if (tbody) {
            tbody.innerHTML = '';
            if (data.length === 0) {
                tbody.innerHTML = '<tr><td colspan="7" style="text-align:center">No se encontraron productos</td></tr>';
                return;
            }

            data.forEach(p => {
                const tr = document.createElement('tr');
                tr.innerHTML = `
                    <td>${p.CodPro}</td>
                    <td>${p.Nombre}</td>
                    <td>${p.Linea || '-'}</td>
                    <td>${p.Stock}</td>
                    <td>${p.Costo.toFixed(2)}</td>
                    <td>${p.PventaMa ? p.PventaMa.toFixed(2) : '0.00'}</td>
                    <td>
                        <div class="action-buttons">
                            <button class="btn-update btn-sm" onclick='abrirModalProducto("${p.CodPro}")'><i class="fas fa-edit"></i></button>
                            <button class="btn-delete btn-sm" onclick="eliminarProducto('${p.CodPro}')"><i class="fas fa-trash"></i></button>
                        </div>
                    </td>`;
                tbody.appendChild(tr);
            });
        }

        // CORRECCIÓN: Usamos 'prodPage' para actualizar el texto
        const pageInfo = document.getElementById('prod-page-info');
        if (pageInfo) pageInfo.innerText = `Pág ${prodPage}`;

    } catch (e) {
        console.error(e);
        if (tbody) tbody.innerHTML = '<tr><td colspan="7" style="color:var(--red-status); text-align:center">Error de servidor</td></tr>';
    }
}

async function abrirModalProducto(codPro) {
    const modal = document.getElementById('modal-producto');
    const form = document.getElementById('form-producto');
    const title = document.querySelector('#modal-producto h2');
    if (!title.id) title.id = 'modal-producto-title';
    await cargarListasProductos();

    if (codPro) {
        document.getElementById('modal-producto-title').innerText = "Editar Producto";
        document.getElementById('p-empresa-gen').disabled = true;
        try {
            const res = await fetch(`/api/productos/${codPro}`);
            const p = await res.json();
            document.getElementById('p-codigo').value = p.CodPro;
            document.getElementById('p-codbar').value = p.CodBar || '';
            document.getElementById('p-nombre').value = p.Nombre;
            document.getElementById('p-linea').value = p.Clinea;
            await cargarClases(p.Clinea, p.Clase);
            document.getElementById('p-proveedor').value = p.CodProv;
            document.getElementById('p-peso').value = p.Peso;
            document.getElementById('p-stock').value = p.Stock;
            document.getElementById('p-afecto').checked = p.Afecto;
            document.getElementById('p-tipo').value = p.Tipo;
            document.getElementById('p-unimed').value = p.Unimed;
            document.getElementById('p-costo').value = p.Costo;
            document.getElementById('p-costoreal').value = p.CosReal ? p.CosReal.toFixed(2) : '0.00';
            // Lógica inversa: La BD tiene el Valor Venta Base (PventaMa)
            // Queremos mostrar el Precio Final (Base * 1.10)
            let baseVentaBD = p.PventaMa !== null && p.PventaMa !== undefined ? p.PventaMa : 0;
            let precioFinalCalc = baseVentaBD;

            if (p.Afecto) {
                // Si es afecto, multiplicamos por 1.10 para mostrar el precio final
                const factor = 1 + (GLOBAL_IGVV_PCT / 100);
                precioFinalCalc = baseVentaBD * factor;
            }

            document.getElementById('p-preciofinal').value = parseFloat(precioFinalCalc).toFixed(2);

            document.getElementById('p-tempmax').value = p.TemMax;
            document.getElementById('p-tempmin').value = p.TemMin;
            document.getElementById('p-comision').value = p.Comision || 0;
            lockComision(); // Siempre inicia bloqueado al abrir
            calcularPrecios(); calcularVenta();
        } catch (e) { alert("Error al cargar datos"); return; }
    } else {
        document.getElementById('p-comision').value = "0";
        lockComision(); // Función helper que se creo mas abajo
        document.getElementById('modal-producto-title').innerText = "Nuevo Producto";
        form.reset();
        document.getElementById('p-codigo').value = '';
        document.getElementById('p-empresa-gen').disabled = false;
        document.getElementById('p-empresa-gen').value = "";
        document.getElementById('p-clase').innerHTML = '';
    }
    modal.style.display = 'block';
}

if (document.getElementById('form-producto')) {
    document.getElementById('form-producto').onsubmit = async (e) => {
        e.preventDefault();
        if (!confirm("¿Está seguro de guardar este producto?")) return;
        const data = {
            isNew: !document.getElementById('p-empresa-gen').disabled,
            CodPro: document.getElementById('p-codigo').value,
            CodBar: document.getElementById('p-codbar').value,
            Nombre: document.getElementById('p-nombre').value,
            Clinea: document.getElementById('p-linea').value,
            Clase: document.getElementById('p-clase').value,
            CodProv: document.getElementById('p-proveedor').value,
            Peso: document.getElementById('p-peso').value,
            Stock: document.getElementById('p-stock').value,
            Afecto: document.getElementById('p-afecto').checked,
            Tipo: document.getElementById('p-tipo').value,
            Unimed: document.getElementById('p-unimed').value,
            Comision: document.getElementById('p-comision').value,
            Costo: document.getElementById('p-costo').value,
            PventaMa: document.getElementById('p-preciofinal').value,
            PventaMi: 0,
            TemMax: document.getElementById('p-tempmax').value,
            TemMin: document.getElementById('p-tempmin').value,
            CosReal: document.getElementById('p-costoreal').value
        };
        try {
            const res = await fetch('/api/productos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
            if (res.ok) { closeModal('modal-producto'); buscarProductos(); alert("Guardado"); } else alert("Error al guardar");
        } catch (e) { alert("Error de conexión"); }
    };
}

async function eliminarProducto(id) {
    if (!confirm("¿Eliminar este producto?")) return;
    try {
        // Importante: encodeURIComponent por si el código tiene caracteres raros
        const res = await fetch(`/api/productos/${encodeURIComponent(id)}`, { method: 'DELETE' });

        if (res.ok) {
            alert("Producto eliminado correctamente");
            buscarProductos(); // Recargar la tabla
        } else {
            const err = await res.json(); // Intentar leer mensaje del servidor
            alert("Error: " + (err.message || "No se pudo eliminar"));
        }
    } catch (e) {
        console.error(e);
        alert("Error de conexión");
    }
}

// NUEVA FUNCION: Control de botones Siguiente/Anterior (CORREGIDA)
function cambiarPaginaProducto(delta) {
    // CORRECCIÓN: Usamos 'prodPage' consistentemente
    const newPage = prodPage + delta;
    if (newPage >= 1) {
        prodPage = newPage;
        buscarProductos(false); // false para no resetear a la 1
    }
}

// =============================================
//  RESTO DE MODULOS (EQUIPOS, PRECIOS, NUBE...)
// =============================================

async function fetchData() {
    try { const response = await fetch('/api/structure'); if (!response.ok) return; const data = await response.json(); appData = data; renderDashboard(); } catch (error) { console.error(error); }
}
function renderDashboard() {
    const container = document.getElementById("dashboard"); if (!container || !appData) return; container.innerHTML = "";
    appData.areas.forEach((area) => {
        const areaCol = document.createElement("div"); areaCol.className = "area-column";
        const areaTitle = document.createElement("div"); areaTitle.className = "area-title"; areaTitle.innerText = area.name; areaCol.appendChild(areaTitle);
        area.locations.forEach((loc) => {
            const locCard = document.createElement("div"); locCard.className = "location-card";
            locCard.innerHTML = `<div class="location-header-top"><span class="location-name">${loc.name}</span><div class="sede-actions"><i class="fas fa-plus" onclick="openCompModal(${loc.id}, null)" title="Agregar PC"></i><i class="fas fa-cog" onclick="openSedeModal(${area.id}, ${loc.id}, '${loc.name}')" title="Configurar Sede"></i></div></div>`;
            const grid = document.createElement("div"); grid.className = "computer-grid";
            loc.computers.forEach((comp) => {
                const item = document.createElement("div"); item.className = "computer-item"; item.onclick = () => openCompModal(loc.id, comp);
                const iconClass = comp.type === 'server' ? 'fa-server' : 'fa-desktop'; const statusClass = comp.status ? 'status-true' : 'status-false';
                item.innerHTML = `<div class="icon-wrapper"><i class="fas ${iconClass}"></i></div><div class="status-indicator ${statusClass}"><span class="dot"></span></div><div class="comp-info"><span class="comp-name">${comp.name}</span><span class="comp-host">${comp.hostname}</span></div>`;
                grid.appendChild(item);
            });
            locCard.appendChild(grid); areaCol.appendChild(locCard);
        });
        const btnAddSede = document.createElement("button"); btnAddSede.innerText = "+ Nueva Sede"; btnAddSede.style.cssText = "background:transparent; border:2px dashed var(--border-color); color:var(--text-secondary); width:100%; padding:10px; cursor:pointer;";
        btnAddSede.onclick = () => openSedeModal(area.id, null, ''); areaCol.appendChild(btnAddSede); container.appendChild(areaCol);
    });
}

// --- MODALES Y LOGICA CRUD EQUIPOS ---
const modalComp = document.getElementById("modal-comp");
const modalSede = document.getElementById("modal-sede");

function openCompModal(sedeId, compObj) {
    modalComp.style.display = "block";
    currentSedeIdForComp = sedeId;

    // Referencia segura al título
    const titleEl = document.getElementById("modal-comp-title");
    const deleteBtn = document.getElementById("btn-delete-comp");

    if (compObj) {
        // MODO EDITAR
        currentCompId = compObj.id;

        // Si existe el elemento título, lo actualizamos. Si no, no pasa nada :)
        if (titleEl) titleEl.innerText = "Editar Equipo";

        // Llenado de datos (Con validación por si vienen vacíos)
        document.getElementById("comp-name").value = compObj.name || '';
        document.getElementById("comp-hostname").value = compObj.hostname || '';
        document.getElementById("comp-type").value = compObj.type || 'desktop';
        document.getElementById("comp-status").checked = compObj.status; // true/false

        if (deleteBtn) {
            deleteBtn.style.display = "block";
            deleteBtn.onclick = () => deleteComputer(currentCompId);
        }
    } else {
        // MODO NUEVO
        currentCompId = null;
        if (titleEl) titleEl.innerText = "Nuevo Equipo";

        document.getElementById("computer-form").reset();
        document.getElementById("comp-type").value = "desktop";
        document.getElementById("comp-status").checked = true;

        if (deleteBtn) deleteBtn.style.display = "none";
    }
}

if (document.getElementById("computer-form")) {
    document.getElementById("computer-form").onsubmit = async (e) => { e.preventDefault(); const data = { name: document.getElementById("comp-name").value, hostname: document.getElementById("comp-hostname").value, type: document.getElementById("comp-type").value, status: document.getElementById("comp-status").checked, sede_id: currentSedeIdForComp }; let url = '/api/equipos'; let method = 'POST'; if (currentCompId) { url = `/api/equipos/${currentCompId}`; method = 'PUT'; } await fetch(url, { method: method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }); document.getElementById("modal-comp").style.display = "none"; fetchData(); };
}
async function deleteComputer(id) { if (confirm("¿Eliminar equipo?")) { await fetch(`/api/equipos/${id}`, { method: 'DELETE' }); document.getElementById("modal-comp").style.display = "none"; fetchData(); } }
function openSedeModal(areaId, sedeId, sedeName) {
    const modalSede = document.getElementById("modal-sede");
    modalSede.style.display = "block"; currentAreaIdForSede = areaId; currentSedeId = sedeId;
    const title = document.getElementById("modal-sede-title"); const nameInput = document.getElementById("sede-name"); const delBtn = document.getElementById("btn-delete-sede");
    if (sedeId) { title.innerText = "Editar Sede"; nameInput.value = sedeName; delBtn.style.display = "block"; delBtn.onclick = () => deleteSede(sedeId); } else { title.innerText = "Nueva Sede"; nameInput.value = ""; delBtn.style.display = "none"; }
}
if (document.getElementById("sede-form")) {
    document.getElementById("sede-form").onsubmit = async (e) => { e.preventDefault(); const name = document.getElementById("sede-name").value; let url = '/api/sedes'; let method = 'POST'; let body = { name: name, area_id: currentAreaIdForSede }; if (currentSedeId) { url = `/api/sedes/${currentSedeId}`; method = 'PUT'; body = { name: name }; } await fetch(url, { method: method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); document.getElementById("modal-sede").style.display = "none"; fetchData(); };
}
async function deleteSede(id) { if (confirm("¿Eliminar sede?")) { await fetch(`/api/sedes/${id}`, { method: 'DELETE' }); document.getElementById("modal-sede").style.display = "none"; fetchData(); } }

async function cargarProductosPrecios() {
    const empresa = document.getElementById('empresa-select').value; const tbody = document.querySelector('#precios-table tbody'); tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;">Cargando...</td></tr>';
    try { const res = await fetch(`/api/precios/${empresa}`); if (!res.ok) throw new Error('Error'); const productos = await res.json(); renderTablaPrecios(productos); } catch (error) { tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; color:var(--red-status);">Error</td></tr>'; }
}
function renderTablaPrecios(lista) {
    const tbody = document.querySelector('#precios-table tbody'); tbody.innerHTML = ''; if (lista.length === 0) { tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;">No se encontraron productos</td></tr>'; return; }
    lista.forEach(p => { const tr = document.createElement('tr'); const p1 = (p.PreTema1 || 0).toFixed(4); const p2 = (p.PreTema2 || 0).toFixed(4); const p3 = (p.PreTema3 || 0).toFixed(4); const p4 = (p.PreTema4 || 0).toFixed(4); const p5 = (p.PreTema5 || 0).toFixed(4); const p6 = (p.PreTema6 || 0).toFixed(4); tr.innerHTML = `<td><span style="font-weight:bold; font-size:0.85rem; color:var(--text-secondary)">${p.CodPro}</span><br>${p.Nombre}</td><td><input type="number" step="0.0001" class="price-input" id="p1-${p.CodPro}" value="${p1}"></td><td><input type="number" step="0.0001" class="price-input" id="p2-${p.CodPro}" value="${p2}"></td><td><input type="number" step="0.0001" class="price-input" id="p3-${p.CodPro}" value="${p3}"></td><td><input type="number" step="0.0001" class="price-input" id="p4-${p.CodPro}" value="${p4}"></td><td><input type="number" step="0.0001" class="price-input" id="p5-${p.CodPro}" value="${p5}"></td><td><input type="number" step="0.0001" class="price-input" id="p6-${p.CodPro}" value="${p6}"></td><td><button class="btn-update" onclick="guardarPrecio('${p.CodPro}')"><i class="fas fa-save"></i></button></td>`; tbody.appendChild(tr); });
}
function filtrarTablaPrecios() { const texto = document.getElementById('search-product').value.toLowerCase().trim(); const filas = document.querySelectorAll('#precios-table tbody tr'); filas.forEach(fila => { const celda = fila.cells[0]; if (celda) { const contenido = celda.textContent || celda.innerText; fila.style.display = contenido.toLowerCase().includes(texto) ? '' : 'none'; } }); }
async function guardarPrecio(codPro) { const p1 = document.getElementById(`p1-${codPro}`).value; const p2 = document.getElementById(`p2-${codPro}`).value; const p3 = document.getElementById(`p3-${codPro}`).value; const p4 = document.getElementById(`p4-${codPro}`).value; const p5 = document.getElementById(`p5-${codPro}`).value; const p6 = document.getElementById(`p6-${codPro}`).value; const btn = event.currentTarget; const icono = btn.querySelector('i'); icono.className = "fas fa-spinner fa-spin"; try { const res = await fetch(`/api/precios/${codPro}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ p1, p2, p3, p4, p5, p6 }) }); if (res.ok) { icono.className = "fas fa-check"; btn.style.backgroundColor = "var(--green-status)"; setTimeout(() => { icono.className = "fas fa-save"; btn.style.backgroundColor = "var(--accent)"; }, 1500); } else { alert("Error"); icono.className = "fas fa-save"; } } catch (e) { alert("Error"); icono.className = "fas fa-save"; } }

async function consultarRevision() {
    const empresa = document.getElementById('rev-empresa').value; const turno = document.getElementById('rev-turno').value; const inicio = document.getElementById('rev-inicio').value; const fin = document.getElementById('rev-fin').value; const grid = document.getElementById('revision-grid'); grid.innerHTML = '<div style="width:100%; text-align:center;"><i class="fas fa-spinner fa-spin fa-3x"></i><br>Consultando...</div>';
    try { const res = await fetch('/api/revision-nube', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ empresa, turno, fechaInicio: inicio, fechaFin: fin }) }); if (!res.ok) throw new Error('Error'); const data = await res.json(); renderRevisionCards(data); } catch (error) { grid.innerHTML = '<div style="color:var(--red-status); text-align:center;">Error</div>'; }
}
function renderRevisionCards(data) { const grid = document.getElementById('revision-grid'); grid.innerHTML = ''; const tables = [{ key: 'doccab', title: 'Doccab' }, { key: 'docdet', title: 'Docdet' }, { key: 'ticket_c', title: 'Ticket_C' }, { key: 'ticket_d', title: 'Ticket_D' }, { key: 'pagos', title: 'Pagos Tickets' }, { key: 'caja', title: 'Caja' }]; tables.forEach(t => { const info = data[t.key] || { Total: 0 }; const hasData = info.Total > 0; const card = document.createElement('div'); card.className = 'status-card'; let contentHTML = ''; if (hasData) { contentHTML = `<div class="card-data"><div class="data-row"><span>INICIO:</span> ${info.First}</div><div class="data-row"><span>FIN:</span> ${info.Last}</div><div class="total-row">REGISTROS: ${info.Total} FILAS</div></div>`; } else { contentHTML = `<div class="no-data-state"><i class="fas fa-exclamation-triangle"></i><span class="no-data-text">NO HAY REGISTROS</span><i class="fas fa-person-walking"></i></div>`; } card.innerHTML = `<div class="card-header"><span class="table-name">${t.title}</span><div class="traffic-light ${hasData ? 'light-green' : 'light-red'}"></div></div>${contentHTML}`; grid.appendChild(card); }); }

async function cargarReporte(page) { reportPage = page; const empresa = document.getElementById('rep-empresa').value; const year = document.getElementById('rep-anio').value; const month = document.getElementById('rep-mes').value; const tbody = document.querySelector('#report-table tbody'); tbody.innerHTML = '<tr><td colspan="9" style="text-align:center">Cargando...</td></tr>'; try { const res = await fetch('/api/reports/salida-insumos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ empresa, year, month, filters: reportFilters, page, pageSize: 50 }) }); if (!res.ok) throw new Error('Error'); const { data, totals } = await res.json(); document.getElementById('sum-registros').innerText = totals.TotalRegistros || 0; document.getElementById('sum-cantidad').innerText = totals.SumCantidad ? totals.SumCantidad.toFixed(2) : 0; document.getElementById('sum-costo').innerText = totals.SumCosto ? totals.SumCosto.toFixed(2) : 0; tbody.innerHTML = ''; if (data.length === 0) { tbody.innerHTML = '<tr><td colspan="9" style="text-align:center">No hay datos</td></tr>'; return; } data.forEach(row => { const tr = document.createElement('tr'); tr.innerHTML = `<td>${row.Linea}</td><td>${row.Documento}</td><td>${row.Fecha}</td><td>${row.Almacen}</td><td>${row.codpro}</td><td>${row.Nombre}</td><td>${row.Razon}</td><td>${row.Cantidad}</td><td>${row.Costo}</td>`; tbody.appendChild(tr); }); document.getElementById('page-info').innerText = `Pág ${page}`; } catch (error) { tbody.innerHTML = '<tr><td colspan="9" style="color:red; text-align:center">Error</td></tr>'; } }
function cambiarPagina(delta) { const newPage = reportPage + delta; if (newPage >= 1) cargarReporte(newPage); }
function limpiarFiltrosReporte() { reportFilters = {}; document.querySelectorAll('.col-filter').forEach(i => i.value = ''); cargarReporte(1); }
async function exportarExcel() { const empresa = document.getElementById('rep-empresa').value; const year = document.getElementById('rep-anio').value; const month = document.getElementById('rep-mes').value; const btn = event.currentTarget; const original = btn.innerHTML; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>'; btn.disabled = true; try { const res = await fetch('/api/reports/salida-insumos/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ empresa, year, month, filters: reportFilters }) }); if (res.ok) { const blob = await res.blob(); const url = window.URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `Reporte_${empresa}.xlsx`; document.body.appendChild(a); a.click(); a.remove(); } else { alert('Error'); } } catch (e) { alert('Error'); } finally { btn.innerHTML = original; btn.disabled = false; } }

// ==========================================
//  SEGURIDAD Y DESBLOQUEO (NUEVO)
// ==========================================
function abrirModalPassword(tipo) {
    const modal = document.getElementById('modal-password');
    const input = document.getElementById('pass-input');

    document.getElementById('pass-type').value = tipo;
    input.value = '';
    modal.style.display = 'block';

    // Enfocar input automáticamente
    setTimeout(() => input.focus(), 100);
}

// Validar contraseña
if (document.getElementById('form-validate-pass')) {
    document.getElementById('form-validate-pass').onsubmit = async (e) => {
        e.preventDefault();
        const tipo = document.getElementById('pass-type').value;
        const clave = document.getElementById('pass-input').value;

        try {
            const res = await fetch('/api/validate-password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ clave, tipo })
            });

            const data = await res.json();

            if (data.success) {
                closeModal('modal-password');

                // Acciones específicas según qué desbloqueamos
                if (tipo === 'COMISION') {
                    const inputCom = document.getElementById('p-comision');
                    inputCom.readOnly = false;
                    inputCom.style.background = 'var(--input-bg)'; // Color normal
                    inputCom.focus();
                    inputCom.select();
                }
            } else {
                alert(data.message || 'Clave incorrecta');
            }
        } catch (error) {
            console.error(error);
            alert('Error de conexión');
        }
    };
}

function lockComision() {
    const input = document.getElementById('p-comision');
    if (input) {
        input.readOnly = true;
        input.style.background = 'var(--input-readonly-bg)'; // Usamos la variable CSS que creamos antes
    }
}

// ==========================================
//  AUDITORIA: TICKETS NO PAGADOS
// ==========================================
async function consultarTicketsNoPagados() {
    const anio = document.getElementById('aud-anio').value;
    const tbody = document.querySelector('#aud-tickets-table tbody');

    // UI Loading
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center"><i class="fas fa-spinner fa-spin"></i> Procesando...</td></tr>';

    try {
        const res = await fetch(`/api/auditoria/tickets-no-pagados/${anio}`);
        if (!res.ok) throw new Error('Error en servidor');

        const data = await res.json();

        tbody.innerHTML = '';
        if (data.length === 0) {
            tbody.innerHTML = '<tr><td colspan="7" style="text-align:center">No se encontraron tickets pendientes de pago para este año.</td></tr>';
            return;
        }

        data.forEach(row => {
            const tr = document.createElement('tr');
            // Formatear fecha
            const fecha = row.Fecha ? new Date(row.Fecha).toLocaleString() : '---';

            tr.innerHTML = `
                <td>${fecha}</td>
                <td><span class="badge-code">${row.NroTicket}</span></td>
                <td>${row.numero || '---'}</td>
                <td>${row.Empresa || '---'}</td>
                <td>${row.turno || '---'}</td>
                <td style="font-weight:bold; color:var(--red-status)">${parseFloat(row.Total).toFixed(2)}</td>
                <td><span style="color:var(--red-status)"><i class="fas fa-clock"></i> Pendiente</span></td>
            `;
            tbody.appendChild(tr);
        });

    } catch (e) {
        console.error(e);
        tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:var(--red-status)">Error al cargar la auditoría.</td></tr>';
    }
}

// Cargar empresas desde n_codtabla = 200
async function cargarEmpresasAuditoria() {
    const select = document.getElementById('aud-doc-empresa');
    if (!select) return;
    try {
        const res = await fetch('/api/reports/listas/empresas'); // Reutilizamos endpoint existente
        const data = await res.json();
        select.innerHTML = '';
        data.forEach(item => {
            const opt = document.createElement('option');
            opt.value = item.n_numero;
            opt.innerText = item.c_describe;
            select.appendChild(opt);
        });
    } catch (e) { console.error("Error cargando empresas auditoria", e); }
}

async function consultarDocSinDetalle() {
    const emp = document.getElementById('aud-doc-empresa').value;
    const tur = document.getElementById('aud-doc-turno').value;
    const anio = document.getElementById('aud-doc-anio').value;
    const tbody = document.querySelector('#aud-doc-table tbody');
    const containerCorrige = document.getElementById('container-corrige');

    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center"><i class="fas fa-spinner fa-spin"></i> Consultando...</td></tr>';
    containerCorrige.style.display = 'none';

    try {
        const res = await fetch(`/api/auditoria/doc-sin-detalle?emp=${emp}&tur=${tur}&anio=${anio}`);
        const data = await res.json();

        tbody.innerHTML = '';
        if (data.length === 0) {
            tbody.innerHTML = '<tr><td colspan="6" style="text-align:center">No se encontraron documentos sin detalle. Todo está correcto.</td></tr>';
        } else {
            data.forEach(row => {
                const tr = document.createElement('tr');
                tr.innerHTML = `
                    <td>${row.Numero}</td>
                    <td>${new Date(row.Fecha).toLocaleDateString()}</td>
                    <td>${row.empresa}</td>
                    <td>${row.turno}</td>
                    <td>${row.NroPedido}</td>
                    <td>${parseFloat(row.total).toFixed(2)}</td>
                `;
                tbody.appendChild(tr);
            });
            // Si hay datos, mostramos el botón de corregir
            containerCorrige.style.display = 'block';
        }
    } catch (e) {
        tbody.innerHTML = '<tr><td colspan="6" style="color:red; text-align:center">Error en consulta</td></tr>';
    }
}

async function ejecutarCorrigeCarga() {
    const emp = document.getElementById('aud-doc-empresa').value;
    const tur = document.getElementById('aud-doc-turno').value;
    const anio = document.getElementById('aud-doc-anio').value;
    const btn = document.getElementById('btn-corregir-carga');

    if (!confirm("¿Está seguro de ejecutar la corrección? Esto insertará los detalles faltantes y cargará transacciones.")) return;

    const originalHTML = btn.innerHTML;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Procesando...';
    btn.disabled = true;

    try {
        const res = await fetch('/api/auditoria/corregir-carga', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ emp, tur, anio })
        });

        if (res.ok) {
            const data = await res.json();
            alert(data.message);
            // Volver a consultar para verificar que ya no hay errores
            consultarDocSinDetalle();
        } else {
            alert("Error durante el proceso de corrección.");
        }
    } catch (e) {
        alert("Error de conexión al servidor.");
    } finally {
        btn.innerHTML = originalHTML;
        btn.disabled = false;
    }
}

// ==========================================
//  REPORTE: CARGOS DE CAJA
// ==========================================
async function cargarReporteCargos(page) {
    reportCargosPage = page;
    const empresa = document.getElementById('repc-empresa').value;
    const year = document.getElementById('repc-anio').value;
    const month = document.getElementById('repc-mes').value;
    const turno = document.getElementById('repc-turno').value;
    const tbody = document.querySelector('#report-cargos-table tbody');

    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center">Cargando...</td></tr>';

    try {
        const res = await fetch('/api/reports/cargos-caja', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ empresa, year, month, turno, filters: reportCargosFilters, page, pageSize: 50 })
        });

        if (!res.ok) throw new Error('Error datos');
        const { data, totals } = await res.json();

        // Totales
        document.getElementById('sumc-registros').innerText = totals.TotalRegistros || 0;
        document.getElementById('sumc-monto').innerText = totals.SumMonto ? totals.SumMonto.toFixed(2) : '0.00';

        // Tabla
        tbody.innerHTML = '';
        if (data.length === 0) {
            tbody.innerHTML = '<tr><td colspan="7" style="text-align:center">No hay datos</td></tr>';
            return;
        }

        data.forEach(row => {
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td>${row.Razon}</td>
                <td>${row.Fecha}</td>
                <td>${row.Documento}</td>
                <td>${row.DetalleEmpresa}</td>
                <td>${row.Monto ? row.Monto.toFixed(2) : '0.00'}</td>
                <td>${row.Emp}</td>
                <td>${row.Turno}</td>
            `;
            tbody.appendChild(tr);
        });

        document.getElementById('page-info-cargos').innerText = `Pág ${page}`;

    } catch (error) {
        console.error(error);
        tbody.innerHTML = '<tr><td colspan="7" style="color:red; text-align:center">Error de servidor</td></tr>';
    }
}

function cambiarPaginaCargos(delta) {
    const newPage = reportCargosPage + delta;
    if (newPage >= 1) cargarReporteCargos(newPage);
}

function limpiarFiltrosCargos() {
    reportCargosFilters = {};
    document.querySelectorAll('.col-filter-cargos').forEach(i => i.value = '');
    cargarReporteCargos(1);
}

async function exportarExcelCargos() {
    const empresa = document.getElementById('repc-empresa').value;
    const year = document.getElementById('repc-anio').value;
    const month = document.getElementById('repc-mes').value;
    const turno = document.getElementById('repc-turno').value;

    const btn = event.currentTarget;
    const original = btn.innerHTML;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>'; btn.disabled = true;

    try {
        const res = await fetch('/api/reports/cargos-caja/export', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ empresa, year, month, turno, filters: reportCargosFilters })
        });
        if (res.ok) {
            const blob = await res.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a'); a.href = url; a.download = `Reporte_Cargos_${empresa}_${year}.xlsx`;
            document.body.appendChild(a); a.click(); a.remove();
        } else { alert('Error exportar'); }
    } catch (e) { alert('Error conexión'); }
    finally { btn.innerHTML = original; btn.disabled = false; }
}

async function cargarEmpresasReporte() {
    const select = document.getElementById('repc-empresa');
    if (!select) return;

    try {
        const res = await fetch('/api/reports/listas/empresas');
        if (res.ok) {
            const data = await res.json();
            select.innerHTML = ''; // Limpiar "Cargando..."

            data.forEach(item => {
                const opt = document.createElement('option');
                opt.value = item.n_numero; // Esto enviará el ID (ej: 2, 4, 6)
                opt.innerText = item.c_describe; // Esto mostrará el Nombre
                select.appendChild(opt);
            });

            // Una vez cargado el combo, cargamos el reporte por primera vez
            // Seleccionamos el primero por defecto si hay datos
            if (data.length > 0) {
                select.value = data[0].n_numero;
                cargarReporteCargos(1);
            }
        }
    } catch (e) {
        console.error("Error cargando empresas", e);
        select.innerHTML = '<option value="">Error</option>';
    }
}

// ==========================================
//  MÓDULO: GESTIÓN RECETAS
// ==========================================

// 1. Buscar Producto Maestro (Tipo 3) - CON FILTRO EMPRESA
async function buscarProdReceta(texto) {
    const box = document.getElementById('rec-prod-suggestions');
    const empresa = document.getElementById('rec-filter-empresa').value; // Obtener empresa

    if (texto.length < 2) { box.style.display = 'none'; return; }

    clearTimeout(debounceReceta);
    debounceReceta = setTimeout(async () => {
        try {
            // Enviamos el parámetro empresa en la URL
            const res = await fetch(`/api/recetas/productos/buscar?q=${encodeURIComponent(texto)}&empresa=${empresa}`);
            const data = await res.json();

            box.innerHTML = '';
            if (data.length > 0) {
                box.style.display = 'block';
                data.forEach(p => {
                    const div = document.createElement('div');
                    div.className = 'suggestion-item';
                    div.innerText = `${p.CodPro} - ${p.Nombre}`;
                    div.onclick = () => seleccionarProductoReceta(p);
                    box.appendChild(div);
                });
            } else {
                box.style.display = 'none';
            }
        } catch (e) { console.error(e); }
    }, 300);
}

// Función auxiliar para limpiar si cambia el combo
function limpiarBusquedaReceta() {
    document.getElementById('rec-prod-search').value = '';
    document.getElementById('rec-prod-id').value = '';
    document.getElementById('rec-prod-suggestions').style.display = 'none';
    document.getElementById('btn-cargar-receta').disabled = true;
    document.getElementById('rec-prod-selected-name').style.display = 'none';
    document.getElementById('receta-workspace').style.display = 'none';
}

function seleccionarProductoReceta(p) {
    document.getElementById('rec-prod-search').value = `${p.CodPro} - ${p.Nombre}`;
    document.getElementById('rec-prod-id').value = p.CodPro;
    document.getElementById('rec-prod-suggestions').style.display = 'none';
    document.getElementById('btn-cargar-receta').disabled = false;

    // Resetear vista inferior si cambia producto
    document.getElementById('receta-workspace').style.display = 'none';
}

// 2. Cargar Receta Existente
async function cargarRecetaActual() {
    const codProd = document.getElementById('rec-prod-id').value;
    if (!codProd) return;

    // Mostrar workspace
    document.getElementById('receta-workspace').style.display = 'block';

    // Limpiar array local
    recetaItems = [];

    try {
        const res = await fetch(`/api/recetas/${codProd}`);
        const data = await res.json();

        // Mapear datos BD a nuestro array local
        data.forEach(row => {
            recetaItems.push({
                codInsumo: row.CodInsumo,
                nombreInsumo: row.InsumoNombre,
                unimed: row.unimed,
                nombreUnidad: row.UnidadNombre,
                cantidad: row.Cantidad
            });
        });

        renderTablaReceta();
    } catch (e) { console.error(e); alert('Error al cargar receta existente'); }
}

// 3. Buscar Insumo (Tipo 1)
// 3. Buscar Insumo (Tipo 1) - CON FILTRO EMPRESA
async function buscarInsumoReceta(texto) {
    const box = document.getElementById('rec-ins-suggestions');
    // Obtenemos la empresa seleccionada arriba
    const empresa = document.getElementById('rec-filter-empresa').value;

    if (texto.length < 2) { box.style.display = 'none'; return; }

    clearTimeout(debounceReceta);
    debounceReceta = setTimeout(async () => {
        try {
            // Enviamos el parámetro empresa
            const res = await fetch(`/api/recetas/insumos/buscar?q=${encodeURIComponent(texto)}&empresa=${empresa}`);
            const data = await res.json();

            box.innerHTML = '';
            if (data.length > 0) {
                box.style.display = 'block';
                data.forEach(ins => {
                    const div = document.createElement('div');
                    div.className = 'suggestion-item';
                    div.innerText = `${ins.CodPro} - ${ins.Nombre}`; // Muestro el código para que verifiques
                    div.onclick = () => seleccionarInsumoReceta(ins);
                    box.appendChild(div);
                });
            } else { box.style.display = 'none'; }
        } catch (e) { console.error(e); }
    }, 300);
}

function seleccionarInsumoReceta(ins) {
    document.getElementById('rec-ins-search').value = ins.Nombre;
    document.getElementById('rec-ins-id').value = ins.CodPro;
    document.getElementById('rec-ins-unimed-id').value = ins.Unimed;
    document.getElementById('rec-ins-unimed-name').value = ins.UnidadNombre || 'UND';
    document.getElementById('rec-ins-suggestions').style.display = 'none';
    document.getElementById('rec-ins-cant').focus();
}

// 4. Agregar Insumo a la Tabla Local
function agregarInsumoALista() {
    const id = document.getElementById('rec-ins-id').value;
    const nombre = document.getElementById('rec-ins-search').value;
    const unidId = document.getElementById('rec-ins-unimed-id').value;
    const unidName = document.getElementById('rec-ins-unimed-name').value;
    const cant = parseFloat(document.getElementById('rec-ins-cant').value);

    if (!id || !cant || cant <= 0) {
        alert("Seleccione un insumo y una cantidad válida");
        return;
    }

    // Verificar si ya existe para sumar cantidad o avisar
    const existente = recetaItems.find(i => i.codInsumo === id);
    if (existente) {
        if (confirm("El insumo ya está en la receta. ¿Desea actualizar la cantidad?")) {
            existente.cantidad = cant;
        }
    } else {
        recetaItems.push({
            codInsumo: id,
            nombreInsumo: nombre,
            unimed: parseInt(unidId),
            nombreUnidad: unidName,
            cantidad: cant
        });
    }

    renderTablaReceta();

    // Limpiar inputs detalle
    document.getElementById('rec-ins-search').value = '';
    document.getElementById('rec-ins-id').value = '';
    document.getElementById('rec-ins-unimed-name').value = '';
    document.getElementById('rec-ins-cant').value = '';
}

// 5. Renderizar Tabla
function renderTablaReceta() {
    const tbody = document.querySelector('#tabla-receta-detalle tbody');
    const msg = document.getElementById('receta-empty-msg');

    tbody.innerHTML = '';

    if (recetaItems.length === 0) {
        msg.style.display = 'block';
    } else {
        msg.style.display = 'none';

        recetaItems.forEach((item, index) => {
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td>${item.codInsumo}</td>
                <td>${item.nombreInsumo}</td>
                <td>${item.nombreUnidad}</td>
                <td>${item.cantidad.toFixed(2)}</td>
                <td>
                    <button class="btn-delete btn-sm" onclick="eliminarInsumoReceta(${index})">
                        <i class="fas fa-trash"></i>
                    </button>
                </td>
            `;
            tbody.appendChild(tr);
        });
    }
}

function eliminarInsumoReceta(index) {
    recetaItems.splice(index, 1);
    renderTablaReceta();
}

// 6. Guardar Todo en BD
async function guardarRecetaDB() {
    const codProd = document.getElementById('rec-prod-id').value;

    if (!codProd) { alert("Error: No hay producto seleccionado"); return; }
    // Nota: Permitimos guardar receta vacía (sería como borrar la receta)

    if (!confirm("¿Guardar cambios en la receta? Se sobrescribirá la receta anterior.")) return;

    try {
        const res = await fetch('/api/recetas', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                codProd: codProd,
                items: recetaItems
            })
        });

        if (res.ok) {
            alert("Receta guardada correctamente");
        } else {
            alert("Error al guardar");
        }
    } catch (e) {
        console.error(e);
        alert("Error de conexión");
    }
}
