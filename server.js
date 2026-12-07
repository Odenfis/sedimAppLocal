const express = require('express');
const session = require('express-session');
const path = require('path');
const { getConnection, closeConnections, sql } = require('./db');
const runMigrations = require('./migrate');
const SqlSessionStore = require('./lib/sql-session-store');
const requestContext = require('./lib/request-context');
const { assertOperationalSchema } = require('./lib/schema-readiness');
const { createHealthHandler } = require('./lib/health');
const { normalizeCompany } = require('./lib/company-context');
const activeShift = require('./lib/active-shift');
const holidayPrices = require('./lib/holiday-prices');
const { employeeEligibilitySql } = require('./lib/employee-scope');
const localTls = require('./lib/local-tls');
const { printerConfigured, printerConfigWarnings } = require('./lib/print-config');

const app = express();
const PORT = process.env.PORT || 3000;
const TLS = (() => {
    try { return localTls.tlsConfig(); }
    catch (error) { console.error(`HTTPS deshabilitado: ${error.message}`); return { enabled: false, caFile: localTls.tlsConfig({}).caFile }; }
})();
const SESSION_TTL_MS = 1000 * 60 * 60 * 24;
const sessionStore = new SqlSessionStore({ ttlMs: SESSION_TTL_MS });
const loginAttempts = new Map();
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_LOCK_MS = 5 * 60 * 1000;

function enabled(value) { return String(value).toLowerCase() === 'true'; }
function features() {
    return {
        printerEnabled: printerConfigured(process.env, 'cocina'),
        barPrinterEnabled: printerConfigured(process.env, 'barra'),
        closuresEnabled: Boolean(process.env.MAINTENANCE_PIN_HASH)
    };
}
function validateProductionConfig() {
    const missing = ['DB_USER', 'DB_PASS', 'DB_SERVER', 'DB_NAME', 'SESSION_SECRET'].filter(name => !process.env[name]);
    if (missing.length) throw new Error(`Faltan variables obligatorias: ${missing.join(', ')}`);
    const forbiddenSecrets = ['secret', 'cambiame_por_algo_seguro', 'reemplace_con_un_valor_aleatorio_de_32_caracteres_o_mas'];
    if (forbiddenSecrets.includes(process.env.SESSION_SECRET) || process.env.SESSION_SECRET.length < 32) {
        throw new Error('SESSION_SECRET debe ser único y tener al menos 32 caracteres');
    }
    const numeric = {
        DB_POOL_MAX: process.env.DB_POOL_MAX || 20,
        DB_POOL_MIN: process.env.DB_POOL_MIN || 2,
        DB_POOL_IDLE_TIMEOUT_MS: process.env.DB_POOL_IDLE_TIMEOUT_MS || 30000,
        DB_CONNECTION_TIMEOUT_MS: process.env.DB_CONNECTION_TIMEOUT_MS || 5000,
        DB_REQUEST_TIMEOUT_MS: process.env.DB_REQUEST_TIMEOUT_MS || 10000,
        SLOW_REQUEST_MS: process.env.SLOW_REQUEST_MS || 750,
        BAR_PRINTER_PORT: process.env.BAR_PRINTER_PORT || 9100,
        BAR_PRINTER_TIMEOUT_MS: process.env.BAR_PRINTER_TIMEOUT_MS || 5000
    };
    for (const [name, value] of Object.entries(numeric)) {
        if (!Number.isInteger(Number(value)) || Number(value) < 0) throw new Error(`${name} debe ser un entero no negativo`);
    }
    if (Number(numeric.DB_POOL_MIN) > Number(numeric.DB_POOL_MAX) || Number(numeric.DB_POOL_MAX) < 1) {
        throw new Error('DB_POOL_MAX debe ser positivo y mayor o igual a DB_POOL_MIN');
    }
    if (enabled(process.env.PRINTER_ENABLED) && !process.env.PRINTER_HOST) throw new Error('PRINTER_HOST es obligatorio cuando PRINTER_ENABLED=true');
    if (enabled(process.env.BAR_PRINTER_ENABLED) && !process.env.BAR_PRINTER_HOST) throw new Error('BAR_PRINTER_HOST es obligatorio cuando BAR_PRINTER_ENABLED=true');
    localTls.tlsConfig();
}
function internalError(res, error, context, req = null) {
    if (error?.status) {
        const diagnosticId = requestContext.diagnosticId(res);
        console.warn(JSON.stringify({ type: 'api_rejection', diagnosticId, context, method: req?.method,
            status: error.status, errorCode: error.errorCode || null, request: requestContext.safeRequest(req) }));
        return res.status(error.status).json({ success: false, message: error.message,
            ...(error.errorCode ? { errorCode: error.errorCode } : {}), diagnosticId, retryable: false });
    }
    const { diagnosticId, classification, body } = requestContext.errorPayload(res, error);
    console.error(JSON.stringify({ type: 'api_error', diagnosticId, context, classification: classification.kind,
        error: requestContext.safeError(error) }));
    res.status(classification.status).json(body);
}

