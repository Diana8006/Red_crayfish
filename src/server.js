const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

const express = require('express');
const {
  connectDatabase,
  validateDatabaseSchema,
  closeDatabase,
} = require('./models/database');
const apiRouter = require('./routes/api');
const { attachUser } = require('./utils/auth');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const publicDirectory = path.join(__dirname, '..', 'public');

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error('PORT должен быть целым числом от 1 до 65535.');
}
if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  throw new Error('Укажите SESSION_SECRET длиной не менее 32 символов в файле .env.');
}

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(attachUser);

app.use('/api', apiRouter);
app.use(express.static(publicDirectory, {
  extensions: ['html'],
  maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0,
}));

app.use('/api', (_req, res) => res.status(404).json({ error: 'API-маршрут не найден.' }));
app.use((error, _req, res, _next) => {
  console.error('[HTTP]', error);
  res.status(500).json({ error: 'Внутренняя ошибка сервера.' });
});

let httpServer;
let isShuttingDown = false;

async function startServer() {
  await connectDatabase();
  await validateDatabaseSchema();

  httpServer = app.listen(PORT, () => {
    console.log(`[SERVER] РЕД РАКИ открыт: http://localhost:${PORT}`);
    console.log(`[SERVER] База данных: ${process.env.MSSQL_DATABASE || 'Red_crayfish'}`);
    console.log('[SERVER] Каталог и заказы загружаются из Microsoft SQL Server.');
  });
}

async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[SERVER] Получен сигнал ${signal}. Завершение работы...`);
  if (httpServer) await new Promise((resolve) => httpServer.close(resolve));
  await closeDatabase();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

startServer().catch(async (error) => {
  console.error('[STARTUP] Не удалось запустить сайт:', error.message);
  console.error('[STARTUP] Проверьте .env, доступность SQL Server и наличие таблиц из database/setup.sql.');
  await closeDatabase().catch(() => {});
  process.exit(1);
});
