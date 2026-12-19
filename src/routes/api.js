const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const { query, insertAndGetId, withTransaction } = require('../models/database');
const { hashPassword, verifyPassword, signToken, requireAuth } = require('../utils/auth');
const { cleanString, isValidName, normalizeEmail, normalizeRussianPhone, asPositiveInteger } = require('../utils/validation');

const router = express.Router();
const publicRoot = path.join(__dirname, '..', '..', 'public');
const uploadRoot = path.join(publicRoot, 'images', 'products');
fs.mkdirSync(uploadRoot, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadRoot),
    filename: (_req, file, cb) => {
      const extensionByMime = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
      const extension = extensionByMime[file.mimetype] || path.extname(file.originalname || '').toLowerCase();
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${extension}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const allowed = new Set(['image/jpeg', 'image/png', 'image/webp']);
    if (!allowed.has(file.mimetype)) return cb(new Error('Разрешены только изображения JPG, PNG или WEBP.'));
    cb(null, true);
  },
});

function badRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function isDuplicateKey(error) {
  return error && (error.number === 2627 || error.number === 2601);
}

function isSafeProductImagePath(value) {
  return typeof value === 'string' &&
    /^images\/[a-zA-Z0-9._/-]+\.(?:png|jpe?g|webp)$/i.test(value) &&
    !value.includes('..') && !value.includes('\\');
}

function validateProductFields(body) {
  const categoryId = asPositiveInteger(body.category_id);
  const name = cleanString(body.name, 160);
  const price = Number(body.price);
  const stock = Number(body.stock_qty ?? 0);
  const unit = cleanString(body.unit, 24);
  const imageUrl = cleanString(body.image_url, 500);
  const sizeRank = body.size_rank == null || body.size_rank === '' ? null : Number(body.size_rank);
  const allowedUnits = new Set(['кг', 'уп', 'шт', 'набор', 'порция']);

  if (!categoryId || name.length < 2 || !Number.isFinite(price) || price <= 0 || price > 10000000 ||
      !Number.isFinite(stock) || stock < 0 || stock > 10000000 || !allowedUnits.has(unit) ||
      !isSafeProductImagePath(imageUrl) ||
      (sizeRank !== null && (!Number.isInteger(sizeRank) || sizeRank < 1 || sizeRank > 10))) {
    throw badRequest('Проверьте название, категорию, цену, остаток, единицу измерения, порядок размера и фотографию.');
  }
  return { categoryId, name, price, stock, unit, imageUrl, sizeRank };
}

async function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Войдите в аккаунт.' });
  try {
   
    const rows = await query(`
      SELECT r.code AS role
      FROM dbo.users u
      INNER JOIN dbo.roles r ON r.id = u.role_id
      WHERE u.id = ? AND u.is_active = 1
    `, [req.user.id]);
    if (!rows[0] || rows[0].role !== 'admin') {
      return res.status(403).json({ error: 'Доступ разрешен только администратору.' });
    }
    req.user.role = rows[0].role;
    next();
  } catch (error) {
    console.error('[AUTH ADMIN]', error);
    res.status(503).json({ error: 'Не удалось проверить права доступа. Попробуйте позже.' });
  }
}

function makeUserPayload(row) {
  return {
    id: Number(row.id),
    full_name: row.full_name,
    email: row.email,
    phone: row.phone,
    role: row.role,
    role_title: row.role_title,
    default_zone_id: row.default_zone_id == null ? null : Number(row.default_zone_id),
    default_address: row.default_address || '',
  };
}

function signInResponse(row) {
  const user = makeUserPayload(row);
  return { token: signToken({ id: user.id }), user };
}


router.get('/health', async (_req, res) => {
  try {
    const rows = await query('SELECT DB_NAME() AS database_name, 1 AS ok');
    res.json({ ok: true, service: 'redraki-api', database: rows[0]?.database_name || process.env.MSSQL_DATABASE || 'Red_crayfish' });
  } catch (error) {
    console.error('[HEALTH]', error);
    res.status(503).json({ ok: false, error: 'Microsoft SQL Server недоступен.' });
  }
});