app.disable('x-powered-by');
if (enabled(process.env.TRUST_PROXY)) app.set('trust proxy', 1);
app.use(requestContext.start);
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
    next();
});

app.use(localTls.redirectMiddleware(TLS));
app.use(express.json({ limit: '512kb' }));
app.use('/vendor/fontawesome', express.static(path.join(__dirname, 'node_modules/@fortawesome/fontawesome-free')));
app.use(express.static('public', { setHeaders(res, filePath) {
    if (/\.(?:html|js)$/i.test(filePath)) res.setHeader('Cache-Control', 'no-cache, must-revalidate');
} }));
app.use(session({
    name: 'sedim.sid',
    secret: process.env.SESSION_SECRET || 'development-only-session-secret-32',
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    cookie: { secure: enabled(process.env.COOKIE_SECURE), httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS }
}));

function isAuthenticated(req, res, next) {
    if (req.session.user) return next();
    res.status(401).json({ message: 'No autorizado' });
}

app.get('/', (req, res) => res.redirect('/login.html'));
app.get('/healthz', createHealthHandler({ getConnection, assertOperationalSchema,
    logger: message => console.error(message), safeError: requestContext.safeError }));
// Fase 81: certificado público de la CA local (nunca la clave) y estado de HTTPS para la página de instalación.
app.get('/ca.crt', (req, res) => {
    if (!localTls.caAvailable(TLS)) return res.status(404).type('text/plain').send('Certificado no generado');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', 'attachment; filename="sedimapp-ca.crt"');
    res.type('application/x-x509-ca-cert').sendFile(path.resolve(TLS.caFile));
});
app.get('/instalar-certificado', (req, res) => res.sendFile(path.join(__dirname, 'public', 'instalar-certificado.html')));
app.get('/tls-info', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ enabled: TLS.enabled && Boolean(httpsServer), port: TLS.enabled ? TLS.port : null,
        caAvailable: localTls.caAvailable(TLS), caFingerprint: localTls.caFingerprint(TLS), secure: req.secure });
});

// ==========================================
//  LOGIN Y SESIÓN
// ==========================================
app.post('/api/login', async (req, res) => {
    const { usuario, password } = req.body || {};
    const key = req.ip;
    const attempt = loginAttempts.get(key);
    if (attempt?.lockedUntil > Date.now()) return res.status(429).json({ message: 'Demasiados intentos. Espere cinco minutos.' });
    try {
        const pool = await getConnection();
        const result = await pool.request().input('usuario', sql.NVarChar, usuario)
            .query('SELECT Usuario, Password FROM Usuarios WHERE Usuario = @usuario');

        if (result.recordset.length === 0) return loginFailed(key, res);
        const user = result.recordset[0];
        const realPassword = desencriptarPassword(String(user.Password || ''));
        if (password !== realPassword) return loginFailed(key, res);

        loginAttempts.delete(key);
        req.session.user = { usuario: user.Usuario };
        req.session.save(error => error ? internalError(res, error, 'Guardar sesión') : res.json({ message: 'Login exitoso', user: req.session.user, features: features() }));
    } catch (error) { internalError(res, error, 'Login'); }
});

