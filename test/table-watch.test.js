'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { classifyTableAlert, printerBanner, formatElapsed } = require('../public/table-watch');
const { buildWatchPayload, thresholds } = require('../lib/table-watch');
const { validateMigration } = require('../migrate');

const mesa = (comandas = [], sinEnviarSegundos = null) => ({ mesa: 12, comandas, sinEnviarSegundos });
const NOW = 1_800_000_000_000;

test('mesa sana no muestra aviso', () => {
    assert.equal(classifyTableAlert({ mesa: mesa() }), null);
    assert.equal(classifyTableAlert({ mesa: mesa([], 120) }), null);
    assert.equal(classifyTableAlert({ mesa: mesa([{ destino: 'cocina', estado: 'en_cola', segundos: 30 }]) }), null);
});

test('error, incierto o envío sin trabajo avisan en rojo al instante', () => {
    for (const estado of ['error', 'incierto', 'sin_comanda', null]) {
        const alert = classifyTableAlert({ mesa: mesa([{ envioId: 'e1', destino: 'cocina', estado, segundos: 1 }]) });
        assert.equal(alert.nivel, 'rojo');
        assert.equal(alert.motivo, 'comanda_no_impresa');
        assert.equal(alert.texto, 'Comanda no impresa · Cocina');
    }
});

test('comanda en cola pasa a rojo al superar el umbral, contando el tiempo desde la lectura', () => {
    const queued = mesa([{ destino: 'barra', estado: 'en_cola', segundos: 100 }]);
    assert.equal(classifyTableAlert({ mesa: queued }), null);
    const alert = classifyTableAlert({ mesa: queued, extraSeconds: 25 });
    assert.equal(alert.motivo, 'comanda_en_espera');
    assert.equal(alert.texto, 'Comanda sin imprimir · Barra');
});

test('varios destinos se nombran juntos y sin repetir', () => {
    const alert = classifyTableAlert({ mesa: mesa([{ destino: 'cocina', estado: 'error' }, { destino: 'cocina', estado: 'error' }, { destino: 'barra', estado: 'incierto' }]) });
    assert.equal(alert.texto, 'Comanda no impresa · Cocina y Barra');
    assert.equal(alert.comandas.length, 3);
});

test('productos sin enviar avisan en ámbar a los 5 minutos', () => {
    assert.equal(classifyTableAlert({ mesa: mesa([], 299) }), null);
    const alert = classifyTableAlert({ mesa: mesa([], 360) });
    assert.equal(alert.nivel, 'ambar');
    assert.equal(alert.texto, 'Sin enviar · 6 min');
    assert.equal(classifyTableAlert({ mesa: mesa([], 600), thresholds: { sinEnviarSegundos: 900 } }), null);
});

test('borradores locales: bloqueado o vencido en rojo; pendiente de sincronizar en ámbar', () => {
    for (const status of ['blocked', 'expired', 'shift']) {
        assert.equal(classifyTableAlert({ draft: { dirty: true, status, since: NOW }, now: NOW }).motivo, 'no_llego_servidor');
    }
    assert.equal(classifyTableAlert({ draft: { send: true, since: NOW - 60_000 }, now: NOW }), null);
    const alert = classifyTableAlert({ draft: { send: true, since: NOW - 180_000 }, now: NOW });
    assert.equal(alert.motivo, 'sin_sincronizar');
    assert.match(alert.detalle, /enviar a cocina/);
    assert.equal(classifyTableAlert({ draft: { status: 'blocked', since: NOW } }), null, 'un borrador ya sincronizado no avisa');
});

test('la comanda no impresa tiene prioridad sobre productos sin enviar', () => {
    assert.equal(classifyTableAlert({ mesa: mesa([{ destino: 'cocina', estado: 'error' }], 900) }).motivo, 'comanda_no_impresa');
});

