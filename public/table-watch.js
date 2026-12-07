/* Fase 85-86: vigilancia de comandas. Reglas puras compartidas por el Mapa de Mesas y las pruebas.
   Principio: sin aviso significa que todo está bien; solo se marca lo que requiere una acción. */
(function(root) {
    const DEFAULT_THRESHOLDS = { colaSegundos: 120, sinEnviarSegundos: 300, sincronizarSegundos: 120 };
    const DESTINATION_LABELS = { cocina: 'Cocina', bebidas: 'Bebidas', barra: 'Barra' };
    const FAILED_STATES = ['error', 'incierto', 'sin_comanda'];
    const QUEUED_STATES = ['en_cola', 'procesando'];

    function destinationLabel(destino) { return DESTINATION_LABELS[destino] || String(destino || 'Cocina'); }
    function joinLabels(destinos) {
        const labels = [...new Set(destinos.map(destinationLabel))];
        return labels.length > 1 ? `${labels.slice(0, -1).join(', ')} y ${labels[labels.length - 1]}` : labels[0] || '';
    }
    function formatElapsed(seconds) {
        const minutes = Math.max(0, Math.floor(Number(seconds) / 60));
        if (minutes < 1) return '<1 min';
        if (minutes < 60) return `${minutes} min`;
        return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
    }
    // A comanda is unresolved when no job for that send+destination was transmitted and nobody confirmed it.
    function failingComanda(comanda, extraSeconds, thresholds) {
        const estado = comanda.estado || 'sin_comanda';
        if (FAILED_STATES.includes(estado)) return true;
        return QUEUED_STATES.includes(estado) && Number(comanda.segundos) + extraSeconds >= thresholds.colaSegundos;
    }
    /* mesa: fila del servidor { comandas:[{envioId,numero,destino,estado,segundos,error}], sinEnviarSegundos }
       draft: borrador local de offline-orders { status, since, dirty, send, pending }
       extraSeconds: tiempo transcurrido desde que llegó la respuesta del servidor. */
    function classifyTableAlert({ mesa = null, draft = null, extraSeconds = 0, now = Date.now(), thresholds = {} } = {}) {
        const limits = { ...DEFAULT_THRESHOLDS, ...thresholds };
        const unsynced = Boolean(draft && (draft.dirty || draft.send || draft.pending));
        if (unsynced && (draft.status === 'blocked' || draft.status === 'expired' || draft.status === 'shift')) {
            return { nivel: 'rojo', motivo: 'no_llego_servidor', texto: 'No llegó al servidor',
                detalle: draft.error || 'El pedido quedó guardado solo en esta tablet. Ábralo para revisarlo.', comandas: [] };
        }
        const failing = (mesa?.comandas || []).filter(c => failingComanda(c, extraSeconds, limits));
        if (failing.length) {
            const queuedOnly = failing.every(c => QUEUED_STATES.includes(c.estado)), areas = joinLabels(failing.map(c => c.destino));
            return { nivel: 'rojo', motivo: queuedOnly ? 'comanda_en_espera' : 'comanda_no_impresa',
                texto: `${queuedOnly ? 'Comanda sin imprimir' : 'Comanda no impresa'} · ${areas}`,
                detalle: queuedOnly ? `La impresora de ${areas} todavía no la imprime.` : `${areas} podría no haber recibido la comanda.`,
                comandas: failing, segundos: Math.max(...failing.map(c => Number(c.segundos) || 0)) + extraSeconds };
        }
        if (unsynced && draft.since && (now - draft.since) / 1000 >= limits.sincronizarSegundos) {
            const seconds = (now - draft.since) / 1000;
            return { nivel: 'ambar', motivo: 'sin_sincronizar', texto: `Sin sincronizar · ${formatElapsed(seconds)}`,
                detalle: draft.send ? 'Se pidió enviar a cocina, pero aún no llegó al servidor.' : 'Hay cambios guardados solo en esta tablet.',
                comandas: [], segundos: seconds };
        }
        const pendingSeconds = mesa?.sinEnviarSegundos == null ? null : Number(mesa.sinEnviarSegundos) + extraSeconds;
        if (pendingSeconds != null && pendingSeconds >= limits.sinEnviarSegundos) {
            return { nivel: 'ambar', motivo: 'sin_enviar', texto: `Sin enviar · ${formatElapsed(pendingSeconds)}`,
                detalle: 'Hay productos guardados que no se enviaron a cocina.', comandas: [], segundos: pendingSeconds };
        }
        return null;
    }
    // Una sola causa (impresora caída) se muestra una vez, no como diez mesas en rojo sin explicación.
    function printerBanner(impresoras = [], extraSeconds = 0) {
        const down = impresoras.filter(p => p.estado === 'caida' || p.estado === 'reintentando');
        if (!down.length) return null;
        const failed = down.some(p => p.estado === 'caida');
        const minutes = formatElapsed(Math.max(...down.map(p => Number(p.segundos) || 0)) + extraSeconds);
        const names = joinLabels(down.map(p => p.destino));
        return { nivel: failed ? 'rojo' : 'ambar',
            texto: failed ? `Impresora de ${names} no responde (hace ${minutes}). Revise que esté encendida y con papel; luego reimprima las comandas marcadas.`
                : `Impresora de ${names} sin respuesta; reintentando automáticamente (hace ${minutes}).` };
    }
    const api = { DEFAULT_THRESHOLDS, classifyTableAlert, printerBanner, formatElapsed, destinationLabel, joinLabels };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.tableWatch = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
