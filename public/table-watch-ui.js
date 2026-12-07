/* Fase 86: vigilancia de comandas en el Mapa de Mesas.
   - Tiempo de mesa en cada tarjeta ocupada; un único chip solo cuando hay algo que resolver.
   - Píldora "Avisos" con acciones en un toque (Reimprimir, Cocina ya lo tiene, Abrir mesa).
   - Banner cuando una impresora no responde (una causa, un aviso).
   - Vibración y tono solo en la tablet del mozo que trabajó la mesa, una vez y un recordatorio.
   Es independiente de la carga de mesas: si el servidor no ofrece vigilancia, el mapa queda como antes. */
const tableWatchUI = (() => {
    const POLL_MS = 30000, STALE_MS = 3 * 60 * 1000, REMIND_MS = 5 * 60 * 1000;
    let data = null, dataCompany = null, receivedAt = 0, inflight = null, refreshTimer = null, ticker = null;
    const notified = new Map(), reprintKeys = new Map(), busy = new Set();

    const selectedCompany = () => Number(document.getElementById('pos-empresa-select')?.value) || null;
    const visible = id => typeof isViewVisible === 'function' && isViewVisible(id);
    const posVisible = () => visible('view-pos-tables') || visible('view-pos-order');
    const elapsed = () => (Date.now() - receivedAt) / 1000;
    const fresh = () => data && dataCompany === selectedCompany() && Date.now() - receivedAt < STALE_MS;
    const escape = value => typeof escapeOrderText === 'function' ? escapeOrderText(value) : String(value ?? '');

    async function refresh() {
        const empresa = selectedCompany();
        if (!empresa || navigator.onLine === false || document.visibilityState === 'hidden') return;
        if (inflight) return inflight;
        inflight = (async () => {
            try {
                const value = document.getElementById('pos-empresa-select').value;
                const response = await fetch(`/api/pos/tables/vigilancia?empresa=${encodeURIComponent(value)}`, { cache: 'no-store' });
                if (!response.ok) return;
                const json = await response.json();
                if (json?.success !== true || selectedCompany() !== empresa) return;
                data = json; dataCompany = empresa; receivedAt = Date.now();
            } catch { /* sin red: se conserva la última lectura hasta que envejezca */ }
        })().finally(() => { inflight = null; });
        await inflight;
        await render();
    }
    function refreshSoon(delay = 400) {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => { refreshTimer = null; refresh(); }, delay);
    }

    async function localDrafts(empresa) {
        try { return (await offlineOrders.list()).filter(d => Number(d.empresa) === empresa && offlineOrders.unsynced(d)); }
        catch { return []; }
    }
    // One entry per table that needs attention, worst first.
    async function collect() {
        const empresa = selectedCompany();
        if (!empresa || typeof tableWatch === 'undefined') return { empresa, rows: new Map(), alerts: [] };
        const rows = new Map(fresh() ? data.mesas.map(m => [Number(m.mesa), m]) : []);
        const drafts = new Map((await localDrafts(empresa)).map(d => [Number(d.mesa), d]));
        const extraSeconds = elapsed(), thresholds = fresh() ? data.umbrales : {};
        const alerts = [];
        for (const mesa of new Set([...rows.keys(), ...drafts.keys()])) {
            const row = rows.get(mesa) || null, draft = drafts.get(mesa) || null;
            const alert = tableWatch.classifyTableAlert({ mesa: row, draft, extraSeconds, thresholds });
            if (alert) alerts.push({ mesa, empresa, row, draft, alert, own: Boolean(draft) || (row?.usuario && row.usuario === offlineOrders.userName()) });
        }
        alerts.sort((a, b) => (a.alert.nivel === b.alert.nivel ? 0 : a.alert.nivel === 'rojo' ? -1 : 1) || (b.alert.segundos || 0) - (a.alert.segundos || 0));
        return { empresa, rows, alerts };
    }

    async function render() {
        const { rows, alerts } = await collect();
        decorateCards(rows, alerts);
        renderPill(alerts);
        renderBanner();
        renderOrderView(rows, alerts);
        notifyOwn(alerts);
        if (document.getElementById('watch-alerts-dialog')?.open) renderDialog(alerts);
    }
    // Pinta con la última lectura y pide una nueva si ya tiene más de 20 s (p. ej., al volver al mapa).
    function decorate() {
        render().catch(() => {});
        if (Date.now() - receivedAt > 20000 || dataCompany !== selectedCompany()) refreshSoon(300);
    }

    function decorateCards(rows, alerts) {
        const grid = document.getElementById('pos-tables-grid');
        if (!grid) return;
        const byTable = new Map(alerts.map(a => [a.mesa, a.alert]));
        const extraSeconds = elapsed();
        grid.querySelectorAll('.pos-table-card[data-table-number]').forEach(card => {
            const mesa = Number(card.dataset.tableNumber), row = rows.get(mesa), alert = byTable.get(mesa);
            let watch = card.querySelector('.pos-table-watch');
            if (!row && !alert) { watch?.remove(); card.classList.remove('has-watch-alert'); delete card.dataset.watchLevel; return; }
            if (!watch) { watch = document.createElement('span'); watch.className = 'pos-table-watch'; card.append(watch); }
            const time = row ? `<span class="pos-table-elapsed" title="Tiempo desde que se abrió la mesa"><i class="far fa-clock" aria-hidden="true"></i> ${escape(tableWatch.formatElapsed(row.abiertaSegundos + extraSeconds))}</span>` : '';
            // "Comanda no impresa · Cocina" se muestra en dos renglones para que el separador no quede suelto.
            const chip = alert ? `<span class="pos-table-alert" data-level="${alert.nivel}"><i class="fas ${alert.nivel === 'rojo' ? 'fa-triangle-exclamation' : 'fa-hourglass-half'}" aria-hidden="true"></i>
                <span class="pos-table-alert-text">${alert.texto.split(' · ').map(part => `<span>${escape(part)}</span>`).join('')}</span></span>` : '';
            watch.innerHTML = time + chip;
            card.classList.toggle('has-watch-alert', Boolean(alert));
            if (alert) card.dataset.watchLevel = alert.nivel; else delete card.dataset.watchLevel;
            const base = card.getAttribute('aria-label')?.split('. Aviso:')[0] || '';
            card.setAttribute('aria-label', alert ? `${base}. Aviso: ${alert.texto}` : base);
        });
    }

    function renderPill(alerts) {
        const pill = document.getElementById('pos-watch-pill');
        if (!pill) return;
        pill.hidden = !alerts.length;
        pill.dataset.level = alerts.some(a => a.alert.nivel === 'rojo') ? 'rojo' : 'ambar';
        pill.querySelector('.pos-watch-count').textContent = alerts.length === 1 ? '1 aviso' : `${alerts.length} avisos`;
    }
    function renderBanner() {
        const banner = document.getElementById('pos-printer-banner');
        if (!banner) return;
        const info = fresh() ? tableWatch.printerBanner(data.impresoras, elapsed()) : null;
        banner.hidden = !info;
        if (info) { banner.dataset.level = info.nivel; banner.querySelector('.pos-printer-banner-text').textContent = info.texto; }
    }
    function renderOrderView(rows, alerts) {
        const timer = document.getElementById('pos-order-timer');
        const sameCompany = Number(posCurrentTableEmpresa) === selectedCompany();
        const row = sameCompany ? rows.get(Number(posCurrentTable)) : null;
        if (timer) {
            timer.textContent = row ? tableWatch.formatElapsed(row.abiertaSegundos + elapsed()) : '—';
            timer.title = row ? 'Tiempo desde que se abrió la mesa' : 'Tiempo de mesa no disponible';
        }
        const button = document.getElementById('order-watch-alert');
        if (!button) return;
        const current = sameCompany ? alerts.find(a => a.mesa === Number(posCurrentTable) && a.alert.comandas.length) : null;
        button.hidden = !current;
        if (current) button.querySelector('span').textContent = `${current.alert.texto}: resolver`;
    }

    function toast(message, onClick) {
        if (typeof notifyWaiter === 'function') notifyWaiter(message, { tone: 'alert', durationMs: 10000, onClick });
    }
    function notifyOwn(alerts) {
        const now = Date.now(), current = new Set();
        for (const entry of alerts.filter(a => a.alert.nivel === 'rojo' && a.own)) {
            const key = `${entry.empresa}:${entry.mesa}:${entry.alert.motivo}:${entry.alert.comandas.map(c => `${c.envioId}/${c.destino}`).join(',')}`;
            current.add(key);
            const seen = notified.get(key);
            if (document.visibilityState !== 'visible') continue;
            if (!seen) { notified.set(key, { at: now, reminded: false }); toast(`Mesa ${entry.mesa}: ${entry.alert.texto}`, openDialog); }
            else if (!seen.reminded && now - seen.at >= REMIND_MS) { seen.reminded = true; toast(`Recordatorio · Mesa ${entry.mesa}: ${entry.alert.texto}`, openDialog); }
        }
        for (const key of notified.keys()) if (!current.has(key)) notified.delete(key);
    }

    async function openDialog() {
        const dialog = document.getElementById('watch-alerts-dialog');
        if (!dialog) return;
        const toastElement = document.getElementById('pos-sync-toast');
        if (toastElement?.dataset.tone === 'alert') toastElement.hidden = true;
        if (!dialog.open) dialog.showModal();
        renderDialog((await collect()).alerts);
        refreshSoon(0);
    }
    function actionButton(label, onClick, { disabled = false, kind = '' } = {}) {
        const button = document.createElement('button');
        button.type = 'button'; button.textContent = label; button.disabled = disabled;
        if (kind) button.className = kind;
        button.onclick = onClick;
        return button;
    }
    function renderDialog(alerts) {
        const list = document.getElementById('watch-alerts-list'), summary = document.getElementById('watch-alerts-summary');
        if (!list || !summary) return;
        summary.textContent = !fresh() && navigator.onLine !== false ? 'Consultando el estado de las comandas…'
            : !alerts.length ? 'Todo en orden: todas las comandas enviadas salieron por la impresora.'
            : 'Revise cada mesa. Reimprima si el papel no salió o confirme si ya avisó en persona.';
        list.replaceChildren(...alerts.map(entry => {
            const item = document.createElement('li');
            item.className = 'watch-alert-item'; item.dataset.level = entry.alert.nivel;
            const waiter = entry.row?.mozoNombre ? ` · ${entry.row.mozoNombre}` : '';
            // Solo las comandas llevan antigüedad aparte; "Sin enviar · 6 min" ya la incluye.
            const age = entry.alert.comandas.length ? ` · hace ${tableWatch.formatElapsed(entry.alert.segundos || 0)}` : '';
            item.innerHTML = `<div class="watch-alert-info"><strong>Mesa ${escape(entry.mesa)}${escape(waiter)}</strong>
                <span>${escape(entry.alert.texto)}${escape(age)}</span><small>${escape(entry.alert.detalle)}</small></div>
                <div class="watch-alert-actions"></div>`;
            const actions = item.querySelector('.watch-alert-actions');
            for (const comanda of entry.alert.comandas) {
                const name = tableWatch.destinationLabel(comanda.destino), key = `${comanda.envioId}:${comanda.destino}`;
                const queued = ['en_cola', 'procesando'].includes(comanda.estado);
                actions.append(actionButton(queued ? `${name}: en cola…` : `Reimprimir ${name} (envío ${comanda.numero})`,
                    () => reprint(entry, comanda), { disabled: queued || busy.has(key), kind: 'watch-alert-primary' }));
                actions.append(actionButton(`${name} ya lo tiene`, () => confirmReceived(entry, comanda), { disabled: busy.has(`ok:${key}`) }));
            }
            if (entry.draft && entry.alert.motivo !== 'sin_enviar' && !entry.alert.comandas.length && typeof openPendingTray === 'function') {
                actions.append(actionButton('Mesas pendientes', () => { closeDialog(); openPendingTray(); }));
            }
            actions.append(actionButton('Abrir mesa', () => { closeDialog(); openPOSOrder(entry.mesa, entry.empresa); }));
            return item;
        }));
    }
    function closeDialog() { document.getElementById('watch-alerts-dialog')?.close(); }
    function reportError(error) {
        const summary = document.getElementById('watch-alerts-summary');
        if (summary) summary.textContent = error.message || 'No se pudo completar la acción. Reintente.';
    }
    async function reprint(entry, comanda) {
        const key = `${comanda.envioId}:${comanda.destino}`, name = tableWatch.destinationLabel(comanda.destino);
        // Un error o una comanda sin trabajo no llegaron a la impresora; "incierto" sí pudo haber salido.
        if (comanda.estado === 'incierto' && !confirm(`La comanda de ${name} pudo haber salido. Revise la impresora antes de continuar: se imprimirá una copia marcada REIMPRESIÓN.`)) return;
        busy.add(key); renderDialog((await collect()).alerts);
        try {
            if (!reprintKeys.has(key)) reprintKeys.set(key, newOrderId());
            await orderRequest(`/api/pos/pedido/${encodeURIComponent(entry.row.nroTicket)}/envios/${comanda.envioId}/reimprimir`, 'POST',
                { empresa: entry.empresa, clave: reprintKeys.get(key), destino: comanda.destino });
            reprintKeys.delete(key);
        } catch (error) { reportError(error); }
        finally { busy.delete(key); }
        await refresh();
    }
    async function confirmReceived(entry, comanda) {
        const name = tableWatch.destinationLabel(comanda.destino);
        if (!confirm(`¿Confirmó en persona que ${name} tiene el pedido de la Mesa ${entry.mesa}? El aviso se quitará en todas las tablets.`)) return;
        const key = `ok:${comanda.envioId}:${comanda.destino}`;
        busy.add(key);
        try {
            await orderRequest(`/api/pos/pedido/${encodeURIComponent(entry.row.nroTicket)}/envios/${comanda.envioId}/confirmar-aviso`, 'POST',
                { empresa: entry.empresa, destino: comanda.destino });
        } catch (error) { reportError(error); }
        finally { busy.delete(key); }
        await refresh();
    }

    function handleEvent(event) {
        if (!['mesa_updated', 'cocina_updated', 'impresion_updated'].includes(event?.type)) return;
        if (event.empresa != null && Number(event.empresa) !== selectedCompany()) return;
        if (posVisible()) refreshSoon();
    }
    function start() {
        if (ticker) return;
        ticker = setInterval(() => {
            if (document.visibilityState !== 'visible' || !posVisible()) return;
            if (Date.now() - receivedAt >= POLL_MS - 2000) refresh(); else decorate();
        }, POLL_MS / 2);
        window.addEventListener('offline-orders-changed', () => { if (posVisible()) decorate(); });
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && posVisible()) refreshSoon(0); });
    }
    function companyChanged() { data = null; dataCompany = null; notified.clear(); decorate(); refreshSoon(0); }
    return { refresh, refreshSoon, decorate, openDialog, handleEvent, start, companyChanged };
})();
if (typeof window !== 'undefined') window.addEventListener('DOMContentLoaded', () => tableWatchUI.start());