function loginFailed(key, res) {
    const state = loginAttempts.get(key) || { failures: 0, lockedUntil: 0 };
    state.failures++;
    if (state.failures >= LOGIN_MAX_ATTEMPTS) { state.failures = 0; state.lockedUntil = Date.now() + LOGIN_LOCK_MS; }
    loginAttempts.set(key, state);
    return res.status(400).json({ message: 'Usuario o contraseña incorrectos' });
}

app.post('/api/logout', (req, res) => req.session.destroy(error => error ? internalError(res, error, 'Cerrar sesión') : res.json({ message: 'Sesión cerrada' })));
app.get('/api/session', (req, res) => { req.session.user ? res.json({ user: req.session.user, features: features() }) : res.status(401).send(); });

app.get('/api/users', async (req, res) => {
    const { q } = req.query;
    try {
        const pool = await getConnection();
        const request = pool.request();
        let query = "SELECT Usuario FROM Usuarios";
        if (q) {
            query += " WHERE Usuario LIKE @q + '%'";
            request.input('q', sql.NVarChar, q);
        }
        query += " ORDER BY Usuario";
        const result = await requestContext.measureSql(() => request.query(query), 'users_list');
        res.json(result.recordset);
    } catch (error) {
        internalError(res, error, 'Listar usuarios');
    }
});

// ==========================================
//  SERVER-SENT EVENTS (REAL-TIME)
// ==========================================
let httpsServer = null;
const sseClients = new Set();

app.get('/api/events', isAuthenticated, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    res.write(':ok\n\n');

    const sendEvent = (data) => {
        res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    sseClients.add(res);
    console.log(`SSE: Cliente conectado. Total: ${sseClients.size}`);

    const heartbeat = setInterval(() => {
        res.write(':heartbeat\n\n');
    }, 30000);

    req.on('close', () => {
        sseClients.delete(res);
        clearInterval(heartbeat);
        console.log(`SSE: Cliente desconectado. Total: ${sseClients.size}`);
    });
});

const WATCH_EVENTS = new Set(['mesa_updated', 'cocina_updated', 'impresion_updated']);
function broadcastSSE(event) {
    // Fase 85: la vigilancia de comandas se vuelve a leer tras cualquier cambio de mesa, cocina o impresión.
    if (WATCH_EVENTS.has(event?.type)) require('./lib/table-watch').invalidate(event.empresa);
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of sseClients) {
        client.write(data);
    }
}

// ==========================================
//  POS DE VENTAS
// ==========================================
app.get('/api/pos/tables', isAuthenticated, async (req, res) => {
    const { empresa } = req.query;
    try {
        const pool = await getConnection();
        let query = "SELECT Numero, Ambiente, Estado, CONVERT(INT, Empresa) Empresa FROM Mesas";
        const request = pool.request();
        if (empresa) {
            const normalized = normalizeCompany(empresa);
            query += " WHERE Empresa = @empresa";
            request.input('empresa', sql.Int, normalized.empresa);
        }
        query += " ORDER BY Numero";
        const result = await requestContext.measureSql(() => request.query(query), 'pos_tables');
        res.json(result.recordset);
    } catch (e) { internalError(res, e, 'Listar mesas', req); }
});

