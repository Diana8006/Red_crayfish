const sql = require('mssql');

let pool;

function readConfig() {
  const server = String(process.env.MSSQL_SERVER || 'localhost').trim();
  const database = String(process.env.MSSQL_DATABASE || 'Red_crayfish').trim();
  const user = String(process.env.MSSQL_USER || 'sa').trim();
  const password = String(process.env.MSSQL_PASSWORD || '');
  const instanceName = String(process.env.MSSQL_INSTANCE || '').trim();
  const portText = String(process.env.MSSQL_PORT || '').trim();

  if (!server) throw new Error('В .env не указано MSSQL_SERVER.');
  if (!database) throw new Error('В .env не указано MSSQL_DATABASE.');
  if (!user) throw new Error('В .env не указано MSSQL_USER.');
  if (!password) throw new Error('В .env не указан MSSQL_PASSWORD.');
  if (instanceName && portText) {
    throw new Error('Укажите либо MSSQL_INSTANCE, либо MSSQL_PORT. Одновременно они не используются.');
  }

  const options = {
    encrypt: String(process.env.MSSQL_ENCRYPT || 'false').toLowerCase() === 'true',
    trustServerCertificate: String(process.env.MSSQL_TRUST_SERVER_CERTIFICATE || 'true').toLowerCase() === 'true',
  };
  if (instanceName) options.instanceName = instanceName;

  const config = {
    server,
    database,
    user,
    password,
    options,
    pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
    connectionTimeout: 15000,
    requestTimeout: 30000,
  };

  if (portText) {
    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('MSSQL_PORT должен быть целым числом от 1 до 65535.');
    }
    config.port = port;
  }

  return config;
}

async function connectDatabase() {
  if (pool && pool.connected) return pool;

  const config = readConfig();
  pool = await new sql.ConnectionPool(config).connect();
  try {
    await pool.request().query('SELECT DB_NAME() AS database_name, 1 AS connected');
  } catch (error) {
    await pool.close().catch(() => {});
    pool = null;
    throw error;
  }

  console.log(`[DB] Подключено к Microsoft SQL Server: ${config.server}/${config.database}`);
  return pool;
}

function getPool() {
  if (!pool || !pool.connected) {
    throw new Error('Нет подключения к Microsoft SQL Server. Проверьте запуск сервера и настройки .env.');
  }
  return pool;
}

function bindParameters(request, sqlText, params = []) {
  let index = 0;
  const statement = sqlText.replace(/\?/g, () => {
    const name = `p${index}`;
    const value = params[index] === undefined ? null : params[index];
    if (value === null) request.input(name, sql.NVarChar, null);
    else request.input(name, value);
    index += 1;
    return `@${name}`;
  });

  if (index !== params.length) {
    throw new Error(`Количество SQL-параметров не совпадает: передано ${params.length}, ожидается ${index}.`);
  }
  return statement;
}

async function query(sqlText, params = []) {
  const request = getPool().request();
  const statement = bindParameters(request, sqlText, params);
  const result = await request.query(statement);
  return result.recordset || [];
}

async function insertAndGetId(sqlText, params = []) {
  const rows = await query(`${sqlText}; SELECT CAST(SCOPE_IDENTITY() AS INT) AS insertId;`, params);
  const id = Number(rows[rows.length - 1]?.insertId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error('SQL Server не вернул идентификатор добавленной записи.');
  }
  return id;
}

async function withTransaction(work) {
  const transaction = new sql.Transaction(getPool());
  await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);

  const txQuery = async (sqlText, params = []) => {
    const request = new sql.Request(transaction);
    const statement = bindParameters(request, sqlText, params);
    const result = await request.query(statement);
    return result.recordset || [];
  };

  const txInsertAndGetId = async (sqlText, params = []) => {
    const rows = await txQuery(`${sqlText}; SELECT CAST(SCOPE_IDENTITY() AS INT) AS insertId;`, params);
    const id = Number(rows[rows.length - 1]?.insertId);
    if (!Number.isInteger(id) || id <= 0) throw new Error('Не удалось получить ID новой записи.');
    return id;
  };

  try {
    const result = await work({ query: txQuery, insertAndGetId: txInsertAndGetId });
    await transaction.commit();
    return result;
  } catch (error) {
    try {
      await transaction.rollback();
    } catch (rollbackError) {
      console.error('[DB] Ошибка отката транзакции:', rollbackError.message);
    }
    throw error;
  }
}

async function validateDatabaseSchema() {
  const requiredTables = [
    'roles', 'users', 'categories', 'products', 'product_images',
    'product_sets', 'product_set_items', 'boiling_recipes', 'delivery_zones',
    'orders', 'order_items', 'payment_transactions', 'order_status_history', 'store_settings',
  ];
  const rows = await query(`
    SELECT TABLE_NAME
    FROM INFORMATION_SCHEMA.TABLES
    WHERE TABLE_SCHEMA = N'dbo' AND TABLE_TYPE = N'BASE TABLE'
  `);
  const existing = new Set(rows.map((row) => String(row.TABLE_NAME).toLowerCase()));
  const missing = requiredTables.filter((name) => !existing.has(name.toLowerCase()));
  if (missing.length) {
    throw new Error(`В базе ${process.env.MSSQL_DATABASE || 'Red_crayfish'} не найдены таблицы: ${missing.join(', ')}. Выполните database/setup.sql в SSMS.`);
  }
  return true;
}

async function closeDatabase() {
  if (pool) {
    const current = pool;
    pool = null;
    await current.close();
  }
}

module.exports = {
  connectDatabase,
  validateDatabaseSchema,
  query,
  insertAndGetId,
  withTransaction,
  closeDatabase,
};