test('banner de impresora: caída en rojo, reintentando en ámbar, sana sin banner', () => {
    assert.equal(printerBanner([{ destino: 'cocina', estado: 'ok' }]), null);
    assert.equal(printerBanner([{ destino: 'cocina', estado: 'reintentando', segundos: 40 }]).nivel, 'ambar');
    const banner = printerBanner([{ destino: 'cocina', estado: 'caida', segundos: 300 }, { destino: 'barra', estado: 'reintentando', segundos: 10 }]);
    assert.equal(banner.nivel, 'rojo');
    assert.match(banner.texto, /Impresora de Cocina y Barra no responde \(hace 5 min\)/);
});

test('formato de tiempo transcurrido', () => {
    assert.equal(formatElapsed(59), '<1 min');
    assert.equal(formatElapsed(23 * 60), '23 min');
    assert.equal(formatElapsed(65 * 60), '1 h 05');
});

test('payload agrupa comandas por ticket e ignora marcas de pendiente de un ticket anterior', () => {
    const payload = buildWatchPayload({
        tickets: [
            { NroTicket: 'T01-000010 ', NroMesa: 12, Mozo: 7, MozoNombre: 'Ana ', Usuario: 'ana', Estado: 1, AbiertaSegundos: 600, SinEnviarSegundos: 400 },
            { NroTicket: 'T01-000011', NroMesa: 14, Mozo: 8, Estado: 1, AbiertaSegundos: 120, SinEnviarSegundos: 9000 },
            { NroTicket: 'T01-000012', NroMesa: null, Estado: 1, AbiertaSegundos: 10 }
        ],
        comandas: [{ NroTicket: 'T01-000010', EnvioId: 'ABC', Numero: 2, Destino: 'cocina', Estado: null, Segundos: 30 }],
        printers: [{ Destino: 'cocina', CaidaSegundos: 90 }, { Destino: 'barra', ReintentandoSegundos: null, CaidaSegundos: null }]
    }, thresholds({}));
    assert.equal(payload.mesas.length, 2);
    const [m12, m14] = payload.mesas;
    assert.equal(m12.nroTicket, 'T01-000010');
    assert.equal(m12.mozoNombre, 'Ana');
    assert.equal(m12.usuario, 'ana');
    assert.equal(m12.sinEnviarSegundos, 400);
    assert.deepEqual(m12.comandas, [{ envioId: 'abc', numero: 2, destino: 'cocina', estado: 'sin_comanda', error: null, segundos: 30 }]);
    assert.equal(m14.sinEnviarSegundos, null);
    assert.deepEqual(payload.impresoras, [{ destino: 'cocina', estado: 'caida', segundos: 90 }, { destino: 'barra', estado: 'ok', segundos: 0 }]);
    assert.deepEqual(payload.umbrales, { colaSegundos: 120, sinEnviarSegundos: 300, sincronizarSegundos: 120 });
});

test('umbrales configurables por entorno con valores seguros por defecto', () => {
    assert.deepEqual(thresholds({ WATCH_QUEUE_SECONDS: '60', WATCH_UNSENT_MINUTES: '10' }), { colaSegundos: 60, sinEnviarSegundos: 600, sincronizarSegundos: 120 });
    assert.deepEqual(thresholds({ WATCH_QUEUE_SECONDS: '-1', WATCH_UNSENT_MINUTES: 'x' }), { colaSegundos: 120, sinEnviarSegundos: 300, sincronizarSegundos: 120 });
});

test('migración de vigilancia es aditiva y cumple la política', () => {
    const source = fs.readFileSync(require.resolve('../migrations/017_table_watch.sql'), 'utf8');
    assert.doesNotThrow(() => validateMigration(source, '017_table_watch.sql'));
    assert.match(source, /CREATE TABLE dbo\.Pedido_pendientes/);
    assert.match(source, /CREATE TABLE dbo\.Impresion_avisos_confirmados/);
    for (const table of ['Ticket_c', 'Mesas', 'Pedido_control', 'Impresion_trabajos']) assert.doesNotMatch(source, new RegExp(`(?:ALTER|CREATE)\\s+TABLE\\s+(?:dbo\\.)?${table}\\b`, 'i'));
});