router.get('/catalog', async (_req, res) => {
  try {
    const [categories, products, recipes, zones, imageRows, setRows, setItemRows, settingRows] = await Promise.all([
      query('SELECT id, slug, name, description, sort_order FROM dbo.categories WHERE is_active = 1 ORDER BY sort_order, name'),
      query(`
        SELECT p.id, p.category_id, c.slug AS category_slug, c.name AS category_name,
               p.name, p.slug, p.short_desc, p.caliber_info, p.price, p.unit,
               p.image_url, p.badge, p.is_trending, p.is_featured, p.size_rank,
               p.serving_label, p.is_weight, p.is_available, p.stock_qty, p.sort_order
        FROM dbo.products p
        INNER JOIN dbo.categories c ON c.id = p.category_id
        ORDER BY c.sort_order, p.sort_order, p.id
      `),
      query('SELECT id, name, description, extra_price, sort_order FROM dbo.boiling_recipes WHERE is_active = 1 ORDER BY sort_order, id'),
      query('SELECT id, code, district_name, districts_list, delivery_price, free_from, eta_minutes FROM dbo.delivery_zones WHERE is_active = 1 ORDER BY CASE WHEN code = N\'pickup\' THEN 0 ELSE 1 END, id'),
      query('SELECT product_id, image_url, alt_text, sort_order, is_main FROM dbo.product_images ORDER BY product_id, is_main DESC, sort_order'),
      query('SELECT id, slug, title, audience, tag, image_url, is_dark, sort_order FROM dbo.product_sets WHERE is_active = 1 ORDER BY sort_order, id'),
      query(`
        SELECT psi.set_id, psi.product_id, p.slug AS product_slug, p.name AS product_name,
               psi.quantity, psi.preparation_type, psi.recipe_id, r.name AS recipe_name,
               psi.item_label, psi.sort_order
        FROM dbo.product_set_items psi
        INNER JOIN dbo.products p ON p.id = psi.product_id
        LEFT JOIN dbo.boiling_recipes r ON r.id = psi.recipe_id
        WHERE p.is_available = 1
        ORDER BY psi.set_id, psi.sort_order, psi.id
      `),
      query('SELECT setting_key, setting_value FROM dbo.store_settings'),
    ]);

    const imagesByProduct = new Map();
    for (const image of imageRows) {
      if (!imagesByProduct.has(Number(image.product_id))) imagesByProduct.set(Number(image.product_id), []);
      imagesByProduct.get(Number(image.product_id)).push(image);
    }
    for (const product of products) {
      product.images = imagesByProduct.get(Number(product.id)) || [];
      if (typeof product.is_available === 'boolean') product.is_available = product.is_available ? 1 : 0;
      if (typeof product.is_trending === 'boolean') product.is_trending = product.is_trending ? 1 : 0;
      if (typeof product.is_featured === 'boolean') product.is_featured = product.is_featured ? 1 : 0;
    }

    const sets = setRows.map((set) => ({
      ...set,
      id: Number(set.id),
      items: setItemRows.filter((item) => Number(item.set_id) === Number(set.id)).map((item) => ({
        product_id: Number(item.product_id),
        slug: item.product_slug,
        name: item.product_name,
        qty: Number(item.quantity),
        prep: item.preparation_type,
        recipeId: item.recipe_id == null ? null : Number(item.recipe_id),
        recipeName: item.recipe_name,
        label: item.item_label,
      })),
    })).filter((set) => set.items.length > 0);

    const settings = Object.fromEntries(settingRows.map((row) => [row.setting_key, row.setting_value]));
    res.json({ categories, products, recipes, zones, sets, settings });
  } catch (error) {
    console.error('[CATALOG]', error);
    res.status(503).json({ error: 'Не удалось загрузить каталог из базы данных. Проверьте подключение и таблицы SQL Server.' });
  }
});

