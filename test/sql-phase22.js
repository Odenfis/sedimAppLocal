'use strict';
// Integration harness: unique schema in tempdb, never the configured business database.
// Creates only fixture data; drops its own schema in finally. Does not print credentials.
require('dotenv').config();
const fs = require('fs'), path = require('path'), assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const sql = require('mssql');
const schema = 'phase22_test_' + randomUUID().replaceAll('-', '');
const tables = ['Cocina_visibilidad_operaciones','Cocina_visibilidad','Pedido_guardados','Pedido_traslados','Precios','Precios_feriado_config','Precios_feriado_historial','Ticket_c','Ticket_d','Cocina_pedidos','Cocina_pedidos_legacy','Pedido_control','Pedido_lineas','Pedido_residuos_archivo','Cocina_envios','Cocina_envio_detalles','Cocina_estados','Impresion_trabajos','Pedido_pendientes','Impresion_avisos_confirmados','Impresion_linea_rutas','Impresion_linea_destinos','Impresion_trabajo_destinos','Impresion_barra_trabajos','Cierres_turno','Cierre_turno_archivos','Cierre_turno_operaciones','Web_sessions','Migrations','Mesas','Productos','Lineas','Empleados','Valores','Tablas'];
const names = new RegExp('(?<![#\\w.\\[])\\b(' + tables.join('|') + ')\\b', 'gi');
const dboNames = new RegExp('\\bdbo\\.(' + tables.join('|') + ')\\b', 'gi');
const originalQuery = sql.Request.prototype.query;
const originalInput = sql.Request.prototype.input;
function qualify(text) { return text.replace(dboNames, (_, name) => `[${schema}].[${name}]`).replace(names, name => `[${schema}].[${name}]`).replace(/@Resource='([^']+)'/gi, (_, r) => `@Resource='${schema}:${r}'`); }
async function main() {
    const pool = await new sql.ConnectionPool({ user: process.env.DB_USER, password: process.env.DB_PASS,
        server: process.env.DB_SERVER, database: 'tempdb', connectionTimeout: 5000,
        options: { encrypt: false, trustServerCertificate: true } }).connect();
    await pool.request().query(`CREATE SCHEMA [${schema}]`);
    console.log('SQL integration: fixture schema created in tempdb.');
    sql.Request.prototype.query = function(text, ...args) { return originalQuery.call(this, qualify(text), ...args); };
    sql.Request.prototype.input = function(name, ...args) {
        if (name.toLowerCase() === 'resource') args[args.length - 1] = schema + ':' + args[args.length - 1];
        return originalInput.call(this, name, ...args);
    };
    const dbPath = require.resolve('../db'); require(dbPath); require.cache[dbPath].exports = {
        sql, getConnection: async () => pool, getPrinterConnection: async () => pool, closeConnections: async () => {}
    };
    let passed = 0;
    const suitePrinterEnabled = process.env.PRINTER_ENABLED, suitePrinterHost = process.env.PRINTER_HOST;
    const suitePrinterProtocol = process.env.PRINTER_PROTOCOL, suiteBarProtocol = process.env.BAR_PRINTER_PROTOCOL;
    process.env.PRINTER_ENABLED = 'true'; process.env.PRINTER_HOST = '127.0.0.1';
    // Fase 84: la ruta solo encola comandas si el worker podrá transmitirlas (protocolo escpos_tcp).
    process.env.PRINTER_PROTOCOL = 'escpos_tcp'; process.env.BAR_PRINTER_PROTOCOL = 'escpos_tcp';
    try {
        await pool.request().query(`
            CREATE TABLE Ticket_c(NroTicket CHAR(20) PRIMARY KEY,NroMesa INT NOT NULL,Mozo INT NOT NULL,Total MONEY NOT NULL,Estado INT NOT NULL,
                Fecha SMALLDATETIME,Turno INT,Usuario NVARCHAR(50));
            CREATE TABLE Ticket_d(NroTicket CHAR(20) NOT NULL,Codpro CHAR(10) NOT NULL,Descripcion CHAR(70),Cantidad DECIMAL(9,2) NOT NULL,Precio MONEY NOT NULL,Descuento MONEY,Importe MONEY NOT NULL);
            CREATE TABLE Mesas(Numero INT,Empresa INT,Estado INT);
            CREATE TABLE Tablas(n_codtabla INT,n_numero INT,c_describe VARCHAR(100),conversion DECIMAL(9,2) NULL);
            CREATE TABLE Productos(CodPro CHAR(10),Nombre VARCHAR(70),PventaMa MONEY,Afecto INT,Eliminado BIT,Clinea INT,Tipo INT);
            CREATE TABLE Precios(Codpro CHAR(10) PRIMARY KEY,PreTema1 MONEY,PreTema2 MONEY,PreTema3 MONEY,PreTema4 MONEY,PreTema5 MONEY,PreTema6 MONEY);
            CREATE TABLE Lineas(CodLinea INT,Descripcion VARCHAR(50));
            CREATE TABLE Empleados(Codemp INT,Nombre VARCHAR(50),Empresa INT,Tipo INT,FecCese DATETIME);
            CREATE TABLE Valores(c_valor VARCHAR(20),n_valor DECIMAL(9,2));
            CREATE TABLE Migrations(Id INT IDENTITY PRIMARY KEY,MigrationName NVARCHAR(255),AppliedAt DATETIME DEFAULT GETDATE());
            INSERT Migrations(MigrationName) VALUES('001_create_cocina_pedidos.sql'),('009_beverage_printing.sql');
            INSERT Tablas(n_codtabla,n_numero,c_describe) VALUES(23,1,'T001-000001'),(23,2,'T002-000001'),(23,5,'T005-000001'),(200,2,'Cocinería');
            INSERT Tablas(n_codtabla,n_numero,c_describe,conversion) VALUES(201,1,'Oficina',1),(201,2,'Cocineria',2),(201,4,'Mar Picante 1',2),(201,6,'Inversiones Abruzzo Sac',2);
            INSERT Mesas VALUES(1,2,2),(2,2,1),(3,2,1),(4,2,1),(5,2,1),(6,2,1),(1,4,1);
            INSERT Productos VALUES('02001','Arroz con mariscos',20,1,0,1,3),('02002','Chicha morada',8,1,0,2,1),('02007','Pisco sour',18,1,0,7,3),('04001','Otro producto',30,1,0,1,3);
            INSERT Lineas VALUES(1,'Platos'),(2,'Bebidas'),(7,'Barra'); INSERT Empleados VALUES(1,'José',2,3,NULL),(2,'María',4,3,NULL);
            INSERT Valores VALUES('Igvv',10.5);
            INSERT Ticket_c VALUES('T001-000001',1,1,44.2,1,GETDATE(),1,'Legacy'),('T001-000000',4,1,0,1,GETDATE(),1,'Legacy');
            INSERT Ticket_d VALUES('T001-000001','02001','Arroz con mariscos',2,20,0,44.2);
        `);
        await pool.request().query(fs.readFileSync(path.join(__dirname,'../migrations/001_create_cocina_pedidos.sql'),'utf8'));
        await pool.request().query("INSERT Cocina_pedidos(NroTicket,Codpro,Estado) VALUES('T001-000001','02001',2)");
        await require('../migrate')(); await require('../migrate')();
        const readiness = await require('../lib/schema-readiness').assertOperationalSchema(pool);
        assert.equal(readiness.ready,true);
        assert.equal((await pool.request().query("SELECT COUNT(*) n FROM Migrations WHERE MigrationName='010_repair_beverage_destinations.sql'")).recordset[0].n,1);
        assert.ok((await pool.request().query("SELECT OBJECT_ID('Impresion_linea_destinos','U') id")).recordset[0].id);
        assert.ok((await pool.request().query("SELECT OBJECT_ID('Impresion_trabajo_destinos','U') id")).recordset[0].id);
        const collationRegression = await pool.request().query(`
            CREATE TABLE #Modern(Value VARCHAR(20) COLLATE Modern_Spanish_CI_AS NOT NULL);
            CREATE TABLE #Latin(Value VARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL);
            INSERT #Modern VALUES('T001-000001'); INSERT #Latin VALUES('T001-000001');
            DECLARE @ConflictNumber INT=0;
            BEGIN TRY EXEC sys.sp_executesql N'SELECT COUNT(*) FROM #Modern m JOIN #Latin l ON l.Value=m.Value';
            END TRY BEGIN CATCH SET @ConflictNumber=ERROR_NUMBER(); END CATCH;
            SELECT @ConflictNumber ConflictNumber;
            SELECT COUNT(*) Matches FROM #Modern m JOIN #Latin l
                ON l.Value COLLATE DATABASE_DEFAULT=m.Value COLLATE DATABASE_DEFAULT;`);
        assert.equal(collationRegression.recordsets[0][0].ConflictNumber,468);
        assert.equal(collationRegression.recordsets[1][0].Matches,1);
        passed++; console.log('✓ collation mismatch 468 is reproducible and DATABASE_DEFAULT resolves equality');
        const router = {};
        const app = Object.fromEntries(['get','post','put','delete'].map(method => [method, (url, auth, handler) => { router[method + ' ' + url] = handler; }]));
        const orderEvents = [];
        require('../lib/orders').install(app, () => {}, event => orderEvents.push(event));
        require('../lib/shift-closures').install(app, () => {}, () => {});
        const priceEvents = [];
        require('../lib/holiday-prices').install(app, () => {}, e => priceEvents.push(e));
        async function call(method, url, body = {}, params = {}, query = {}) {
            let status = 200, result;
            await router[method + ' ' + url]({ body, params, query, sessionID: 'sql-test', ip: '127.0.0.1', session: { user: { usuario: 'QA' } } }, { status(code) { status = code; return this; }, json(data) { result = data; } });
            return { status, ...result };
        }
        const get = (mesa = 1) => call('get','/api/pos/pedido',{}, {}, { empresa: 2, mesa });
        const invalidCompany = await call('get','/api/pos/pedido',{}, {}, { empresa: '03', mesa: 1 });
        assert.equal(invalidCompany.status,400); assert.equal(invalidCompany.errorCode,'INVALID_COMPANY');
        const companyMismatch = await call('get','/api/pos/pedido',{}, {}, { empresa: '04', mesa: 2 });
        assert.equal(companyMismatch.status,409); assert.equal(companyMismatch.errorCode,'COMPANY_CONTEXT_MISMATCH');
        passed++; console.log('✓ company context normalizes public codes and rejects invalid or crossed tables without writes');
        const legacy = await get(); assert.equal(legacy.status,200); assert.equal(legacy.cocina.pendientes,1); assert.equal(legacy.items[0].estadoCocina,null);
        const legacyCommercial = (await pool.request().query("SELECT Precio,Importe FROM Ticket_d WHERE NroTicket='T001-000001'")).recordset[0];
        assert.equal(legacyCommercial.Precio,20); assert.equal(legacyCommercial.Importe,44.2);
        assert.equal((await pool.request().query('SELECT COUNT(*) n FROM Impresion_trabajos')).recordset[0].n,0);
        assert.equal((await get(4)).items.length,0);
        passed++; console.log('✓ migration backfill preserves kitchen state, no print jobs, rerun is safe');
        const history = await call('get','/api/pos/pedido/:nro/envios',{}, {nro:'T001-000001'}, {empresa:2});
        assert.deepEqual(history.envios,[]);
        assert.equal((await pool.request().query('SELECT COUNT(*) n FROM Cocina_pedidos_legacy')).recordset[0].n,1);
        const base = { lineaId: randomUUID(), codPro: '02001', nombre: 'Arroz con mariscos', cantidad: 1, precio: 20, afecto: 1, notasRapidas: ['Sin cebolla'], nota: 'Sin sal' };
        const save = (items, version, nro, mesa = 2) => call('post','/api/pos/pedido',{ items, version, nroTicket: nro, mesa, empresa: 2, mozo: 1, turno: 1 });
        const orphanLines = Array.from({ length: 4 }, (_, Orden) => ({ LineaId: randomUUID(), Orden,
            Datos: JSON.stringify({ lineaId: randomUUID(), codPro:'02001', nombre:'Borrador', cantidad:1, precio:20, afecto:1, notasRapidas:[], nota:'' }) }));
        await pool.request().query("INSERT Pedido_control(NroTicket,Empresa,Version,UltimoEnvio) VALUES('T001-000002',2,5,0)");
        for (const line of orphanLines) await pool.request().input('id',line.LineaId).input('orden',line.Orden).input('datos',line.Datos)
            .query("INSERT Pedido_lineas(LineaId,NroTicket,Orden,Datos) VALUES(@id,'T001-000002',@orden,@datos)");
        let saved = await save([base, { ...base, lineaId: randomUUID(), notasRapidas: [], nota: 'Poco picante' }]);
        assert.equal(saved.status,200, JSON.stringify(saved)); assert.equal(saved.nroTicket,'T001-000002'); const nro = saved.nroTicket;
        const residueArchive = (await pool.request().query("SELECT Payload,Hash FROM Pedido_residuos_archivo WHERE NroTicket='T001-000002'")).recordset[0];
        assert.ok(residueArchive); assert.equal(String(residueArchive.Hash).trim().length,64);
        const archivedPayload = JSON.parse(residueArchive.Payload);
        assert.equal(archivedPayload.tables.Pedido_control.Version,5); assert.equal(archivedPayload.tables.Pedido_lineas.length,4);
        assert.equal((await pool.request().query("SELECT COUNT(*) n FROM Pedido_control WHERE NroTicket='T001-000002'")).recordset[0].n,1);
        passed++; console.log('✓ exact table sequence archives and replaces only an unsent orphaned auxiliary draft');
        await pool.request().query("INSERT Pedido_control(NroTicket,Empresa,Version,UltimoEnvio) VALUES('T001-000003',2,1,1)");
        const unsafeRecovery = await save([{ ...base, lineaId: randomUUID() }], undefined, undefined, 3);
        assert.equal(unsafeRecovery.status,409); assert.equal(unsafeRecovery.errorCode,'TICKET_SEQUENCE_CONFLICT');
        assert.equal((await pool.request().query("SELECT RTRIM(c_describe) correlativo FROM Tablas WHERE n_codtabla=23 AND n_numero=1")).recordset[0].correlativo,'T001-000002');
        assert.equal((await pool.request().query("SELECT COUNT(*) n FROM Pedido_control WHERE NroTicket='T001-000003'")).recordset[0].n,1);
        assert.equal((await pool.request().query("SELECT COUNT(*) n FROM Pedido_residuos_archivo WHERE NroTicket='T001-000003'")).recordset[0].n,0);
        await pool.request().query("DELETE FROM Pedido_control WHERE NroTicket='T001-000003'");
        passed++; console.log('✓ sequence recovery rejects auxiliary records with operational activity without advancing Tablas');
        let kds = await call('get','/api/cocina/pedidos',{}, {}, { empresa: 2 }); assert.equal(kds.pedidos.filter(p => p.nroTicket === nro).length,0);
        let payment = await call('put','/api/pos/pedido/:nro/pagar',{ empresa: 2,version:saved.version },{nro}); assert.equal(payment.status,409);
        passed++; console.log('✓ save keeps notes separate and out of kitchen; pre-sale blocked');
        const clave = randomUUID(), body = { empresa:2,version:saved.version,clave };
        await pool.request().query(`CREATE TRIGGER [${schema}].[RejectPrint] ON Impresion_trabajos AFTER INSERT AS THROW 51000,'Injected print queue failure',1;`);
        const failedSend = await call('post','/api/pos/pedido/:nro/enviar-cocina',body,{nro});
        assert.equal(failedSend.status,500); assert.equal((await get(2)).cocina.ultimoEnvio,0);
        assert.equal((await pool.request().query('SELECT COUNT(*) n FROM Impresion_trabajos')).recordset[0].n,0);
        await pool.request().query(`DROP TRIGGER [${schema}].[RejectPrint]`);
        passed++; console.log('✓ failed queue insertion rolls back shipment and kitchen updates atomically');
        const sends = await Promise.all([call('post','/api/pos/pedido/:nro/enviar-cocina',body,{nro}),call('post','/api/pos/pedido/:nro/enviar-cocina',body,{nro})]);
        assert.equal(sends[0].status,200,JSON.stringify(sends[0])); assert.equal(sends[1].status,200); assert.equal(sends[0].envioId,sends[1].envioId);
        assert.equal((await pool.request().query('SELECT COUNT(*) n FROM Impresion_trabajos')).recordset[0].n,1);
        saved = await get(2); assert.equal(saved.cocina.pendientes,0);
        const grouped = (await pool.request().input('nro',nro).query('SELECT * FROM Ticket_d WHERE NroTicket=@nro')).recordset;
        assert.equal(grouped.length,1); assert.equal(grouped[0].Cantidad,2); assert.equal(grouped[0].Precio,22.1); assert.equal(grouped[0].Importe,44.2);
        for (const [count, mesa] of [[10,5],[30,6]]) {
            const many = Array.from({ length: count }, (_, index) => ({ ...base, lineaId: randomUUID(), cantidad: 1,
                notasRapidas: index % 2 ? ['Sin cebolla'] : [], nota: `Línea ${index + 1}` }));
            const bulkSaved = await save(many, undefined, undefined, mesa);
            assert.equal(bulkSaved.status,200,JSON.stringify(bulkSaved)); assert.equal(bulkSaved.items.length,count);
            const bulkSent = await call('post','/api/pos/pedido/:nro/enviar-cocina',
                {empresa:2,version:bulkSaved.version,clave:randomUUID()},{nro:bulkSaved.nroTicket});
            assert.equal(bulkSent.status,200,JSON.stringify(bulkSent)); assert.equal(bulkSent.cocina.pendientes,0);
            const detailCount = (await pool.request().input('nro',bulkSaved.nroTicket).query('SELECT COUNT(*) n FROM Cocina_envio_detalles d JOIN Cocina_envios e ON e.Id=d.EnvioId WHERE e.NroTicket=@nro')).recordset[0].n;
            assert.equal(detailCount,count);
            await call('delete','/api/pos/comanda/:nro',{version:bulkSent.version,clave:randomUUID()},{nro:bulkSaved.nroTicket},{empresa:2});
        }
        passed++; console.log('✓ batch save and send preserve 10-line and 30-line orders');
        const saveKey = randomUUID();
        const recoverBody = { empresa: 2, mesa: 5, mozo: 1, turno: 1, items: [{ ...base, lineaId: randomUUID() }], clave: saveKey };
        const firstSave = await call('post','/api/pos/pedido', recoverBody);
        assert.equal(firstSave.status, 200, JSON.stringify(firstSave));
        const replaySave = await call('post','/api/pos/pedido', recoverBody);
        assert.equal(replaySave.status, 200, JSON.stringify(replaySave));
        assert.equal(replaySave.nroTicket, firstSave.nroTicket);
        assert.equal(replaySave.version, firstSave.version);
        const reused = await call('post','/api/pos/pedido', { ...recoverBody, items: [{ ...base, lineaId: randomUUID() }] });
        assert.equal(reused.status, 409); assert.equal(reused.errorCode, 'SAVE_KEY_REUSED');
        assert.equal((await pool.request().input('clave', saveKey).query('SELECT COUNT(*) n FROM Pedido_guardados WHERE Clave=@clave')).recordset[0].n, 1);
        assert.equal((await get(5)).nroTicket, firstSave.nroTicket);
        await call('delete','/api/pos/comanda/:nro', { version: firstSave.version, clave: randomUUID() }, { nro: firstSave.nroTicket }, { empresa: 2 });
        const staleDraft = await call('post','/api/pos/pedido', { ...recoverBody, clave: randomUUID(), fechaNegocio: '1900-01-01' });
        assert.equal(staleDraft.status, 409); assert.equal(staleDraft.errorCode, 'ORDER_BUSINESS_DATE_CHANGED');
        passed++; console.log('✓ save replay recovers one ticket and rejects key reuse with different content');
        passed++; console.log('✓ duplicate send is idempotent; new commercial rows store final unit Precio and extended Importe');
        const previousBarEnabled = process.env.BAR_PRINTER_ENABLED, previousBarHost = process.env.BAR_PRINTER_HOST;
        try {
            process.env.BAR_PRINTER_ENABLED = 'true'; process.env.BAR_PRINTER_HOST = '192.168.1.180';
            const kitchenLine = { ...base, lineaId: randomUUID(), notasRapidas:[], nota:'Cocina' };
            const beverageLine = { ...base, lineaId: randomUUID(), codPro:'02002', nombre:'Chicha morada', notasRapidas:['Sin azúcar'], nota:'Bebidas' };
            const barLine = { ...base, lineaId: randomUUID(), codPro:'02007', nombre:'Pisco sour', notasRapidas:['Helada'], nota:'Barra' };
            const mixed = await save([kitchenLine,beverageLine,barLine],undefined,undefined,3);
            const mixedSend = await call('post','/api/pos/pedido/:nro/enviar-cocina',
                {empresa:2,version:mixed.version,clave:randomUUID()},{nro:mixed.nroTicket});
            assert.equal(mixedSend.status,200,JSON.stringify(mixedSend));
            assert.deepEqual(mixedSend.impresiones.map(item => item.destino).sort(),['barra','bebidas','cocina']);
            assert.ok(mixedSend.impresion);
            const sharedJobs = (await pool.request().input('envio',mixedSend.envioId).query(`SELECT j.Documento,d.Destino
                FROM Impresion_trabajos j JOIN Impresion_trabajo_destinos d ON d.TrabajoId=j.Id
                WHERE j.EnvioId=@envio ORDER BY j.Fecha,CASE d.Destino WHEN 'cocina' THEN 0 ELSE 1 END`)).recordset;
            assert.deepEqual(sharedJobs.map(j => j.Destino),['cocina','bebidas']);
            const kitchenJob = sharedJobs.find(j => j.Destino === 'cocina');
            const beverageJob = sharedJobs.find(j => j.Destino === 'bebidas');
            const barJob = (await pool.request().input('envio',mixedSend.envioId).query('SELECT Documento FROM Impresion_barra_trabajos WHERE EnvioId=@envio')).recordset[0];
            assert.match(kitchenJob.Documento,/COMANDA DE COCINA/); assert.match(kitchenJob.Documento,/Arroz con mariscos/); assert.doesNotMatch(kitchenJob.Documento,/Chicha morada|Pisco sour/);
            assert.match(beverageJob.Documento,/COMANDA DE BEBIDAS/); assert.match(beverageJob.Documento,/Chicha morada/); assert.doesNotMatch(beverageJob.Documento,/Arroz con mariscos|Pisco sour/);
            assert.match(barJob.Documento,/COMANDA DE BARRA/); assert.match(barJob.Documento,/Pisco sour/); assert.doesNotMatch(barJob.Documento,/Arroz con mariscos|Chicha morada/);
            assert.deepEqual((await pool.request().input('nro',mixed.nroTicket).query(`SELECT d.Destino FROM Impresion_linea_destinos d
                JOIN Pedido_lineas l ON l.LineaId=d.LineaId WHERE l.NroTicket=@nro ORDER BY d.Destino`)).recordset.map(r => r.Destino),['barra','bebidas','cocina']);
            const beverageKds = await call('get','/api/cocina/pedidos',{}, {}, { empresa:2 });
            assert.ok(beverageKds.pedidos.flatMap(p => p.lineas).some(line => line.codPro === '02002'));
            await pool.request().query("UPDATE Productos SET Clinea=1 WHERE CodPro IN('02002','02007')");
            const correctedMixed = await save(mixedSend.items.map(line => ({ ...line,
                nota: line.codPro === '02007' ? 'Barra corregida' : line.codPro === '02002' ? 'Bebida corregida' : line.nota })),mixedSend.version,mixed.nroTicket,3);
            const correctedMixedSend = await call('post','/api/pos/pedido/:nro/enviar-cocina',
                {empresa:2,version:correctedMixed.version,clave:randomUUID()},{nro:mixed.nroTicket});
            assert.equal(correctedMixedSend.status,200,JSON.stringify(correctedMixedSend));
            const frozenBeverageJob = (await pool.request().input('envio',correctedMixedSend.envioId).query(`SELECT j.Documento FROM Impresion_trabajos j
                JOIN Impresion_trabajo_destinos d ON d.TrabajoId=j.Id AND d.Destino='bebidas' WHERE j.EnvioId=@envio`)).recordset[0];
            assert.match(frozenBeverageJob.Documento,/Bebida corregida/);
            const frozenBarJob = (await pool.request().input('envio',correctedMixedSend.envioId).query('SELECT Documento FROM Impresion_barra_trabajos WHERE EnvioId=@envio')).recordset[0];
            assert.match(frozenBarJob.Documento,/Barra corregida/);
            await pool.request().query("UPDATE Productos SET Clinea=2 WHERE CodPro='02002'; UPDATE Productos SET Clinea=7 WHERE CodPro='02007'");
            const beverageReprintBlocked = await call('post','/api/pos/pedido/:nro/envios/:envio/reimprimir',
                {empresa:2,clave:randomUUID(),destino:'bebidas'},{nro:mixed.nroTicket,envio:mixedSend.envioId});
            assert.equal(beverageReprintBlocked.status,409);
            await pool.request().input('envio',mixedSend.envioId).query(`UPDATE j SET Estado='enviado' FROM Impresion_trabajos j
                JOIN Impresion_trabajo_destinos d ON d.TrabajoId=j.Id AND d.Destino='bebidas' WHERE j.EnvioId=@envio`);
            const beverageReprintKey = randomUUID();
            const queuedBeverage = await call('post','/api/pos/pedido/:nro/envios/:envio/reimprimir',
                {empresa:2,clave:beverageReprintKey,destino:'bebidas'},{nro:mixed.nroTicket,envio:mixedSend.envioId});
            const duplicateBeverage = await call('post','/api/pos/pedido/:nro/envios/:envio/reimprimir',
                {empresa:2,clave:beverageReprintKey,destino:'bebidas'},{nro:mixed.nroTicket,envio:mixedSend.envioId});
            assert.equal(queuedBeverage.status,200); assert.equal(queuedBeverage.trabajoId,duplicateBeverage.trabajoId);
            const barReprint = await call('post','/api/pos/pedido/:nro/envios/:envio/reimprimir',
                {empresa:2,clave:randomUUID(),destino:'barra'},{nro:mixed.nroTicket,envio:mixedSend.envioId});
            assert.equal(barReprint.status,409); // el trabajo automático de Barra aún está pendiente
            await pool.request().input('envio',mixedSend.envioId).query("UPDATE Impresion_barra_trabajos SET Estado='enviado' WHERE EnvioId=@envio");
            const reprintKey = randomUUID();
            const queuedBar = await call('post','/api/pos/pedido/:nro/envios/:envio/reimprimir',
                {empresa:2,clave:reprintKey,destino:'barra'},{nro:mixed.nroTicket,envio:mixedSend.envioId});
            const duplicateBar = await call('post','/api/pos/pedido/:nro/envios/:envio/reimprimir',
                {empresa:2,clave:reprintKey,destino:'barra'},{nro:mixed.nroTicket,envio:mixedSend.envioId});
            assert.equal(queuedBar.status,200); assert.equal(queuedBar.trabajoId,duplicateBar.trabajoId);
            const withoutBeverage = await save(correctedMixedSend.items.filter(line => line.codPro !== '02002'),
                correctedMixedSend.version,mixed.nroTicket,3);
            const beverageCancellation = await call('post','/api/pos/pedido/:nro/enviar-cocina',
                {empresa:2,version:withoutBeverage.version,clave:randomUUID()},{nro:mixed.nroTicket});
            const beverageCancellationDoc = (await pool.request().input('envio',beverageCancellation.envioId).query(`SELECT j.Documento
                FROM Impresion_trabajos j JOIN Impresion_trabajo_destinos d ON d.TrabajoId=j.Id AND d.Destino='bebidas'
                WHERE j.EnvioId=@envio`)).recordset[0];
            assert.match(beverageCancellationDoc.Documento,/ANULACIÓN/); assert.match(beverageCancellationDoc.Documento,/Chicha morada/);
            await call('delete','/api/pos/comanda/:nro',{version:beverageCancellation.version,clave:randomUUID()},{nro:mixed.nroTicket},{empresa:2});
            const beverageOnly = await save([{ ...beverageLine, lineaId:randomUUID() }],undefined,undefined,3);
            const beverageOnlySend = await call('post','/api/pos/pedido/:nro/enviar-cocina',
                {empresa:2,version:beverageOnly.version,clave:randomUUID()},{nro:beverageOnly.nroTicket});
            const onlyDestinations = (await pool.request().input('envio',beverageOnlySend.envioId).query(`SELECT d.Destino
                FROM Impresion_trabajos j JOIN Impresion_trabajo_destinos d ON d.TrabajoId=j.Id WHERE j.EnvioId=@envio`)).recordset;
            assert.deepEqual(onlyDestinations.map(row => row.Destino),['bebidas']);
            assert.equal((await pool.request().input('envio',beverageOnlySend.envioId).query('SELECT COUNT(*) n FROM Impresion_barra_trabajos WHERE EnvioId=@envio')).recordset[0].n,0);
            await call('delete','/api/pos/comanda/:nro',{version:beverageOnlySend.version,clave:randomUUID()},{nro:beverageOnly.nroTicket},{empresa:2});
            const all = await save([kitchenLine,beverageLine,barLine].map(line => ({...line,lineaId:randomUUID()})),undefined,undefined,3);
            const allSent = await call('post','/api/pos/pedido/:nro/enviar-cocina',{empresa:2,version:all.version,clave:randomUUID()},{nro:all.nroTicket});
            const extra = await save([...allSent.items,{...kitchenLine,lineaId:randomUUID(),nota:'Nunca enviado'}],allSent.version,all.nroTicket,3);
            await pool.request().query(`CREATE TRIGGER [${schema}].[RejectCancellation] ON Impresion_trabajos AFTER INSERT AS THROW 51000,'Injected cancellation failure',1;`);
            const failedCancel = await call('delete','/api/pos/comanda/:nro',{version:extra.version,clave:randomUUID()},{nro:all.nroTicket},{empresa:2});
            assert.equal(failedCancel.status,500); assert.equal((await get(3)).items.length,4);
            await pool.request().query(`DROP TRIGGER [${schema}].[RejectCancellation]`);
            const allDeleted = await call('delete','/api/pos/comanda/:nro',{version:extra.version,clave:randomUUID()},{nro:all.nroTicket},{empresa:2});
            assert.equal(allDeleted.status,200,JSON.stringify(allDeleted)); assert.equal(allDeleted.anulaciones,3);
            const cancellationDocs = (await pool.request().input('envio',allDeleted.envioCancelacionId).query(`SELECT d.Destino,j.Documento
                FROM Impresion_trabajos j JOIN Impresion_trabajo_destinos d ON d.TrabajoId=j.Id WHERE j.EnvioId=@envio
                UNION ALL SELECT 'barra',Documento FROM Impresion_barra_trabajos WHERE EnvioId=@envio`)).recordset;
            assert.deepEqual(cancellationDocs.map(j=>j.Destino).sort(),['barra','bebidas','cocina']);
            for (const job of cancellationDocs) { assert.match(job.Documento,/ANULACIÓN/); assert.doesNotMatch(job.Documento,/Nunca enviado/); }
            assert.match(cancellationDocs.find(j=>j.Destino==='cocina').Documento,/Arroz con mariscos/);
            assert.match(cancellationDocs.find(j=>j.Destino==='bebidas').Documento,/Chicha morada/);
            assert.match(cancellationDocs.find(j=>j.Destino==='barra').Documento,/Pisco sour/);
            await pool.request().input('envio',allDeleted.envioCancelacionId).query(`UPDATE Impresion_trabajos SET Estado='error' WHERE EnvioId=@envio;
                UPDATE Impresion_barra_trabajos SET Estado='error' WHERE EnvioId=@envio`);
            for (const destino of ['cocina','bebidas','barra']) {
                const retry = await call('post','/api/pos/pedido/:nro/envios/:envio/reimprimir',
                    {empresa:2,clave:randomUUID(),destino},{nro:all.nroTicket,envio:allDeleted.envioCancelacionId});
                assert.equal(retry.status,200,JSON.stringify(retry));
            }
        } finally {
            if(previousBarEnabled===undefined) delete process.env.BAR_PRINTER_ENABLED; else process.env.BAR_PRINTER_ENABLED=previousBarEnabled;
            if(previousBarHost===undefined) delete process.env.BAR_PRINTER_HOST; else process.env.BAR_PRINTER_HOST=previousBarHost;
        }
        passed++; console.log('✓ mixed send splits immutable Cocina/Bebidas/Barra documents and reprints each destination independently');
        const visibilityOrder = await save([{...base,lineaId:randomUUID(),nota:'Visibilidad'}],undefined,undefined,3);
        const visibilitySent = await call('post','/api/pos/pedido/:nro/enviar-cocina',
            {empresa:2,version:visibilityOrder.version,clave:randomUUID()},{nro:visibilityOrder.nroTicket});
        const visibilityLine = visibilitySent.items[0].lineaId;
        const kitchenLine = async () => (await call('get','/api/cocina/pedidos',{}, {}, {empresa:2})).pedidos
            .find(p=>p.nroTicket===visibilityOrder.nroTicket)?.lineas.find(l=>l.lineaId===visibilityLine);
        let shown = await kitchenLine(); assert.ok(shown.revisionEnvio); assert.equal(shown.oculta,false);
        const hide = {empresa:2,accion:'ocultar',clave:randomUUID(),lineas:[{nroTicket:visibilityOrder.nroTicket,lineaId:visibilityLine,revisionEnvio:shown.revisionEnvio}]};
        const eventsBeforeHide = orderEvents.length;
        const hidden = await call('post','/api/cocina/visibilidad',hide); assert.equal(hidden.procesadas,1,JSON.stringify(hidden));
        assert.ok(orderEvents.slice(eventsBeforeHide).some(event => event.type === 'cocina_updated' && event.empresa === 2));
        assert.deepEqual(await call('post','/api/cocina/visibilidad',hide),{status:200,success:true,procesadas:1,omitidas:0,noModificadas:[]});
        assert.equal((await kitchenLine()).oculta,true);
        const closureWithHidden = await require('../lib/shift-closures').preview(pool,
            {empresa:2,turno:1,fechaNegocio:new Date().toLocaleDateString('en-CA',{timeZone:'America/Lima'})});
        assert.ok(closureWithHidden.bloqueos.cocinaPendiente > 0);
        const crossedCompany = await call('post','/api/cocina/visibilidad',{...hide,empresa:4,clave:randomUUID()});
        assert.equal(crossedCompany.procesadas,0); assert.equal(crossedCompany.omitidas,1);
        const editedVisibility = await save(visibilitySent.items.map(l=>({...l,nota:'Cambio posterior'})),visibilitySent.version,visibilityOrder.nroTicket,3);
        const sentVisibility = await call('post','/api/pos/pedido/:nro/enviar-cocina',
            {empresa:2,version:editedVisibility.version,clave:randomUUID()},{nro:visibilityOrder.nroTicket});
        shown = await kitchenLine(); assert.equal(shown.oculta,false); assert.notEqual(shown.revisionEnvio,hide.lineas[0].revisionEnvio);
        const staleHide = await call('post','/api/cocina/visibilidad',{...hide,clave:randomUUID()});
        assert.equal(staleHide.procesadas,0); assert.equal(staleHide.omitidas,1);
        const secondHide = {...hide,clave:randomUUID(),lineas:[{...hide.lineas[0],revisionEnvio:shown.revisionEnvio}]};
        assert.equal((await call('post','/api/cocina/visibilidad',secondHide)).procesadas,1);
        await pool.request().input('nro',visibilityOrder.nroTicket).query(`DELETE Ticket_d WHERE NroTicket=@nro;
            DELETE Ticket_c WHERE NroTicket=@nro; UPDATE Mesas SET Estado=1 WHERE Numero=3 AND Empresa=2`);
        const newTableOrder = await save([{...base,lineaId:randomUUID(),nota:'Nueva mesa'}],undefined,undefined,3);
        const newTableSend = await call('post','/api/pos/pedido/:nro/enviar-cocina',
            {empresa:2,version:newTableOrder.version,clave:randomUUID()},{nro:newTableOrder.nroTicket});
        assert.equal(newTableSend.status,200); assert.notEqual(newTableOrder.nroTicket,visibilityOrder.nroTicket);
        assert.equal((await kitchenLine()).oculta,true);
        const newBoard = await call('get','/api/cocina/pedidos',{}, {}, {empresa:2});
        assert.equal(newBoard.pedidos.find(p=>p.nroTicket===newTableOrder.nroTicket).lineas[0].oculta,false);
        const restored = await call('post','/api/cocina/visibilidad',{...secondHide,accion:'restaurar',clave:randomUUID()});
        assert.equal(restored.procesadas,1); assert.equal((await kitchenLine()).oculta,false);
        const concurrentHides = await Promise.all([call('post','/api/cocina/visibilidad',{...secondHide,clave:randomUUID()}),
            call('post','/api/cocina/visibilidad',{...secondHide,clave:randomUUID()})]);
        assert.deepEqual(concurrentHides.map(result=>result.procesadas).sort(),[0,1]);
        assert.equal((await call('post','/api/cocina/visibilidad',{...secondHide,accion:'restaurar',clave:randomUUID()})).procesadas,1);
        const remainingState = (await pool.request().input('linea',visibilityLine).query('SELECT Estado FROM Cocina_estados WHERE LineaId=@linea')).recordset[0];
        assert.equal(remainingState.Estado,1);
        await call('delete','/api/pos/comanda/:nro',{version:newTableSend.version,clave:randomUUID()},{nro:newTableOrder.nroTicket},{empresa:2});
        passed++; console.log('✓ kitchen visibility is versioned, idempotent and survives external ticket processing and table reuse');
        const lineId = saved.items[0].lineaId;
        const prep = await call('put','/api/cocina/linea',{ empresa:2,nroTicket:nro,lineaId:lineId,estado:2 }); assert.equal(prep.status,200);
        const edits = saved.items.map(l => ({ ...l, precio:l.Precio, nota:l.lineaId===lineId?'Sin azúcar':l.nota }));
        const corrected = await save(edits,saved.version,nro); assert.equal(corrected.status,200,JSON.stringify(corrected));
        const correction = await call('post','/api/pos/pedido/:nro/enviar-cocina',{ empresa:2,version:corrected.version,clave:randomUUID() },{nro}); assert.equal(correction.status,200);
        kds = await call('get','/api/cocina/pedidos',{}, {}, { empresa:2 }); const operative = kds.pedidos.flatMap(p=>p.lineas).find(l=>l.lineaId===lineId);
        assert.ok(operative.correccionPendiente); assert.notEqual(operative.nota,'Sin azúcar');
        const refusedVisibility = await call('post','/api/cocina/visibilidad',{empresa:2,accion:'ocultar',clave:randomUUID(),
            lineas:[{nroTicket:nro,lineaId:lineId,revisionEnvio:operative.revisionEnvio}]});
        assert.equal(refusedVisibility.procesadas,0); assert.equal(refusedVisibility.omitidas,1);
        const blocked = await save(edits.map(l=>({...l,nota:'Otro cambio'})),correction.version,nro); assert.equal(blocked.status,409);
        const blockedCancellation = await call('delete','/api/pos/comanda/:nro',{version:correction.version,clave:randomUUID()},{nro},{empresa:2});
        assert.equal(blockedCancellation.status,409); assert.equal((await get(2)).items.length,2);
        const delivered = await call('put','/api/cocina/ticket/:nro/entregado',{empresa:2},{nro}); assert.equal(delivered.status,409);
        const ack = await call('put','/api/cocina/linea/:linea/reconocer',{empresa:2,nroTicket:nro},{linea:lineId}); assert.equal(ack.status,200);
        kds = await call('get','/api/cocina/pedidos',{}, {}, { empresa:2 }); const recognized = kds.pedidos.flatMap(p=>p.lineas).find(l=>l.lineaId===lineId);
        assert.equal(recognized.nota,'Sin azúcar'); assert.equal(recognized.estado,2); assert.equal(recognized.correccionPendiente,null);
        passed++; console.log('✓ correction requires acknowledgement and preserves preparation state');
        saved = await get(2);
        const stale = await save(edits,saved.version-1,nro); assert.equal(stale.status,409);
        const wrongCompany = await call('post','/api/pos/pedido/:nro/enviar-cocina',{empresa:4,version:saved.version,clave:randomUUID()},{nro}); assert.equal(wrongCompany.status,404);
        passed++; console.log('✓ stale saves and cross-company requests rejected');
        // An invalid product must roll back all prior updates in the same transaction.
        const before = await get(2); const invalid = await save([...edits,{...base,lineaId:randomUUID(),codPro:'02999'}],before.version,nro);
        assert.equal(invalid.status,400); assert.equal((await get(2)).version,before.version);
        passed++; console.log('✓ transaction rollback leaves version and order intact');
        payment = await call('put','/api/pos/pedido/:nro/pagar',{empresa:2,version:before.version},{nro}); assert.equal(payment.status,200);
        let reopened = await get(2); assert.equal(reopened.pedido.Estado,2);
        const reopen = await call('put','/api/pos/pedido/:nro/reabrir',{empresa:2,version:reopened.version},{nro}); assert.equal(reopen.status,200);
        reopened = await get(2); assert.equal(reopened.items.length,2); assert.equal(reopened.items.find(l=>l.lineaId===lineId).estadoCocina,2);
        passed++; console.log('✓ pre-sale/reopen preserves lines, notes, history and progress');
        const cancelKey = randomUUID();
        const deleted = await call('delete','/api/pos/comanda/:nro',{version:reopened.version,clave:cancelKey},{nro},{empresa:2});
        assert.equal(deleted.status,200); assert.equal(deleted.pedidoEliminado,true); assert.equal(deleted.yaEliminado,false);
        const commercialDeleted = (await pool.request().input('nro',nro).query(`SELECT
            (SELECT COUNT(*) FROM Ticket_d WHERE NroTicket=@nro) Detalles,
            (SELECT COUNT(*) FROM Ticket_c WHERE NroTicket=@nro) Cabeceras,
            (SELECT Estado FROM Mesas WHERE Numero=2 AND Empresa=2) MesaEstado,
            (SELECT COUNT(*) FROM Ticket_c WHERE NroTicket=@nro AND Estado=4) EstadoCuatro`)).recordset[0];
        assert.deepEqual(commercialDeleted,{Detalles:0,Cabeceras:0,MesaEstado:1,EstadoCuatro:0});
        const archivedLines = (await pool.request().input('nro',nro).query(`SELECT
            (SELECT COUNT(*) FROM Pedido_lineas WHERE NroTicket=@nro AND Baja=1) Bajas,
            (SELECT COUNT(*) FROM Cocina_estados WHERE NroTicket=@nro AND Anulada=1 AND PendienteId IS NULL) Anuladas,
            (SELECT COUNT(*) FROM Cocina_envios WHERE NroTicket=@nro AND Historico=1) Historicos`)).recordset[0];
        assert.equal(archivedLines.Bajas,2); assert.equal(archivedLines.Anuladas,1); assert.equal(archivedLines.Historicos,3);
        assert.ok(deleted.envioCancelacionId); assert.equal(deleted.anulaciones,2);
        const cancellationAudit = (await pool.request().input('envio',deleted.envioCancelacionId).query(`SELECT
            (SELECT COUNT(*) FROM Cocina_envio_detalles WHERE EnvioId=@envio AND JSON_VALUE(Movimiento,'$.tipo')='ANULACIÓN') Movimientos,
            (SELECT COUNT(*) FROM Impresion_trabajos WHERE EnvioId=@envio AND Documento LIKE '%ANULACIÓN%') Trabajos`)).recordset[0];
        assert.deepEqual(cancellationAudit,{Movimientos:2,Trabajos:1});
        const pendingCancel = await call('get','/api/cocina/pedidos',{}, {}, {empresa:2});
        assert.ok(pendingCancel.pedidos.flatMap(p=>p.lineas).some(l=>l.lineaId===lineId && l.correccionPendiente?.tipo==='ANULACIÓN'));
        const retriedCancel = await call('delete','/api/pos/comanda/:nro',{version:reopened.version,clave:cancelKey},{nro},{empresa:2});
        assert.equal(retriedCancel.status,200); assert.equal(retriedCancel.yaEliminado,true); assert.equal(retriedCancel.envioCancelacionId,deleted.envioCancelacionId);
        assert.equal((await get(2)).pedido,null);
        const audit = (await pool.request().input('nro',nro).query('SELECT COUNT(*) n FROM Cocina_envios WHERE NroTicket=@nro')).recordset[0].n;
        assert.equal(audit,3);
        const day = new Date().toLocaleDateString('en-CA',{timeZone:'America/Lima'});
        const kitchenHistory = await call('get','/api/cocina/historial',{}, {}, {empresa:2,desde:day,hasta:day,estado:'anulado',pagina:1,tamano:20});
        assert.equal(kitchenHistory.status,200); assert.ok(kitchenHistory.envios.some(e => e.nroTicket === nro && e.estadoPedido === 'anulado'));
        passed++; console.log('✓ hard deletion removes commercial ticket, frees table immediately and retains audit without state 4');
        const emptyLine = { ...base, lineaId:randomUUID(), notasRapidas:[], nota:'' };
        const emptyCandidate = await save([emptyLine],undefined,undefined,3);
        await pool.request().input('nro',emptyCandidate.nroTicket).query('UPDATE Ticket_d SET Cantidad=Cantidad+1 WHERE NroTicket=@nro');
        const emptied = await save([],emptyCandidate.version,emptyCandidate.nroTicket,3);
        assert.equal(emptied.status,200); assert.equal(emptied.pedidoEliminado,true); assert.equal(emptied.conciliacionDivergente,true);
        const emptyCounts = (await pool.request().input('nro',emptyCandidate.nroTicket).query(`SELECT
            (SELECT COUNT(*) FROM Ticket_d WHERE NroTicket=@nro) Detalles,
            (SELECT COUNT(*) FROM Ticket_c WHERE NroTicket=@nro) Cabeceras,
            (SELECT Estado FROM Mesas WHERE Numero=3 AND Empresa=2) MesaEstado`)).recordset[0];
        assert.deepEqual(emptyCounts,{Detalles:0,Cabeceras:0,MesaEstado:1});
        passed++; console.log('✓ POST pedido with an empty existing detail deletes safely despite a commercial divergence');
        const previousPrinterEnabled = process.env.PRINTER_ENABLED;
        try {
            process.env.PRINTER_ENABLED = 'false';
            const visualOrder = await save([{ ...base, lineaId:randomUUID(), codPro:'02002', nombre:'Chicha morada', notasRapidas:[], nota:'Solo KDS' }],undefined,undefined,3);
            const visualSend = await call('post','/api/pos/pedido/:nro/enviar-cocina',
                {empresa:2,version:visualOrder.version,clave:randomUUID()},{nro:visualOrder.nroTicket});
            assert.equal(visualSend.status,200,JSON.stringify(visualSend));
            const visualJobs = (await pool.request().input('envio',visualSend.envioId).query('SELECT COUNT(*) n FROM Impresion_trabajos WHERE EnvioId=@envio')).recordset[0].n;
            assert.equal(visualJobs,0);
            const disabledReprint = await call('post','/api/pos/pedido/:nro/envios/:envio/reimprimir',
                {empresa:2,clave:randomUUID(),destino:'bebidas'},{nro:visualOrder.nroTicket,envio:visualSend.envioId});
            assert.equal(disabledReprint.status,503);
            await call('delete','/api/pos/comanda/:nro',{version:visualSend.version,clave:randomUUID()},{nro:visualOrder.nroTicket},{empresa:2});
        } finally {
            if (previousPrinterEnabled === undefined) delete process.env.PRINTER_ENABLED;
            else process.env.PRINTER_ENABLED = previousPrinterEnabled;
        }
        passed++; console.log('✓ KDS funciona sin crear cola y la reimpresión queda deshabilitada en v1');
        await pool.request().query("UPDATE Ticket_d SET Cantidad=3 WHERE NroTicket='T001-000001'");
        const conflictedLegacy = await get();
        assert.equal(conflictedLegacy.status,200); assert.equal(conflictedLegacy.conciliacionComercial.status,'conflict');
        const blockedLegacyWrite = await save(conflictedLegacy.items.map(item => ({ ...item, codPro:item.Codpro, nombre:item.Descripcion,
            cantidad:item.Cantidad, precio:item.Precio })),conflictedLegacy.version,'T001-000001',1);
        assert.equal(blockedLegacyWrite.status,409); assert.equal(blockedLegacyWrite.errorCode,'COMMERCIAL_CONFLICT');
        passed++; console.log('✓ external commercial edits load read-only and remain protected from web writes');
        // Real queue transactions with an injected transport: never opens a printer socket.
        await pool.request().query("UPDATE Impresion_trabajos SET Estado='error'");
        const retryKey = randomUUID();
        const reprint = await call('post','/api/pos/pedido/:nro/envios/:envio/reimprimir',{empresa:2,clave:retryKey},{nro,envio:sends[0].envioId});
        assert.equal(reprint.status,200);
        const repeated = await call('post','/api/pos/pedido/:nro/envios/:envio/reimprimir',{empresa:2,clave:retryKey},{nro,envio:sends[0].envioId});
        assert.equal(reprint.trabajoId,repeated.trabajoId);
        const queuedCopy = (await pool.request().input('job',reprint.trabajoId).query('SELECT * FROM Impresion_trabajos WHERE Id=@job')).recordset[0];
        assert.match(queuedCopy.Documento,/REIMPRESIÓN/);
        const { startPrintWorker } = require('../lib/print-worker');
        const previousEnabled = process.env.PRINTER_ENABLED; process.env.PRINTER_ENABLED = 'true';
        let attempts=0, concurrent=0, maxConcurrent=0;
        const transport = { async send() {
            attempts++; concurrent++; maxConcurrent=Math.max(maxConcurrent,concurrent);
            await new Promise(r=>setTimeout(r,40)); concurrent--;
            if(attempts<3) { const e=new Error('Not connected'); e.beforeTransmission=true; throw e; }
            return {transmitted:true};
        } };
        const stopA=startPrintWorker({transport,intervalMs:25}), stopB=startPrintWorker({transport,intervalMs:25});
        async function waitFor(fn) { const until=Date.now()+10000; while(Date.now()<until) { if(await fn()) return; await new Promise(r=>setTimeout(r,40)); } throw new Error('Queue test timed out'); }
        try {
            await waitFor(async()=> {
                await pool.request().query("UPDATE Impresion_trabajos SET ProximoIntento=SYSUTCDATETIME() WHERE Estado='en_cola'");
                return (await pool.request().input('job',reprint.trabajoId).query('SELECT Estado FROM Impresion_trabajos WHERE Id=@job')).recordset[0].Estado==='enviado';
            });
            assert.equal(attempts,3); assert.equal(maxConcurrent,1);
            await pool.request().input('job',reprint.trabajoId).query("UPDATE Impresion_trabajos SET Estado='procesando',Actualizado=DATEADD(SECOND,-60,SYSUTCDATETIME()) WHERE Id=@job");
            await waitFor(async()=> (await pool.request().input('job',reprint.trabajoId).query('SELECT Estado FROM Impresion_trabajos WHERE Id=@job')).recordset[0].Estado==='incierto');
            assert.equal(attempts,3);
        } finally { stopA();stopB(); if(previousEnabled===undefined) delete process.env.PRINTER_ENABLED; else process.env.PRINTER_ENABLED=previousEnabled; await new Promise(r=>setTimeout(r,100)); }
        passed++; console.log('✓ reprint idempotency, serial workers, retry limit and interrupted-job recovery');

        const setConversion = (empresa, value) => pool.request().input('numero',empresa).input('value',value).query('UPDATE Tablas SET conversion=@value WHERE n_codtabla=201 AND n_numero=@numero');
        await setConversion(2, 1); // Fase 78: Turno 2 activo para Cocineria en este bloque
        const shiftLine = { ...base, lineaId:randomUUID(), notasRapidas:[], nota:'Turno 2' };
        let shiftOrder = await call('post','/api/pos/pedido',{items:[shiftLine],mesa:2,empresa:2,mozo:1,turno:2});
        assert.equal(shiftOrder.status,200,JSON.stringify(shiftOrder));
        const shiftNro = shiftOrder.nroTicket;
        const shiftSend = await call('post','/api/pos/pedido/:nro/enviar-cocina',{empresa:2,version:shiftOrder.version,clave:randomUUID()},{nro:shiftNro});
        assert.equal(shiftSend.status,200,JSON.stringify(shiftSend));
        await pool.request().input('nro',shiftNro).query("UPDATE j SET Estado='enviado' FROM Impresion_trabajos j JOIN Cocina_envios e ON e.Id=j.EnvioId WHERE e.NroTicket=@nro");
        const shiftPayment = await call('put','/api/pos/pedido/:nro/pagar',{empresa:2,version:shiftSend.version},{nro:shiftNro});
        assert.equal(shiftPayment.status,200);
        await pool.request().input('nro',shiftNro).query('UPDATE Ticket_d SET Descripcion=RTRIM(Descripcion)+\' POS\' WHERE NroTicket=@nro');
        const handedOff = await get(2); assert.equal(handedOff.status,200); assert.equal(handedOff.conciliacionComercial.status,'conflict');
        const blockedReopen = await call('put','/api/pos/pedido/:nro/reabrir',{empresa:2,version:handedOff.version},{nro:shiftNro});
        assert.equal(blockedReopen.status,409); assert.equal(blockedReopen.errorCode,'COMMERCIAL_CONFLICT');
        assert.equal((await call('put','/api/cocina/ticket/:nro/todo-listo',{empresa:2},{nro:shiftNro})).status,200);
        assert.equal((await call('put','/api/cocina/ticket/:nro/entregado',{empresa:2},{nro:shiftNro})).status,200);
        const kitchenStates = await call('get','/api/pos/pedido/:nro/estados-cocina',{}, {nro:shiftNro}, {empresa:2});
        assert.equal(kitchenStates.estados[0].estadoCocina,4);
        passed++; console.log('✓ post-preventa commercial changes do not block kitchen delivery and do block reopening');
        await pool.request().input('nro',shiftNro).query('UPDATE Ticket_c SET Estado=3 WHERE NroTicket=@nro');
        const businessDay = new Date().toLocaleDateString('en-CA',{timeZone:'America/Lima'});
        const previousPin = process.env.MAINTENANCE_PIN_HASH;
        process.env.MAINTENANCE_PIN_HASH = require('bcryptjs').hashSync('2468',4);
        const shiftPreview = await call('get','/api/admin/cierres/preview',{}, {}, {empresa:2,turno:2,fechaNegocio:businessDay});
        assert.equal(shiftPreview.status,200); assert.equal(shiftPreview.elegible,true); assert.ok(shiftPreview.tickets.includes(shiftNro));
        const closeKey = randomUUID();
        let closed = await call('post','/api/admin/cierres',{empresa:2,turno:2,fechaNegocio:businessDay,pin:'2468',confirmacion:'CERRAR TURNO',clave:closeKey});
        assert.equal(closed.status,200,JSON.stringify(closed)); assert.equal(closed.estado,'cerrado'); assert.equal(closed.conteos.Pedido_control,1);
        assert.equal(closed.conteos.Impresion_linea_rutas,0); assert.equal(closed.conteos.Impresion_linea_destinos,1);
        assert.equal(closed.conteos.Impresion_trabajo_destinos,1); assert.equal(closed.conteos.Impresion_barra_trabajos,0);
        assert.equal((await pool.request().input('id',closed.id).query('SELECT COUNT(*) n FROM Cierre_turno_archivos WHERE CierreId=@id')).recordset[0].n,1);
        const reopenedShift = await call('post','/api/admin/cierres/:id/reabrir',{pin:'2468',confirmacion:'REABRIR TURNO',clave:randomUUID()},{id:closed.id});
        assert.equal(reopenedShift.status,200); assert.equal(reopenedShift.estado,'reabierto');
        assert.equal((await pool.request().input('id',closed.id).query('SELECT COUNT(*) n FROM Cierre_turno_archivos WHERE CierreId=@id')).recordset[0].n,0);
        closed = await call('post','/api/admin/cierres',{empresa:2,turno:2,fechaNegocio:businessDay,pin:'2468',confirmacion:'CERRAR TURNO',clave:randomUUID()});
        assert.equal(closed.status,200); assert.equal(closed.estado,'cerrado');
        const blockedReprint = await call('post','/api/pos/pedido/:nro/envios/:envio/reimprimir',{empresa:2,clave:randomUUID()},{nro:shiftNro,envio:shiftSend.envioId});
        assert.equal(blockedReprint.status,409);
        const blockedOrder = await call('post','/api/pos/pedido',{items:[{...shiftLine,lineaId:randomUUID()}],mesa:3,empresa:2,mozo:1,turno:2});
        assert.equal(blockedOrder.status,409);

        // Fase 78: solo se crea un ticket en el turno activo (contrario a Tablas 201.conversion).
        const sequenceBeforeShift = (await pool.request().query('SELECT c_describe FROM Tablas WHERE n_codtabla=23 AND n_numero=1')).recordset[0].c_describe;
        const freeShiftTable = 900; await pool.request().query('INSERT Mesas VALUES(900,2,1),(901,2,1)');
        const ticketsBeforeShift = (await pool.request().query('SELECT COUNT(*) n FROM Ticket_c')).recordset[0].n;
        const wrongShift = await call('post','/api/pos/pedido',{items:[{...shiftLine,lineaId:randomUUID()}],mesa:freeShiftTable,empresa:2,mozo:1,turno:1});
        assert.equal(wrongShift.status,409); assert.equal(wrongShift.errorCode,'SHIFT_NOT_ACTIVE'); assert.match(wrongShift.message,/Cocineria es Mañana/);
        assert.equal((await pool.request().query('SELECT c_describe FROM Tablas WHERE n_codtabla=23 AND n_numero=1')).recordset[0].c_describe,sequenceBeforeShift);
        assert.equal((await pool.request().query('SELECT COUNT(*) n FROM Ticket_c')).recordset[0].n,ticketsBeforeShift);
        const missingShift = await call('post','/api/pos/pedido',{items:[{...shiftLine,lineaId:randomUUID()}],mesa:freeShiftTable,empresa:2,mozo:1});
        assert.equal(missingShift.errorCode,'SHIFT_NOT_ACTIVE');
        await setConversion(2, 2);
        const openLine = {...shiftLine,lineaId:randomUUID()};
        const openedShift = await call('post','/api/pos/pedido',{items:[openLine],mesa:freeShiftTable,empresa:2,mozo:1,turno:1});
        assert.equal(openedShift.status,200,JSON.stringify(openedShift));
        await setConversion(2, 1); // el turno cambia con el ticket abierto
        const editedShift = await call('post','/api/pos/pedido',{items:[openLine,{...shiftLine,lineaId:randomUUID()}],
            mesa:freeShiftTable,empresa:2,mozo:1,turno:1,nroTicket:openedShift.nroTicket,version:openedShift.version});
        assert.equal(editedShift.status,200,JSON.stringify(editedShift));
        assert.equal((await pool.request().input('nro',openedShift.nroTicket).query('SELECT Turno FROM Ticket_c WHERE NroTicket=@nro')).recordset[0].Turno,1);
        await pool.request().query("UPDATE Tablas SET conversion=NULL WHERE n_codtabla=201 AND n_numero=2");
        const invalidShift = await call('post','/api/pos/pedido',{items:[{...shiftLine,lineaId:randomUUID()}],mesa:901,empresa:2,mozo:1,turno:1});
        assert.equal(invalidShift.status,503); assert.equal(invalidShift.errorCode,'SHIFT_CONFIG_INVALID');
        await setConversion(2, 2);
        passed++; console.log('✓ Fase 78: active shift from Tablas 201 gates new tickets only, without consuming the sequence');
        await pool.request().input('id',closed.id).query('UPDATE Cierres_turno SET PurgaProgramada=DATEADD(DAY,-1,SYSUTCDATETIME()) WHERE Id=@id');
        const purgeKey = randomUUID();
        const purged = await call('post','/api/admin/cierres/:id/purgar',{pin:'2468',confirmacion:'PURGAR DATOS',clave:purgeKey},{id:closed.id});
        assert.equal(purged.status,200,JSON.stringify(purged)); assert.equal(purged.estado,'purgado');
        const remaining = (await pool.request().input('nro',shiftNro).query(`SELECT
            (SELECT COUNT(*) FROM Pedido_control WHERE NroTicket=@nro) Control,
            (SELECT COUNT(*) FROM Pedido_lineas WHERE NroTicket=@nro) LineasAux,
            (SELECT COUNT(*) FROM Impresion_linea_rutas r JOIN Pedido_lineas l ON l.LineaId=r.LineaId WHERE l.NroTicket=@nro) Rutas,
            (SELECT COUNT(*) FROM Impresion_linea_destinos d JOIN Pedido_lineas l ON l.LineaId=d.LineaId WHERE l.NroTicket=@nro) Destinos,
            (SELECT COUNT(*) FROM Cocina_envios WHERE NroTicket=@nro) Envios,
            (SELECT COUNT(*) FROM Impresion_barra_trabajos j JOIN Cocina_envios e ON e.Id=j.EnvioId WHERE e.NroTicket=@nro) Barra,
            (SELECT COUNT(*) FROM Cocina_estados WHERE NroTicket=@nro) Estados,
            (SELECT COUNT(*) FROM Ticket_c WHERE NroTicket=@nro) Comercial,
            (SELECT COUNT(*) FROM Ticket_d WHERE NroTicket=@nro) DetalleComercial,
            (SELECT COUNT(*) FROM Cocina_pedidos) Legacy`)).recordset[0];
        assert.deepEqual(remaining,{Control:0,LineasAux:0,Rutas:0,Destinos:0,Envios:0,Barra:0,Estados:0,Comercial:1,DetalleComercial:1,Legacy:1});
        const repeatedPurge = await call('post','/api/admin/cierres/:id/purgar',{pin:'2468',confirmacion:'PURGAR DATOS',clave:purgeKey},{id:closed.id});
        assert.equal(repeatedPurge.status,200); assert.equal(repeatedPurge.idempotente,true);
        if(previousPin===undefined) delete process.env.MAINTENANCE_PIN_HASH; else process.env.MAINTENANCE_PIN_HASH=previousPin;
        passed++; console.log('✓ kitchen state 4 is visible; shift archive, lock, retention purge and idempotency preserve commercial/legacy tables');
        await pool.request().query('INSERT Mesas VALUES(201,2,1)');
        const codeItems = [{ ...base, lineaId:randomUUID() }];
        const codeSave = (version, nroTicket, extra = {}) => call('post','/api/pos/pedido',
            {empresa:2,mesa:201,mozo:1,turno:1,items:codeItems,version,nroTicket,...extra});
        let codeOrder = await codeSave(); assert.equal(codeOrder.status,200,JSON.stringify(codeOrder));
        const codeNro = codeOrder.nroTicket, codeKey = randomUUID();
        let codeSend = await call('post','/api/pos/pedido/:nro/enviar-cocina',
            {empresa:2,version:codeOrder.version,clave:codeKey},{nro:codeNro});
        assert.equal(codeSend.status,400); assert.equal(codeSend.errorCode,'ORDER_CODE_REQUIRED');
        assert.equal((await pool.request().input('nro',codeNro).query('SELECT COUNT(*) n FROM Cocina_envios WHERE NroTicket=@nro')).recordset[0].n,0);
        const invalidCode = await codeSave(codeOrder.version,codeNro,{codigoPedido:'a b'});
        assert.equal(invalidCode.errorCode,'INVALID_ORDER_CODE');
        codeOrder = await codeSave(codeOrder.version,codeNro,{codigoPedido:'  ab-001_X  '});
        assert.equal(codeOrder.pedido.CodigoPedido,'ab-001_X');
        codeOrder = await codeSave(codeOrder.version,codeNro);
        assert.equal(codeOrder.pedido.CodigoPedido,'ab-001_X');
        codeSend = await call('post','/api/pos/pedido/:nro/enviar-cocina',
            {empresa:2,version:codeOrder.version,clave:codeKey},{nro:codeNro});
        assert.equal(codeSend.status,200,JSON.stringify(codeSend));
        codeOrder = await codeSave(codeSend.version,codeNro,{codigoPedido:'nuevo-002'});
        const codeDoc = (await pool.request().input('id',codeSend.envioId).query('SELECT Cabecera,Documento FROM Cocina_envios WHERE Id=@id')).recordset[0];
        assert.equal(JSON.parse(codeDoc.Cabecera).codigoPedido,'ab-001_X');
        assert.match(codeDoc.Documento,/Código: ab-001_X/);
        const repeatedCodeSend = await call('post','/api/pos/pedido/:nro/enviar-cocina',
            {empresa:2,version:0,clave:codeKey},{nro:codeNro});
        assert.equal(repeatedCodeSend.envioId,codeSend.envioId);
        codeOrder = await codeSave(codeOrder.version,codeNro,{codigoPedido:null});
        assert.equal(codeOrder.pedido.CodigoPedido,null);
        const deletedCodeOrder = await call('delete','/api/pos/comanda/:nro',
            {empresa:2,version:codeOrder.version,clave:randomUUID()},{nro:codeNro},{empresa:2});
        assert.equal(deletedCodeOrder.status,200,JSON.stringify(deletedCodeOrder));
        passed++; console.log('✓ reference code persists, validates, captures immutable sends and allows deletion without code');
        await pool.request().query(`INSERT Mesas VALUES(202,2,1);
            INSERT Productos VALUES('02055','Unitario afecto',11.82,1,0,1,3),('02056','Unitario exento',13.06,0,0,1,3),('02057','Cero',0,1,0,1,3);`);
        const unitLine = {...base,lineaId:randomUUID(),codPro:'02055',nombre:'Unitario afecto',notasRapidas:[],nota:''};
        let unitOrder;
        const saveUnits = (items) => call('post','/api/pos/pedido',{empresa:2,mesa:202,mozo:1,turno:1,
            items,nroTicket:unitOrder?.nroTicket,version:unitOrder?.version});
        const readUnits = () => pool.request().input('nro',unitOrder.nroTicket).query('SELECT Cantidad,Precio,Importe FROM Ticket_d WHERE NroTicket=@nro ORDER BY Codpro');
        for (const quantity of [1,2,3,1]) {
            unitOrder = await saveUnits([{...unitLine,cantidad:quantity}]);
            assert.equal(unitOrder.status,200,JSON.stringify(unitOrder));
            const row = (await readUnits()).recordset[0];
            assert.deepEqual(row,{Cantidad:quantity,Precio:13.06,Importe:Math.round(13.06*quantity*100)/100});
            const reloaded = await get(202);
            assert.equal(reloaded.items[0].Precio,11.82); assert.equal(reloaded.conciliacionComercial.status,'ok');
            assert.equal(reloaded.pedido.Total,row.Importe);
        }
        unitOrder = await saveUnits([{...unitLine,cantidad:2}]);
        // An intact phase-27 draft retains its original snapshot until saved.
        await pool.request().input('nro',unitOrder.nroTicket).query(`UPDATE Ticket_d SET Precio=Importe WHERE NroTicket=@nro;
            DECLARE @old NVARCHAR(MAX)=(SELECT RTRIM(Codpro) codPro,RTRIM(Descripcion) nombre,Cantidad cantidad,Precio precio,Descuento descuento,Importe importe
                FROM Ticket_d WHERE NroTicket=@nro FOR JSON PATH);
            UPDATE Pedido_control SET SnapshotComercial=@old WHERE NroTicket=@nro;`);
        const untouched = await get(202); assert.equal(untouched.conciliacionComercial.status,'ok');
        assert.equal((await readUnits()).recordset[0].Precio,26.12);
        unitOrder = await saveUnits([{...unitLine,cantidad:2}]);
        assert.equal(unitOrder.status,200); assert.equal((await readUnits()).recordset[0].Precio,13.06);
        assert.equal(unitOrder.pedido.Total,26.12);
        unitOrder = await saveUnits([{...unitLine,cantidad:.01}, {...unitLine,lineaId:randomUUID(),cantidad:.01,nota:'Otra nota'},
            {...unitLine,lineaId:randomUUID(),codPro:'02056',cantidad:2}, {...unitLine,lineaId:randomUUID(),codPro:'02057',cantidad:3}]);
        assert.equal(unitOrder.status,200,JSON.stringify(unitOrder));
        assert.deepEqual((await readUnits()).recordset,[{Cantidad:.02,Precio:13.06,Importe:.26},{Cantidad:2,Precio:13.06,Importe:26.12},{Cantidad:3,Precio:0,Importe:0}]);
        await pool.request().query("UPDATE Valores SET n_valor=18 WHERE c_valor='Igvv'");
        unitOrder = await saveUnits([{...unitLine,cantidad:2}]);
        assert.equal((await readUnits()).recordset[0].Precio,13.95);
        const beforeFailure = (await readUnits()).recordset;
        await pool.request().query(`CREATE TRIGGER fail_unit_write ON Ticket_d AFTER INSERT AS BEGIN THROW 51000, 'Injected detail failure', 1; END`);
        const failedUnitSave = await saveUnits([{...unitLine,cantidad:3}]);
        assert.equal(failedUnitSave.status,500); assert.deepEqual((await readUnits()).recordset,beforeFailure);
        await pool.request().query(`DROP TRIGGER [${schema}].fail_unit_write`);
        assert.equal((await get(202)).version,unitOrder.version);
        await pool.request().input('nro',unitOrder.nroTicket).query('UPDATE Ticket_d SET Precio=999 WHERE NroTicket=@nro');
        const rejectedUnitSave = await saveUnits([{...unitLine,cantidad:3}]);
        assert.equal(rejectedUnitSave.errorCode,'COMMERCIAL_CONFLICT');
        await pool.request().query("UPDATE Valores SET n_valor=10.5 WHERE c_valor='Igvv'");
        passed++; console.log('✓ final unit prices survive quantity changes, old snapshots, note fractions, tax changes, rollback and commercial conflicts');

        // Fase 57: only fixture rows in this isolated schema, including all three companies.
        await pool.request().query(`
            INSERT Mesas SELECT n.Numero,e.Empresa,1 FROM (VALUES(230),(231),(232),(235),(236)) n(Numero) CROSS JOIN (VALUES(2),(4),(6)) e(Empresa);
            INSERT Empleados VALUES(0,'Empleado código cero',2,1,NULL),(571,'Empleado tipo 1',2,1,NULL),(572,'Empleado tipo 2',2,2,NULL),
                (573,'Empleado cesado',2,1,GETDATE()),(574,'Empleado empresa 4',4,1,NULL),
                (575,'Segundo empleado 4',4,2,NULL),(576,'Empleado empresa 6',6,1,NULL),
                (577,'Segundo empleado 6',6,2,NULL),(578,'Mozo empresa 6',6,3,NULL),
                (579,'Empleado sin empresa',NULL,4,NULL),(195,'Plataforma otra empresa',4,3,NULL),(203,'Plataforma cesada',2,3,GETDATE());
            INSERT Productos VALUES('06001','Producto Abruzzo',30,1,0,1,3);
        `);
        let discardOrder;
        for (const [empresa, firstCode, secondCode, codPro] of [[2,574,573,'02001'],[4,579,576,'04001'],[6,573,574,'06001']]) {
            const { employeeEligibilitySql } = require('../lib/employee-scope');
            const employees = (await pool.request().input('empresa',sql.Int,empresa).query(`SELECT Codemp FROM Empleados
                WHERE ${employeeEligibilitySql(empresa,231)}`)).recordset.map(row=>row.Codemp);
            assert.ok(employees.includes(firstCode)); assert.ok(employees.includes(secondCode));
            for (const code of [573,574,579,195,203]) assert.ok(employees.includes(code));
            for (const mesa of [231,235]) {
                const employeeLine={lineaId:randomUUID(),codPro,nombre:'Producto de prueba',cantidad:1,precio:30,afecto:1,notasRapidas:[],nota:''};
                let order=await call('post','/api/pos/pedido',{empresa,mesa,mozo:firstCode,turno:1,items:[employeeLine]});
                assert.equal(order.status,200,JSON.stringify(order));
                assert.equal((await pool.request().input('nro',order.nroTicket).query('SELECT Mozo FROM Ticket_c WHERE NroTicket=@nro')).recordset[0].Mozo,firstCode);
                order=await call('post','/api/pos/pedido',{empresa,mesa,mozo:secondCode,turno:1,items:[employeeLine],nroTicket:order.nroTicket,version:order.version});
                assert.equal(order.status,200,JSON.stringify(order));
                assert.equal(order.pedido.Mozo,secondCode);
                assert.equal((await pool.request().input('nro',order.nroTicket).query('SELECT Mozo FROM Ticket_c WHERE NroTicket=@nro')).recordset[0].Mozo,secondCode);
                const reloaded=await call('get','/api/pos/pedido',{}, {}, {empresa,mesa});
                assert.equal(reloaded.pedido.Mozo,secondCode);
                if(empresa===2 && mesa===231) discardOrder={...order,line:employeeLine};
            }
            passed++; console.log(`✓ discard/gifts tables 231 and 235 persist and reload any employee, regardless of company, type or termination in company ${empresa}`);
        }
        const discardSnapshot=async()=> (await pool.request().input('nro',discardOrder.nroTicket).query(`SELECT t.Mozo,t.Total,pc.Version,
            (SELECT COUNT(*) FROM Ticket_d WHERE NroTicket=@nro) DetailCount FROM Ticket_c t JOIN Pedido_control pc ON pc.NroTicket=t.NroTicket WHERE t.NroTicket=@nro`)).recordset;
        const originalDiscard=await discardSnapshot();
        for(const mozo of [999999,null,'']) {
            const rejected=await call('post','/api/pos/pedido',{empresa:2,mesa:231,mozo,turno:1,items:[discardOrder.line],nroTicket:discardOrder.nroTicket,version:discardOrder.version});
            assert.equal(rejected.status,400,JSON.stringify(rejected));
            assert.match(rejected.message,/empleado existente/);
            assert.deepEqual(await discardSnapshot(),originalDiscard);
        }
        await pool.request().query('UPDATE Empleados SET Empresa=NULL,FecCese=GETDATE() WHERE Codemp=573');
        const stillEligible=await call('post','/api/pos/pedido',{empresa:2,mesa:231,mozo:573,turno:1,items:[discardOrder.line],nroTicket:discardOrder.nroTicket,version:discardOrder.version});
        assert.equal(stillEligible.status,200,JSON.stringify(stillEligible));
        discardOrder={...stillEligible,line:discardOrder.line};
        assert.equal((await call('get','/api/pos/pedido',{}, {}, {empresa:2,mesa:231})).pedido.Mozo,573);
        assert.equal((await discardSnapshot())[0].Total,originalDiscard[0].Total);
        const sequenceBefore=(await pool.request().query('SELECT c_describe FROM Tablas WHERE n_codtabla=23 AND n_numero=1')).recordset[0].c_describe;
        for(const [mesa,mozo] of [[232,999999],[232,null],[232,''],[236,571],[236,2],[230,571],[230,195],[230,203]]) {
            const rejected=await call('post','/api/pos/pedido',{empresa:2,mesa,mozo,turno:1,items:[{...discardOrder.line,lineaId:randomUUID()}]});
            assert.equal(rejected.status,400,JSON.stringify(rejected));
        }
        assert.equal((await pool.request().query('SELECT c_describe FROM Tablas WHERE n_codtabla=23 AND n_numero=1')).recordset[0].c_describe,sequenceBefore);
        assert.equal((await pool.request().query('SELECT COUNT(*) n FROM Ticket_c WHERE NroMesa IN(232,236,230)')).recordset[0].n,0);
        passed++; console.log('✓ nonexistent or absent codes are rejected; company/termination changes remain eligible in discard/gifts while neighboring tables stay restricted');
        const zeroLine={...discardOrder.line,lineaId:randomUUID()};
        let zeroOrder=await call('post','/api/pos/pedido',{empresa:2,mesa:232,mozo:0,turno:1,items:[zeroLine]});
        assert.equal(zeroOrder.status,200,JSON.stringify(zeroOrder));
        assert.equal(zeroOrder.pedido.Mozo,0);
        assert.equal((await pool.request().input('nro',zeroOrder.nroTicket).query('SELECT Mozo FROM Ticket_c WHERE NroTicket=@nro')).recordset[0].Mozo,0);
        zeroOrder=await call('post','/api/pos/pedido',{empresa:2,mesa:232,mozo:571,turno:1,items:[zeroLine],nroTicket:zeroOrder.nroTicket,version:zeroOrder.version});
        assert.equal(zeroOrder.status,200); assert.equal(zeroOrder.pedido.Mozo,571);
        passed++; console.log('✓ explicit Codemp is persisted without default substitution, including a valid zero code and the update response');

        const expectedName='Empleado sin empresa';
        let crossOrder=await call('post','/api/pos/pedido',{empresa:2,mesa:231,mozo:579,turno:1,items:[discardOrder.line],nroTicket:discardOrder.nroTicket,version:discardOrder.version});
        assert.equal(crossOrder.status,200,JSON.stringify(crossOrder));
        const crossSend=await call('post','/api/pos/pedido/:nro/enviar-cocina',{empresa:2,version:crossOrder.version,clave:randomUUID()},{nro:crossOrder.nroTicket});
        assert.equal(crossSend.status,200,JSON.stringify(crossSend));
        const captured=(await pool.request().input('envio',crossSend.envioId).query('SELECT Documento,Cabecera FROM Cocina_envios WHERE Id=@envio')).recordset[0];
        const header=JSON.parse(captured.Cabecera);
        assert.equal(header.mozo,expectedName); assert.equal(header.empresa,2); assert.equal(header.mesa,231); assert.equal(header.turno,1);
        assert.ok(captured.Documento.includes(expectedName));
        const originalPrinterDoc=(await pool.request().input('envio',crossSend.envioId).query('SELECT Documento FROM Impresion_trabajos WHERE EnvioId=@envio')).recordset[0].Documento;
        let board=await call('get','/api/cocina/pedidos',{}, {}, {empresa:2});
        assert.equal(board.status,200);
        assert.equal(board.pedidos.find(p=>p.nroTicket===crossOrder.nroTicket).mozo,expectedName);
        // A renamed/reassigned employee must never rewrite the captured send or its reprint.
        await pool.request().query("UPDATE Empleados SET Nombre='Nombre posterior',Empresa=6,FecCese=GETDATE() WHERE Codemp=579");
        await pool.request().input('envio',crossSend.envioId).query("UPDATE Impresion_trabajos SET Estado='enviado' WHERE EnvioId=@envio");
        const copy=await call('post','/api/pos/pedido/:nro/envios/:envio/reimprimir',{empresa:2,clave:randomUUID()},{nro:crossOrder.nroTicket,envio:crossSend.envioId});
        assert.equal(copy.status,200,JSON.stringify(copy));
        const copyDoc=(await pool.request().input('job',copy.trabajoId).query('SELECT Documento FROM Impresion_trabajos WHERE Id=@job')).recordset[0].Documento;
        assert.equal(copyDoc,'*** REIMPRESIÓN ***\n'+originalPrinterDoc);
        assert.deepEqual((await pool.request().input('envio',crossSend.envioId).query('SELECT Documento,Cabecera FROM Cocina_envios WHERE Id=@envio')).recordset[0],captured);
        // New sends resolve the current name by code, including another company and a termination date.
        crossOrder=await call('post','/api/pos/pedido',{empresa:2,mesa:231,mozo:579,turno:1,items:[discardOrder.line,{...discardOrder.line,lineaId:randomUUID()}],nroTicket:crossOrder.nroTicket,version:crossSend.version});
        assert.equal(crossOrder.status,200,JSON.stringify(crossOrder));
        const nextSend=await call('post','/api/pos/pedido/:nro/enviar-cocina',{empresa:2,version:crossOrder.version,clave:randomUUID()},{nro:crossOrder.nroTicket});
        assert.equal(nextSend.status,200,JSON.stringify(nextSend));
        const nextHeader=(await pool.request().input('envio',nextSend.envioId).query('SELECT Cabecera FROM Cocina_envios WHERE Id=@envio')).recordset[0];
        assert.equal(JSON.parse(nextHeader.Cabecera).mozo,'Nombre posterior');
        board=await call('get','/api/cocina/pedidos',{}, {}, {empresa:2});
        assert.equal(board.pedidos.find(p=>p.nroTicket===crossOrder.nroTicket).mozo,'Nombre posterior');
        passed++; console.log('✓ names resolve by code for null/foreign/ceased employees in new sends and KDS; captured historical documents and reprints remain immutable');

        // Fase 59: manual final price lives only in line JSON and uses the existing commercial transaction.
        await pool.request().query('UPDATE Empleados SET Empresa=2,FecCese=NULL WHERE Codemp=195');
        for (const empresa of [2,4,6]) {
            const codPro=String(empresa).padStart(2,'0')+'001';
            const mozo=590+empresa;
            await pool.request().query(`INSERT Empleados VALUES(${mozo},'Precio QA',${empresa},3,NULL)`);
            for (const mesa of [209,219,229]) {
                await pool.request().query(`INSERT Mesas VALUES(${mesa},${empresa},1)`);
                const selectedMozo=empresa===2 && mesa===229 ? 195 : mozo;
                const line={lineaId:randomUUID(),codPro,nombre:'Producto',precio:20,afecto:1,cantidad:1,precioManualFinal:15};
                let order;
                for (const cantidad of [1,2,3]) {
                    line.cantidad=cantidad;
                    order=await call('post','/api/pos/pedido',{empresa,mesa,mozo:selectedMozo,turno:1,codigoPedido:'PRICE-QA',items:[line],
                        nroTicket:order?.nroTicket,version:order?.version});
                    assert.equal(order.status,200,JSON.stringify(order));
                    const detail=(await pool.request().input('nro',order.nroTicket).query('SELECT Precio,Importe FROM Ticket_d WHERE NroTicket=@nro')).recordset;
                    assert.deepEqual(detail,[{Precio:15,Importe:15*cantidad}]);
                    assert.equal(order.items[0].precioManualFinal,15);
                    assert.equal((await pool.request().input('nro',order.nroTicket).query('SELECT Total FROM Ticket_c WHERE NroTicket=@nro')).recordset[0].Total,15*cantidad);
                }
                if (empresa===2 && mesa===209) {
                    const saved=async()=> (await pool.request().input('nro',order.nroTicket).query(`SELECT
                        (SELECT Datos FROM Pedido_lineas WHERE NroTicket=@nro FOR JSON PATH) LineData,
                        (SELECT Precio,Importe FROM Ticket_d WHERE NroTicket=@nro FOR JSON PATH) DetailData,
                        (SELECT Version,SnapshotComercial FROM Pedido_control WHERE NroTicket=@nro FOR JSON PATH) ControlData,
                        (SELECT Total FROM Ticket_c WHERE NroTicket=@nro) OrderTotal`)).recordset[0];
                    const original=await saved();
                    await pool.request().query(`CREATE TRIGGER fail_manual_write ON Ticket_d AFTER INSERT AS BEGIN THROW 51000, 'Injected manual detail failure', 1; END`);
                    const failed=await call('post','/api/pos/pedido',{empresa,mesa,mozo:selectedMozo,turno:1,items:[{...line,precioManualFinal:17}],nroTicket:order.nroTicket,version:order.version});
                    await pool.request().query(`DROP TRIGGER [${schema}].fail_manual_write`);
                    assert.equal(failed.status,500);assert.deepEqual(await saved(),original);
                    await pool.request().input('nro',order.nroTicket).query('UPDATE Ticket_d SET Precio=99 WHERE NroTicket=@nro');
                    const conflict=await call('post','/api/pos/pedido',{empresa,mesa,mozo:selectedMozo,turno:1,items:[{...line,precioManualFinal:17}],nroTicket:order.nroTicket,version:order.version});
                    assert.equal(conflict.errorCode,'COMMERCIAL_CONFLICT');
                    const restored=await require('../lib/orders').reconcileCommercialOrder({empresa,nroTicket:order.nroTicket,version:order.version,usuario:'QA'});
                    order.version=restored.version;
                    assert.equal((await pool.request().input('nro',order.nroTicket).query('SELECT Precio FROM Ticket_d WHERE NroTicket=@nro')).recordset[0].Precio,15);
                }
                const sent=await call('post','/api/pos/pedido/:nro/enviar-cocina',{empresa,version:order.version,clave:randomUUID()},{nro:order.nroTicket});
                assert.equal(sent.status,200,JSON.stringify(sent));
                const kitchen=async()=> (await pool.request().input('nro',order.nroTicket).query(`SELECT
                    (SELECT COUNT(*) FROM Cocina_envios WHERE NroTicket=@nro) Envios,
                    (SELECT COUNT(*) FROM Impresion_trabajos j JOIN Cocina_envios e ON e.Id=j.EnvioId WHERE e.NroTicket=@nro) Jobs,
                    (SELECT LineaId,Estado,PendienteId FROM Cocina_estados WHERE NroTicket=@nro FOR JSON PATH) Estados,
                    (SELECT Documento,Cabecera FROM Cocina_envios WHERE NroTicket=@nro FOR JSON PATH) Documentos`)).recordset[0];
                const before=await kitchen();
                const omitted={...line};delete omitted.precioManualFinal;
                order=await call('post','/api/pos/pedido',{empresa,mesa,mozo:selectedMozo,turno:1,items:[omitted],nroTicket:order.nroTicket,version:sent.version});
                assert.equal(order.status,200,JSON.stringify(order));assert.equal(order.items[0].precioManualFinal,15);
                line.precioManualFinal=0;
                order=await call('post','/api/pos/pedido',{empresa,mesa,mozo:selectedMozo,turno:1,items:[line],nroTicket:order.nroTicket,version:order.version});
                assert.equal(order.status,200,JSON.stringify(order));assert.equal((await pool.request().input('nro',order.nroTicket).query('SELECT Total FROM Ticket_c WHERE NroTicket=@nro')).recordset[0].Total,0);
                assert.equal(order.cocina.pendientes,0);assert.deepEqual(await kitchen(),before);
                const loaded=await call('get','/api/pos/pedido',{}, {}, {empresa,mesa});
                assert.equal(loaded.items[0].precioManualFinal,0);
                line.precioManualFinal=null;
                order=await call('post','/api/pos/pedido',{empresa,mesa,mozo:selectedMozo,turno:1,items:[line],nroTicket:order.nroTicket,version:order.version});
                assert.equal(order.status,200,JSON.stringify(order));
                assert.equal(order.items[0].precioManualFinal,null);
                for(const invalid of [-1,15.001,'15',1000000000]) {
                    const rejected=await call('post','/api/pos/pedido',{empresa,mesa,mozo:selectedMozo,turno:1,items:[{...line,precioManualFinal:invalid}],nroTicket:order.nroTicket,version:order.version});
                    assert.equal(rejected.errorCode,'INVALID_MANUAL_PRICE');
                }
                const unchanged=await call('get','/api/pos/pedido',{}, {}, {empresa,mesa});assert.equal(unchanged.version,order.version);
            }
        }
        const deniedPrice=await call('post','/api/pos/pedido',{empresa:2,mesa:231,mozo:579,turno:1,
            items:[{...discardOrder.line,precioManualFinal:15}],nroTicket:crossOrder.nroTicket,version:nextSend.version});
        assert.equal(deniedPrice.errorCode,'MANUAL_PRICE_NOT_ALLOWED');
        const unchangedPrice=await call('get','/api/pos/pedido',{}, {}, {empresa:2,mesa:231});
        assert.equal(unchangedPrice.version,nextSend.version);
        passed++; console.log('✓ manual prices in all three groups/companies: quantities, reload, omitted/null/zero, server restrictions and immutable kitchen documents');
        // Fase 61: all price changes are auxiliary; commercial fixtures are read-only during toggles.
        const configGet = empresa => call('get','/api/configuraciones/precios-feriado',{}, {}, {empresa});
        const configPut = (empresa, body) => call('put','/api/configuraciones/precios-feriado/:empresa',body,{empresa});
        for (const empresa of [2,4,6]) {
            const code = String(empresa).padStart(2,'0')+'991', mozo=610+empresa;
            await pool.request().query(`INSERT Mesas VALUES(208,${empresa},1),(902,${empresa},1),(903,${empresa},1);
                INSERT Empleados VALUES(${mozo},'Feriado QA',${empresa},3,NULL);
                INSERT Productos VALUES('${code}','Feriado QA',10,1,0,1,3);
                INSERT Precios VALUES('${code}',20,21,22,23,24,25);`);
            let cfg = await configGet(empresa);
            assert.equal(cfg.activo,false); assert.equal(cfg.tarifa,1); assert.equal(cfg.version,0); assert.equal(cfg.disponible,true);
            const line = {lineaId:randomUUID(),codPro:code,nombre:'Feriado QA',precio:999,cantidad:1,afecto:1,precioVersion:cfg.version};
            let order = await call('post','/api/pos/pedido',{empresa,mesa:208,mozo,turno:1,codigoPedido:'HOLIDAY-QA',items:[line]});
            assert.equal(order.status,200,JSON.stringify(order)); assert.equal(order.items[0].Precio,10);
            const kitchenUnchanged = async () => (await pool.request().input('nro',order.nroTicket).query(`SELECT
                (SELECT * FROM Cocina_envios WHERE NroTicket=@nro FOR JSON PATH) Sends,
                (SELECT s.* FROM Cocina_estados s JOIN Pedido_lineas l ON l.LineaId=s.LineaId WHERE l.NroTicket=@nro FOR JSON PATH) States,
                (SELECT j.* FROM Impresion_trabajos j JOIN Cocina_envios e ON e.Id=j.EnvioId WHERE e.NroTicket=@nro FOR JSON PATH) Jobs`)).recordset[0];
            for (let tarifa=1;tarifa<=6;tarifa++) {
                const before = await kitchenUnchanged();
                cfg = await configPut(empresa,{activo:true,tarifa,version:cfg.version});
                assert.equal(cfg.status,200,JSON.stringify(cfg)); assert.equal(cfg.usuario,'QA');
                assert.equal(cfg.cobertura.productosPrecioNormal.some(p=>p.CodPro===code),false);
                assert.deepEqual(await kitchenUnchanged(),before);
                const fresh = {lineaId:randomUUID(),codPro:code,nombre:'Feriado QA',precio:999,cantidad:1,afecto:1,precioVersion:cfg.version};
                order = await call('post','/api/pos/pedido',{empresa,mesa:208,mozo,turno:1,items:[line,fresh],nroTicket:order.nroTicket,version:order.version});
                assert.equal(order.status,200,JSON.stringify(order)); assert.equal(order.items[0].Precio,10);
                assert.equal(order.items[1].Precio,19+tarifa); assert.deepEqual(order.items[1].precioOrigen,{tipo:'feriado',tarifa});
                const manual = {...fresh,precioManualFinal:15};
                order = await call('post','/api/pos/pedido',{empresa,mesa:208,mozo,turno:1,items:[line,manual],nroTicket:order.nroTicket,version:order.version});
                assert.equal(order.status,200,JSON.stringify(order));
                const detail = (await pool.request().input('nro',order.nroTicket).query('SELECT Precio,Importe FROM Ticket_d WHERE NroTicket=@nro ORDER BY Precio')).recordset;
                assert.deepEqual(detail,[{Precio:11.05,Importe:11.05},{Precio:15,Importe:15}]);
                const manualChild = {...fresh,lineaId:randomUUID(),precioDerivadaDe:fresh.lineaId};
                order = await call('post','/api/pos/pedido',{empresa,mesa:208,mozo,turno:1,items:[line,manual,manualChild],nroTicket:order.nroTicket,version:order.version});
                assert.equal(order.status,200,JSON.stringify(order)); assert.equal(order.items[2].precioManualFinal,15);
                manual.precioManualFinal=null; manual.cantidad=2;
                const split = {...fresh,lineaId:randomUUID(),precioDerivadaDe:fresh.lineaId,cantidad:1};
                order = await call('post','/api/pos/pedido',{empresa,mesa:208,mozo,turno:1,items:[line,manual,split],nroTicket:order.nroTicket,version:order.version});
                assert.equal(order.status,200,JSON.stringify(order)); assert.equal(order.items[2].Precio,19+tarifa);
                const loaded = await call('get','/api/pos/pedido',{}, {}, {empresa,mesa:208});
                assert.equal(loaded.items[1].Precio,19+tarifa); assert.equal(loaded.items[1].precioManualFinal,null);
            }
            const beforeRejected = (await pool.request().query(`SELECT
                (SELECT * FROM Ticket_c FOR JSON PATH) Headers,(SELECT * FROM Ticket_d FOR JSON PATH) Details,
                (SELECT * FROM Pedido_control FOR JSON PATH) Controls,(SELECT * FROM Tablas FOR JSON PATH) Sequences`)).recordset[0];
            const stale = await call('post','/api/pos/pedido',{empresa,mesa:902,mozo,turno:1,items:[{...line,lineaId:randomUUID(),precioVersion:0}]});
            assert.equal(stale.status,409); assert.equal(stale.errorCode,'PRICE_CONFIG_CHANGED');
            const afterRejected = (await pool.request().query(`SELECT
                (SELECT * FROM Ticket_c FOR JSON PATH) Headers,(SELECT * FROM Ticket_d FOR JSON PATH) Details,
                (SELECT * FROM Pedido_control FOR JSON PATH) Controls,(SELECT * FROM Tablas FOR JSON PATH) Sequences`)).recordset[0];
            assert.deepEqual(afterRejected,beforeRejected);
            const rejectedCfg = await configPut(empresa,{activo:false,tarifa:1,version:0});
            assert.equal(rejectedCfg.errorCode,'PRICE_CONFIG_CONFLICT'); assert.equal((await configGet(empresa)).version,cfg.version);
            const currentLines = order.items.map(l=>({...l,precio:l.Precio,precioManualFinal:l.precioManualFinal}));
            cfg = await configPut(empresa,{activo:false,tarifa:6,version:cfg.version});
            currentLines[1].cantidad++;
            const derived = {...currentLines[1],lineaId:randomUUID(),cantidad:1,precioDerivadaDe:currentLines[1].lineaId};
            order = await call('post','/api/pos/pedido',{empresa,mesa:208,mozo,turno:1,items:[...currentLines,derived],nroTicket:order.nroTicket,version:order.version});
            assert.equal(order.status,200,JSON.stringify(order)); assert.equal(order.items.at(-1).Precio,25);
            const sent = await call('post','/api/pos/pedido/:nro/enviar-cocina',{empresa,version:order.version,clave:randomUUID()},{nro:order.nroTicket});
            assert.equal(sent.status,200,JSON.stringify(sent));
            const paid = await call('put','/api/pos/pedido/:nro/pagar',{empresa,version:sent.version},{nro:order.nroTicket});
            assert.equal(paid.status,200,JSON.stringify(paid));
            const paidBefore = await call('get','/api/pos/pedido',{}, {}, {empresa,mesa:208});
            const documentsBefore = await kitchenUnchanged();
            cfg = await configPut(empresa,{activo:true,tarifa:1,version:cfg.version});
            const paidAfter = await call('get','/api/pos/pedido',{}, {}, {empresa,mesa:208});
            assert.deepEqual(paidAfter.items,paidBefore.items); assert.equal(paidAfter.version,paidBefore.version);
            assert.deepEqual(await kitchenUnchanged(),documentsBefore);
            const reopened = await call('put','/api/pos/pedido/:nro/reabrir',{empresa,version:paidAfter.version},{nro:order.nroTicket});
            assert.equal(reopened.status,200,JSON.stringify(reopened));
            assert.equal((await call('get','/api/pos/pedido',{}, {}, {empresa,mesa:208})).items.at(-1).Precio,25);
            passed++; console.log('✓ holiday tariffs 1–6: company '+empresa+', persisted/manual/derived prices, stale rollback, pre-sale and kitchen immutability');
        }
        // Fallbacks never select another PreTema. Test absence against the isolated fixture only.
        let fallbackCfg = await configGet(2);
        for (const amount of ['NULL','0','-1']) {
            await pool.request().query(`UPDATE Precios SET PreTema1=${amount},PreTema2=99 WHERE Codpro='02991'`);
            const covered = await configGet(2);
            assert.ok(covered.cobertura.productosPrecioNormal.some(p=>p.CodPro==='02991'));
        }
        const invalidCfg = await configPut(2,{activo:true,tarifa:7,version:fallbackCfg.version});
        assert.equal(invalidCfg.errorCode,'INVALID_PRICE_CONFIG');
        const concurrentConfig = await configGet(2);
        const concurrentResults = await Promise.all([2,3].map(tarifa=>configPut(2,{activo:true,tarifa,version:concurrentConfig.version})));
        assert.deepEqual(concurrentResults.map(r=>r.status).sort(),[200,409]);
        fallbackCfg = await configGet(2);
        const beforeAuditFailure = fallbackCfg.version, eventsBeforeFailure = priceEvents.length;
        await pool.request().query(`CREATE TRIGGER [${schema}].[HolidayAuditFailure] ON Precios_feriado_historial AFTER INSERT AS THROW 51000,'Injected holiday audit failure',1;`);
        const auditFailure = await configPut(2,{activo:false,tarifa:1,version:fallbackCfg.version});
        assert.equal(auditFailure.status,500); assert.equal((await configGet(2)).version,beforeAuditFailure);
        assert.equal(priceEvents.length,eventsBeforeFailure);
        await pool.request().query(`DROP TRIGGER [${schema}].[HolidayAuditFailure]`);
        await pool.request().query('ALTER TABLE Precios DROP COLUMN PreTema6');
        const missingColumn = await configPut(2,{activo:true,tarifa:1,version:fallbackCfg.version});
        assert.equal(missingColumn.errorCode,'HOLIDAY_PRICES_UNAVAILABLE');
        await pool.request().query('DROP TABLE Precios');
        fallbackCfg = await configPut(2,{activo:false,tarifa:1,version:fallbackCfg.version});
        assert.equal(fallbackCfg.status,200); assert.equal(fallbackCfg.disponible,false);
        const noSchema = await configPut(2,{activo:true,tarifa:1,version:fallbackCfg.version});
        assert.equal(noSchema.errorCode,'HOLIDAY_PRICES_UNAVAILABLE');
        assert.equal((await configGet(2)).activo,false);
        const normalLine = {lineaId:randomUUID(),codPro:'02991',nombre:'Normal sin Precios',cantidad:1,precio:10,precioVersion:fallbackCfg.version};
        const normalOrder = await call('post','/api/pos/pedido',{empresa:2,mesa:903,mozo:612,turno:1,items:[normalLine]});
        assert.equal(normalOrder.status,200,JSON.stringify(normalOrder)); assert.equal(normalOrder.items[0].Precio,10);
        assert.ok(priceEvents.every(e=>e.type==='precios_feriado_updated'));
        const holidayAudit = (await pool.request().query('SELECT * FROM Precios_feriado_historial')).recordset;
        assert.ok(holidayAudit.length>=24); assert.ok(holidayAudit.every(r=>r.Usuario==='QA'));
        passed++; console.log('✓ holiday coverage/fallback, missing commercial schema, validation, audit and normal-mode compatibility');

        // Fase 64: all fixtures remain in the isolated schema; transports never contact printers.
        await pool.request().query(`INSERT Mesas VALUES(101,2,1),(102,2,1),(103,2,1),(104,2,3),(105,2,1),(106,2,1),(107,2,1),(108,2,1),(109,2,1),(110,2,1),(111,2,1),(112,2,1),(113,2,1),(114,2,1),(115,2,1);
            INSERT Empleados VALUES(640,'Mozo traslados',2,3,NULL);`);
        const transferSave = (mesa, items=[{...base,lineaId:randomUUID()}]) => call('post','/api/pos/pedido',{empresa:2,mesa,mozo:640,turno:1,items:items.map(l=>({...l,precioVersion:fallbackCfg.version}))});
        const move = (order, origen, destino, clave=randomUUID(), extra={}) => call('post','/api/pos/pedido/:nro/trasladar',
            {empresa:2,origen,destino,version:order.version,clave,...extra},{nro:order.nroTicket});
        let moving = await transferSave(101,[{...base,lineaId:randomUUID()},
            {...base,lineaId:randomUUID(),codPro:'02002',nombre:'Bebida'}, {...base,lineaId:randomUUID(),codPro:'02007',nombre:'Barra'}]);
        assert.equal(moving.status,200,JSON.stringify(moving));
        const transferBarEnabled=process.env.BAR_PRINTER_ENABLED, transferBarHost=process.env.BAR_PRINTER_HOST;
        process.env.BAR_PRINTER_ENABLED='true'; process.env.BAR_PRINTER_HOST='127.0.0.1';
        try {
            moving=await call('post','/api/pos/pedido/:nro/enviar-cocina',{empresa:2,version:moving.version,clave:randomUUID()},{nro:moving.nroTicket});
            assert.equal(moving.status,200,JSON.stringify(moving));
            const preserved = async () => {
                const values={nro:moving.nroTicket};
                const data=[];
                for (const table of ['Ticket_d','Pedido_lineas','Cocina_estados','Cocina_envios','Cocina_envio_detalles'])
                    data.push((await pool.request().input('nro',values.nro).query(`SELECT * FROM ${table} WHERE ${table==='Cocina_envio_detalles' ? 'EnvioId IN(SELECT Id FROM Cocina_envios WHERE NroTicket=@nro)' : 'NroTicket=@nro'}`)).recordset);
                return data;
            };
            const before=await preserved(), key=randomUUID(), initialVersion=moving.version;
            const moved=await move(moving,101,102,key); assert.equal(moved.status,200,JSON.stringify(moved));
            assert.equal(moved.nroTicket,moving.nroTicket); assert.equal(moved.version,initialVersion+1);
            assert.deepEqual(await preserved(),before); assert.equal(moved.avisos.length,3);
            assert.deepEqual(moved.avisos.map(j=>j.Destino).sort(),['barra','bebidas','cocina']);
            assert.ok(moved.avisos.every(j=>j.EnvioId===null && j.Estado==='en_cola' && !/Arroz|Chicha|Pisco/.test(j.Documento)));
            const mesaStates=(await pool.request().query('SELECT Numero,Estado FROM Mesas WHERE Empresa=2 AND Numero IN(101,102) ORDER BY Numero')).recordset;
            assert.deepEqual(mesaStates,[{Numero:101,Estado:1},{Numero:102,Estado:2}]);
            const repeat=await move(moving,101,102,key); assert.equal(repeat.status,200,JSON.stringify(repeat)); assert.equal(repeat.trasladoId,moved.trasladoId);
            const mismatch=await move(moving,101,103,key); assert.equal(mismatch.errorCode,'TRANSFER_KEY_CONFLICT');
            const located=await call('get','/api/pos/pedido/:nro/ubicacion',{}, {nro:moving.nroTicket},{empresa:2}); assert.equal(located.mesa,102);
            const board=await call('get','/api/cocina/pedidos',{}, {},{empresa:2});
            assert.deepEqual(board.pedidos.find(p=>p.nroTicket===moving.nroTicket).traslado,{origen:101,destino:102});
            passed++; console.log('✓ transfer preserves ticket, financial detail, lines, kitchen times/documents; three notices, idempotency and current location');
            for (const destination of [102,104,201,231,236,999]) assert.notEqual((await move(moved,102,destination)).status,200);
            assert.equal((await move(moving,101,103)).status,409);
            assert.equal((await move(moved,102,1,randomUUID(),{empresa:4})).status,409);
            const commercialBefore=(await pool.request().input('nro',moving.nroTicket).query('SELECT * FROM Ticket_d WHERE NroTicket=@nro')).recordset;
            await pool.request().input('nro',moving.nroTicket).query('UPDATE Ticket_d SET Importe=Importe+1 WHERE NroTicket=@nro');
            assert.equal((await move(moved,102,103)).errorCode,'COMMERCIAL_CONFLICT');
            await pool.request().input('nro',moving.nroTicket).query('UPDATE Ticket_d SET Importe=Importe-1 WHERE NroTicket=@nro');
            assert.deepEqual((await pool.request().input('nro',moving.nroTicket).query('SELECT * FROM Ticket_d WHERE NroTicket=@nro')).recordset,commercialBefore);
            const paid=await call('put','/api/pos/pedido/:nro/pagar',{empresa:2,version:moved.version},{nro:moving.nroTicket}); assert.equal(paid.status,200);
            assert.equal((await move({...moved,version:moved.version+1},102,103)).status,409);
            const reopened=await call('put','/api/pos/pedido/:nro/reabrir',{empresa:2,version:moved.version+1},{nro:moving.nroTicket}); assert.equal(reopened.status,200);
            const current=await call('get','/api/pos/pedido',{}, {},{empresa:2,mesa:102});
            passed++; console.log('✓ invalid/occupied/reserved/special/company/stale/commercial-conflict/pre-sale transfers are rejected without mutation');
            await pool.request().query(`CREATE TRIGGER [${schema}].[RejectTransferPrint] ON Impresion_trabajos AFTER INSERT AS THROW 51000,'Injected transfer print failure',1;`);
            const failed=await move(current,102,103); assert.equal(failed.status,500);
            assert.equal((await call('get','/api/pos/pedido/:nro/ubicacion',{}, {nro:moving.nroTicket},{empresa:2})).mesa,102);
            assert.equal((await pool.request().query('SELECT COUNT(*) n FROM Pedido_traslados')).recordset[0].n,1);
            await pool.request().query(`DROP TRIGGER [${schema}].[RejectTransferPrint]`);
            passed++; console.log('✓ queue failure rolls back transfer, version, both tables and audit atomically');
            const reverse=await move(current,102,101); assert.equal(reverse.status,200,JSON.stringify(reverse));
            const originalRetry=await move(moving,101,102,key); assert.equal(originalRetry.mesa,101); assert.equal(originalRetry.yaRealizado,true);
            passed++; console.log('✓ reverse transfer is a new audit; retry of an older transfer returns current location without moving again');
            // Confirm workers claim standalone notices and preserve physical queue serialization.
            await pool.request().query("UPDATE Impresion_trabajos SET Estado='error'; UPDATE Impresion_barra_trabajos SET Estado='error';");
            for (const job of moved.avisos) await pool.request().input('id',job.Id).query(`UPDATE ${job.Destino==='barra'?'Impresion_barra_trabajos':'Impresion_trabajos'} SET Estado='en_cola' WHERE Id=@id`);
            let inFlight=0,maxFlight=0; const docs=[],notifications=[];
            const sharedTransport={async send(doc){inFlight++;maxFlight=Math.max(maxFlight,inFlight);docs.push(doc);await new Promise(r=>setTimeout(r,20));inFlight--;return {transmitted:true};}};
            const stopShared=require('../lib/print-worker').startPrintWorker({transport:sharedTransport,intervalMs:15,notify:e=>notifications.push(e)});
            const stopBar=require('../lib/print-worker').startPrintWorker({destination:'barra',transport:{async send(doc){docs.push(doc);return {transmitted:true};}},intervalMs:15,notify:e=>notifications.push(e)});
            try { await waitFor(()=>notifications.length===3); } finally {stopShared();stopBar();await new Promise(r=>setTimeout(r,80));}
            assert.equal(maxFlight,1);assert.equal(docs.length,3);assert.ok(notifications.every(e=>e.trasladoId===moved.trasladoId && e.envioId===null));
            const reprintKey=randomUUID();
            const reprintTransfer=()=>call('post','/api/pos/pedido/:nro/traslados/:traslado/reimprimir',{empresa:2,clave:reprintKey,destino:'cocina'},{nro:moving.nroTicket,traslado:moved.trasladoId});
            const rp=await reprintTransfer();assert.equal(rp.status,200,JSON.stringify(rp));assert.equal((await reprintTransfer()).trabajoId,rp.trabajoId);
            assert.match((await pool.request().input('id',rp.trabajoId).query('SELECT Documento FROM Impresion_trabajos WHERE Id=@id')).recordset[0].Documento,/REIMPRESIÓN/);
            passed++;console.log('✓ standalone notices use real shared/bar workers, publish transfer status, and reprint idempotently');
        } finally {
            if(transferBarEnabled===undefined) delete process.env.BAR_PRINTER_ENABLED;else process.env.BAR_PRINTER_ENABLED=transferBarEnabled;
            if(transferBarHost===undefined) delete process.env.BAR_PRINTER_HOST;else process.env.BAR_PRINTER_HOST=transferBarHost;
        }
        const a=await transferSave(105), b=await transferSave(106);
        const race=await Promise.all([move(a,105,107),move(b,106,107)]);assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
        assert.equal((await pool.request().query('SELECT COUNT(*) n FROM Ticket_c WHERE NroMesa=107 AND Estado IN(1,2)')).recordset[0].n,1);
        passed++;console.log('✓ concurrent transfers to one destination have exactly one winner');
        const pending=await transferSave(108);const pendingMove=await move(pending,108,109);assert.equal(pendingMove.status,200,JSON.stringify(pendingMove));
        assert.equal(pendingMove.avisos.length,0);assert.equal(pendingMove.cocina.pendientes,1);
        const oldSave=await call('post','/api/pos/pedido',{empresa:2,mesa:108,mozo:640,turno:1,nroTicket:pending.nroTicket,version:pending.version,items:[{...base,lineaId:pending.items[0].lineaId}]});assert.equal(oldSave.status,409);
        passed++;console.log('✓ unsent items remain pending with no notice; stale save at origin cannot overwrite the moved order');
        const raceOrder=await transferSave(110), raceBody={empresa:2,version:raceOrder.version,clave:randomUUID()};
        const sendRace=await Promise.all([move(raceOrder,110,111),call('post','/api/pos/pedido/:nro/enviar-cocina',raceBody,{nro:raceOrder.nroTicket})]);
        assert.deepEqual(sendRace.map(r=>r.status).sort(),[200,409]);
        const deletionOrder=await transferSave(112);
        const deleteRace=await Promise.all([move(deletionOrder,112,113),call('delete','/api/pos/comanda/:nro',{version:deletionOrder.version,clave:randomUUID()},{nro:deletionOrder.nroTicket},{empresa:2})]);
        assert.equal(deleteRace.filter(r=>r.status===200).length,1);assert.ok(deleteRace.some(r=>[404,409].includes(r.status)));
        passed++;console.log('✓ transfer versus send/delete serializes safely through ticket version');


        for (const empresa of [4,6]) {
            let cfg=await configGet(empresa); cfg=await configPut(empresa,{activo:false,tarifa:1,version:cfg.version});
            await pool.request().input('empresa',empresa).query('INSERT Mesas VALUES(101,@empresa,1),(102,@empresa,1)');
            const employee=empresa===4?614:616;
            await pool.request().input('empresa',empresa).input('mozo',employee).query("IF NOT EXISTS(SELECT 1 FROM Empleados WHERE Codemp=@mozo) INSERT Empleados VALUES(@mozo,'Mozo traslado',@empresa,3,NULL)");
            const order=await call('post','/api/pos/pedido',{empresa,mesa:101,mozo:employee,turno:1,items:[{...base,lineaId:randomUUID(),codPro:String(empresa).padStart(2,'0')+'991',precioVersion:cfg.version}]});
            assert.equal(order.status,200,JSON.stringify(order));
            const moved=await move(order,101,102,randomUUID(),{empresa});assert.equal(moved.status,200,JSON.stringify(moved));assert.equal(moved.pedido.Empresa,empresa);
        }
        passed++;console.log('✓ transfers also preserve company isolation for companies 4 and 6 with overlapping table numbers');
        const closingOrder=await transferSave(114);
        const closingSend=await call('post','/api/pos/pedido/:nro/enviar-cocina',{empresa:2,version:closingOrder.version,clave:randomUUID()},{nro:closingOrder.nroTicket});
        const closingMove=await move(closingSend,114,115);assert.equal(closingMove.status,200,JSON.stringify(closingMove));
        await pool.request().input('nro',closingOrder.nroTicket).query(`UPDATE Ticket_c SET Estado=3,Fecha='20200101',Turno=1 WHERE NroTicket=@nro;
            UPDATE Cocina_estados SET Estado=4 WHERE NroTicket=@nro;
            UPDATE j SET Estado='enviado' FROM Impresion_trabajos j JOIN Cocina_envios e ON e.Id=j.EnvioId WHERE e.NroTicket=@nro;`);
        const transferScope={empresa:2,turno:1,fechaNegocio:'2020-01-01'};
        const transferPin=process.env.MAINTENANCE_PIN_HASH;process.env.MAINTENANCE_PIN_HASH=require('bcryptjs').hashSync('2468',4);
        const blockedClose=await call('get','/api/admin/cierres/preview',{}, {},transferScope);assert.equal(blockedClose.status,200,JSON.stringify(blockedClose));assert.equal(blockedClose.bloqueos.impresionesActivas,1);
        await pool.request().input('transfer',closingMove.trasladoId).query("UPDATE Impresion_trabajos SET Estado='enviado' WHERE TrasladoId=@transfer");
        try {
            const closure=await call('post','/api/admin/cierres',{...transferScope,pin:'2468',confirmacion:'CERRAR TURNO',clave:randomUUID()});assert.equal(closure.status,200,JSON.stringify(closure));assert.equal(closure.conteos.Pedido_traslados,1);
            const archive=JSON.parse((await pool.request().input('id',closure.id).query('SELECT Payload FROM Cierre_turno_archivos WHERE CierreId=@id')).recordset[0].Payload);
            assert.equal(archive.tables.Pedido_traslados.length,1);assert.ok(archive.tables.Impresion_trabajos.some(j=>j.TrasladoId));
            await pool.request().input('id',closure.id).query('UPDATE Cierres_turno SET PurgaProgramada=DATEADD(DAY,-1,SYSUTCDATETIME()) WHERE Id=@id');
            const purged=await call('post','/api/admin/cierres/:id/purgar',{pin:'2468',confirmacion:'PURGAR DATOS',clave:randomUUID()},{id:closure.id});assert.equal(purged.status,200,JSON.stringify(purged));
            assert.equal((await pool.request().input('nro',closingOrder.nroTicket).query('SELECT COUNT(*) n FROM Pedido_traslados WHERE NroTicket=@nro')).recordset[0].n,0);
        } finally { if(transferPin===undefined)delete process.env.MAINTENANCE_PIN_HASH;else process.env.MAINTENANCE_PIN_HASH=transferPin; }
        passed++;console.log('✓ closure blocks pending transfer notices, archives them with audit, and purges their foreign keys safely');

        // Fase 85: vigilancia de comandas sobre datos reales de la cola.
        await pool.request().query('INSERT Mesas VALUES(120,2,1)');
        const tableWatch = require('../lib/table-watch');
        const watch = async () => { tableWatch.invalidate(); const r = await call('get','/api/pos/tables/vigilancia',{}, {}, {empresa:2}); assert.equal(r.status,200,JSON.stringify(r)); return r; };
        const watched = async () => (await watch()).mesas.find(m => m.mesa === 120);
        const watchSave = (items, version, nroTicket) => call('post','/api/pos/pedido',{empresa:2,mesa:120,mozo:640,turno:1,version,nroTicket,
            items:items.map(l=>({...l,precioVersion:fallbackCfg.version}))});
        const watchOrder = await watchSave([{ ...base, lineaId: randomUUID(), notasRapidas: [], nota: '' }]);
        assert.equal(watchOrder.status,200,JSON.stringify(watchOrder));
        let watchedTable = await watched();
        assert.ok(watchedTable.sinEnviarSegundos >= 0 && watchedTable.abiertaSegundos >= 0); assert.equal(watchedTable.usuario,'QA'); assert.deepEqual(watchedTable.comandas,[]);
        process.env.PRINTER_ENABLED = 'false';
        const watchSend = await call('post','/api/pos/pedido/:nro/enviar-cocina',{empresa:2,version:watchOrder.version,clave:randomUUID()},{nro:watchOrder.nroTicket});
        process.env.PRINTER_ENABLED = 'true';
        assert.equal(watchSend.status,200,JSON.stringify(watchSend));
        watchedTable = await watched();
        assert.equal(watchedTable.sinEnviarSegundos,null);
        assert.deepEqual(watchedTable.comandas.map(c => [c.envioId,c.destino,c.estado]),[[watchSend.envioId,'cocina','sin_comanda']]);
        passed++; console.log('✓ watch: unsent products tracked from save and cleared by send; a send without job is reported');
        const rebuilt = await call('post','/api/pos/pedido/:nro/envios/:envio/reimprimir',{empresa:2,clave:randomUUID(),destino:'cocina'},{nro:watchOrder.nroTicket,envio:watchSend.envioId});
        assert.equal(rebuilt.status,200,JSON.stringify(rebuilt));
        const rebuiltJob = (await pool.request().input('job',rebuilt.trabajoId).query('SELECT Documento,ReimpresionDe FROM Impresion_trabajos WHERE Id=@job')).recordset[0];
        assert.match(rebuiltJob.Documento,/^\*\*\* REIMPRESIÓN \*\*\*\n/); assert.match(rebuiltJob.Documento,/COMANDA DE COCINA/); assert.match(rebuiltJob.Documento,/Arroz con mariscos/);
        assert.equal(rebuiltJob.ReimpresionDe,null);
        assert.equal((await watched()).comandas[0].estado,'en_cola');
        await pool.request().input('job',rebuilt.trabajoId).query("UPDATE Impresion_trabajos SET Estado='error' WHERE Id=@job");
        assert.equal((await watched()).comandas[0].estado,'error');
        const reprintedAgain = await call('post','/api/pos/pedido/:nro/envios/:envio/reimprimir',{empresa:2,clave:randomUUID(),destino:'cocina'},{nro:watchOrder.nroTicket,envio:watchSend.envioId});
        assert.equal(reprintedAgain.status,200,JSON.stringify(reprintedAgain));
        const againDoc = (await pool.request().input('job',reprintedAgain.trabajoId).query('SELECT Documento FROM Impresion_trabajos WHERE Id=@job')).recordset[0].Documento;
        assert.equal((againDoc.match(/REIMPRESIÓN/g) || []).length,1);
        await pool.request().input('job',reprintedAgain.trabajoId).query("UPDATE Impresion_trabajos SET Estado='enviado' WHERE Id=@job");
        assert.deepEqual((await watched()).comandas,[]);
        passed++; console.log('✓ watch: missing comanda is rebuilt on reprint, single reprint header, resolved once transmitted');
        const watchCurrent = await call('get','/api/pos/pedido',{}, {}, { empresa: 2, mesa: 120 });
        const watchMore = await watchSave([...watchCurrent.items.map(i => ({ ...i, codPro: i.Codpro, nombre: i.Descripcion, cantidad: i.Cantidad, precio: i.Precio })),
            { ...base, lineaId: randomUUID(), notasRapidas: [], nota: 'Segundo envío' }], watchCurrent.version, watchCurrent.nroTicket);
        assert.equal(watchMore.status,200,JSON.stringify(watchMore));
        const secondSend = await call('post','/api/pos/pedido/:nro/enviar-cocina',{empresa:2,version:watchMore.version,clave:randomUUID()},{nro:watchOrder.nroTicket});
        assert.equal(secondSend.status,200,JSON.stringify(secondSend));
        await pool.request().input('envio',secondSend.envioId).query("UPDATE Impresion_trabajos SET Estado='error',Actualizado=SYSUTCDATETIME() WHERE EnvioId=@envio");
        const watchFinal = await watchSave([...watchMore.items.map(i => ({ ...i, codPro: i.Codpro, nombre: i.Descripcion, cantidad: i.Cantidad, precio: i.Precio })),
            { ...base, lineaId: randomUUID(), notasRapidas: [], nota: 'Tercer envío' }], secondSend.version, watchOrder.nroTicket);
        assert.equal(watchFinal.status,200,JSON.stringify(watchFinal));
        const thirdSend = await call('post','/api/pos/pedido/:nro/enviar-cocina',{empresa:2,version:watchFinal.version,clave:randomUUID()},{nro:watchOrder.nroTicket});
        assert.equal(thirdSend.status,200,JSON.stringify(thirdSend));
        await pool.request().input('envio',thirdSend.envioId).query("UPDATE Impresion_trabajos SET Estado='enviado' WHERE EnvioId=@envio");
        // El último resultado de la cola es el error: la impresora se considera caída.
        await pool.request().input('envio',secondSend.envioId).query("UPDATE Impresion_trabajos SET Actualizado=DATEADD(SECOND,2,SYSUTCDATETIME()) WHERE EnvioId=@envio");
        let watchAll = await watch();
        assert.deepEqual(watchAll.mesas.find(m => m.mesa === 120).comandas.map(c => [c.envioId,c.estado]),[[secondSend.envioId,'error']], 'un error anterior no queda tapado por un envío posterior');
        assert.equal(watchAll.impresoras.find(p => p.destino === 'cocina').estado,'caida');
        const badConfirm = await call('post','/api/pos/pedido/:nro/envios/:envio/confirmar-aviso',{empresa:2,destino:'otro'},{nro:watchOrder.nroTicket,envio:secondSend.envioId});
        assert.equal(badConfirm.status,400);
        for (let i = 0; i < 2; i++) {
            const confirmed = await call('post','/api/pos/pedido/:nro/envios/:envio/confirmar-aviso',{empresa:2,destino:'cocina'},{nro:watchOrder.nroTicket,envio:secondSend.envioId});
            assert.equal(confirmed.status,200,JSON.stringify(confirmed));
        }
        assert.equal((await pool.request().input('envio',secondSend.envioId).query('SELECT COUNT(*) n FROM Impresion_avisos_confirmados WHERE EnvioId=@envio')).recordset[0].n,1);
        assert.ok(orderEvents.some(e => e.type === 'mesa_updated' && e.numero === 120));
        assert.deepEqual((await watched()).comandas,[]);
        await pool.request().input('envio',thirdSend.envioId).query("UPDATE Impresion_trabajos SET Actualizado=DATEADD(SECOND,5,SYSUTCDATETIME()) WHERE EnvioId=@envio");
        watchAll = await watch();
        assert.notEqual(watchAll.impresoras.find(p => p.destino === 'cocina').estado,'caida');
        assert.ok(!watchAll.impresoras.some(p => p.destino === 'barra') || process.env.BAR_PRINTER_ENABLED === 'true');
        passed++; console.log('✓ watch: older failed send stays visible, printer health, idempotent human confirmation');

        console.log(`${passed} SQL integration scenarios passed.`);
    } finally {
        if (suitePrinterEnabled === undefined) delete process.env.PRINTER_ENABLED; else process.env.PRINTER_ENABLED = suitePrinterEnabled;
        if (suitePrinterHost === undefined) delete process.env.PRINTER_HOST; else process.env.PRINTER_HOST = suitePrinterHost;
        if (suitePrinterProtocol === undefined) delete process.env.PRINTER_PROTOCOL; else process.env.PRINTER_PROTOCOL = suitePrinterProtocol;
        if (suiteBarProtocol === undefined) delete process.env.BAR_PRINTER_PROTOCOL; else process.env.BAR_PRINTER_PROTOCOL = suiteBarProtocol;
        sql.Request.prototype.query = originalQuery; sql.Request.prototype.input = originalInput;
        // Only objects inside the generated test schema are eligible for cleanup.
        for (const table of ['Pedido_pendientes','Impresion_avisos_confirmados','Cocina_visibilidad','Cocina_visibilidad_operaciones','Pedido_guardados','Precios_feriado_historial','Precios_feriado_config','Precios','Cierre_turno_operaciones','Cierre_turno_archivos','Cierres_turno','Impresion_trabajo_destinos','Impresion_barra_trabajos','Impresion_trabajos','Pedido_traslados','Cocina_estados','Cocina_pedidos','Cocina_pedidos_legacy','Cocina_envio_detalles','Cocina_envios','Impresion_linea_rutas','Impresion_linea_destinos','Pedido_lineas','Pedido_control','Pedido_residuos_archivo','Web_sessions','Ticket_d','Ticket_c','Mesas','Productos','Lineas','Empleados','Valores','Tablas','Migrations']) {
            await pool.request().query(`IF OBJECT_ID('[${schema}].[${table}]') IS NOT NULL DROP TABLE [${schema}].[${table}]`);
        }
        await pool.request().query(`DROP SCHEMA [${schema}]`); await pool.close();
        console.log('SQL integration: fixture schema removed.');
    }
}
main().catch(e => { console.error(e.stack || e.message); process.exitCode=1; });