app.put('/api/pos/tables/:numero/estado', isAuthenticated, async (req, res) => {
    const { numero } = req.params;
    const { estado, empresa } = req.body;
    try {
        const company = normalizeCompany(empresa).empresa, mesa = Number(numero);
        if (!Number.isInteger(mesa) || Number(estado) !== 3) return res.status(400).json({ success: false, message: 'Estado de reserva inválido' });
        const orders = require('./lib/orders');
        const result = await orders.transaction(async db => {
            await orders.lock(db, `mesa:${company}:${mesa}`);
            const occupied = await orders.query(db, `SELECT Estado FROM Mesas WITH(UPDLOCK,HOLDLOCK) WHERE Numero=@mesa AND Empresa=@empresa`, { mesa, empresa: company });
            if (!occupied.recordset.length) return { rowsAffected: [0] };
            const cfg = await orders.query(db, `SELECT c_describe FROM Tablas WHERE n_codtabla=23 AND n_numero=@numero`, { numero: company === 2 ? 1 : company === 4 ? 2 : 5 });
            const active = await orders.query(db, `SELECT TOP 1 NroTicket FROM Ticket_c WHERE NroMesa=@mesa AND Estado IN(1,2) AND NroTicket LIKE @prefix`,
                { mesa, prefix: cfg.recordset[0]?.c_describe.trim().split('-')[0] + '-%' });
            if (occupied.recordset[0].Estado !== 1 || active.recordset.length) { const e = new Error('La mesa ya no está libre'); e.status = 409; throw e; }
            return orders.query(db, 'UPDATE Mesas SET Estado=3 WHERE Numero=@mesa AND Empresa=@empresa', { mesa, empresa: company });
        });

        if (result.rowsAffected[0] > 0) {
            broadcastSSE({ type: 'mesa_updated', numero: parseInt(numero), empresa: parseInt(empresa) });
            res.json({ success: true, message: 'Estado actualizado' });
        } else {
            res.status(404).json({ success: false, message: 'Mesa no encontrada' });
        }
    } catch (e) { internalError(res, e, 'Actualizar mesa'); }
});

app.put('/api/pos/tables/:numero/liberar-reservada', isAuthenticated, async (req, res) => {
    const { numero } = req.params;
    const { empresa } = req.body;
    try {
        const pool = await getConnection();
        const request = pool.request();
        request.input('numero', sql.Int, parseInt(numero));
        request.input('empresa', sql.Int, parseInt(empresa));

        const checkQuery = "SELECT Estado FROM Mesas WHERE Numero = @numero AND Empresa = @empresa";
        const mesaCheck = await request.query(checkQuery);

        if (mesaCheck.recordset.length === 0) {
            return res.status(404).json({ success: false, message: 'Mesa no encontrada' });
        }

        if (mesaCheck.recordset[0].Estado !== 3) {
            return res.status(400).json({ success: false, message: 'Solo se pueden liberar mesas reservadas' });
        }

        const updateQuery = "UPDATE Mesas SET Estado = 1 WHERE Numero = @numero AND Empresa = @empresa";
        await pool.request().input('numero', sql.Int, parseInt(numero)).input('empresa', sql.Int, parseInt(empresa)).query(updateQuery);

        broadcastSSE({ type: 'mesa_updated', numero: parseInt(numero), empresa: parseInt(empresa) });
        res.json({ success: true, message: 'Mesa liberada' });
    } catch (e) { internalError(res, e, 'Liberar mesa'); }
});

app.get('/api/pos/mozos', isAuthenticated, async (req, res) => {
    const { empresa, mesa } = req.query;
    try {
        const company = normalizeCompany(empresa).empresa;
        if (mesa != null && (!/^\d+$/.test(String(mesa)) || !Number.isSafeInteger(Number(mesa)))) {
            return res.status(400).json({ success: false, message: 'Mesa inválida' });
        }
        const pool = await getConnection();
        const request = pool.request();
        request.input('empresa', sql.Int, company);

        const result = await requestContext.measureSql(() => request.query(`
            SELECT Codemp, Nombre 
            FROM Empleados 
            WHERE ${employeeEligibilitySql(company, mesa)}
            ORDER BY Nombre, Codemp
        `), 'pos_mozos');

        res.json(result.recordset);
    } catch (e) { internalError(res, e, 'Listar mozos', req); }
});

function buildPOSCategoriesQuery({ empresa } = {}) {
    let query = `
        SELECT DISTINCT L.Descripcion
        FROM Lineas L
        INNER JOIN Productos P ON P.Clinea = L.CodLinea
        WHERE P.Eliminado = 0 AND P.Tipo = 3
    `;
    if (empresa) query += " AND P.CodPro LIKE @empresa + '%'";
    return query;
}