router.post('/auth/register', async (req, res) => {
  try {
    const body = req.body || {};
    const fullName = cleanString(body.full_name, 120);
    const email = normalizeEmail(body.email);
    const phone = normalizeRussianPhone(body.phone);
    const password = typeof body.password === 'string' ? body.password : '';
    const defaultZoneId = asPositiveInteger(body.default_zone_id);
    const defaultAddress = cleanString(body.default_address, 255);

    if (!isValidName(fullName) || !email || !phone || password.length < 8 || password.length > 128) {
      return res.status(400).json({ error: 'Проверьте имя, email, телефон и пароль (от 8 до 128 символов).' });
    }
    if (defaultZoneId) {
      const zone = await query('SELECT id, code FROM dbo.delivery_zones WHERE id = ? AND is_active = 1', [defaultZoneId]);
      if (!zone[0] || zone[0].code === 'pickup') return res.status(400).json({ error: 'Для адреса по умолчанию выберите округ курьерской доставки.' });
    }

    const role = await query('SELECT id FROM dbo.roles WHERE code = N\'user\'');
    if (!role[0]) throw new Error('В таблице roles отсутствует роль user. Выполните SQL-скрипт создания БД.');
    const id = await insertAndGetId(`
      INSERT INTO dbo.users (role_id, full_name, email, phone, password_hash, default_zone_id, default_address)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [role[0].id, fullName, email, phone, hashPassword(password), defaultZoneId, defaultAddress || null]);

    const rows = await query(`
      SELECT u.id, u.full_name, u.email, u.phone, u.default_zone_id, u.default_address,
             r.code AS role, r.title AS role_title
      FROM dbo.users u INNER JOIN dbo.roles r ON r.id = u.role_id WHERE u.id = ?
    `, [id]);
    res.status(201).json(signInResponse(rows[0]));
  } catch (error) {
    if (isDuplicateKey(error)) return res.status(409).json({ error: 'Пользователь с таким email уже зарегистрирован.' });
    console.error('[REGISTER]', error);
    res.status(500).json({ error: 'Не удалось создать аккаунт. Проверьте подключение к базе данных.' });
  }
});

router.post('/auth/login', async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !password || password.length > 128) return res.status(400).json({ error: 'Введите корректный email и пароль.' });

    const rows = await query(`
      SELECT u.id, u.full_name, u.email, u.phone, u.password_hash, u.default_zone_id, u.default_address,
             r.code AS role, r.title AS role_title
      FROM dbo.users u
      INNER JOIN dbo.roles r ON r.id = u.role_id
      WHERE u.email = ? AND u.is_active = 1
    `, [email]);
    if (!rows[0] || !verifyPassword(password, rows[0].password_hash)) {
      return res.status(401).json({ error: 'Неверный email или пароль.' });
    }
    res.json(signInResponse(rows[0]));
  } catch (error) {
    console.error('[LOGIN]', error);
    res.status(500).json({ error: 'Не удалось выполнить вход.' });
  }
});

router.get('/auth/me', requireAuth, async (req, res) => {
  try {
    const rows = await query(`
      SELECT u.id, u.full_name, u.email, u.phone, u.default_zone_id, u.default_address,
             r.code AS role, r.title AS role_title
      FROM dbo.users u INNER JOIN dbo.roles r ON r.id = u.role_id
      WHERE u.id = ? AND u.is_active = 1
    `, [req.user.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Учетная запись не найдена или отключена.' });
    res.json({ user: makeUserPayload(rows[0]) });
  } catch (error) {
    console.error('[AUTH ME]', error);
    res.status(500).json({ error: 'Не удалось загрузить профиль.' });
  }
});

router.put('/auth/profile', requireAuth, async (req, res) => {
  try {
    const fullName = cleanString(req.body?.full_name, 120);
    const phone = normalizeRussianPhone(req.body?.phone);
    const zoneId = asPositiveInteger(req.body?.default_zone_id);
    const address = cleanString(req.body?.default_address, 255);
    if (!isValidName(fullName) || !phone || !zoneId) return res.status(400).json({ error: 'Проверьте имя, телефон и округ доставки.' });
    const zone = await query('SELECT id, code FROM dbo.delivery_zones WHERE id = ? AND is_active = 1', [zoneId]);
    if (!zone[0] || zone[0].code === 'pickup') return res.status(400).json({ error: 'В профиле нужно выбрать округ курьерской доставки.' });
    await query(`UPDATE dbo.users SET full_name=?, phone=?, default_zone_id=?, default_address=?, updated_at=SYSUTCDATETIME() WHERE id=?`, [fullName, phone, zoneId, address || null, req.user.id]);
    const rows = await query(`
      SELECT u.id,u.full_name,u.email,u.phone,u.default_zone_id,u.default_address,r.code AS role,r.title AS role_title
      FROM dbo.users u INNER JOIN dbo.roles r ON r.id=u.role_id WHERE u.id=?
    `, [req.user.id]);
    res.json({ ok: true, user: makeUserPayload(rows[0]) });
  } catch (error) {
    console.error('[PROFILE UPDATE]', error);
    res.status(500).json({ error: 'Не удалось сохранить данные профиля.' });
  }
});

router.post('/orders', requireAuth, async (req, res) => {
  try {
    const body = req.body || {};
    const zoneId = asPositiveInteger(body.delivery_zone_id);
    const customerName = cleanString(body.customer_name, 120);
    const customerPhone = normalizeRussianPhone(body.customer_phone);
    const address = cleanString(body.delivery_address, 500);
    const comment = cleanString(body.comment, 1000);
    const paymentMethod = body.payment_method;
    const items = body.items;

    if (!zoneId || !isValidName(customerName) || !customerPhone || !Array.isArray(items) || items.length < 1 || items.length > 40) {
      return res.status(400).json({ error: 'Проверьте имя, телефон, способ получения и состав заказа.' });
    }
    if (items.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) {
      return res.status(400).json({ error: 'В корзине обнаружены некорректные данные. Обновите страницу.' });
    }

    const zones = await query('SELECT * FROM dbo.delivery_zones WHERE id=? AND is_active=1', [zoneId]);
    const zone = zones[0];
    if (!zone) return res.status(400).json({ error: 'Выбранная зона недоступна. Выберите способ получения заново.' });
    const isPickup = zone.code === 'pickup';

    if (isPickup) {
      if (!['online', 'in_store'].includes(paymentMethod)) {
        return res.status(400).json({ error: 'Для самовывоза выберите оплату картой на сайте или оплату в лавке.' });
      }
    } else {
      if (paymentMethod !== 'online') {
        return res.status(400).json({ error: 'При курьерской доставке доступна только оплата картой на сайте.' });
      }
      if (address.length < 5) return res.status(400).json({ error: 'Для курьерской доставки укажите улицу и номер дома.' });
    }
    if (paymentMethod === 'online' && body.payment_confirmed !== true) {
      return res.status(400).json({ error: 'Сначала завершите заполнение формы оплаты картой.' });
    }

    const result = await withTransaction(async (tx) => {
      let subtotal = 0;
      const prepared = [];
      for (const item of items) {
        const productId = asPositiveInteger(item.product_id);
        if (!productId) throw badRequest('В корзине есть товар с некорректным идентификатором. Обновите каталог.');
        const productRows = await tx.query(`
          SELECT p.id,p.name,p.price,p.unit,p.is_weight,p.is_available,p.stock_qty,c.slug AS category_slug
          FROM dbo.products p INNER JOIN dbo.categories c ON c.id=p.category_id
          WHERE p.id=?
        `, [productId]);
        const product = productRows[0];
        if (!product || !product.is_available || Number(product.stock_qty) <= 0) {
          throw badRequest('Один из товаров больше недоступен. Обновите каталог и корзину.');
        }

        const quantity = Number(item.quantity);
        const isWeight = Boolean(product.is_weight) || product.unit === 'кг';
        const validQuantity = Number.isFinite(quantity) && quantity > 0 && quantity <= 100 &&
          (isWeight ? quantity >= 0.5 && Math.abs(quantity * 2 - Math.round(quantity * 2)) < 1e-8 : Number.isInteger(quantity));
        if (!validQuantity) throw badRequest(`Проверьте количество товара «${product.name}». Для весовых товаров доступен шаг 0,5 кг.`);
        if (quantity > Number(product.stock_qty)) throw badRequest(`Недостаточно остатка товара «${product.name}». Доступно: ${product.stock_qty} ${product.unit}.`);

        const isCrayfish = product.category_slug === 'crayfish';
        const preparation = isCrayfish ? (item.preparation_type === 'live' ? 'live' : 'boiled') : 'ready';
        let recipe = null;
        let recipeId = null;
        let recipeName = null;
        let extraPrice = 0;
        if (isCrayfish && preparation === 'boiled') {
          const requestedRecipeId = asPositiveInteger(item.recipe_id);
          if (!requestedRecipeId) throw badRequest('Выберите вариант приготовления раков.');
          const recipeRows = await tx.query('SELECT id,name,extra_price FROM dbo.boiling_recipes WHERE id=? AND is_active=1', [requestedRecipeId]);
          recipe = recipeRows[0];
          if (!recipe) throw badRequest('Выбранный вариант приготовления больше недоступен. Обновите страницу.');
          recipeId = Number(recipe.id);
          recipeName = recipe.name;
          extraPrice = Number(recipe.extra_price);
        }

        const unitPrice = Number(product.price) + extraPrice;
        const lineTotal = Math.round(unitPrice * quantity * 100) / 100;
        subtotal += lineTotal;
        prepared.push({
          product_id: Number(product.id),
          product_name_snapshot: product.name,
          recipe_id: recipeId,
          recipe_name_snapshot: recipeName,
          preparation_type: preparation,
          quantity,
          unit_price: unitPrice,
          line_total: lineTotal,
        });

        const stockUpdate = await tx.query(`
          UPDATE dbo.products
          SET stock_qty=stock_qty-?, updated_at=SYSUTCDATETIME()
          OUTPUT INSERTED.id
          WHERE id=? AND is_available=1 AND stock_qty>=?
        `, [quantity, productId, quantity]);
        if (!stockUpdate.length) throw badRequest(`Товар «${product.name}» только что закончился. Обновите корзину.`);
      }

      const deliveryCost = isPickup ? 0 : (Number(zone.free_from) > 0 && subtotal >= Number(zone.free_from) ? 0 : Number(zone.delivery_price));
      const totalAmount = subtotal + deliveryCost;
      const paymentStatus = paymentMethod === 'online' ? 'paid' : 'pending';
      const initialStatus = paymentMethod === 'online' ? 'new' : 'new';
      let pickupAddress = address;
      if (isPickup) {
        const pickupSettings = await tx.query(
          "SELECT setting_value FROM dbo.store_settings WHERE setting_key=N'pickup_address'"
        );
        pickupAddress = pickupSettings[0]?.setting_value || '';
        if (!pickupAddress) {
          throw Object.assign(new Error('В базе данных не указан адрес самовывоза. Обратитесь к администратору магазина.'), { statusCode: 503 });
        }
      }
      const paymentReference = paymentMethod === 'online' ? `DEMO-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}` : null;

      const orderId = await tx.insertAndGetId(`
        INSERT INTO dbo.orders
          (user_id,delivery_zone_id,customer_name,customer_phone,delivery_address,comment,
           subtotal,delivery_cost,total_amount,payment_method,payment_status,payment_reference,paid_at,status)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,CASE WHEN ?=N'paid' THEN SYSUTCDATETIME() ELSE NULL END,?)
      `, [req.user.id, zone.id, customerName, customerPhone, pickupAddress, comment || null,
        subtotal, deliveryCost, totalAmount, paymentMethod, paymentStatus, paymentReference, paymentStatus, initialStatus]);

      for (const item of prepared) {
        await tx.query(`
          INSERT INTO dbo.order_items
            (order_id,product_id,product_name_snapshot,recipe_id,recipe_name_snapshot,preparation_type,quantity,unit_price,line_total)
          VALUES (?,?,?,?,?,?,?,?,?)
        `, [orderId, item.product_id, item.product_name_snapshot, item.recipe_id, item.recipe_name_snapshot,
          item.preparation_type, item.quantity, item.unit_price, item.line_total]);
      }

      await tx.query(`
        INSERT INTO dbo.order_status_history(order_id,old_status,new_status,changed_by_user_id,comment)
        VALUES (?,NULL,?,?,?)
      `, [orderId, initialStatus, req.user.id, 'Заказ создан покупателем']);

      if (paymentMethod === 'online') {
        await tx.query(`
          INSERT INTO dbo.payment_transactions(order_id,provider,payment_method,reference,amount,status,description,completed_at)
          VALUES (?,N'demo',N'online',?,?,N'succeeded',N'Имитация онлайн-оплаты. Реальные денежные средства не списывались.',SYSUTCDATETIME())
        `, [orderId, paymentReference, totalAmount]);
      }

      return {
        id: orderId,
        subtotal,
        delivery_cost: deliveryCost,
        total_amount: totalAmount,
        status: initialStatus,
        payment_method: paymentMethod,
        payment_status: paymentStatus,
        pickup: isPickup,
      };
    });

    res.status(201).json(result);
  } catch (error) {
    if (error.statusCode === 400 || error.statusCode === 503) return res.status(error.statusCode).json({ error: error.message });
    console.error('[ORDER CREATE]', error);
    res.status(500).json({ error: 'Не удалось оформить заказ. Попробуйте еще раз или свяжитесь с раковарней.' });
  }
});

router.get('/orders/my', requireAuth, async (req, res) => {
  try {
    const orders = await query(`
      SELECT o.*, z.district_name, z.code AS zone_code
      FROM dbo.orders o INNER JOIN dbo.delivery_zones z ON z.id=o.delivery_zone_id
      WHERE o.user_id=? ORDER BY o.created_at DESC
    `, [req.user.id]);
    for (const order of orders) {
      order.items = await query(`
        SELECT oi.*, oi.recipe_name_snapshot AS recipe_name
        FROM dbo.order_items oi WHERE oi.order_id=? ORDER BY oi.id
      `, [order.id]);
      order.status_history = await query(`
        SELECT h.old_status,h.new_status,h.comment,h.changed_at,u.full_name AS changed_by
        FROM dbo.order_status_history h
        LEFT JOIN dbo.users u ON u.id=h.changed_by_user_id
        WHERE h.order_id=? ORDER BY h.changed_at DESC,h.id DESC
      `, [order.id]);
    }
    res.json({ orders });
  } catch (error) {
    console.error('[MY ORDERS]', error);
    res.status(500).json({ error: 'Не удалось загрузить историю заказов.' });
  }
});


router.post('/admin/products', requireAuth, requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    const { categoryId, name, price, stock, unit, imageUrl, sizeRank } = validateProductFields(body);
    const category = await query('SELECT id FROM dbo.categories WHERE id=? AND is_active=1', [categoryId]);
    if (!category[0]) return res.status(400).json({ error: 'Выберите существующую категорию.' });
    const slug = cleanString(body.slug, 140) || `product-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const productId = await insertAndGetId(`
      INSERT INTO dbo.products
       (category_id,name,slug,short_desc,caliber_info,price,unit,image_url,badge,is_trending,is_featured,size_rank,serving_label,is_weight,is_available,stock_qty,sort_order)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `, [categoryId, name, slug, cleanString(body.short_desc, 2000), cleanString(body.caliber_info, 180),
      price, unit, imageUrl, cleanString(body.badge, 60), body.is_trending ? 1 : 0, body.is_featured ? 1 : 0,
      sizeRank,
      cleanString(body.serving_label, 100), body.is_weight ? 1 : 0,
      body.is_available === false ? 0 : 1, stock, Number(body.sort_order || 0)]);
    await query('INSERT INTO dbo.product_images(product_id,image_url,alt_text,sort_order,is_main) VALUES (?,?,?,?,1)', [productId, imageUrl, name, 1]);
    res.status(201).json({ id: productId, slug });
  } catch (error) {
    if (error.statusCode === 400) return res.status(400).json({ error: error.message });
    if (isDuplicateKey(error)) return res.status(409).json({ error: 'Товар с таким адресным именем уже существует.' });
    console.error('[PRODUCT CREATE]', error);
    res.status(500).json({ error: 'Не удалось добавить товар.' });
  }
});

