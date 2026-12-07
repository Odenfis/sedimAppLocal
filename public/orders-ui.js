let orderCode = '', orderCodeRevision = 0, orderCodeError = '';
function setOrderUIProperty(element, property, value) {
    if (element && element[property] !== value) element[property] = value;
}
function orderCodeEligible() { return Number(posCurrentTable) >= 201 && Number(posCurrentTable) <= 230; }
function renderOrderCode() {
    const group = document.getElementById('order-code-group'), input = document.getElementById('order-code');
    if (!group || !input) return;
    setOrderUIProperty(group, 'hidden', !orderCodeEligible());
    if (input.value !== orderCode) input.value = orderCode;
    setOrderUIProperty(input, 'readOnly', posIsReadOnly || orderConflict || Boolean(orderLoadError) || orderCompanyContextError);
    setOrderUIProperty(input, 'disabled', orderBusy);
    const invalid = String(Boolean(orderCodeError));
    if (input.getAttribute('aria-invalid') !== invalid) input.setAttribute('aria-invalid', invalid);
    setOrderUIProperty(document.getElementById('order-code-error'), 'textContent', orderCodeError);
}
function validateOrderCode(required = false) {
    const code = orderCode.trim();
    orderCodeError = code && !/^[A-Za-z0-9_-]{1,30}$/.test(code)
        ? 'Use hasta 30 letras, números, guiones o guiones bajos.'
        : required && orderCodeEligible() && !code ? 'Ingrese el código de pedido antes de enviar.' : '';
    renderOrderCode();
    return !orderCodeError;
}
function editOrderCode(value) {
    if (posIsReadOnly || orderBusy || orderConflict || orderLoadError || orderCompanyContextError) return;
    orderCode = value; orderCodeRevision++; validateOrderCode(); orderSchedule();
}
/* Fase 22: shared order state. Loaded before script.js; handlers run after both scripts. */
let orderVersion = 0, orderSummary = { pendientes: 0, ultimoEnvio: 0, estado: 'Sin enviar' };
let orderDirty = false, orderConflict = false, orderBusy = false, orderSavePromise = null;
let orderSaveError = '', orderLoadError = '', orderNavigationMessage = '', orderConfirmation = '', orderGeneration = 0;
let orderSendAttempt = null, orderPrinting = null, orderPrintings = [], orderPendingCancellations = [];
let orderSentLines = new Map();
function orderRememberSent(data) {
    orderSentLines = new Map((data?.items || []).filter(line => line.enviada).map(line => [line.lineaId, line.enviada]));
    for (const line of data?.cocina?.anulaciones || []) if (line.lineaId) orderSentLines.set(line.lineaId, line);
}
function orderUnsentCancellations() {
    const pending = new Map(orderPendingCancellations.map(line => [line.lineaId, line]));
    for (const [id, sent] of orderSentLines) {
        const current = posCart.find(line => line.lineaId === id);
        if (!current) pending.set(id, sent);
        else if (Number(current.cantidad) < Number(sent.cantidad)) pending.set(id, { ...sent, cantidad: Number(sent.cantidad) - Number(current.cantidad) });
        else pending.delete(id);
    }
    return [...pending.values()];
}
let orderCommercialConflict = false;
let orderCompanyContextError = false;
let orderDeleteRetry = false;
let orderOfflinePending = false, orderOfflineDurable = false, orderSnapshotPromise = Promise.resolve();
function renderOfflinePreparation(message = '') {
    const label = document.getElementById('offline-preparation-status');
    const button = document.getElementById('offline-prepare-button');
    const empresa = document.getElementById('pos-empresa-select')?.value;
    if (!label || !empresa) return;
    Promise.all([offlineOrders.prepared(empresa), offlineOrders.list()]).then(([data, drafts]) => {
        const occupiedWithoutOrder = data?.tables.filter(table => [2, 3, 4, 5, 6].includes(Number(table.Estado)) &&
            !drafts.some(draft => Number(draft.empresa) === Number(empresa) && Number(draft.mesa) === Number(table.Numero) &&
                (draft.server || draft.snapshot))).length || 0;
        const readiness = data ? `Preparado el ${new Date(data.at).toLocaleString('es-PE')}${occupiedWithoutOrder ? ` · ${occupiedWithoutOrder} mesas ocupadas requieren abrirse con conexión en este dispositivo` : ''}`
            : 'Sin preparación offline para esta empresa en este dispositivo';
        label.textContent = message || readiness;
        if (button && !button.disabled) {
            button.textContent = data ? `Offline · ${new Date(data.at).toLocaleString('es-PE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : 'Preparar offline';
            button.title = label.textContent;
        }
    }).catch(() => { label.textContent = 'Almacenamiento local no disponible'; });
}
function orderCacheServerSnapshot(data, empresa, mesa) { return offlineOrders.cacheServer(empresa, mesa, data); }
function orderLocalSnapshot() {
    return { cart: JSON.parse(JSON.stringify(posCart)), nroTicket: posCurrentNroTicket, version: orderVersion,
        mozo: document.getElementById('pos-mojo-select')?.value || null, code: orderCode,
        turno: getTurnoValue(posCurrentTableEmpresa, posCurrentTurnoLabel),
        fechaNegocio: offlineOrders.limaDate() };
}
function orderPersistSnapshot(send = false) {
    const empresa = Number(posCurrentTableEmpresa), mesa = Number(posCurrentTable);
    if (!empresa || !mesa || !offlineOrders.userName()) return Promise.resolve();
    const snapshot = orderLocalSnapshot(), revision = orderGeneration;
    orderSnapshotPromise = orderSnapshotPromise.catch(() => {}).then(async () => {
        const old = await offlineOrders.get(empresa, mesa) || { empresa, mesa };
        old.fechaNegocio ||= snapshot.fechaNegocio;
        snapshot.fechaNegocio = old.fechaNegocio;
        old.snapshot = snapshot; old.revision = revision; old.dirty = old.dirty || orderDirty;
        old.send = old.send || send;
        old.status = navigator.onLine ? 'local' : 'offline'; old.at = Date.now();
        await offlineOrders.put(old);
        orderOfflineDurable = true;
        orderOfflinePending = !navigator.onLine || old.send || Boolean(old.pending);
        renderOrderStatus();
    }).catch(error => {
        orderOfflineDurable = false; orderSaveError = `No se pudo guardar en este dispositivo: ${error.message}`; renderOrderStatus();
        throw error;
    });
    return orderSnapshotPromise;
}
async function openOfflinePOSOrder(mesa, empresa) {
    const prepared = await offlineOrders.prepared(empresa).catch(() => null);
    const draft = await offlineOrders.get(empresa, mesa).catch(() => null);
    const table = prepared?.tables.find(row => Number(row.Numero) === Number(mesa));
    if (!prepared || !table || ([2, 3, 4, 5, 6].includes(Number(table.Estado)) && !draft?.server && !draft?.snapshot)) {
        const grid = document.getElementById('pos-tables-grid');
        setLoadNotice('offline-table', grid,
            `La mesa ${mesa} no tiene datos suficientes para abrirse sin el servidor en este dispositivo. Reintente la conexión o use «Preparar offline» antes del turno.`,
            () => openPOSOrder(mesa, empresa));
        return false;
    }
    setLoadNotice('offline-table', document.getElementById('pos-tables-grid'), '');
    if (!await orderBeforeOpen(mesa, empresa)) return;
    cancelPOSOrderLoad(); orderReset();
    posCurrentTable = mesa; posCurrentTableEmpresa = empresa; posCurrentNroTicket = draft?.snapshot?.nroTicket || draft?.server?.pedido?.NroTicket || null;
    document.getElementById('pos-current-table').textContent = mesa;
    showView('pos-order'); closeCartSheet();
    posProducts = prepared.products; posCatalogReady = true; posProductCards.clear();
    posMozosList = offlineOrders.mozos(prepared, empresa, mesa);
    posWaiterLoading = false; posWaiterError = '';
    const saved = draft?.server;
    if (saved?.pedido) {
        orderVersion = saved.version || 0; orderSummary = saved.cocina || orderSummary;
        orderPendingCancellations = saved.cocina?.anulaciones || []; orderRememberSent(saved);
        orderCode = saved.pedido.CodigoPedido || '';
    }
    const snapshot = draft?.snapshot;
    posCart = snapshot?.cart || (saved?.items || []).map(item => ({
        lineaId: item.lineaId, codPro: item.Codpro.trim(), nombre: item.Descripcion.trim(),
        precioManualFinal: item.precioManualFinal ?? null, precioOrigen: item.precioOrigen || null,
        precioVersion: item.precioVersion, precioPersistido: true, precioBase: Number(item.Precio),
        precio: precioFinalUnitario(Number(item.Precio), item.Afecto, item.precioManualFinal),
        cantidad: Number(item.Cantidad), afecto: item.Afecto, notasRapidas: item.notasRapidas || [],
        nota: item.nota || '', enviada: item.enviada, pendienteId: item.pendienteId,
        pendienteEnvio: item.pendienteEnvio, estadoCocina: item.estadoCocina
    }));
    if (snapshot) { orderCode = snapshot.code || ''; orderVersion = snapshot.version; }
    resolvePOSWaiter(snapshot?.mozo || saved?.pedido?.Mozo || null, Boolean(saved?.pedido), true);
    posIsReadOnly = saved?.pedido?.Estado === 2;
    orderDirty = Boolean(draft?.dirty); orderOfflinePending = Boolean(draft?.dirty || draft?.send || draft?.pending);
    orderOfflineDurable = Boolean(draft?.snapshot);
    if (offlineOrders.expired(draft)) { orderConflict = true; orderSaveError = orderExpiredMessage(draft); }
    else if (draft?.status === 'blocked') { orderConflict = true; orderSaveError = `${draft.error || 'Conflicto de sincronización'}. El borrador local se conserva para revisión.`; }
    else if (draft?.status === 'shift') orderSaveError = `${draft.error || 'El turno activo cambió'}. El borrador local se conserva.`;
    else if (draft?.status === 'uncertain') orderSaveError = 'Resultado incierto; verificando con el servidor. No se ha confirmado su recepción en Cocina.';
    renderPOSCategories(prepared.categories); searchPOSProducts(); updateCartUI(); updatePOSViewMode(); renderOrderStatus();
    return true;
}
async function orderSyncQueued() {
    if (!navigator.onLine || !offlineOrders.userName()) return;
    if (offlineOrders.syncing()) return offlineOrders.syncing();
    const run = (async () => {
        // Fase 83: un borrador de un día anterior no se reenvía; el servidor siempre lo rechazaría.
        const drafts = (await offlineOrders.list()).filter(d => (d.dirty || d.send || d.pending) && d.snapshot?.mozo && !offlineOrders.expired(d));
        if (!drafts.length) return;
        const session = await posConnectivity.check();
        if (!session) { orderSyncBackoff(true); return; }
        const user = session.user?.usuario;
        if (user !== offlineOrders.userName()) return;
        let failed = false, registered = 0;
        for (const draft of drafts) {
            if (draft.status === 'blocked' || draft.status === 'shift') continue;
            if (Number(posCurrentTable) === draft.mesa && Number(posCurrentTableEmpresa) === draft.empresa && orderBusy) continue;
            if (isViewVisible('view-pos-order') && Number(posCurrentTable) === draft.mesa &&
                Number(posCurrentTableEmpresa) === draft.empresa && orderDirty && !draft.send && !orderOfflinePending) continue;
            if (Number(posCurrentTable) === draft.mesa && Number(posCurrentTableEmpresa) === draft.empresa && orderSavePromise)
                await orderSavePromise.catch(() => {});
            try {
                await orderSyncOne(draft);
                if (!offlineOrders.unsynced(await offlineOrders.get(draft.empresa, draft.mesa).catch(() => null))) registered++;
            } catch (error) {
                const currentDraft = await offlineOrders.get(draft.empresa, draft.mesa) || draft;
                if (error.errorCode === 'SHIFT_NOT_ACTIVE') {
                    // Fase 78: pedido creado en un turno que ya no está activo. Se bloquea y se avisa;
                    // el borrador se conserva y el mesero confirma al reabrir la mesa.
                    currentDraft.pending = null; currentDraft.dirty = true; currentDraft.status = 'shift';
                    currentDraft.error = error.message; await offlineOrders.put(currentDraft);
                    if (Number(posCurrentTable) === draft.mesa && Number(posCurrentTableEmpresa) === draft.empresa) {
                        orderOfflinePending = true; orderSaveError = `${error.message} El borrador local se conserva.`;
                    }
                    if (typeof handlePOSShiftRejected === 'function') await handlePOSShiftRejected(error, draft.empresa);
                    continue;
                }
                if (error.errorCode === 'ORDER_BUSINESS_DATE_CHANGED') {
                    // Fase 83: vencido, no es un conflicto que se pueda resolver. Se conserva para descartarlo desde la bandeja.
                    currentDraft.pending = null; currentDraft.status = 'expired'; currentDraft.error = error.message;
                    await offlineOrders.put(currentDraft);
                    if (Number(posCurrentTable) === draft.mesa && Number(posCurrentTableEmpresa) === draft.empresa) {
                        orderOfflinePending = true; orderConflict = true; orderSaveError = orderExpiredMessage(currentDraft);
                    }
                    continue;
                }
                if (!error.status || error.status >= 500) failed = true;
                currentDraft.status = error.status && error.status < 500 ? 'blocked' : 'uncertain';
                currentDraft.error = error.message; await offlineOrders.put(currentDraft);
                if (Number(posCurrentTable) === draft.mesa && Number(posCurrentTableEmpresa) === draft.empresa) {
                    orderOfflinePending = true;
                    orderSaveError = currentDraft.status === 'blocked'
                        ? `${error.message} El borrador local se conserva para revisión.`
                        : 'Resultado incierto; verificando con el servidor. No se ha confirmado su recepción en Cocina.';
                    if (currentDraft.status === 'blocked') orderConflict = true;
                }
            }
        }
        orderSyncBackoff(failed);
        if (registered) notifyPendingRegistered(registered);
        if (document.getElementById('pending-tray-dialog')?.open) renderPendingTray();
        if (isViewVisible('view-pos-order')) renderOrderStatus();
    })().finally(() => offlineOrders.setSyncing(null));
    offlineOrders.setSyncing(run); return run;
}
// Fase 80: reintentos espaciados cuando el servidor no responde, en vez de insistir con la misma cadencia.
const ORDER_SYNC_BACKOFF_MS = [3000, 8000, 15000, 30000, 60000];
let orderSyncFailures = 0, orderSyncBackoffUntil = 0, orderSyncRetryTimer = null;
function orderSyncBackoff(failed) {
    clearTimeout(orderSyncRetryTimer); orderSyncRetryTimer = null;
    if (!failed) { orderSyncFailures = 0; orderSyncBackoffUntil = 0; return; }
    const delay = ORDER_SYNC_BACKOFF_MS[Math.min(orderSyncFailures, ORDER_SYNC_BACKOFF_MS.length - 1)];
    orderSyncFailures++; orderSyncBackoffUntil = Date.now() + delay;
    orderSyncRetryTimer = setTimeout(() => {
        orderSyncRetryTimer = null;
        if (navigator.onLine && document.visibilityState === 'visible') orderSyncQueued().catch(() => {});
    }, delay);
}
function orderSyncWaiting() { return Date.now() < orderSyncBackoffUntil; }
if (typeof window !== 'undefined') window.addEventListener('online', () => orderSyncBackoff(false));

// Fase 80: aviso físico cuando la cola registra mesas que estaban pendientes.
function notifyPendingRegistered(count) {
    notifyWaiter(count === 1 ? '1 mesa pendiente quedó registrada en el servidor' : `${count} mesas pendientes quedaron registradas en el servidor`);
}
// Fase 86: mismo aviso (toast + vibración + tono) reutilizado por la vigilancia de comandas.
// tone 'alert' usa un patrón distinto al de confirmación para que el mozo distinga un problema de un éxito.
let pendingToastTimer = null;
function notifyWaiter(message, { tone = 'ok', durationMs = 6000, onClick = null } = {}) {
    const toast = document.getElementById('pos-sync-toast');
    if (toast) {
        toast.textContent = message;
        toast.dataset.tone = tone;
        toast.onclick = onClick ? () => { toast.hidden = true; onClick(); } : null;
        toast.classList.toggle('is-actionable', Boolean(onClick));
        toast.hidden = false; clearTimeout(pendingToastTimer);
        pendingToastTimer = setTimeout(() => { toast.hidden = true; }, durationMs);
    }
    try { navigator.vibrate?.(tone === 'alert' ? [200, 100, 200, 100, 200] : [80, 60, 80]); } catch { /* sin vibración */ }
    try {
        const Context = window.AudioContext || window.webkitAudioContext;
        if (!Context) return;
        const audio = new Context(), notes = tone === 'alert' ? [660, 520] : [880];
        notes.forEach((frequency, index) => {
            const oscillator = audio.createOscillator(), gain = audio.createGain(), start = audio.currentTime + index * 0.3;
            oscillator.frequency.value = frequency; gain.gain.setValueAtTime(0.12, start);
            gain.gain.exponentialRampToValueAtTime(0.001, start + 0.25);
            oscillator.connect(gain).connect(audio.destination); oscillator.start(start); oscillator.stop(start + 0.25);
            if (index === notes.length - 1) oscillator.onended = () => audio.close().catch(() => {});
        });
    } catch { /* sin audio */ }
}

// Fase 80: pantalla encendida con un pedido abierto o mesas pendientes (requiere HTTPS; en HTTP no hace nada).
let screenWakeLock = null, screenWakeLockRequest = null;
async function updateScreenWakeLock(pending = false) {
    if (!navigator.wakeLock) return;
    const wanted = document.visibilityState === 'visible' && (pending || isViewVisible('view-pos-order'));
    if (wanted && !screenWakeLock && !screenWakeLockRequest) {
        screenWakeLockRequest = navigator.wakeLock.request('screen').then(lock => {
            screenWakeLock = lock; lock.addEventListener('release', () => { if (screenWakeLock === lock) screenWakeLock = null; });
        }).catch(() => {}).finally(() => { screenWakeLockRequest = null; });
    } else if (!wanted && screenWakeLock) { const lock = screenWakeLock; screenWakeLock = null; lock.release().catch(() => {}); }
}

// Fase 80: bandeja de mesas pendientes y comanda de respaldo.
let pendingBackupText = '';
function pendingCompanyName(empresa) {
    const option = [...(document.getElementById('pos-empresa-select')?.options || [])].find(o => Number(o.value) === Number(empresa));
    return option?.textContent?.trim() || `Empresa ${empresa}`;
}
// Fase 83: borradores de un día anterior.
function orderDraftDayLabel(draft) {
    const date = offlineOrders.businessDate(draft) || (draft?.at ? offlineOrders.limaDate(draft.at) : '');
    const [, month, day] = /^\d{4}-(\d{2})-(\d{2})$/.exec(date) || [];
    return day ? `${day}/${month}` : 'un día anterior';
}
function orderExpiredMessage(draft) {
    return `Este borrador es del ${orderDraftDayLabel(draft)} y ya no puede registrarse. Revise la versión actual y descártelo.`;
}
async function discardExpiredDraft(empresa, mesa) {
    const draft = await offlineOrders.get(empresa, mesa).catch(() => null);
    if (!draft) { await renderPendingTray(); return; }
    const lines = (draft.snapshot?.cart || []).filter(orderLinePending)
        .map(line => `• ${orderBackupQuantity(line.cantidad)} x ${line.nombre}`).join('\n');
    if (!confirm(`¿Descartar el borrador de la mesa ${mesa} (${pendingCompanyName(empresa)}) del ${orderDraftDayLabel(draft)}?\n\n` +
        `${lines || 'Sin productos sin registrar.'}\n\nNo llegó al servidor y ya no puede registrarse. Si necesita constancia, use antes «Comanda de respaldo».`)) return;
    await offlineOrders.remove(empresa, mesa);
    if (Number(posCurrentTable) === Number(mesa) && Number(posCurrentTableEmpresa) === Number(empresa) && isViewVisible('view-pos-order')) {
        document.getElementById('pending-tray-dialog')?.close();
        orderDirty = false; orderConflict = false; orderSaveError = ''; orderOfflinePending = false;
        await openPOSOrder(mesa, empresa);
        return;
    }
    await renderPendingTray();
}
function pendingStatusLabel(draft) {
    if (offlineOrders.expired(draft)) return `Del ${orderDraftDayLabel(draft)} · ya no puede registrarse`;
    if (draft.status === 'blocked') return 'Conflicto: abra la mesa para revisarlo';
    if (draft.status === 'shift') return 'El turno cambió: confirme al abrir la mesa';
    if (!draft.snapshot?.mozo) return 'Falta elegir el mozo: abra la mesa';
    if (draft.pending || ['uncertain', 'confirming'].includes(draft.status)) return 'Resultado incierto: se verificará con el servidor';
    if (draft.send) return 'Envío a Cocina pendiente';
    return 'Cambios por guardar en el servidor';
}
function pendingAge(draft) {
    if (offlineOrders.expired(draft)) return `sin registrar desde el ${orderDraftDayLabel(draft)}`;
    const minutes = Math.floor((Date.now() - (draft.since || draft.at || Date.now())) / 60000);
    return minutes < 1 ? 'hace menos de 1 min' : `hace ${minutes} min`;
}
async function pendingDrafts() {
    // Fase 83: los vencidos van al final; primero lo que todavía puede registrarse.
    return (await offlineOrders.list()).filter(offlineOrders.unsynced)
        .sort((a, b) => (offlineOrders.expired(a) - offlineOrders.expired(b)) || (a.since || a.at || 0) - (b.since || b.at || 0));
}
async function openPendingTray() {
    const dialog = document.getElementById('pending-tray-dialog');
    if (!dialog) return;
    hideBackupComanda();
    if (!dialog.open) {
        document.getElementById('pending-tray-summary').textContent = 'Cargando mesas pendientes…';
        document.getElementById('pending-tray-list').replaceChildren();
        dialog.showModal();
    }
    await renderPendingTray();
}
async function renderPendingTray() {
    const list = document.getElementById('pending-tray-list'), summary = document.getElementById('pending-tray-summary');
    if (!list || !summary) return;
    let drafts;
    try { drafts = offlineOrders.userName() ? await pendingDrafts() : []; }
    catch { summary.textContent = 'El almacenamiento local no está disponible en este dispositivo.'; list.replaceChildren(); return; }
    const syncing = Boolean(offlineOrders.syncing());
    const expiredCount = drafts.filter(offlineOrders.expired).length, activeCount = drafts.length - expiredCount;
    const expiredText = !expiredCount ? '' : expiredCount === 1 ? '1 borrador de un día anterior ya no puede registrarse.'
        : `${expiredCount} borradores de días anteriores ya no pueden registrarse.`;
    summary.textContent = !offlineOrders.userName() ? 'Sesión sin verificar: conéctese para ver sus mesas pendientes.'
        : !drafts.length ? 'No hay mesas pendientes. Todo lo registrado en este dispositivo llegó al servidor.'
        : [activeCount ? `${activeCount === 1 ? '1 mesa' : `${activeCount} mesas`} con trabajo guardado solo en este dispositivo.${syncing ? ' Sincronizando…' : ''}` : '',
            expiredText].filter(Boolean).join(' ');
    const selected = Number(document.getElementById('pos-empresa-select')?.value);
    list.replaceChildren(...drafts.map(draft => {
        const expired = offlineOrders.expired(draft);
        const item = document.createElement('li'); item.className = 'pending-tray-item';
        item.dataset.status = expired ? 'expired' : draft.status || 'local';
        const lines = (draft.snapshot?.cart || []).filter(orderLinePending).length;
        item.innerHTML = `<div class="pending-tray-info"><strong>Mesa ${escapeOrderText(draft.mesa)} · ${escapeOrderText(pendingCompanyName(draft.empresa))}</strong>
            <span>${escapeOrderText(pendingStatusLabel(draft))}</span>
            <small>${escapeOrderText(pendingAge(draft))} · ${lines === 1 ? '1 producto sin registrar en Cocina' : `${lines} productos sin registrar en Cocina`}</small></div>
            <div class="pending-tray-actions"></div>`;
        const actions = item.querySelector('.pending-tray-actions');
        const backup = document.createElement('button'); backup.type = 'button'; backup.textContent = 'Comanda de respaldo';
        backup.disabled = !draft.snapshot?.cart?.length;
        backup.onclick = () => showBackupComanda(draft.empresa, draft.mesa);
        if (expired) {
            // Fase 83: se descarta en un paso; no tiene sentido abrir la mesa para resolver algo que no puede registrarse.
            const discard = document.createElement('button'); discard.type = 'button'; discard.textContent = 'Descartar';
            discard.className = 'pending-tray-discard';
            discard.onclick = () => discardExpiredDraft(draft.empresa, draft.mesa);
            actions.append(backup, discard);
            return item;
        }
        const open = document.createElement('button'); open.type = 'button'; open.textContent = 'Abrir mesa';
        if (Number(draft.empresa) !== selected) { open.disabled = true; open.title = `Seleccione ${pendingCompanyName(draft.empresa)} en el mapa para abrirla`; }
        open.onclick = () => { document.getElementById('pending-tray-dialog').close(); openPOSOrder(draft.mesa, draft.empresa); };
        actions.append(open, backup);
        return item;
    }));
    const retry = document.getElementById('pending-tray-retry');
    if (retry) retry.disabled = !activeCount || syncing;
}
async function retryPendingNow() {
    orderSyncBackoff(false);
    const summary = document.getElementById('pending-tray-summary');
    if (summary) summary.textContent = 'Reintentando con el servidor…';
    const retry = document.getElementById('pending-tray-retry'); if (retry) retry.disabled = true;
    await posConnectivity.check();
    await orderSyncQueued().catch(() => {});
    await renderPendingTray();
}
function orderBackupQuantity(value) { return Number(value).toLocaleString('es-PE', { maximumFractionDigits: 2 }); }
function backupComandaText(draft, prepared) {
    const snapshot = draft.snapshot || {}, cart = snapshot.cart || [];
    const mozo = prepared ? offlineOrders.mozos(prepared, draft.empresa, draft.mesa)?.find(m => String(m.Codemp) === String(snapshot.mozo))?.Nombre : null;
    const time = new Date(draft.since || draft.at || Date.now()).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });
    const out = ['*** COMANDA NO REGISTRADA ***', `Mesa ${draft.mesa} · ${pendingCompanyName(draft.empresa)}`,
        `Mozo: ${mozo || snapshot.mozo || 'sin elegir'}`, ...(snapshot.code ? [`Código: ${snapshot.code}`] : []),
        `Pendiente desde: ${time}`, '------------------------------'];
    const pending = cart.filter(orderLinePending);
    for (const line of pending) {
        const before = line.enviada ? ` (antes ${orderBackupQuantity(line.enviada.cantidad)})` : '';
        out.push(`${orderBackupQuantity(line.cantidad)} x ${line.nombre}${before}`);
        const notes = orderNotes(line); if (notes) out.push(`   - ${notes}`);
    }
    const removed = (draft.server?.items || []).filter(item => item.enviada && !item.anulada && !cart.some(line => line.lineaId === item.lineaId));
    for (const item of removed) out.push(`ANULAR: ${orderBackupQuantity(item.enviada.cantidad ?? item.Cantidad)} x ${String(item.Descripcion || '').trim()}`);
    if (!pending.length && !removed.length) out.push('Sin productos nuevos para Cocina');
    if (offlineOrders.expired(draft)) out.push('------------------------------', `Borrador del ${orderDraftDayLabel(draft)}: no se`, 'registró ni se imprimirá.');
    else out.push('------------------------------', 'Se imprimirá sola al volver la', 'conexión: NO preparar dos veces.');
    return out.join('\n');
}
async function showBackupComanda(empresa, mesa) {
    const draft = await offlineOrders.get(empresa, mesa).catch(() => null);
    if (!draft) return renderPendingTray();
    const prepared = await offlineOrders.prepared(empresa).catch(() => null);
    pendingBackupText = backupComandaText(draft, prepared);
    document.getElementById('pending-backup-text').textContent = pendingBackupText;
    document.getElementById('pending-backup-status').textContent = '';
    document.getElementById('pending-tray-main').hidden = true;
    document.getElementById('pending-tray-backup').hidden = false;
    document.getElementById('pending-backup-text').focus();
}
function hideBackupComanda() {
    const main = document.getElementById('pending-tray-main'), backup = document.getElementById('pending-tray-backup');
    if (main) main.hidden = false;
    if (backup) backup.hidden = true;
}
async function shareBackupComanda() {
    const status = document.getElementById('pending-backup-status');
    try {
        if (navigator.share) { await navigator.share({ title: 'Comanda no registrada', text: pendingBackupText }); status.textContent = 'Comanda compartida.'; return; }
        if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(pendingBackupText); status.textContent = 'Comanda copiada.'; return; }
    } catch (error) { if (error?.name === 'AbortError') return; }
    // HTTP sin portapapeles: se selecciona el texto para copiarlo manualmente.
    const range = document.createRange(); range.selectNodeContents(document.getElementById('pending-backup-text'));
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    status.textContent = 'Texto seleccionado: manténgalo presionado y elija Copiar, o muéstrelo en Cocina.';
}

async function orderSyncOne(draft) {
    const latest = await offlineOrders.get(draft.empresa, draft.mesa);
    if (!latest) return;
    let pending = latest.pending;
    if (!pending && latest.dirty) {
        const snapshot = latest.snapshot;
        if (!snapshot) return;
        // A code-only draft has no commercial order to create yet. Keep it locally.
        if (!snapshot.nroTicket && !latest.server?.pedido?.NroTicket && !snapshot.cart?.length) return;
        const current = await orderRequest(`/api/pos/pedido?mesa=${latest.mesa}&empresa=${latest.empresa}`);
        const expectedNro = snapshot.nroTicket || latest.server?.pedido?.NroTicket || null;
        if ((current.pedido?.NroTicket || null) !== expectedNro ||
            (current.pedido && current.version !== snapshot.version)) {
            const error = new Error('El pedido cambió en otro dispositivo. Revise el borrador local.'); error.status = 409; throw error;
        }
        pending = { clave: newOrderId(), mesa: latest.mesa, empresa: latest.empresa, turno: snapshot.turno,
            fechaNegocio: snapshot.fechaNegocio,
            mozo: snapshot.mozo, nroTicket: expectedNro, version: snapshot.version, codigoPedido: snapshot.code || null,
            operacionId: newOrderId(), items: snapshot.cart.map(i => ({ lineaId: i.lineaId, codPro: i.codPro,
                precioVersion: i.precioVersion, precioDerivadaDe: i.precioDerivadaDe,
                precioManualFinal: i.precioManualFinal ?? null, nombre: i.nombre, precio: i.precioBase ?? i.precio,
                cantidad: i.cantidad, afecto: i.afecto, notasRapidas: i.notasRapidas || [], nota: i.nota || '' })) };
        latest.pending = pending; latest.pendingRevision = latest.revision; latest.status = 'confirming'; await offlineOrders.put(latest);
    }
    if (pending) {
        const saved = await orderRequest('/api/pos/pedido', 'POST', pending);
        if (saved.pedidoEliminado) {
            await offlineOrders.remove(latest.empresa, latest.mesa);
            if (Number(posCurrentTable) === latest.mesa && Number(posCurrentTableEmpresa) === latest.empresa) {
                orderDeletionNotice(saved); orderFinishDeletion();
            }
            return;
        }
        const currentDraft = await offlineOrders.get(latest.empresa, latest.mesa) || latest;
        currentDraft.server = saved; currentDraft.pending = null;
        currentDraft.dirty = currentDraft.revision !== latest.pendingRevision;
        if (currentDraft.snapshot) { currentDraft.snapshot.nroTicket = saved.nroTicket; currentDraft.snapshot.version = saved.version; }
        currentDraft.status = currentDraft.dirty ? 'local' : 'saved'; await offlineOrders.put(currentDraft);
        Object.assign(latest, currentDraft);
        if (Number(posCurrentTable) === latest.mesa && Number(posCurrentTableEmpresa) === latest.empresa &&
            orderGeneration === (latest.activeGeneration ?? orderGeneration)) {
            posCurrentNroTicket = saved.nroTicket; orderAccept(saved); orderDirty = latest.dirty;
            orderOfflinePending = latest.dirty || latest.send; updateCartUI();
        }
    }
    if (latest.dirty) return orderSyncOne(latest);
    if (latest.send) {
        if (!latest.sendAttempt) { latest.sendAttempt = { clave: newOrderId(), version: latest.server.version }; await offlineOrders.put(latest); }
        const sent = await orderRequest(`/api/pos/pedido/${encodeURIComponent(latest.server.nroTicket)}/enviar-cocina`, 'POST',
            { ...latest.sendAttempt, empresa: latest.empresa, fechaNegocio: latest.snapshot?.fechaNegocio, operacionId: newOrderId() });
        const newest = await offlineOrders.get(latest.empresa, latest.mesa) || latest;
        newest.server = sent; newest.send = false; newest.sendAttempt = null;
        newest.status = newest.dirty ? 'local' : 'confirmed';
        if (newest.snapshot) { newest.snapshot.nroTicket = sent.nroTicket; newest.snapshot.version = sent.version; }
        await offlineOrders.put(newest);
        if (Number(posCurrentTable) === latest.mesa && Number(posCurrentTableEmpresa) === latest.empresa) {
            orderAccept(sent); orderConfirmation = 'Envío registrado en Cocina'; orderOfflinePending = newest.dirty; renderOrderStatus();
        }
    }
}
const ownOrderOperations = new Set();
const QUICK_ORDER_NOTES = ['Sin cebolla', 'Término medio', 'Bien cocido', 'Poco picante', 'Sin picante', 'Hielo aparte', 'Helada', 'Sin Helar', 'Sin azúcar', 'Para llevar', 'Servir primero', 'Con salsa aparte'];
const PRINT_DESTINATIONS = ['cocina', 'bebidas', 'barra'];
function printDestinationName(destination) { return destination === 'barra' ? 'Barra' : destination === 'bebidas' ? 'Bebidas' : 'Cocina'; }
function printDestinationEnabled(destination) { return destination === 'barra' ? APP_FEATURES.barPrinterEnabled : APP_FEATURES.printerEnabled; }
function newOrderId() {
    // crypto.randomUUID is unavailable on HTTP LAN origins in some browsers.
    const bytes = crypto.getRandomValues(new Uint8Array(16)); bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
    const h = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
function escapeOrderText(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function orderLinePending(l) {
    if (!l.enviada) return true;
    return l.cantidad !== l.enviada.cantidad || l.nota !== l.enviada.nota || JSON.stringify(l.notasRapidas || []) !== JSON.stringify(l.enviada.notasRapidas || []);
}
function orderNotes(l) { return [...(l.notasRapidas || []), l.nota || ''].filter(Boolean).join(' · '); }
function orderKitchenStatus(lines) {
    const roundQuantity = value => Math.round((value + Number.EPSILON) * 100) / 100;
    const sent = lines.filter(line => line.enviada && !line.anulada);
    if (!sent.length) return 'Sin enviar';
    const totals = new Map();
    for (const line of sent) {
        const state = Number(line.estadoCocina) || 1;
        totals.set(state, roundQuantity((totals.get(state) || 0) + Number(line.cantidad || 0)));
    }
    const single = { 1: 'Enviado a Cocina', 2: 'En preparación', 3: 'Listo en Cocina', 4: 'Producto Entregado' };
    if (totals.size === 1) return single[totals.keys().next().value] || 'Enviado a Cocina';
    const mixed = {
        1: amount => `${amount} enviado${amount === 1 ? '' : 's'}`,
        2: amount => `${amount} en preparación`,
        3: amount => `${amount} listo${amount === 1 ? '' : 's'}`,
        4: amount => `${amount} entregado${amount === 1 ? '' : 's'}`
    };
    return [...totals.entries()].sort(([a], [b]) => a - b).map(([state, amount]) => (mixed[state] || mixed[1])(amount)).join(' · ');
}
function orderKitchenHeadline(lines) {
    const states = lines.filter(line => line.enviada && !line.anulada).map(line => Number(line.estadoCocina) || 1);
    if (!states.length) return 'Sin enviar';
    if (states.every(state => state >= 4)) return 'Producto Entregado';
    if (states.every(state => state >= 3)) return 'Listo en Cocina';
    if (states.every(state => state >= 2)) return 'En preparación';
    return 'Enviado a cocina';
}
function orderOperation() {
    const id = newOrderId(); ownOrderOperations.add(id);
    if (ownOrderOperations.size > 200) ownOrderOperations.delete(ownOrderOperations.values().next().value);
    return id;
}
function isOrderConflict(error) {
    return error.status === 409 && !['COMPANY_CONTEXT_MISMATCH', 'PRICE_CONFIG_CHANGED', 'SHIFT_NOT_ACTIVE'].includes(error.errorCode);
}
async function orderRequest(url, method = 'GET', body) {
    const requestStartedAt = Date.now();
    const bounded = /^\/api\/pos\/pedido(?:$|\/)/.test(url);
    const checkedMutation = method === 'POST' && (/^\/api\/pos\/pedido(?:$|\/[^/]+\/enviar-cocina$)/).test(url);
    const controller = bounded ? new AbortController() : null;
    const timeout = controller ? setTimeout(() => controller.abort(), 8000) : null;
    let res, data;
    try {
        res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {},
            body: body ? JSON.stringify(body) : undefined, signal: controller?.signal });
        posConnectivity.observe(res, requestStartedAt);
        data = await res.json().catch(() => ({ message: 'Respuesta no válida del servidor' }));
    } catch (error) {
        if (!res) posConnectivity.failure(requestStartedAt);
        if (error.name === 'AbortError') throw new Error('Sin respuesta del servidor en 8 segundos. Se verificará el resultado antes de reintentar.');
        throw error;
    } finally { if (timeout) clearTimeout(timeout); }
    if ((checkedMutation || (method === 'GET' && url.startsWith('/api/pos/pedido?'))) && res.ok && data.success !== true)
        throw new Error('Respuesta no válida del servidor. Se verificará el resultado antes de reintentar.');
    if (!res.ok) {
        const reference = data.diagnosticId ? ` Referencia: ${data.diagnosticId}.` : '';
        const e = new Error(`${data.message || 'No se pudo completar la operación'}${reference}`);
        e.status = res.status; e.errorCode = data.errorCode; e.diagnosticId = data.diagnosticId; e.retryable = data.retryable === true;
        if (/^\/api\/pos\/(?:pedido|comanda)/.test(url) && ['INVALID_COMPANY', 'COMPANY_CONTEXT_MISMATCH'].includes(e.errorCode)
            && typeof invalidatePOSCompanyContext === 'function') invalidatePOSCompanyContext(e.message);
        throw e;
    }
    return data;
}
function orderReset() {
    orderSentLines.clear();
    orderMovedTo = null; orderTransferNotices = []; orderTransferContext = null; document.getElementById('order-transfer-dialog')?.close();
    orderSavedPriceIds.clear(); orderPriceConflict = false; document.getElementById('holiday-review-dialog')?.close();
    orderCode = ''; orderCodeRevision++; orderCodeError = '';
    closeProductRemoval(false);
    closeManualPrice(false);
    closePOSEmployeeSearch(false);
    orderVersion = 0; orderSummary = { pendientes: 0, ultimoEnvio: 0, estado: 'Sin enviar' };
    orderDirty = false; orderConflict = false; orderCommercialConflict = false; orderCompanyContextError = false; orderDeleteRetry = false; orderSaveError = ''; orderLoadError = ''; orderNavigationMessage = ''; orderConfirmation = ''; orderPrinting = null; orderPrintings = []; orderSendAttempt = null; orderPendingCancellations = [];
    orderOfflinePending = false; orderOfflineDurable = false;
    orderGeneration++; clearTimeout(posAutoSaveTimer);
}
function orderAccept(data, codeRevision = null, savedGeneration = null) {
    if (!data.pedido || orderMovedTo) return;
    if (codeRevision === orderCodeRevision || (codeRevision === null && !orderDirty)) {
        orderCode = data.pedido.CodigoPedido || ''; orderCodeError = '';
    }
    orderLoadError = ''; orderNavigationMessage = '';
    orderVersion = data.version || 0; orderSummary = data.cocina || orderSummary; orderPrinting = data.impresion || null;
    orderCommercialConflict = data.conciliacionComercial?.status === 'conflict';
    orderConflict = orderCommercialConflict;
    orderSaveError = orderCommercialConflict ? 'El detalle comercial difiere del pedido web. Puede eliminar el pedido o solicitar una conciliación antes de editarlo.' : '';
    orderPrintings = Array.isArray(data.impresiones) ? data.impresiones : (orderPrinting ? [{ ...orderPrinting, destino: 'cocina' }] : []);
    orderTransferNotices = data.avisosTraslado || [];
    orderPendingCancellations = data.cocina?.anulaciones || [];
    orderRememberSent(data);
    if (data.nroTicket) posCurrentNroTicket = data.nroTicket;
    for (const saved of data.items || []) orderSavedPriceIds.add(saved.lineaId);
    for (const l of posCart) {
        const saved = data.items?.find(i => i.lineaId === l.lineaId);
        if (saved) {
            orderSavedPriceIds.add(l.lineaId); l.precioPersistido = true; delete l.precioDerivadaDe; l.precioOrigen = saved.precioOrigen || null; l.precioVersion = saved.precioVersion;
            l.nombre = saved.Descripcion; l.precioBase = Number(saved.Precio); l.afecto = saved.Afecto;
            // A response to an earlier save must not replace a newer local adjustment.
            if (savedGeneration === null || savedGeneration === orderGeneration) l.precioManualFinal = saved.precioManualFinal ?? null;
            l.precio = precioFinalUnitario(l.precioBase, l.afecto, l.precioManualFinal);
            l.enviada = saved.enviada; l.pendienteId = saved.pendienteId; l.estadoCocina = saved.estadoCocina; l.pendienteEnvio = saved.pendienteEnvio;
        }
    }
    renderOrderStatus();
}
function orderFinishDeletion() {
    if (posCurrentTableEmpresa && posCurrentTable) offlineOrders.remove(posCurrentTableEmpresa, posCurrentTable).catch(() => {});
    orderSavedPriceIds.clear(); orderPriceConflict = false; document.getElementById('holiday-review-dialog')?.close();
    orderCode = ''; orderCodeRevision++; orderCodeError = '';
    closeProductRemoval(false);
    closeManualPrice(false);
    closePOSEmployeeSearch(false);
    clearTimeout(posAutoSaveTimer);
    orderDirty = false; orderConflict = false; orderCommercialConflict = false; orderDeleteRetry = false; orderSaveError = ''; orderLoadError = ''; orderNavigationMessage = ''; orderConfirmation = ''; orderPrinting = null; orderPrintings = [];
    orderCompanyContextError = false; orderVersion = 0; orderSummary = { pendientes: 0, ultimoEnvio: 0, estado: 'Sin enviar' };
    orderPendingCancellations = []; orderSentLines.clear();
    posCurrentNroTicket = null; posCart = []; posIsReadOnly = false;
    updateCartUI(); showView('pos-tables'); closeCartSheet(); loadPOSTables();
}
function orderPayload() {
    normalizePriceReferences();
    if (posWaiterLoading || posWaiterError) {
        orderSaveError = posWaiterError || 'Espere a que termine la carga del mesero.';
        renderOrderStatus();
        throw new Error(orderSaveError);
    }
    const company = normalizePOSCompany(posCurrentTableEmpresa);
    if (!company) {
        invalidatePOSCompanyContext();
        throw new Error('La empresa del pedido no es válida. El carrito se conservó para reintentar.');
    }
    return {
        codigoPedido: orderCodeEligible() ? orderCode.trim() || null : null,
        mesa: posCurrentTable, empresa: company, turno: getTurnoValue(company, posCurrentTurnoLabel),
        mozo: document.getElementById('pos-mojo-select').value || null, nroTicket: posCurrentNroTicket,
        version: orderVersion, fechaNegocio: offlineOrders.limaDate(),
        operacionId: orderOperation(), items: posCart.map(i => ({
            lineaId: i.lineaId, codPro: i.codPro, precioVersion: i.precioVersion, precioDerivadaDe: i.precioDerivadaDe,
            precioManualFinal: i.precioManualFinal ?? null,
            nombre: i.nombre, precio: i.precioBase ?? i.precio, cantidad: i.cantidad, afecto: i.afecto,
            notasRapidas: i.notasRapidas || [], nota: i.nota || ''
        }))
    };
}
function orderSchedule() {
    if (posIsReadOnly || orderBusy || transferMatches(pendingTransfer())) return;
    if (!normalizePOSCompany(posCurrentTableEmpresa)) return invalidatePOSCompanyContext();
    orderDirty = true; orderDeleteRetry = false; orderGeneration++; orderSaveError = ''; orderConfirmation = ''; clearTimeout(posAutoSaveTimer); updateCartUI();
    orderPersistSnapshot().catch(() => {});
    posAutoSaveTimer = setTimeout(() => orderFlush().catch(() => { }), POS_AUTOSAVE_DEBOUNCE_MS);
}
async function orderFlush() {
    clearTimeout(posAutoSaveTimer);
    try { await orderSnapshotPromise; } catch (error) { if (!navigator.onLine) throw error; }
    if (!navigator.onLine) { orderOfflinePending = true; renderOrderStatus(); return; }
    if (offlineOrders.syncing()) await offlineOrders.syncing();
    const queuedDraft = await offlineOrders.get(posCurrentTableEmpresa, posCurrentTable).catch(() => null);
    if (queuedDraft?.send) return orderSyncQueued();
    if (orderSavePromise) { await orderSavePromise; if (orderDirty) return orderFlush(); return; }
    if (transferMatches(pendingTransfer())) throw new Error('Confirme el traslado pendiente antes de guardar.');
    if (orderPriceConflict) throw new Error('Revise los precios actualizados antes de guardar. Su borrador se conserva.');
    if (orderConflict) throw new Error('Revise la versión actual antes de guardar. Su borrador se conserva.');
    if (!posCurrentNroTicket && !posCart.length) {
        orderDirty = false;
        if (queuedDraft?.dirty && !queuedDraft.pending && !queuedDraft.send) {
            queuedDraft.dirty = false;
            await offlineOrders.put(queuedDraft);
        }
        return;
    }
    if (!orderDirty || posIsReadOnly) return;
    if (!validateOrderCode()) throw new Error(orderCodeError);
    let generation = orderGeneration;
    const codeRevision = orderCodeRevision, payload = orderPayload();
    const draft = await offlineOrders.get(posCurrentTableEmpresa, posCurrentTable).catch(() => null);
    if (draft?.pending) { Object.assign(payload, draft.pending); generation = draft.pendingRevision ?? generation; }
    else {
        payload.clave = newOrderId();
        if (draft) { draft.pending = payload; draft.pendingRevision = draft.revision; draft.activeGeneration = generation; await offlineOrders.put(draft); }
    }
    orderSavePromise = (async () => {
        try {
            const data = await orderRequest('/api/pos/pedido', 'POST', payload);
            if (data.pedidoEliminado) { orderDeletionNotice(data); orderFinishDeletion(); return; }
            if (orderMovedTo) throw new Error(`El pedido se trasladó a Mesa ${orderMovedTo}. Su borrador se conserva para revisión.`);
            orderAccept(data, codeRevision, generation); orderDirty = generation !== orderGeneration; orderSaveError = ''; updateCartUI();
            const currentDraft = await offlineOrders.get(posCurrentTableEmpresa, posCurrentTable).catch(() => null);
            if (currentDraft && currentDraft.pending?.clave === payload.clave) {
                currentDraft.pending = null; currentDraft.server = data; currentDraft.dirty = currentDraft.revision !== currentDraft.pendingRevision;
                currentDraft.status = orderDirty ? 'local' : 'saved';
                if (currentDraft.snapshot) { currentDraft.snapshot.nroTicket = data.nroTicket; currentDraft.snapshot.version = data.version; }
                await offlineOrders.put(currentDraft);
            }
            orderOfflinePending = !navigator.onLine || Boolean(currentDraft?.send);
        } catch (e) {
            orderDeleteRetry = false; orderSaveError = e.message;
            if (!e.status || e.status >= 500) { orderOfflinePending = true; orderSaveError = 'Resultado incierto; verificando con el servidor. No se ha confirmado su recepción en Cocina.'; }
            if (e.status && e.status < 500) {
                const rejected = await offlineOrders.get(posCurrentTableEmpresa, posCurrentTable).catch(() => null);
                if (rejected?.pending?.clave === payload.clave) { rejected.pending = null; await offlineOrders.put(rejected); }
                orderOfflinePending = false;
            }
            if (e.errorCode === 'PRICE_CONFIG_CHANGED') await handleHolidayPriceConflict();
            if (e.errorCode === 'SHIFT_NOT_ACTIVE') await handlePOSShiftRejected(e, posCurrentTableEmpresa);
            if (isOrderConflict(e)) orderConflict = true; throw e;
        } finally { orderSavePromise = null; renderOrderStatus(); }
    })();
    await orderSavePromise;
    if (orderDirty) await orderFlush();
}
function renderOrderStatus() {
    const transferButton = document.getElementById('btn-trasladar-mesa');
    if (transferButton) {
        const retry = transferMatches(pendingTransfer());
        setOrderUIProperty(transferButton, 'hidden', !retry && !diningTable(posCurrentTable));
        setOrderUIProperty(transferButton, 'disabled', !navigator.onLine || orderOfflinePending || orderBusy || (!retry && (posIsReadOnly || orderConflict || orderPriceConflict || orderLoadError || orderCompanyContextError || posWaiterLoading || !posCart.length)));
    }
    renderOrderCode();
    setOrderUIProperty(document.getElementById('order-review-prices'), 'hidden', !orderPriceConflict);
    const priceDisabled = !manualPriceEditable();
    document.querySelectorAll('#pos-cart-items button[data-action="price"]').forEach(button => setOrderUIProperty(button, 'disabled', priceDisabled));
    const status = document.getElementById('order-kitchen-status'); if (!status) return;
    setOrderUIProperty(status, 'textContent', orderSaveError.startsWith('Resultado incierto') ? 'Resultado incierto; verificando con el servidor' : orderOfflinePending ? 'Pendiente de conexión; Cocina aún no lo recibió' : orderDirty ? (orderSummary.ultimoEnvio ? 'Cambios pendientes' : 'Sin enviar') : orderSummary.estado);
    const msg = document.getElementById('order-save-message');
    setOrderUIProperty(msg, 'textContent', orderLoadError || orderNavigationMessage || orderSaveError || posWaiterError || (orderSavePromise ? 'Confirmando con el servidor…' : orderOfflinePending ? (orderOfflineDurable ? 'Guardado en este dispositivo; pendiente de sincronizar' : 'Guardando en este dispositivo…') : orderDirty ? 'Cambios por guardar' : orderConfirmation));
    msg.classList.toggle('is-confirmation', !orderLoadError && !orderNavigationMessage && !orderSaveError && !orderSavePromise && !orderDirty && Boolean(orderConfirmation));
    setOrderUIProperty(document.getElementById('order-retry-load'), 'hidden', !orderLoadError && !(posWaiterError && !posMozosList.length));
    const retrySave = document.getElementById('order-retry-save');
    setOrderUIProperty(retrySave, 'hidden', orderPriceConflict || !orderSaveError || orderConflict || Boolean(orderLoadError) || Boolean(orderNavigationMessage));
    setOrderUIProperty(retrySave, 'textContent', orderDeleteRetry ? 'Reintentar eliminación' : 'Reintentar guardado');
    retrySave.onclick = orderDeleteRetry ? () => deleteCurrentOrder({ ask: false }) : () => guardarMesa();
    setOrderUIProperty(document.getElementById('order-review-conflict'), 'hidden', !orderConflict);
    const print = document.getElementById('order-print-status');
    const labels = { en_cola: 'En cola de impresión', procesando: 'Transmitiendo a impresora', enviado: 'Enviado a impresora', error: 'Error de impresión', incierto: 'Impresión incierta: revise el papel antes de reimprimir' };
    const printText = orderPrintings.map(item => {
        const name = printDestinationName(item.destino);
        const state = item.estado || item.Estado, error = item.error || item.Error;
        return `${name}: ${labels[state] || state}${error ? ': ' + error : ''}`;
    }).concat(orderTransferNotices.map(j => `Aviso de traslado · ${printDestinationName(j.Destino)}: ${labels[j.Estado] || j.Estado}${!printDestinationEnabled(j.Destino) && j.Estado === 'en_cola' ? ' (impresora deshabilitada)' : ''}`)).join(' · ');
    setOrderUIProperty(print, 'textContent', printText);
    setOrderUIProperty(document.getElementById('btn-enviar-cocina'), 'disabled', Boolean(posIsReadOnly || posWaiterLoading || posWaiterError || orderBusy || orderConflict || orderPriceConflict || (!orderDirty && !orderSummary.pendientes && !orderSendAttempt)));
    const pay = document.querySelector('.btn-pay-now');
    setOrderUIProperty(pay, 'disabled', !navigator.onLine || orderOfflinePending || posIsReadOnly || posWaiterLoading || Boolean(posWaiterError) || orderBusy || orderConflict || orderPriceConflict || orderDirty || !!orderSummary.pendientes || !posCart.length);
    setOrderUIProperty(document.getElementById('order-envios'), 'disabled', !posCurrentNroTicket || orderBusy);
}
async function orderBeforeOpen(mesa, empresa) {
    if (orderBusy) return false;
    if (typeof isViewVisible === 'function' && isViewVisible('view-pos-order') && posCurrentTable != null &&
        (Number(posCurrentTable) !== Number(mesa) || Number(posCurrentTableEmpresa) !== Number(empresa)) && orderUnsentCancellations().length) {
        orderNavigationMessage = 'Hay anulaciones pendientes. Envíe los cambios a Cocina antes de cambiar de mesa.';
        renderOrderStatus(); alert(orderNavigationMessage); return false;
    }
    if (orderDirty || orderSavePromise) {
        try { await orderFlush(); } catch {
            if (orderOfflineDurable && orderOfflinePending && !orderConflict) return true;
            alert('Hay cambios sin guardar. Reintente o revise el conflicto antes de cambiar de mesa.'); return false;
        }
    }
    return true;
}
async function sendOrderKitchen() {
    if (orderBusy || posIsReadOnly) return;
    if (!validateOrderCode(true)) { document.getElementById('order-code').focus(); return; }
    if (!navigator.onLine) {
        try { await orderPersistSnapshot(true); orderOfflinePending = true; renderOrderStatus(); }
        catch (error) { orderSaveError = error.message; renderOrderStatus(); }
        return;
    }
    orderBusy = true; renderOrderStatus();
    try {
        await orderFlush();
        if (!orderDirty && !orderSummary.pendientes && !orderSendAttempt) return;
        const draft = await offlineOrders.get(posCurrentTableEmpresa, posCurrentTable).catch(() => null);
        const retryKey = `sedim-send:${posCurrentTableEmpresa}:${posCurrentNroTicket}`;
        orderSendAttempt ||= draft?.sendAttempt || JSON.parse(sessionStorage.getItem(retryKey) || 'null') || { clave: newOrderId(), version: orderVersion };
        if (draft) { draft.send = true; draft.sendAttempt = orderSendAttempt; await offlineOrders.put(draft); }
        sessionStorage.setItem(retryKey, JSON.stringify(orderSendAttempt));
        orderConfirmation = 'Confirmando con el servidor…'; renderOrderStatus();
        const data = await orderRequest(`/api/pos/pedido/${encodeURIComponent(posCurrentNroTicket)}/enviar-cocina`, 'POST',
            { ...orderSendAttempt, empresa: posCurrentTableEmpresa,
                fechaNegocio: offlineOrders.limaDate(),
                operacionId: orderOperation() });
        sessionStorage.removeItem(retryKey); orderSendAttempt = null; orderAccept(data);
        if (draft) { draft.send = false; draft.sendAttempt = null; draft.server = data; draft.status = 'confirmed'; await offlineOrders.put(draft); }
        orderConfirmation = `Envío registrado en Cocina${data.envioId ? ` · ${data.envioId.slice(0, 8)}` : ''}.`;
        updateCartUI();
    } catch (e) {
        orderSaveError = e.status && e.status < 500 ? e.message : 'Resultado incierto; verificando con el servidor. No se ha confirmado su recepción en Cocina.';
        if (!e.status || e.status >= 500) {
            orderOfflinePending = true;
            await orderPersistSnapshot(true).catch(() => {});
        }
        if (isOrderConflict(e)) { sessionStorage.removeItem(`sedim-send:${posCurrentTableEmpresa}:${posCurrentNroTicket}`); orderSendAttempt = null; orderConflict = true; }
    }
    finally { orderBusy = false; renderOrderStatus(); }
}
async function orderPay() {
    if (orderBusy || posIsReadOnly || !navigator.onLine || orderOfflinePending) return;
    orderBusy = true; renderOrderStatus();
    try {
        await orderFlush();
        if (orderSummary.pendientes) throw new Error('Envíe los cambios a cocina antes de generar preventa.');
        await orderRequest(`/api/pos/pedido/${encodeURIComponent(posCurrentNroTicket)}/pagar`, 'PUT',
            { empresa: posCurrentTableEmpresa, version: orderVersion, operacionId: orderOperation() });
        posIsReadOnly = true; orderBusy = false; await openPOSOrder(posCurrentTable, posCurrentTableEmpresa);
    } catch (e) { orderSaveError = e.message; if (isOrderConflict(e)) orderConflict = true; }
    finally { orderBusy = false; renderOrderStatus(); }
}
async function deleteCurrentOrder({ ask = true } = {}) {
    if (!navigator.onLine || orderOfflinePending || orderBusy || (posIsReadOnly && !orderCommercialConflict) || !posCurrentNroTicket) return false;
    if (ask && !confirm('Se cancelarán los productos enviados en Cocina, Bebidas o Barra y se liberará la mesa. Revise la impresión en el historial. ¿Continuar?')) return false;
    orderBusy = true; orderDeleteRetry = false;
    try {
        clearTimeout(posAutoSaveTimer);
        if (orderSavePromise) await orderSavePromise;
        const retryKey = `sedim-cancel:${posCurrentTableEmpresa}:${posCurrentNroTicket}`;
        const attempt = JSON.parse(sessionStorage.getItem(retryKey) || 'null') || { clave: newOrderId(), version: orderVersion };
        sessionStorage.setItem(retryKey, JSON.stringify(attempt));
        const data = await orderRequest(`/api/pos/comanda/${encodeURIComponent(posCurrentNroTicket)}?empresa=${posCurrentTableEmpresa}`, 'DELETE',
            { ...attempt, operacionId: orderOperation() });
        sessionStorage.removeItem(retryKey);
        orderDirty = false;
        orderDeletionNotice(data);
        orderBusy = false; orderFinishDeletion();
        return true;
    } catch (e) { orderDeleteRetry = true; orderSaveError = e.message; return false; } finally { orderBusy = false; renderOrderStatus(); }
}
async function orderDelete() { return deleteCurrentOrder({ ask: true }); }
function orderDeletionNotice(data) {
    if (data.envioCancelacionId || data.anulaciones) {
        if (data.envioCancelacionId) {
            try {
                const tracked = JSON.parse(sessionStorage.getItem('sedim-cancellation-prints') || '{}');
                tracked[data.envioCancelacionId.toLowerCase()] = { mesa: posCurrentTable, ticket: posCurrentNroTicket };
                sessionStorage.setItem('sedim-cancellation-prints', JSON.stringify(Object.fromEntries(Object.entries(tracked).slice(-30))));
            } catch {}
        }
        alert('Cancelación registrada y mesa liberada. Revise la impresión de Cocina, Bebidas y Barra en el historial de Cocina; si falla o no hay impresora habilitada, avise al personal y gestione la reimpresión.');
    }
    else alert('Pedido eliminado y mesa liberada.');
}
function warnCancellationPrint(data) {
    if (!['error', 'incierto'].includes(data.estado) || !data.envioId) return;
    try {
        const tracked = JSON.parse(sessionStorage.getItem('sedim-cancellation-prints') || '{}');
        const entry = tracked[String(data.envioId).toLowerCase()];
        if (!entry) return;
        const key = `${data.destino || 'cocina'}:${data.estado}`;
        entry.warned ||= [];
        if (entry.warned.includes(key)) return;
        entry.warned.push(key); sessionStorage.setItem('sedim-cancellation-prints', JSON.stringify(tracked));
        alert(`La impresión de la cancelación de Mesa ${entry.mesa} (${entry.ticket}) tiene estado ${data.estado} en ${data.destino || 'cocina'}. Avise al personal y revise el historial de Cocina antes de reimprimir.`);
    } catch {}
}
async function orderClear() {
    if (!navigator.onLine || orderOfflinePending || orderBusy || (posIsReadOnly && !orderCommercialConflict)) return;
    if (!confirm('¿Cancelar los productos enviados a Cocina, Bebidas o Barra y liberar la mesa? Revise la impresión en el historial de Cocina.')) return;
    if (posCurrentNroTicket) return deleteCurrentOrder({ ask: false });
    posCart = []; orderDirty = false; orderFinishDeletion();
    return true;
}
let noteLineId = null, noteSelection = new Set(), noteReturnFocus;
function openOrderNotes(index) {
    const l = posCart[index]; if (!l || posIsReadOnly || orderBusy || l.pendienteId) return;
    noteLineId = l.lineaId; noteSelection = new Set(l.notasRapidas || []); noteReturnFocus = document.activeElement;
    document.getElementById('order-note-product').textContent = l.nombre;
    document.getElementById('order-note-text').value = l.nota || ''; renderQuickOrderNotes();
    document.getElementById('order-notes-dialog').showModal();
}
function renderQuickOrderNotes() {
    const el = document.getElementById('order-quick-notes'); el.replaceChildren();
    for (const n of QUICK_ORDER_NOTES) {
        const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = (noteSelection.has(n) ? '✓ ' : '+ ') + n;
        btn.setAttribute('aria-pressed', String(noteSelection.has(n)));
        btn.onclick = () => { noteSelection.has(n) ? noteSelection.delete(n) : noteSelection.add(n); renderQuickOrderNotes(); }; el.append(btn);
    }
}
function closeOrderNotes() { document.getElementById('order-notes-dialog').close(); noteReturnFocus?.focus(); }
function saveOrderNotes(clear = false) {
    const l = posCart.find(i => i.lineaId === noteLineId); if (!l || orderBusy || posIsReadOnly || l.pendienteId) return closeOrderNotes();
    l.notasRapidas = clear ? [] : QUICK_ORDER_NOTES.filter(n => noteSelection.has(n));
    l.nota = clear ? '' : document.getElementById('order-note-text').value.trim();
    closeOrderNotes(); updateCartUI(); orderSchedule();
}
function splitOrderLine(index) {
    const l = posCart[index]; if (orderBusy || posIsReadOnly || l.pendienteId || l.enviada) return;
    const amount = Number(prompt(`Cantidad que tendrá instrucciones distintas (menor que ${l.cantidad}):`, '1'));
    if (!Number.isFinite(amount) || amount <= 0 || amount >= l.cantidad || Math.abs(amount * 100 - Math.round(amount * 100)) > 0.00001) return;
    l.cantidad = redondear2(l.cantidad - amount);
    posCart.splice(index + 1, 0, { ...l, lineaId: newOrderId(), precioPersistido: false, precioDerivadaDe: l.lineaId, cantidad: amount, notasRapidas: [...(l.notasRapidas || [])] });
    updateCartUI(); orderSchedule(); openOrderNotes(index + 1);
}
async function showOrderHistory() {
    const historyGeneration = posOrderLoadGeneration, historyTicket = posCurrentNroTicket;
    try {
        const data = await orderRequest(`/api/pos/pedido/${encodeURIComponent(posCurrentNroTicket)}/envios?empresa=${posCurrentTableEmpresa}`);
        const container = document.getElementById('order-history-content'); container.replaceChildren();
        for (const e of data.envios) {
            const section = document.createElement('section'), h = document.createElement('h3'), pre = document.createElement('pre');
            h.textContent = `Envío ${e.Numero}${e.Historico ? ' · Histórico' : ''}`; pre.textContent = e.Documento; section.append(h, pre);
            for (const j of e.trabajos) { const p = document.createElement('p'); p.textContent = `${printDestinationName(j.Destino || 'cocina')}: ${j.Estado} · Intentos: ${j.Intentos}${j.Error ? ' · ' + j.Error : ''}`; section.append(p); }
            for (const destination of PRINT_DESTINATIONS) {
                const destinationEnabled = printDestinationEnabled(destination);
                const jobs = e.trabajos.filter(j => (j.Destino || 'cocina') === destination);
                if (!destinationEnabled || !jobs.length) continue;
                const btn = document.createElement('button'); btn.textContent = `Reimprimir ${printDestinationName(destination)}`; btn.disabled = jobs.some(j => ['en_cola', 'procesando'].includes(j.Estado));
                let attempt = null;
                btn.onclick = async () => {
                    if (!confirm('Revise si el ticket ya salió. Esta acción imprimirá una copia marcada REIMPRESIÓN.')) return;
                    btn.disabled = true;
                    try { attempt ||= newOrderId(); await orderRequest(`/api/pos/pedido/${encodeURIComponent(posCurrentNroTicket)}/envios/${e.Id}/reimprimir`, 'POST', { empresa: posCurrentTableEmpresa, clave: attempt, destino: destination }); await showOrderHistory(); }
                    catch (err) { alert(err.message); btn.disabled = false; }
                };
                section.append(btn);
            }
            container.append(section);
        }
        const history = await orderRequest(`/api/pos/pedido/${encodeURIComponent(posCurrentNroTicket.trim())}/traslados?empresa=${posCurrentTableEmpresa}`);
        for (const transfer of history.traslados || []) {
            const section = document.createElement('section'), h = document.createElement('h3'), pre = document.createElement('pre');
            h.textContent = `Traslado: Mesa ${transfer.Origen} → Mesa ${transfer.Destino}`; pre.textContent = transfer.Documento; section.append(h, pre);
            for (const job of transfer.trabajos) { const p = document.createElement('p'); p.textContent = `${printDestinationName(job.Destino)}: ${job.Estado}${job.Error ? ' · ' + job.Error : ''}`; section.append(p); }
            for (const destination of PRINT_DESTINATIONS) {
                const jobs = transfer.trabajos.filter(j => j.Destino === destination);
                if (!jobs.length) continue;
                const btn = document.createElement('button'); btn.textContent = `Reimprimir aviso · ${printDestinationName(destination)}`;
                btn.disabled = !printDestinationEnabled(destination) || jobs.some(j => ['en_cola','procesando'].includes(j.Estado));
                let attempt = null;
                btn.onclick = async () => {
                    if (!confirm('Revise el papel antes de imprimir una copia marcada REIMPRESIÓN.')) return;
                    btn.disabled = true;
                    try { attempt ||= newOrderId(); await orderRequest(`/api/pos/pedido/${encodeURIComponent(posCurrentNroTicket.trim())}/traslados/${transfer.Id}/reimprimir`, 'POST', { empresa: posCurrentTableEmpresa, clave: attempt, destino: destination }); await showOrderHistory(); }
                    catch (e) { alert(e.message); btn.disabled = false; }
                }; section.append(btn);
            }
            container.append(section);
        }
        if (!container.children.length) container.textContent = 'Todavía no hay envíos ni traslados.';
        if (historyGeneration !== posOrderLoadGeneration || historyTicket !== posCurrentNroTicket || !isViewVisible('view-pos-order')) return;
        const dialog = document.getElementById('order-history-dialog'); if (!dialog.open) dialog.showModal();
    } catch (e) { alert(e.message); }
}
async function reviewOrderConflict() {
    // Preserve the complete draft for explicit comparison. Nothing is overwritten until the user chooses.
    try {
        if (posCurrentNroTicket) await reconcileOrderLocation();
        const data = await orderRequest(`/api/pos/pedido?mesa=${orderMovedTo || posCurrentTable}&empresa=${posCurrentTableEmpresa}`);
        const format = items => items.map(l => `${l.cantidad ?? l.Cantidad} × ${l.nombre ?? l.Descripcion}\n  ${orderNotes(l)}`).join('\n');
        document.getElementById('order-conflict-local').textContent = format(posCart);
        document.getElementById('order-conflict-server').textContent = format(data.items || []);
        document.getElementById('order-conflict-dialog').showModal();
    } catch (e) { alert(e.message); }
}
async function discardOrderDraft() {
    if (!confirm('¿Descartar el borrador local y cargar la versión actual?')) return;
    await offlineOrders.remove(posCurrentTableEmpresa, posCurrentTable);
    document.getElementById('order-conflict-dialog').close(); orderDirty = false; orderConflict = false; orderSaveError = '';
    await openPOSOrder(orderMovedTo || posCurrentTable, posCurrentTableEmpresa);
}
function kitchenCompany() { return Number(document.getElementById('cocina-empresa-select').value); }
async function acknowledgeKitchenLine(nroTicket, lineaId) {
    try { await orderRequest(`/api/cocina/linea/${lineaId}/reconocer`, 'PUT', { empresa: kitchenCompany(), nroTicket }); await loadCocinaPedidos(true); }
    catch (e) { alert(e.message); }
}

if (typeof window !== 'undefined') window.addEventListener('beforeunload', e => { if (orderUnsentCancellations().length || (orderDirty && !orderOfflineDurable) || orderSavePromise || orderBusy) { e.preventDefault(); e.returnValue = ''; } });

if (typeof module !== 'undefined') module.exports = { orderKitchenStatus, orderKitchenHeadline };

/* Fase 59: commercial-only price adjustment; kitchen snapshots stay unchanged. */
let pendingManualPrice = null;
function manualPriceEditable() {
    return orderCodeEligible() && !posIsReadOnly && !orderBusy && !orderConflict && !orderPriceConflict && !orderLoadError && !orderCompanyContextError;
}
function manualPriceFingerprint(lines) {
    return JSON.stringify(lines.map(l => [l.lineaId, l.codPro, l.cantidad, l.precioBase, l.precioManualFinal ?? null,
        l.afecto, l.nota, l.notasRapidas, l.enviada, l.pendienteId]));
}
function restoreManualPriceFocus(pending) {
    if (!pending) return;
    if (pending.trigger?.isConnected) { pending.trigger.focus(); return; }
    const group = [...posCartGroupMembers.entries()].find(([, ids]) => ids.some(id => pending.ids.includes(id)));
    const control = group && document.querySelector(`.cart-item[data-cod="${group[0]}"] button[data-action="price"]`);
    (control || document.getElementById('pos-order-sidebar'))?.focus();
}
function closeManualPrice(restoreFocus = true) {
    const pending = pendingManualPrice;
    pendingManualPrice = null;
    const dialog = document.getElementById('order-price-dialog');
    if (dialog?.open) dialog.close();
    if (restoreFocus) restoreManualPriceFocus(pending);
}
function openManualPrice(ids) {
    if (!manualPriceEditable() || pendingManualPrice) return;
    const lines = posCart.filter(l => ids.includes(l.lineaId));
    if (!lines.length) return;
    pendingManualPrice = { ids: lines.map(l => l.lineaId), fingerprint: manualPriceFingerprint(lines),
        company: posCurrentTableEmpresa, table: posCurrentTable, generation: posOrderLoadGeneration, trigger: document.activeElement };
    const quantity = redondear2(lines.reduce((sum, l) => sum + l.cantidad, 0));
    document.getElementById('order-price-product').textContent = `${lines[0].nombre} · ${quantity} ${quantity === 1 ? 'unidad' : 'unidades'}`;
    document.getElementById('order-price-current').textContent = `Precio actual: S/ ${lines[0].precio.toFixed(2)}`;
    const input = document.getElementById('order-price-input');
    input.value = lines[0].precio.toFixed(2); input.setAttribute('aria-invalid', 'false');
    document.getElementById('order-price-error').textContent = '';
    document.getElementById('order-price-dialog').showModal(); input.focus(); input.select();
}
function applyManualPrice() {
    const pending = pendingManualPrice;
    if (!pending) return;
    const lines = posCart.filter(l => pending.ids.includes(l.lineaId));
    if (!manualPriceEditable() || pending.company !== posCurrentTableEmpresa || pending.table !== posCurrentTable
        || pending.generation !== posOrderLoadGeneration || lines.length !== pending.ids.length
        || pending.fingerprint !== manualPriceFingerprint(lines)) {
        closeManualPrice(); orderNavigationMessage = 'El pedido cambió. Vuelva a seleccionar el producto.'; renderOrderStatus(); return;
    }
    const input = document.getElementById('order-price-input'), text = input.value.trim();
    const value = Number(text.replace(',', '.'));
    if (!/^\d+(?:[.,]\d{1,2})?$/.test(text) || !Number.isFinite(value) || value > 999999999) {
        input.setAttribute('aria-invalid', 'true');
        document.getElementById('order-price-error').textContent = 'Ingrese un precio entre S/0.00 y S/999,999,999.00, con hasta dos decimales.';
        input.focus(); return;
    }
    for (const line of lines) { line.precioManualFinal = value; line.precio = value; }
    closeManualPrice(false); orderSchedule(); restoreManualPriceFocus(pending);
}

/* Fase 64: moving preserves the ticket and the local draft until explicitly resolved. */
let orderTransferContext = null, orderMovedTo = null, orderTransferNotices = [];
const transferStorageKey = 'sedim-transfer-attempt';
function diningTable(value) { return Number.isInteger(Number(value)) && Number(value) > 0 && Number(value) <= 200; }
function pendingTransfer() {
    try { return JSON.parse(sessionStorage.getItem(transferStorageKey) || 'null'); } catch { return null; }
}
function transferMatches(attempt) {
    return attempt && Number(attempt.empresa) === Number(posCurrentTableEmpresa)
        && (Number(attempt.origen) === Number(posCurrentTable) || attempt.nro === posCurrentNroTicket?.trim());
}
function recoverTransferAttempt() {
    const attempt = pendingTransfer();
    if (!transferMatches(attempt)) return;
    orderConflict = true;
    orderSaveError = 'Hay un traslado pendiente de confirmar. Pulse Trasladar mesa para recuperar su resultado.';
    renderOrderStatus();
}
function closeTableTransfer() {
    if (orderBusy) return;
    document.getElementById('order-transfer-dialog').close(); orderTransferContext = null;
    document.getElementById('btn-trasladar-mesa').focus();
}
async function openTableTransfer() {
    if (!navigator.onLine || orderOfflinePending) { alert('Sincronice este pedido antes de trasladarlo.'); return; }
    const retry = pendingTransfer();
    if (retry && !transferMatches(retry)) { alert(`Confirme primero el traslado pendiente de Mesa ${retry.origen}, empresa ${retry.empresa}.`); return; }
    if (orderBusy || (!transferMatches(retry) && (posIsReadOnly || orderConflict || orderPriceConflict || orderLoadError || !posCart.length || !diningTable(posCurrentTable)))) return;
    const dialog = document.getElementById('order-transfer-dialog');
    orderTransferContext = { empresa: posCurrentTableEmpresa, origen: posCurrentTable, generation: posOrderLoadGeneration, tables: [], destino: null,
        attempt: transferMatches(retry) ? retry : null };
    const context = orderTransferContext;
    document.getElementById('order-transfer-search').value = '';
    document.getElementById('order-transfer-message').textContent = '';
    document.getElementById('order-transfer-summary').textContent = '';
    document.getElementById('order-transfer-tables').textContent = 'Cargando mesas…';
    document.getElementById('order-transfer-submit').disabled = true;
    dialog.showModal();
    if (context.attempt) {
        context.origen = context.attempt.origen; context.destino = context.attempt.destino;
        renderTransferTables(); return;
    }
    try {
        const tables = await orderRequest(`/api/pos/tables?empresa=${context.empresa}`);
        if (orderTransferContext !== context || context.generation !== posOrderLoadGeneration) return;
        context.tables = tables.filter(t => Number(t.Empresa) === Number(context.empresa) && Number(t.Estado) === 1 && diningTable(t.Numero) && Number(t.Numero) !== Number(context.origen));
        renderTransferTables();
    } catch (e) { if (orderTransferContext === context) document.getElementById('order-transfer-message').textContent = e.message; }
}
function renderTransferTables() {
    const c = orderTransferContext; if (!c) return;
    const focusedTable = document.activeElement?.dataset.transferTable;
    const container = document.getElementById('order-transfer-tables'); container.replaceChildren();
    const search = document.getElementById('order-transfer-search'); search.disabled = Boolean(c.attempt);
    const term = search.value.trim(), groups = new Map();
    for (const table of c.tables.filter(t => String(t.Numero).includes(term)).sort((a,b) => Number(a.Numero) - Number(b.Numero))) {
        const area = String(table.Ambiente ?? 'Sin ambiente');
        if (!groups.has(area)) {
            const section = document.createElement('section'), heading = document.createElement('h3'), grid = document.createElement('div');
            heading.textContent = `Ambiente ${area}`; grid.className = 'transfer-table-grid'; section.append(heading,grid); container.append(section); groups.set(area, grid);
        }
        const button = document.createElement('button'); button.type = 'button'; button.textContent = `Mesa ${table.Numero}`;
        button.dataset.transferTable = String(table.Numero);
        button.setAttribute('aria-pressed', String(Number(c.destino) === Number(table.Numero)));
        button.onclick = () => { c.destino = Number(table.Numero); renderTransferTables(); }; groups.get(area).append(button);
    }
    if (focusedTable) container.querySelector(`[data-transfer-table="${CSS.escape(focusedTable)}"]`)?.focus();
    if (!container.children.length) container.textContent = c.attempt ? 'Operación enviada. Reintente para confirmar el resultado sin duplicarla.' : 'No hay mesas libres para esta búsqueda.';
    document.getElementById('order-transfer-summary').textContent = c.destino
        ? `Trasladar todo el pedido de Mesa ${c.origen} a Mesa ${c.destino}. Mozo: ${document.getElementById('pos-mojo-name').textContent || '—'}. Comensales: ${document.getElementById('pos-guests').value}. Total: ${document.getElementById('pos-total').textContent}.`
        : 'Seleccione una mesa de destino.';
    document.getElementById('order-transfer-submit').textContent = c.attempt ? 'Confirmar resultado del traslado' : 'Confirmar traslado';
    document.getElementById('order-transfer-submit').disabled = !c.destino || orderBusy;
}
async function submitTableTransfer() {
    const c = orderTransferContext;
    if (!c || !c.destino || orderBusy || c.generation !== posOrderLoadGeneration) return;
    orderBusy = true; renderOrderStatus(); renderTransferTables();
    try {
        if (!c.attempt) {
            await orderFlush();
            if (!posCurrentNroTicket) throw new Error('Guarde un pedido con productos antes de trasladar.');
            c.attempt = { nro: posCurrentNroTicket.trim(), empresa: c.empresa, origen: Number(c.origen), destino: c.destino, version: orderVersion, clave: newOrderId() };
            sessionStorage.setItem(transferStorageKey, JSON.stringify(c.attempt));
        }
        const data = await orderRequest(`/api/pos/pedido/${encodeURIComponent(c.attempt.nro)}/trasladar`, 'POST', { ...c.attempt, operacionId: orderOperation() });
        sessionStorage.removeItem(transferStorageKey);
        if (orderTransferContext !== c || c.generation !== posOrderLoadGeneration) return;
        document.getElementById('order-transfer-dialog').close(); orderTransferContext = null;
        orderBusy = false; orderConflict = false; orderMovedTo = null; orderDirty = false;
        if (data.pedido && Number(data.mesa) === Number(c.destino)) {
            // Keep comensales and UI state: these were already displayed before the move.
            posOrderLoadGeneration++; posOrderAbortController?.abort();
            posCurrentTable = c.destino; document.getElementById('pos-current-table').textContent = c.destino;
            orderAccept(data); updateStateButtons(); updateCartUI();
        } else if (data.mesa != null) {
            const guests = document.getElementById('pos-guests').value;
            await openPOSOrder(data.mesa, c.empresa);
            if (data.version === c.attempt.version + 1 && posCurrentNroTicket?.trim() === c.attempt.nro) document.getElementById('pos-guests').value = guests;
        }
        else { orderSaveError = 'El traslado se realizó y el pedido ya fue cerrado. Regrese al mapa.'; posIsReadOnly = true; updatePOSViewMode(); }
        orderTransferNotices = data.avisos || [];
        orderConfirmation = 'Traslado realizado.'; renderOrderStatus();
        document.getElementById('btn-trasladar-mesa').focus();
    } catch (e) {
        if (c.attempt && e.status && e.status < 500) { sessionStorage.removeItem(transferStorageKey); c.attempt = null; }
        if (c.attempt) { orderConflict = true; orderSaveError = 'Confirme el resultado del traslado antes de seguir editando.'; }
        else if (isOrderConflict(e) && e.errorCode !== 'TRANSFER_DESTINATION_UNAVAILABLE') orderConflict = true;
        document.getElementById('order-transfer-message').textContent = e.message;
    } finally { orderBusy = false; renderOrderStatus(); if (orderTransferContext === c) renderTransferTables(); }
}
async function handleOrderMoved(destination) {
    if (!destination || Number(destination) === Number(posCurrentTable)) return false;
    if (orderDirty || orderSavePromise || orderBusy || document.querySelector('dialog[open]')) {
        if (orderMovedTo !== Number(destination)) orderGeneration++;
        orderMovedTo = Number(destination); orderConflict = true; clearTimeout(posAutoSaveTimer);
        orderSaveError = `El pedido se trasladó a Mesa ${destination}. Su borrador se conserva; revise la versión actual.`;
        renderOrderStatus();
    } else await openPOSOrder(destination, posCurrentTableEmpresa, { preserveUI: true });
    return true;
}
async function reconcileOrderLocation() {
    if (!posCurrentNroTicket) return false;
    const nro = posCurrentNroTicket, empresa = posCurrentTableEmpresa, table = posCurrentTable, generation = posOrderLoadGeneration;
    const data = await orderRequest(`/api/pos/pedido/${encodeURIComponent(nro.trim())}/ubicacion?empresa=${empresa}`);
    if (generation !== posOrderLoadGeneration || nro !== posCurrentNroTicket || Number(table) !== Number(posCurrentTable) || !isViewVisible('view-pos-order')) return true;
    return handleOrderMoved(data.mesa);
}
