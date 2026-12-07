'use strict';
// A destination prints only when it is enabled, has a host and uses the supported transport.
// Shared by the order routes (queue a job) and the print worker (transmit it) so both agree.
function printerConfigured(env, destination) {
    const prefix = destination === 'barra' ? 'BAR_PRINTER_' : 'PRINTER_';
    return String(env[`${prefix}ENABLED`]).toLowerCase() === 'true' && Boolean(env[`${prefix}HOST`])
        && String(env[`${prefix}PROTOCOL`] || '').toLowerCase() === 'escpos_tcp';
}
function printerConfigWarnings(env) {
    const warnings = [];
    for (const [destination, prefix] of [['Cocina', 'PRINTER_'], ['Barra', 'BAR_PRINTER_']]) {
        if (String(env[`${prefix}ENABLED`]).toLowerCase() !== 'true') continue;
        if (!env[`${prefix}HOST`]) warnings.push(`Impresora de ${destination}: ${prefix}ENABLED=true sin ${prefix}HOST; no se crearán comandas.`);
        if (String(env[`${prefix}PROTOCOL`] || '').toLowerCase() !== 'escpos_tcp') warnings.push(`Impresora de ${destination}: ${prefix}PROTOCOL debe ser escpos_tcp; no se crearán comandas.`);
    }
    return warnings;
}
module.exports = { printerConfigured, printerConfigWarnings };