router.put('/admin/products/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = asPositiveInteger(req.params.id);
    const body = req.body || {};
    if (!id) return res.status(400).json({ error: 'Некорректный ID товара.' });
    const { categoryId, name, price, stock, unit, imageUrl, sizeRank } = validateProductFields(body);
    const category = await query('SELECT id FROM dbo.categories WHERE id=? AND is_active=1', [categoryId]);
    if (!category[0]) return res.status(400).json({ error: 'Выберите существующую категорию.' });
    const result = await query(`
      UPDATE dbo.products SET category_id=?,name=?,short_desc=?,caliber_info=?,price=?,unit=?,image_url=?,badge=?,
        is_trending=?,is_featured=?,size_rank=?,serving_label=?,is_weight=?,is_available=?,stock_qty=?,sort_order=?,updated_at=SYSUTCDATETIME()
      OUTPUT INSERTED.id WHERE id=?
    `, [categoryId, name, cleanString(body.short_desc, 2000), cleanString(body.caliber_info, 180), price,
      unit, imageUrl, cleanString(body.badge, 60), body.is_trending ? 1 : 0, body.is_featured ? 1 : 0,
      sizeRank, cleanString(body.serving_label, 100),
      body.is_weight ? 1 : 0, body.is_available ? 1 : 0, stock, Number(body.sort_order || 0), id]);
    if (!result.length) return res.status(404).json({ error: 'Товар не найден.' });
    await query(`
      IF EXISTS (SELECT 1 FROM dbo.product_images WHERE product_id=? AND is_main=1)
        UPDATE dbo.product_images SET image_url=?,alt_text=? WHERE product_id=? AND is_main=1;
      ELSE
        INSERT INTO dbo.product_images(product_id,image_url,alt_text,sort_order,is_main) VALUES (?,?,?,1,1);
    `, [id, imageUrl, name, id, id, imageUrl, name]);
    res.json({ ok: true });
  } catch (error) {
    if (error.statusCode === 400) return res.status(400).json({ error: error.message });
    console.error('[PRODUCT UPDATE]', error);
    res.status(500).json({ error: 'Не удалось обновить товар.' });
  }
});