function buildPOSProductsQuery({ empresa, linea, priceConfig, pricesAvailable = false } = {}) {
    let query = `
        SELECT P.CodPro, P.Nombre, P.PventaMa, P.Afecto, L.Descripcion as Linea${priceConfig ? ', ' + holidayPrices.priceProjection(priceConfig, pricesAvailable) : ''}
        FROM Productos P
        LEFT JOIN Lineas L ON P.Clinea = L.CodLinea
        ${priceConfig ? holidayPrices.priceJoin(pricesAvailable) : ''}
        WHERE P.Eliminado = 0 AND P.Tipo = 3
    `;
    if (empresa) query += " AND P.CodPro LIKE @empresa + '%'";
    if (linea) query += ' AND L.Descripcion = @linea';
    return query + ' ORDER BY P.Nombre ASC';
}

app.get('/api/pos/categories', isAuthenticated, async (req, res) => {
    const { empresa } = req.query;
    try {
        const pool = await getConnection();
        const request = pool.request();
        const query = buildPOSCategoriesQuery({ empresa });
        if (empresa) {
            request.input('empresa', sql.VarChar, empresa);
        }
        const result = await requestContext.measureSql(() => request.query(query), 'pos_categories');
        res.json(result.recordset.map(r => r.Descripcion));
    } catch (e) { internalError(res, e, 'Listar categorías'); }
});

app.get('/api/pos/config', isAuthenticated, async (req, res) => {
    try {
        const pool = await getConnection();
        const result = await requestContext.measureSql(() => pool.request().query(`SELECT c_valor, n_valor FROM Valores WHERE c_valor IN ('Igv', 'Igvv')`), 'pos_config');
        const config = {};
        result.recordset.forEach(r => {
            config[r.c_valor.trim().toLowerCase()] = r.n_valor;
        });
        res.json({ igv: config.igv || 18, igvv: config.igvv || 10.5 });
    } catch (e) { internalError(res, e, 'Configuración POS'); }
});

// Fase 78: turno activo por empresa (Tablas n_codtabla=201). Solo lectura.
app.get('/api/pos/turno-activo', isAuthenticated, async (req, res) => {
    try {
        const pool = await getConnection();
        const execute = (text, values) => {
            const request = pool.request();
            for (const [key, value] of Object.entries(values)) request.input(key, sql.Int, value);
            return requestContext.measureSql(() => request.query(text), 'pos_active_shift');
        };
        res.set('Cache-Control', 'no-store');
        res.json({ success: true, ...await activeShift.readActiveShift(execute, req.query.empresa) });
    } catch (e) { internalError(res, e, 'Turno activo', req); }
});

app.get('/api/pos/products', isAuthenticated, async (req, res) => {
    const { empresa, linea } = req.query;
    try {
        const pool = await getConnection();
        const request = pool.request();
        const priceConfig = await holidayPrices.readConfig(pool, empresa);
        const pricesAvailable = priceConfig.activo && await holidayPrices.priceSchema(pool);
        if (priceConfig.activo && !pricesAvailable) throw Object.assign(new Error('La tarifa activa no está disponible. Revise Configuraciones.'), { status: 503, errorCode: 'HOLIDAY_PRICES_UNAVAILABLE' });
        const query = buildPOSProductsQuery({ empresa: priceConfig.empresa, linea, priceConfig, pricesAvailable });
        if (empresa) {
            request.input('empresa', sql.VarChar, priceConfig.empresa);
        }
        if (linea) {
            request.input('linea', sql.VarChar, linea);
        }
        const result = await requestContext.measureSql(() => request.query(query), 'pos_products');
        res.set('Cache-Control', 'no-store');
        res.json(result.recordset.map(p => ({ ...p, ...holidayPrices.resolvePrice(p, priceConfig) })));
    } catch (e) { internalError(res, e, 'Listar productos'); }
});

