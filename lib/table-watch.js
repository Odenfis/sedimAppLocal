'use strict';
/* Fase 85: vigilancia de comandas por mesa.
   Lectura aditiva: no cambia /api/pos/tables ni el flujo de envío. Si falla, el Mapa de Mesas sigue igual. */
const { employeeCompanyMatchSql } = require('./employee-scope');
const { DEFAULT_THRESHOLDS } = require('../public/table-watch');

const CACHE_TTL_MS = 3000;
const PRINTER_DOWN_WINDOW_MINUTES = 120;
const DESTINATIONS = ['cocina', 'bebidas', 'barra'];
// Module-level so server.js can drop it on every SSE change event (print result, save, send).
const cache = new Map();
function invalidate(empresa) { if (empresa == null) cache.clear(); else cache.delete(String(Number(empresa))); }

function thresholds(env = process.env) {
    const positive = (value, fallback) => Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
    return {
        colaSegundos: positive(env.WATCH_QUEUE_SECONDS, DEFAULT_THRESHOLDS.colaSegundos),
        sinEnviarSegundos: positive(env.WATCH_UNSENT_MINUTES, DEFAULT_THRESHOLDS.sinEnviarSegundos / 60) * 60,
        sincronizarSegundos: DEFAULT_THRESHOLDS.sincronizarSegundos
    };
}

// Shapes the three SQL result sets into one table-indexed payload; pure so it can be tested without SQL.
function buildWatchPayload({ tickets = [], comandas = [], printers = [] }, limits) {
    const byTicket = new Map();
    for (const t of tickets) {
        const nro = String(t.NroTicket).trim();
        const pending = t.SinEnviarSegundos == null ? null : Number(t.SinEnviarSegundos);
        // A pending mark older than the ticket itself belongs to a previous use of that number: ignore it.
        const sinEnviarSegundos = pending != null && pending <= Number(t.AbiertaSegundos) + 60 ? pending : null;
        byTicket.set(nro, { mesa: t.NroMesa == null ? null : Number(t.NroMesa), nroTicket: nro, mozo: t.Mozo == null ? null : String(t.Mozo).trim(),
            mozoNombre: t.MozoNombre ? String(t.MozoNombre).trim() : null,
            usuario: t.Usuario ? String(t.Usuario).trim() : null, estado: Number(t.Estado),
            abiertaSegundos: Math.max(0, Number(t.AbiertaSegundos) || 0), sinEnviarSegundos, comandas: [] });
    }
    for (const c of comandas) {
        const ticket = byTicket.get(String(c.NroTicket).trim());
        if (!ticket) continue;
        ticket.comandas.push({ envioId: String(c.EnvioId).toLowerCase(), numero: Number(c.Numero), destino: c.Destino,
            estado: c.Estado || 'sin_comanda', error: c.Error || null, segundos: Math.max(0, Number(c.Segundos) || 0) });
    }
    const impresoras = printers.map(p => ({ destino: p.Destino,
        estado: p.CaidaSegundos != null ? 'caida' : p.ReintentandoSegundos != null ? 'reintentando' : 'ok',
        segundos: Number(p.CaidaSegundos ?? p.ReintentandoSegundos ?? 0) }));
    return { success: true, umbrales: limits, impresoras, mesas: [...byTicket.values()].filter(t => Number.isInteger(t.mesa)) };
}