router.delete('/admin/products/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = asPositiveInteger(req.params.id);
    if (!id) return res.status(400).json({ error: 'Некорректный ID товара.' });
    const rows = await query('SELECT id FROM dbo.products WHERE id=?', [id]);
    if (!rows[0]) return res.status(404).json({ error: 'Товар не найден.' });
    await query('UPDATE dbo.products SET is_available=0,updated_at=SYSUTCDATETIME() WHERE id=?', [id]);
    res.json({ ok: true, hidden: true });
  } catch (error) {
    console.error('[PRODUCT DELETE]', error);
    res.status(500).json({ error: 'Не удалось удалить товар. Возможно, он используется в готовом наборе.' });
  }
});

router.post('/admin/upload-image', requireAuth, requireAdmin, (req, res) => {
  upload.single('image')(req, res, (error) => {
    if (error) return res.status(400).json({ error: error.message || 'Не удалось загрузить изображение.' });
    if (!req.file) return res.status(400).json({ error: 'Выберите изображение.' });
    res.status(201).json({ image_url: `images/products/${req.file.filename}` });
  });
});

router.put('/admin/zones/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = asPositiveInteger(req.params.id);
    const name = cleanString(req.body?.district_name, 160);
    const list = cleanString(req.body?.districts_list, 4000);
    const price = Number(req.body?.delivery_price);
    const freeFrom = Number(req.body?.free_from);
    const eta = cleanString(req.body?.eta_minutes, 40);
    if (!id || !name || !list || !Number.isFinite(price) || price < 0 || !Number.isFinite(freeFrom) || freeFrom < 0 || !eta) {
      return res.status(400).json({ error: 'Проверьте название зоны, список районов, тариф и время.' });
    }
    const current = await query('SELECT code FROM dbo.delivery_zones WHERE id=?', [id]);
    if (!current[0]) return res.status(404).json({ error: 'Зона доставки не найдена.' });
    if (current[0].code === 'pickup' && (price !== 0 || freeFrom !== 0)) {
      return res.status(400).json({ error: 'Самовывоз всегда бесплатный. Тариф и порог должны быть равны нулю.' });
    }
    await query('UPDATE dbo.delivery_zones SET district_name=?,districts_list=?,delivery_price=?,free_from=?,eta_minutes=? WHERE id=?', [name, list, price, freeFrom, eta, id]);
    res.json({ ok: true });
  } catch (error) {
    console.error('[ZONE UPDATE]', error);
    res.status(500).json({ error: 'Не удалось обновить условия доставки.' });
  }
});