holidayPrices.install(app, isAuthenticated, broadcastSSE);
require('./lib/orders').install(app, isAuthenticated, broadcastSSE);
require('./lib/shift-closures').install(app, isAuthenticated, broadcastSSE);

app.use((error, req, res, next) => {
    if (!req.path.startsWith('/api/') || res.headersSent) return next(error);
    internalError(res, error, 'Middleware API');
});

async function start() {
    validateProductionConfig();
    for (const warning of printerConfigWarnings(process.env)) console.warn(warning);
    const MAX_REINTENTOS = 12;
    for (let intento = 1; intento <= MAX_REINTENTOS; intento++) {
        try {
            await runMigrations();
            await assertOperationalSchema(await getConnection());
            const createTransport = protocol => String(protocol || '').toLowerCase() === 'escpos_tcp'
                ? require('./lib/escpos-tcp').createEscPosTcpTransport() : null;
            const { startPrintWorker } = require('./lib/print-worker');
            const stopKitchenPrint = startPrintWorker({ destination: 'cocina', transport: createTransport(process.env.PRINTER_PROTOCOL), notify: broadcastSSE });
            const stopBarPrint = startPrintWorker({ destination: 'barra', transport: createTransport(process.env.BAR_PRINTER_PROTOCOL), notify: broadcastSSE });
            const stopPrint = () => { stopKitchenPrint(); stopBarPrint(); };
            const stopRetention = features().closuresEnabled ? require('./lib/shift-closures').startRetentionWorker() : () => {};
            const server = app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
            if (TLS.enabled) {
                // Un fallo de certificados nunca detiene el servicio: HTTP sigue atendiendo.
                try {
                    httpsServer = require('node:https').createServer(localTls.loadCredentials(TLS), app);
                    httpsServer.on('error', error => { console.error(`HTTPS no disponible: ${error.message}`); httpsServer = null; });
                    httpsServer.listen(TLS.port, () => console.log(`HTTPS running on port ${TLS.port}${TLS.redirect ? ' (redirección activa)' : ''}`));
                } catch (error) { httpsServer = null; console.error(`HTTPS no disponible: ${error.message}`); }
            }
            let stopping = false;
            const shutdown = signal => {
                if (stopping) return; stopping = true;
                console.log(`${signal}: cerrando SedimApp...`);
                stopPrint(); stopRetention(); sessionStore.stop();
                httpsServer?.close();
                server.close(() => closeConnections().finally(() => process.exit(0)));
                setTimeout(() => process.exit(1), 10000).unref();
            };
            process.once('SIGTERM', () => shutdown('SIGTERM'));
            process.once('SIGINT', () => shutdown('SIGINT'));
            return;
        } catch (err) {
            console.error(`[${intento}/${MAX_REINTENTOS}] Inicio no disponible: ${err.message}. Reintentando en 5s...`);
            if (intento < MAX_REINTENTOS) await new Promise(r => setTimeout(r, 5000));
        }
    }
    console.error('No se pudo conectar a la base de datos.');
    console.error('Verifique: DB_SERVER=host.docker.internal en el .env y que SQL Server acepte TCP en el puerto 1433.');
    process.exitCode = 1;
}
if (require.main === module) start().catch(error => {
    console.error(`Configuración inválida: ${error.message}`);
    sessionStore.stop();
    process.exitCode = 1;
});
module.exports = app;
module.exports.features = features;
module.exports.validateProductionConfig = validateProductionConfig;
module.exports.buildPOSCategoriesQuery = buildPOSCategoriesQuery;
module.exports.buildPOSProductsQuery = buildPOSProductsQuery;

function desencriptarPassword(hash) {
    let password = '';
    for (let i = 0; i < hash.length; i++) {
        password += String.fromCharCode(hash.charCodeAt(i) - (i + 1));
    }
    return password;
}

function redondear2(x) {
    return Math.round((x + Number.EPSILON) * 100) / 100;
}

function encriptarPassword(password) {
    let hash = '';
    for (let i = 0; i < password.length; i++) {
        hash += String.fromCharCode(password.charCodeAt(i) + (i + 1));
    }
    return hash;
}
