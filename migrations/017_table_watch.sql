-- Fase 85: vigilancia de comandas. Tablas auxiliares nuevas; no modifica tablas existentes.
-- Pedido_pendientes: desde cuándo una mesa tiene productos guardados sin enviar a cocina.
IF OBJECT_ID('dbo.Pedido_pendientes','U') IS NULL
CREATE TABLE dbo.Pedido_pendientes (
    NroTicket VARCHAR(20) NOT NULL PRIMARY KEY,
    Desde DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
);
-- Impresion_avisos_confirmados: alguien confirmó que el área recibió la comanda aunque el papel no saliera.
IF OBJECT_ID('dbo.Impresion_avisos_confirmados','U') IS NULL
CREATE TABLE dbo.Impresion_avisos_confirmados (
    EnvioId UNIQUEIDENTIFIER NOT NULL,
    Destino VARCHAR(16) NOT NULL CHECK (Destino IN('cocina','bebidas','barra')),
    Usuario NVARCHAR(100) NOT NULL,
    Fecha DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_Impresion_avisos_confirmados PRIMARY KEY (EnvioId, Destino)
);
-- La vigilancia busca los detalles por envío; el índice existente empieza por LineaId.
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='IX_Cocina_envio_detalles_envio' AND object_id=OBJECT_ID('dbo.Cocina_envio_detalles'))
CREATE INDEX IX_Cocina_envio_detalles_envio ON dbo.Cocina_envio_detalles(EnvioId) INCLUDE(LineaId);