router.get('/admin/orders', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const orders = await query(`
      SELECT o.*, z.district_name, z.code AS zone_code, u.email AS customer_email
      FROM dbo.orders o
      INNER JOIN dbo.delivery_zones z ON z.id=o.delivery_zone_id
      LEFT JOIN dbo.users u ON u.id=o.user_id
      ORDER BY o.created_at DESC
    `);
    for (const order of orders) {
      order.items = await query('SELECT * FROM dbo.order_items WHERE order_id=? ORDER BY id', [order.id]);
    }
    res.json({ orders });
  } catch (error) {
    console.error('[ADMIN ORDERS]', error);
    res.status(500).json({ error: 'Не удалось загрузить заказы.' });
  }
});

router.put('/admin/orders/:id/status', requireAuth, requireAdmin, async (req, res) => {
  try {
    const orderId = asPositiveInteger(req.params.id);
    const status = req.body?.status;
    const allowed = new Set(['new', 'cooking', 'ready_for_pickup', 'delivering', 'completed', 'cancelled']);
    if (!orderId || !allowed.has(status)) return res.status(400).json({ error: 'Выберите допустимый статус заказа.' });

    await withTransaction(async (tx) => {
      const orders = await tx.query(`
        SELECT o.id,o.status,o.payment_status,z.code AS zone_code
        FROM dbo.orders o INNER JOIN dbo.delivery_zones z ON z.id=o.delivery_zone_id
        WHERE o.id=?
      `, [orderId]);
      const order = orders[0];
      if (!order) throw Object.assign(new Error('Заказ не найден.'), { statusCode: 404 });
      const pickup = order.zone_code === 'pickup';
      if (order.status === status) return;
      if (pickup && status === 'delivering') throw badRequest('Для самовывоза нельзя выбрать статус «В пути».');
      if (!pickup && status === 'ready_for_pickup') throw badRequest('Для курьерской доставки нельзя выбрать статус «Готов к выдаче».');
      if (status === 'completed' && order.payment_status !== 'paid') throw badRequest('Нельзя завершить заказ, пока он не оплачен.');

      const transitions = {
        new: ['cooking', 'cancelled'],
        cooking: [pickup ? 'ready_for_pickup' : 'delivering', 'cancelled'],
        ready_for_pickup: ['completed', 'cancelled'],
        delivering: ['completed', 'cancelled'],
        completed: [],
        cancelled: [],
      };
      if (!(transitions[order.status] || []).includes(status)) {
        throw badRequest('Такой переход статуса невозможен. Проверьте текущий этап заказа.');
      }

      await tx.query('UPDATE dbo.orders SET status=?,updated_at=SYSUTCDATETIME() WHERE id=?', [status, orderId]);
      await tx.query(`
        INSERT INTO dbo.order_status_history(order_id,old_status,new_status,changed_by_user_id,comment)
        VALUES (?,?,?,?,?)
      `, [orderId, order.status, status, req.user.id, 'Изменено администратором']);

      if (status === 'cancelled' && order.status !== 'cancelled') {
        const items = await tx.query('SELECT product_id,quantity FROM dbo.order_items WHERE order_id=? AND product_id IS NOT NULL', [orderId]);
        for (const item of items) {
          await tx.query('UPDATE dbo.products SET stock_qty=stock_qty+?,updated_at=SYSUTCDATETIME() WHERE id=?', [item.quantity, item.product_id]);
        }
        if (order.payment_status === 'paid') {
          await tx.query("UPDATE dbo.orders SET payment_status=N'refunded' WHERE id=?", [orderId]);
          await tx.query("UPDATE dbo.payment_transactions SET status=N'refunded',description=N'Имитация оплаты отменена; реальные денежные средства не списывались.' WHERE order_id=? AND status=N'succeeded'", [orderId]);
        } else {
          await tx.query("UPDATE dbo.orders SET payment_status=N'cancelled' WHERE id=?", [orderId]);
        }
      }
    });
    res.json({ ok: true });
  } catch (error) {
    if (error.statusCode === 400 || error.statusCode === 404) return res.status(error.statusCode).json({ error: error.message });
    console.error('[ORDER STATUS]', error);
    res.status(500).json({ error: 'Не удалось изменить статус заказа.' });
  }
});

