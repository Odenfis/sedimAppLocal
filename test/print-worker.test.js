'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyFailure, retryDelaySeconds, MAX_ATTEMPTS } = require('../lib/print-worker');
const { printerConfigured, printerConfigWarnings } = require('../lib/print-config');

test('errores antes de transmitir se reintentan espaciados durante unos minutos', () => {
    const before = { beforeTransmission: true };
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) assert.equal(classifyFailure(before, attempt), 'en_cola');
    assert.equal(classifyFailure(before, MAX_ATTEMPTS), 'error');
    const total = Array.from({ length: MAX_ATTEMPTS - 1 }, (_, i) => retryDelaySeconds(i + 1)).reduce((a, b) => a + b, 0);
    assert.ok(total >= 240 && total <= 360, `ventana de reintentos ${total}s`);
    assert.equal(retryDelaySeconds(1), 10);
    assert.equal(retryDelaySeconds(99), 60);
});

test('un fallo durante la transmisión nunca se reintenta solo para no duplicar papel', () => {
    assert.equal(classifyFailure(new Error('reset'), 1), 'incierto');
    assert.equal(classifyFailure({ beforeTransmission: false }, 1), 'incierto');
});

test('la ruta y el worker coinciden: sin protocolo escpos_tcp no se encola comanda', () => {
    const ok = { PRINTER_ENABLED: 'true', PRINTER_HOST: '10.0.0.5', PRINTER_PROTOCOL: 'escpos_tcp' };
    assert.equal(printerConfigured(ok, 'cocina'), true);
    assert.equal(printerConfigured({ ...ok, PRINTER_PROTOCOL: '' }, 'cocina'), false);
    assert.equal(printerConfigured({ ...ok, PRINTER_HOST: '' }, 'cocina'), false);
    assert.equal(printerConfigured(ok, 'barra'), false);
    assert.equal(printerConfigured({ BAR_PRINTER_ENABLED: 'TRUE', BAR_PRINTER_HOST: 'x', BAR_PRINTER_PROTOCOL: 'ESCPOS_TCP' }, 'barra'), true);
});

test('advierte al arrancar si una impresora habilitada no podrá imprimir', () => {
    assert.deepEqual(printerConfigWarnings({ PRINTER_ENABLED: 'false' }), []);
    assert.equal(printerConfigWarnings({ PRINTER_ENABLED: 'true', PRINTER_HOST: 'x', PRINTER_PROTOCOL: 'escpos_tcp' }).length, 0);
    const warnings = printerConfigWarnings({ PRINTER_ENABLED: 'true', PRINTER_HOST: 'x', BAR_PRINTER_ENABLED: 'true' });
    assert.equal(warnings.length, 3);
    assert.match(warnings[0], /PRINTER_PROTOCOL/);
});