function install({ route, query, company, ticketReference, id, fail, printerEnabled, barPrinterEnabled }) {
    const enabledDestinations = () => [...(printerEnabled() ? ['cocina', 'bebidas'] : []), ...(barPrinterEnabled() ? ['barra'] : [])];

    async function load(db, empresa) {
        const cfg = await company(db, empresa);
        const destinos = enabledDestinations();
        const printerQueues = [...(printerEnabled() ? ['cocina'] : []), ...(barPrinterEnabled() ? ['barra'] : [])];
        const result = await query(db, `IF OBJECT_ID('tempdb..#WatchTickets') IS NOT NULL DROP TABLE #WatchTickets;
            IF OBJECT_ID('tempdb..#WatchSends') IS NOT NULL DROP TABLE #WatchSends;
            DECLARE @now DATETIME2=SYSUTCDATETIME();
            DECLARE @limaNow DATETIME2=CAST(@now AT TIME ZONE 'UTC' AT TIME ZONE 'SA Pacific Standard Time' AS DATETIME2);
            SELECT t.NroTicket COLLATE DATABASE_DEFAULT NroTicket,t.NroMesa,t.Mozo,t.Usuario,t.Estado,DATEDIFF(SECOND,t.Fecha,@limaNow) AbiertaSegundos
            INTO #WatchTickets
            FROM Ticket_c t JOIN Pedido_control pc ON pc.NroTicket COLLATE DATABASE_DEFAULT=t.NroTicket COLLATE DATABASE_DEFAULT
            WHERE t.Estado IN(1,2) AND t.NroTicket LIKE @prefix AND pc.Empresa=@empresa;

            SELECT e.Id EnvioId,e.NroTicket COLLATE DATABASE_DEFAULT NroTicket,e.Numero,e.Fecha INTO #WatchSends
            FROM Cocina_envios e JOIN #WatchTickets x ON x.NroTicket=e.NroTicket COLLATE DATABASE_DEFAULT WHERE e.Historico=0;

            SELECT x.NroTicket,x.NroMesa,x.Mozo,x.Usuario,x.Estado,x.AbiertaSegundos,DATEDIFF(SECOND,p.Desde,@now) SinEnviarSegundos,em.Nombre MozoNombre
            FROM #WatchTickets x
            LEFT JOIN Pedido_pendientes p ON p.NroTicket COLLATE DATABASE_DEFAULT=x.NroTicket
            OUTER APPLY (SELECT TOP 1 e.Nombre FROM Empleados e WHERE e.Codemp=x.Mozo AND ${employeeCompanyMatchSql('e.Empresa', '@empresa', 'x.NroMesa')}) em;

            WITH expected AS (
                SELECT DISTINCT s.EnvioId,s.NroTicket,s.Numero,s.Fecha,r.Destino
                FROM #WatchSends s JOIN Cocina_envio_detalles d ON d.EnvioId=s.EnvioId
                JOIN Impresion_linea_destinos r ON r.LineaId=d.LineaId
                WHERE r.Destino IN(SELECT value FROM OPENJSON(@destinos))
            ), jobs AS (
                SELECT j.Id,j.EnvioId,COALESCE(td.Destino,'cocina') Destino,j.Estado,j.Error,j.Fecha
                FROM Impresion_trabajos j JOIN #WatchSends s ON s.EnvioId=j.EnvioId
                LEFT JOIN Impresion_trabajo_destinos td ON td.TrabajoId=j.Id
                UNION ALL
                SELECT j.Id,j.EnvioId,'barra',j.Estado,j.Error,j.Fecha
                FROM Impresion_barra_trabajos j JOIN #WatchSends s ON s.EnvioId=j.EnvioId
            )
            SELECT ex.NroTicket,ex.EnvioId,ex.Numero,ex.Destino,lj.Estado,lj.Error,DATEDIFF(SECOND,COALESCE(lj.Fecha,ex.Fecha),@now) Segundos
            FROM expected ex
            OUTER APPLY (SELECT TOP 1 j.Estado,j.Error,j.Fecha FROM jobs j WHERE j.EnvioId=ex.EnvioId AND j.Destino=ex.Destino ORDER BY j.Fecha DESC,j.Id) lj
            WHERE NOT EXISTS(SELECT 1 FROM jobs j WHERE j.EnvioId=ex.EnvioId AND j.Destino=ex.Destino AND j.Estado='enviado')
              AND NOT EXISTS(SELECT 1 FROM Impresion_avisos_confirmados a WHERE a.EnvioId=ex.EnvioId AND a.Destino=ex.Destino)
            ORDER BY ex.NroTicket,ex.Numero,ex.Destino;

            SELECT q.Destino,
                CASE WHEN last.Estado='error' THEN DATEDIFF(SECOND,last.Actualizado,@now) END CaidaSegundos,
                retrying.Segundos ReintentandoSegundos
            FROM (SELECT value Destino FROM OPENJSON(@queues)) q
            OUTER APPLY (SELECT TOP 1 j.Estado,j.Actualizado FROM (
                    SELECT Estado,Actualizado FROM Impresion_trabajos WHERE q.Destino='cocina'
                    UNION ALL SELECT Estado,Actualizado FROM Impresion_barra_trabajos WHERE q.Destino='barra') j
                WHERE j.Estado IN('enviado','error') AND j.Actualizado>=DATEADD(MINUTE,-@window,@now) ORDER BY j.Actualizado DESC) last
            OUTER APPLY (SELECT DATEDIFF(SECOND,MIN(j.Fecha),@now) Segundos FROM (
                    SELECT Fecha,Estado,Intentos FROM Impresion_trabajos WHERE q.Destino='cocina'
                    UNION ALL SELECT Fecha,Estado,Intentos FROM Impresion_barra_trabajos WHERE q.Destino='barra') j
                WHERE j.Estado='en_cola' AND j.Intentos>0) retrying;
            DROP TABLE #WatchTickets; DROP TABLE #WatchSends;`,
            { empresa: cfg.empresa, prefix: `${cfg.prefix}-%`, destinos: JSON.stringify(destinos.length ? destinos : ['-']),
                queues: JSON.stringify(printerQueues), window: PRINTER_DOWN_WINDOW_MINUTES });
        const [tickets = [], comandas = [], printers = []] = result.recordsets;
        return buildWatchPayload({ tickets, comandas, printers }, thresholds());
    }

    // Many tablets refresh on the same SSE event: share one read per company for a few seconds.
    function cached(db, empresa) {
        const key = String(Number(empresa));
        const hit = cache.get(key);
        if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.promise;
        const promise = load(db, empresa);
        cache.set(key, { at: Date.now(), promise });
        promise.catch(() => cache.delete(key));
        return promise;
    }

    route('get', '/api/pos/tables/vigilancia', async (db, req) => cached(db, req.query.empresa));

    route('post', '/api/pos/pedido/:nro/envios/:envio/confirmar-aviso', async (db, req) => {
        const destino = String(req.body.destino || '').toLowerCase();
        if (!DESTINATIONS.includes(destino)) fail('Destino de impresión inválido');
        const t = await ticketReference(db, req.params.nro, req.body.empresa);
        const envio = id(req.params.envio);
        const found = (await query(db, 'SELECT Id FROM Cocina_envios WHERE Id=@envio AND NroTicket=@nro', { envio, nro: t.NroTicket })).recordset[0];
        if (!found) fail('Envío no encontrado', 404);
        await query(db, `IF NOT EXISTS(SELECT 1 FROM Impresion_avisos_confirmados WHERE EnvioId=@envio AND Destino=@destino)
            INSERT Impresion_avisos_confirmados(EnvioId,Destino,Usuario) VALUES(@envio,@destino,@usuario);`,
            { envio, destino, usuario: req.session.user.usuario });
        invalidate(t.Empresa);
        return { success: true, event: t.NroMesa == null ? null
            : { empresa: t.Empresa, numero: t.NroMesa, nroTicket: t.NroTicket, version: t.Version } };
    });

}

module.exports = { install, invalidate, buildWatchPayload, thresholds };