router.put('/admin/orders/:id/mark-paid', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = asPositiveInteger(req.params.id);
    if (!id) return res.status(400).json({ error: 'Некорректный номер заказа.' });
    await withTransaction(async (tx) => {
      const rows = await tx.query(`
        SELECT o.id,o.payment_method,o.payment_status,o.total_amount,z.code AS zone_code,o.status
        FROM dbo.orders o INNER JOIN dbo.delivery_zones z ON z.id=o.delivery_zone_id WHERE o.id=?
      `, [id]);
      const order = rows[0];
      if (!order) throw Object.assign(new Error('Заказ не найден.'), { statusCode: 404 });
      if (order.zone_code !== 'pickup' || order.payment_method !== 'in_store') {
        throw badRequest('Отметить оплату в лавке можно только для заказа с самовывозом и соответствующим способом оплаты.');
      }
      if (order.payment_status === 'paid') return;
      if (order.status === 'cancelled') throw badRequest('Нельзя отметить оплату отмененного заказа.');
      const reference = `STORE-${id}-${Date.now()}`;
      await tx.query(`
        UPDATE dbo.orders SET payment_status=N'paid',payment_reference=?,paid_at=SYSUTCDATETIME(),updated_at=SYSUTCDATETIME()
        WHERE id=?
      `, [reference, id]);
      await tx.query(`
        INSERT INTO dbo.payment_transactions(order_id,provider,payment_method,reference,amount,status,description,completed_at)
        VALUES (?,N'in_store',N'in_store',?,?,N'succeeded',N'Оплата принята сотрудником в раковарне.',SYSUTCDATETIME())
      `, [id, reference, order.total_amount]);
    });
    res.json({ ok: true, payment_status: 'paid' });
  } catch (error) {
    if (error.statusCode === 400 || error.statusCode === 404) return res.status(error.statusCode).json({ error: error.message });
    console.error('[MARK PAID]', error);
    res.status(500).json({ error: 'Не удалось отметить оплату.' });
  }
});

router.get('/admin/users', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const users = await query(`
      SELECT u.id,u.full_name,u.email,u.phone,u.created_at,r.code AS role,r.title AS role_title
      FROM dbo.users u INNER JOIN dbo.roles r ON r.id=u.role_id ORDER BY u.id
    `);
    res.json({ users });
  } catch (error) {
    console.error('[ADMIN USERS]', error);
    res.status(500).json({ error: 'Не удалось загрузить пользователей.' });
  }
});

router.put('/admin/users/:id/role', requireAuth, requireAdmin, async (req, res) => {
  try {
    const userId = asPositiveInteger(req.params.id);
    const roleCode = req.body?.role;
    if (!userId || !['user', 'admin'].includes(roleCode)) return res.status(400).json({ error: 'Проверьте пользователя и выбранную роль.' });
    if (userId === Number(req.user.id) && roleCode !== 'admin') return res.status(400).json({ error: 'Нельзя снять права администратора со своей текущей учетной записи.' });
    const roles = await query('SELECT id FROM dbo.roles WHERE code=?', [roleCode]);
    if (!roles[0]) return res.status(400).json({ error: 'Роль не найдена.' });
    const updated = await query('UPDATE dbo.users SET role_id=?,updated_at=SYSUTCDATETIME() OUTPUT INSERTED.id WHERE id=?', [roles[0].id, userId]);
    if (!updated.length) return res.status(404).json({ error: 'Пользователь не найден.' });
    res.json({ ok: true });
  } catch (error) {
    console.error('[USER ROLE]', error);
    res.status(500).json({ error: 'Не удалось изменить роль.' });
  }
});

module.exports = router;
