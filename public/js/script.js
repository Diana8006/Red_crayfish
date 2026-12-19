(function () {
  const CART_KEY = 'red_raki_cart_v3';
  const ZONE_KEY = 'red_raki_zone_v3';
  const PICKUP_CODE = 'pickup';

  const state = {
    catalog: null,
    cart: [],
    selectedZoneId: Number(localStorage.getItem(ZONE_KEY) || 0),
    prepType: 'boiled',
    recipeId: null,
    caliberQty: {},
  };

  function isPickupZone(zone) { return Boolean(zone && zone.code === PICKUP_CODE); }
  function isProductAvailable(product) { return Boolean(product && Number(product.is_available) && (product.stock_qty == null || Number(product.stock_qty) > 0)); }
  function getSetting(key, fallback = '') { return String(state.catalog?.settings?.[key] || fallback); }
  function getPickupAddress() {
    return getSetting('pickup_address', 'Адрес самовывоза пока не указан');
  }
  function getPhoneHref(value) { return `tel:${String(value || '').replace(/[^+\d]/g, '')}`; }

  function normalizeRussianPhone(value) {
    let digits = String(value || '').replace(/\D/g, '');
    if (digits.length === 11 && (digits[0] === '7' || digits[0] === '8')) digits = digits.slice(1);
    if (!/^[3-9]\d{9}$/.test(digits) || /^(\d)\1{9}$/.test(digits)) return null;
    return `+7 (${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6, 8)}-${digits.slice(8, 10)}`;
  }

  function formatRussianPhoneInput(value) {
    const source = String(value || '').trim();
    let digits = source.replace(/\D/g, '');
    const hasPlusSevenPrefix = /^\s*\+7/.test(source);
    const hasEightPrefix = /^\s*8[\s(]/.test(source);
    if (hasPlusSevenPrefix && digits[0] === '7') {
     
      digits = digits.slice(1);
    } else if ((hasEightPrefix || digits.length === 11) && digits.length > 10 && (digits[0] === '7' || digits[0] === '8')) {
     
      digits = digits.slice(1);
    }
    digits = digits.slice(0, 10);
    if (!digits) return '';

    let formatted = '+7 (' + digits.slice(0, 3);
    if (digits.length >= 3) formatted += ')';
    if (digits.length > 3) formatted += ` ${digits.slice(3, 6)}`;
    if (digits.length > 6) formatted += `-${digits.slice(6, 8)}`;
    if (digits.length > 8) formatted += `-${digits.slice(8, 10)}`;
    return formatted;
  }

  function isValidPersonName(value) {
    const name = String(value || '').trim();
    return name.length >= 2 && name.length <= 80 && /^[\p{L}][\p{L}\p{M} .’'\-]{1,79}$/u.test(name);
  }

  function setFieldError(field, message) {
    if (!field) return;
    field.setCustomValidity(message || '');
  }

  function preparePhoneInputs() {
    document.querySelectorAll('input[type="tel"]').forEach((field) => {
      field.setAttribute('inputmode', 'tel');
      field.setAttribute('maxlength', '18');
      field.addEventListener('input', () => {
        const formatted = formatRussianPhoneInput(field.value);
        field.value = formatted;
        field.setCustomValidity('');
        field.removeAttribute('aria-invalid');
      });
      field.addEventListener('blur', () => {
        if (!field.value.trim()) return;
        const normalized = normalizeRussianPhone(field.value);
        if (normalized) {
          field.value = normalized;
          field.setCustomValidity('');
          field.removeAttribute('aria-invalid');
        } else {
          field.setCustomValidity('Введите корректный номер: +7 (999) 123-45-67.');
          field.setAttribute('aria-invalid', 'true');
        }
      });
    });
    document.querySelectorAll('#co-name, #co-address, #reg-name, #reg-email, #reg-pass, #pf-name, #cf-name, #cf-phone, #cf-msg').forEach((field) => {
      field.addEventListener('input', () => field.setCustomValidity(''));
    });
  }

  function getDeliveryZones() {
    return (state.catalog?.zones || []).filter((zone) => !isPickupZone(zone));
  }

  function loadCart() {
    try {
      const stored = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
      state.cart = Array.isArray(stored) ? stored.filter((item) => item && item.key && Number.isFinite(Number(item.product_id)) && Number.isFinite(Number(item.unit_price)) && Number(item.unit_price) >= 0 && Number.isFinite(Number(item.quantity)) && Number(item.quantity) > 0) : [];
    } catch { state.cart = []; }
  }
  function saveCart() {
    localStorage.setItem(CART_KEY, JSON.stringify(state.cart));
    renderCartBadge();
    renderCartDrawer();
  }
  function formatRub(n) { return `${Number(n || 0).toLocaleString('ru-RU')} ₽`; }
  function russianPlural(value, one, few, many) {
    const n = Math.abs(Number(value)) % 100;
    const last = n % 10;
    if (n > 10 && n < 20) return many;
    if (last > 1 && last < 5) return few;
    if (last === 1) return one;
    return many;
  }
  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
  }
  function safeImageUrl(value) {
    const path = String(value || '');
    return /^images\/[a-zA-Z0-9._/-]+$/.test(path) && !path.includes('..') ? path : 'images/logo.png';
  }

  function showToast(msg) {
    let el = document.getElementById('rr-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'rr-toast';
      el.className = 'toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function getSelectedZone() {
    if (!state.catalog || !Array.isArray(state.catalog.zones) || !state.catalog.zones.length) return null;
    return state.catalog.zones.find((z) => Number(z.id) === Number(state.selectedZoneId))
      || state.catalog.zones.find((z) => z.code === 'cao')
      || state.catalog.zones.find((z) => !isPickupZone(z))
      || state.catalog.zones[0];
  }

  function reconcileCartWithCatalog() {
    if (!state.catalog) return;
    const products = state.catalog.products || [];
    const recipes = state.catalog.recipes || [];
    const nextCart = [];
    let removed = 0;
    let updated = false;

    for (const oldItem of state.cart) {
      const product = products.find((item) => Number(item.id) === Number(oldItem.product_id));
      if (!product || !isProductAvailable(product)) {
        removed += 1;
        continue;
      }

      const isCrayfish = product.category_slug === 'crayfish';
      let prep = isCrayfish ? (oldItem.preparation_type === 'live' ? 'live' : 'boiled') : 'ready';
      let recipe = prep === 'boiled' ? recipes.find((item) => Number(item.id) === Number(oldItem.recipe_id)) || recipes[0] : null;
      if (isCrayfish && prep === 'boiled' && !recipe) prep = 'live';

      let quantity = Number(oldItem.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0) quantity = 1;
      quantity = product.unit === 'кг'
        ? Math.min(100, Math.max(0.5, Math.round(quantity * 2) / 2))
        : Math.min(100, Math.max(1, Math.round(quantity)));

      const unitPrice = Number(product.price) + (recipe ? Number(recipe.extra_price || 0) : 0);
      const key = `${product.id}_${prep}_${recipe ? recipe.id : 0}`;
      const item = {
        key,
        product_id: product.id,
        name: product.name,
        image_url: product.image_url,
        unit: product.unit,
        preparation_type: prep,
        recipe_id: recipe ? recipe.id : null,
        recipe_name: recipe ? recipe.name : null,
        unit_price: unitPrice,
        quantity,
      };
      const existing = nextCart.find((entry) => entry.key === key);
      if (existing) existing.quantity = Math.min(100, existing.quantity + quantity);
      else nextCart.push(item);

      if (JSON.stringify(item) !== JSON.stringify(oldItem)) updated = true;
    }

    if (JSON.stringify(nextCart) !== JSON.stringify(state.cart)) updated = true;
    state.cart = nextCart;
    if (updated) {
      try { localStorage.setItem(CART_KEY, JSON.stringify(state.cart)); } catch {}
      renderCartBadge();
      renderCartDrawer();
    }
    if (removed > 0) showToast(`${removed} ${removed === 1 ? 'позиция удалена' : 'позиций удалено'} из корзины: товар больше недоступен.`);
  }

  function calcTotals() {
    const subtotal = state.cart.reduce((sum, item) => sum + Math.round(Number(item.unit_price) * Number(item.quantity)), 0);
    const zone = getSelectedZone();
    if (!zone) return { subtotal, delivery: 0, total: subtotal, zone: null, isFree: true };
    const deliveryPrice = Number(zone.delivery_price || 0);
    const freeFrom = Number(zone.free_from || 0);
    const isFree = deliveryPrice <= 0 || (freeFrom > 0 && subtotal >= freeFrom);
    const delivery = state.cart.length === 0 ? 0 : (isFree ? 0 : deliveryPrice);
    return { subtotal, delivery, total: subtotal + delivery, zone, isFree };
  }

  
  function initLivingInkAnimations() {
    const targets = document.querySelectorAll('.brush-word, .callout-line-svg');
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-drawn');
            io.unobserve(entry.target);
          }
        });
      }, { threshold: 0.25 });
      targets.forEach((t) => io.observe(t));
    } else {
      targets.forEach((t) => t.classList.add('is-drawn'));
    }

    const stamp = document.querySelector('.hero-stamp');
    if (stamp) {
      window.addEventListener('scroll', () => {
        const y = window.scrollY || 0;
        const angle = -9 + Math.sin(y * 0.014) * 6.5;
        stamp.style.transform = `rotate(${angle.toFixed(1)}deg)`;
      }, { passive: true });
    }

    const bubbleHost = document.querySelector('.ink-bubbles');
    if (bubbleHost && bubbleHost.children.length === 0) {
      const specs = [
        { left: '8%',  size: 14, dur: 11, delay: 0 },
        { left: '19%', size: 9,  dur: 14, delay: 2.5 },
        { left: '34%', size: 18, dur: 13, delay: 1.2 },
        { left: '52%', size: 11, dur: 10, delay: 4.1 },
        { left: '66%', size: 16, dur: 15, delay: 0.8 },
        { left: '78%', size: 10, dur: 12, delay: 3.3 },
        { left: '88%', size: 20, dur: 16, delay: 1.9 },
        { left: '94%', size: 12, dur: 11, delay: 5.0 },
      ];
      bubbleHost.innerHTML = specs.map(() => '<span class="ink-bubble"></span>').join('');
      bubbleHost.querySelectorAll('.ink-bubble').forEach((bubble, index) => {
        const spec = specs[index];
        bubble.style.left = spec.left;
        bubble.style.width = `${spec.size}px`;
        bubble.style.height = `${spec.size}px`;
        bubble.style.setProperty('--dur', `${spec.dur}s`);
        bubble.style.setProperty('--delay', `-${spec.delay}s`);
      });
    }
  }

 
  function renderChrome() {
    const page = document.body.dataset.page || 'home';
    const user = RedRakiAPI.getUser();
    const isAdmin = user && user.role === 'admin';
    const storePhone = getSetting('store_phone');
    const storeTelegram = getSetting('store_telegram');
    const storeHours = getSetting('store_hours');

    const navItems = [
      { id: 'home', href: 'index.html', label: 'Главная' },
      { id: 'catalog', href: 'catalog.html', label: 'Каталог' },
      { id: 'delivery', href: 'delivery.html', label: 'Доставка' },
      { id: 'about', href: 'about.html', label: 'О раковарне' },
      { id: 'contacts', href: 'contacts.html', label: 'Контакты' },
    ];
    if (isAdmin) navItems.push({ id: 'admin', href: 'admin.html', label: 'Управление' });

    const aboutTelegramLink = document.getElementById('about-telegram-link');
    if (aboutTelegramLink) aboutTelegramLink.href = storeTelegram || '#';

    const headerMount = document.getElementById('site-header');
    if (headerMount) {
      headerMount.className = 'site-header';
      headerMount.innerHTML = `
        <div class="top-strip">
          <div class="container top-strip-inner">
            <span>РАКОВАРНЯ · МОСКВА</span>
            <span class="top-strip-hide-sm">ЖИВЫЕ И ВАРЁНЫЕ РАКИ${storePhone ? ` · ${escapeHtml(storePhone)}` : ''}</span>
            <a href="delivery.html">ДОСТАВКА ПО РАЙОНАМ МОСКВЫ ↗</a>
          </div>
        </div>
        <div class="container header-inner">
          <a href="index.html" class="brand" aria-label="РЕД РАКИ — на главную">
            <img src="images/logo.png" alt="Логотип РЕД РАКИ" class="brand-logo" />
            <span class="brand-text">
              <span class="brand-name">РЕД РАКИ</span>
              <span class="brand-sub">Раковарня • Москва</span>
            </span>
          </a>

          <nav class="main-nav" aria-label="Основная навигация">
            ${navItems.map((n) => `<a href="${n.href}" class="nav-link ${page === n.id ? 'active' : ''}">${n.label}</a>`).join('')}
          </nav>

          <div class="header-actions">
            <a href="${isAdmin ? 'admin.html' : 'account.html'}" class="role-pill ${isAdmin ? 'is-admin' : ''}" title="Личный кабинет">
              <span class="role-dot"></span>
              <span class="role-label-text">${user ? (isAdmin ? 'Админ' : user.full_name.split(' ')[0]) : 'Войти'}</span>
            </a>
            <button type="button" class="btn btn-red cart-btn" id="open-cart-btn">
              <span class="cart-text">Корзина</span>
              <span class="cart-badge" id="cart-count-badge">0</span>
            </button>
            <button type="button" class="burger-btn" id="burger-btn" aria-label="Меню">☰</button>
          </div>
        </div>
        <svg class="header-ink-line" viewBox="0 0 1440 6" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 3 Q180 1 360 3.5 T720 2.5 T1080 4 T1440 2.5" stroke="#193C42" stroke-width="1.6" fill="none"/>
        </svg>
      `;
    }

    let drawer = document.getElementById('mobile-drawer');
    if (!drawer) {
      drawer = document.createElement('div');
      drawer.id = 'mobile-drawer';
      drawer.className = 'mobile-drawer';
      document.body.appendChild(drawer);
    }
    drawer.innerHTML = `
      ${navItems.map((n) => `<a href="${n.href}" class="nav-link ${page === n.id ? 'active' : ''}">${n.label}</a>`).join('')}
      <a href="account.html" class="nav-link ${page === 'account' ? 'active' : ''}">Личный кабинет</a>
      <div class="js-inline-001">
        ${storePhone ? `Заказы по телефону: <strong class="js-inline-002">${escapeHtml(storePhone)}</strong><br/>` : ''}
        ${storeTelegram ? `Telegram: <a href="${escapeHtml(storeTelegram)}" target="_blank" rel="noopener" class="js-inline-003">Открыть Telegram</a>` : ''}
      </div>
    `;
    document.getElementById('burger-btn')?.addEventListener('click', () => drawer.classList.toggle('open'));

    const footerMount = document.getElementById('site-footer');
    if (footerMount) {
      footerMount.className = 'site-footer';
      footerMount.innerHTML = `
        <div class="container">
          <div class="footer-grid">
            <div>
              <a href="index.html" class="brand js-inline-004">
                <img src="images/logo.png" alt="РЕД РАКИ" class="brand-logo" />
                <span class="brand-text">
                  <span class="brand-name js-inline-005">РЕД РАКИ</span>
                  <span class="brand-sub js-inline-006">Раковарня • Москва</span>
                </span>
              </a>
              <p class="js-inline-007">
                Живые и варёные раки, рыба и морепродукты. Доставка по Москве и самовывоз.
              </p>
              <div class="footer-compass-row">
                <img src="images/engraved-crayfish.png" alt="Акварельная гравюра рака" class="footer-compass-img" />
                <div>
                  <div class="js-inline-008">РЕД РАКИ · МОСКВА</div>
                  <div class="js-inline-009">Раки к столу • Москва</div>
                  <img src="images/brush-teal-wave.png" alt="" class="footer-wave-img" aria-hidden="true" />
                </div>
              </div>
            </div>
            <div>
              <h3 class="footer-heading">Разделы</h3>
              <ul class="footer-links">
                <li><a href="index.html">Главная</a></li>
                <li><a href="catalog.html">Раки и морепродукты</a></li>
                <li><a href="delivery.html">Доставка по Москве</a></li>
                <li><a href="about.html">О раковарне</a></li>
                <li><a href="contacts.html">Контакты</a></li>
              </ul>
            </div>
            
            <div>
              <h3 class="footer-heading">Связь</h3>
              <ul class="footer-links">
                <li>${storePhone ? `<a href="${getPhoneHref(storePhone)}">${escapeHtml(storePhone)}</a>` : ""}</li>
                <li>${storeTelegram ? `<a href="${escapeHtml(storeTelegram)}" target="_blank" rel="noopener">Открыть Telegram</a>` : ""}</li>
                <li>${escapeHtml(storeHours)}</li>
                
              </ul>
            </div>
          </div>
          
        </div>
      `;
    }

    if (!document.getElementById('cart-drawer')) {
      const backdrop = document.createElement('div');
      backdrop.id = 'cart-backdrop';
      backdrop.className = 'drawer-backdrop';
      backdrop.addEventListener('click', closeCart);

      const cartEl = document.createElement('aside');
      cartEl.id = 'cart-drawer';
      cartEl.className = 'cart-drawer';
      cartEl.innerHTML = `
        <div class="cart-head">
          <h2>Ваше ведёрко</h2>
          <button type="button" class="icon-close" id="close-cart-btn" aria-label="Закрыть">✕</button>
        </div>
        <div class="cart-body" id="cart-items-list"></div>
        <div class="cart-foot" id="cart-foot"></div>
      `;
      document.body.append(backdrop, cartEl);
      document.getElementById('close-cart-btn').addEventListener('click', closeCart);
    }

    document.getElementById('open-cart-btn')?.addEventListener('click', openCart);
    renderCartBadge();
  }

  function openCart() {
    document.getElementById('cart-backdrop')?.classList.add('open');
    document.getElementById('cart-drawer')?.classList.add('open');
    renderCartDrawer();
  }
  function closeCart() {
    document.getElementById('cart-backdrop')?.classList.remove('open');
    document.getElementById('cart-drawer')?.classList.remove('open');
  }
  function renderCartBadge() {
    const badge = document.getElementById('cart-count-badge');
    if (!badge) return;
    const count = state.cart.length;
    badge.textContent = String(count);
    badge.setAttribute('aria-label', `В корзине позиций: ${count}`);
  }

  function addToCart(product, opts = {}, silent = false) {
    const isCrayfish = product.category_slug === 'crayfish';
    const prep = isCrayfish ? (opts.preparation_type || state.prepType) : 'ready';
    const recipes = state.catalog?.recipes || [];
    const recipe = (isCrayfish && prep === 'boiled')
      ? (recipes.find((r) => r.id === Number(opts.recipe_id || state.recipeId)) || recipes[0] || null)
      : null;
    if (isCrayfish && prep === 'boiled' && !recipe) {
      showToast('Сейчас недоступны способы варки. Выберите живых раков или попробуйте позже.');
      return;
    }
    const qty = Number(opts.quantity || 1);
    if (!Number.isFinite(qty) || qty <= 0) { showToast('Проверьте количество товара.'); return; }
    const unitPrice = Number(product.price) + (recipe ? Number(recipe.extra_price) : 0);
    const key = `${product.id}_${prep}_${recipe ? recipe.id : 0}`;

    const existing = state.cart.find((i) => i.key === key);
    if (existing) existing.quantity = Math.min(100, Math.round((Number(existing.quantity) + qty) * 10) / 10);
    else state.cart.push({
      key, product_id: product.id, name: product.name, image_url: product.image_url, unit: product.unit,
      preparation_type: prep, recipe_id: recipe ? recipe.id : null, recipe_name: recipe ? recipe.name : null,
      unit_price: unitPrice, quantity: qty,
    });
    saveCart();
    if (!silent) showToast(`Добавили в ведёрко: ${product.name}`);
  }

  function changeCartQty(key, delta) {
    const idx = state.cart.findIndex((i) => i.key === key);
    if (idx === -1) return;
    const step = state.cart[idx].unit === 'кг' ? 0.5 : 1;
    const current = Number(state.cart[idx].quantity) || 0;
    const next = Math.round((current + delta * step) * 10) / 10;
    if (next <= 0) state.cart.splice(idx, 1);
    else state.cart[idx].quantity = state.cart[idx].unit === 'кг' ? Math.min(100, Math.max(0.5, Math.round(next * 2) / 2)) : Math.min(100, Math.max(1, Math.round(next)));
    saveCart();
    if (document.body.dataset.page === 'delivery') renderDeliveryPage();
  }

  function renderCartDrawer() {
    const list = document.getElementById('cart-items-list');
    const foot = document.getElementById('cart-foot');
    if (!list || !foot) return;
    if (!state.catalog) {
      list.innerHTML = '<p class="empty-state">Каталог загружается…</p>';
      foot.innerHTML = '';
      return;
    }
    if (state.cart.length === 0) {
      list.innerHTML = `
        <div class="js-inline-010">
          <img src="images/engraved-bucket.png" alt="" class="js-inline-011" />
          <p class="hand-note ink-teal js-inline-012">Ведёрко пока пустое</p>
          <p class="js-inline-013">Добавьте раков, готовый набор или другие товары из каталога.</p>
          <a href="catalog.html" class="btn btn-red">Перейти в каталог</a>
        </div>`;
      foot.innerHTML = '';
      return;
    }

    list.innerHTML = state.cart.map((it) => `
      <div class="cart-row">
        <img src="${it.image_url}" alt="${it.name}" class="cart-thumb" />
        <div>
          <div class="js-inline-014">${it.name}</div>
          <div class="js-inline-015">
            ${it.preparation_type === 'boiled' ? `Варёные • ${it.recipe_name}` : it.preparation_type === 'live' ? 'Живые раки' : `Цена за ${it.unit}`}
          </div>
          <div class="js-inline-016">${formatRub(Math.round(it.unit_price * it.quantity))}</div>
        </div>
        <div class="qty-inline">
          <button type="button" class="qty-mini-btn" data-cart-dec="${it.key}">−</button>
          <span>${it.quantity} ${it.unit}</span>
          <button type="button" class="qty-mini-btn" data-cart-inc="${it.key}">+</button>
        </div>
      </div>
    `).join('');

    list.querySelectorAll('[data-cart-dec]').forEach((b) => b.addEventListener('click', () => changeCartQty(b.dataset.cartDec, -1)));
    list.querySelectorAll('[data-cart-inc]').forEach((b) => b.addEventListener('click', () => changeCartQty(b.dataset.cartInc, 1)));

    const { subtotal, delivery, total, zone, isFree } = calcTotals();
    if (!zone) {
      list.innerHTML = '<p class="empty-state">Условия получения заказа пока не настроены. Позвоните нам, чтобы уточнить детали.</p>';
      foot.innerHTML = '';
      return;
    }
    const remain = zone.free_from > 0 ? Math.max(0, zone.free_from - subtotal) : 0;
    const pct = zone.free_from > 0 ? Math.min(100, Math.round((subtotal / zone.free_from) * 100)) : 100;

    foot.innerHTML = `
      <div class="js-inline-017">
        <label class="field-label" for="drawer-zone-select">Способ получения</label>
        <select id="drawer-zone-select" class="select-field js-inline-018">
          ${(state.catalog?.zones || []).map((z) => `<option value="${z.id}" ${z.id === zone.id ? 'selected' : ''}>${isPickupZone(z) ? 'Самовывоз — бесплатно' : `${escapeHtml(z.district_name)} (${formatRub(z.delivery_price)})`}</option>`).join('')}
        </select>
      </div>
      ${zone.free_from > 0 ? `
        <div class="js-inline-019">
          ${remain > 0 ? `До бесплатной доставки осталось: <strong>${formatRub(remain)}</strong>` : '<strong class="js-inline-020">Доставка бесплатная!</strong>'}
        </div>
        <div class="progress-bar"><div class="progress-fill" data-progress-fill></div></div>
      ` : ''}
      <div class="js-inline-021"><span>Товары:</span><strong>${formatRub(subtotal)}</strong></div>
      <div class="js-inline-022"><span>${isPickupZone(zone) ? `Самовывоз · ${zone.eta_minutes}` : `Доставка · ${zone.eta_minutes}`}:</span><strong>${isPickupZone(zone) ? 'Бесплатно' : isFree ? 'Бесплатно' : formatRub(delivery)}</strong></div>
      <div class="js-inline-023"><span>Итого:</span><span>${formatRub(total)}</span></div>
      <a href="delivery.html#checkout" class="btn btn-red js-inline-024">Оформить заказ →</a>
    `;

    const progressFill = foot.querySelector('[data-progress-fill]');
    if (progressFill) progressFill.style.width = `${pct}%`;

    document.getElementById('drawer-zone-select')?.addEventListener('change', (e) => {
      state.selectedZoneId = Number(e.target.value);
      localStorage.setItem(ZONE_KEY, String(state.selectedZoneId));
      renderCartDrawer();
      if (document.body.dataset.page === 'delivery') renderDeliveryPage();
    });
  }

  
  function renderAtlas(mountId, controlsId) {
    const mount = document.getElementById(mountId);
    const controls = document.getElementById(controlsId);
    if (!mount || !state.catalog) return;

    const crayfish = state.catalog.products.filter((p) => p.category_slug === 'crayfish' && isProductAvailable(p));
    const recipes = state.catalog.recipes || [];
    const activeRecipe = recipes.find((r) => r.id === state.recipeId) || recipes[0] || null;
    if (state.prepType === 'boiled' && !activeRecipe) state.prepType = 'live';
    if (activeRecipe && !recipes.some((r) => r.id === state.recipeId)) state.recipeId = Number(activeRecipe.id);
    const extra = state.prepType === 'boiled' && activeRecipe ? Number(activeRecipe.extra_price) : 0;

    if (controls) {
      controls.innerHTML = `
        <div class="seg-toggle" role="group" aria-label="Вид раков">
          <button type="button" class="seg-btn ${state.prepType === 'boiled' ? 'active' : ''}" data-prep="boiled" ${recipes.length ? '' : 'disabled title="Способы варки временно недоступны"'}>Варёные раки</button>
          <button type="button" class="seg-btn ${state.prepType === 'live' ? 'active' : ''}" data-prep="live">Живые раки</button>
        </div>
        <div class="recipe-pills ${(state.prepType === 'live' || !recipes.length) ? 'is-disabled' : ''}">
          ${recipes.map((r) => `
            <button type="button" class="recipe-pill ${r.id === state.recipeId ? 'active' : ''}" data-rec="${r.id}">
              ${r.name}${r.extra_price > 0 ? ` +${r.extra_price} ₽` : ''}
            </button>
          `).join('')}
        </div>
      `;
      controls.querySelectorAll('[data-prep]').forEach((btn) => btn.addEventListener('click', () => { state.prepType = btn.dataset.prep; renderAtlas(mountId, controlsId); }));
      controls.querySelectorAll('[data-rec]').forEach((btn) => btn.addEventListener('click', () => { state.recipeId = Number(btn.dataset.rec); renderAtlas(mountId, controlsId); }));
    }

    if (!crayfish.length) {
      mount.innerHTML = '<p class="empty-state" role="status">Сейчас раков нет в наличии. Напишите нам или позвоните — подскажем, когда появятся.</p>';
      return;
    }

    mount.innerHTML = crayfish.map((p) => {
      const qty = state.caliberQty[p.id] || 1;
      const finalPrice = Number(p.price) + extra;
      const isPopular = Boolean(Number(p.is_featured));
      const guide = { level: Number(p.size_rank || 2), guests: p.serving_label || '' };
      const productDescription = p.short_desc;
      const productBadge = p.badge;
      return `
        <article class="caliber-item ${isPopular ? 'is-featured' : ''}">
          ${isPopular ? `
            <div class="caliber-popular-callout">
              <span class="hand-note">Часто выбирают</span>
            </div>
          ` : ''}
          <div class="caliber-visual">
            ${productBadge ? `<span class="caliber-badge">${escapeHtml(productBadge)}</span>` : ''}
            <img src="${safeImageUrl(p.image_url)}" alt="${escapeHtml(p.name)}" loading="lazy" />
          </div>
          <div class="size-meter" aria-label="Размер ${guide.level} из 4">
            ${[1, 2, 3, 4].map((n) => `<span class="size-pip ${n <= guide.level ? 'on' : ''}"></span>`).join('')}
            <span class="size-meter-label">${escapeHtml(guide.guests)}</span>
          </div>
          <h3 class="caliber-name">${escapeHtml(p.name)}</h3>
          <div class="caliber-meta">${escapeHtml(p.caliber_info || '')}</div>
          <p class="caliber-desc">${escapeHtml(productDescription)}</p>
          <div class="caliber-price-row">
            <div><span class="price-value">${formatRub(finalPrice)}</span> <span class="price-unit">/ ${p.unit}</span></div>
            <div class="qty-inline">
              <button type="button" class="qty-mini-btn" data-qdec="${p.id}">−</button>
              <span>${qty} кг</span>
              <button type="button" class="qty-mini-btn" data-qinc="${p.id}">+</button>
            </div>
          </div>
          <button type="button" class="btn btn-red" data-add-caliber="${p.id}" class="js-inline-025">
            В ведёрко • ${formatRub(Math.round(finalPrice * qty))}
          </button>
        </article>
      `;
    }).join('');

    mount.querySelectorAll('[data-qdec]').forEach((b) => b.addEventListener('click', () => {
      const id = Number(b.dataset.qdec);
      state.caliberQty[id] = Math.max(0.5, Math.round(((state.caliberQty[id] || 1) - 0.5) * 10) / 10);
      renderAtlas(mountId, controlsId);
    }));
    mount.querySelectorAll('[data-qinc]').forEach((b) => b.addEventListener('click', () => {
      const id = Number(b.dataset.qinc);
      state.caliberQty[id] = Math.round(((state.caliberQty[id] || 1) + 0.5) * 10) / 10;
      renderAtlas(mountId, controlsId);
    }));
    mount.querySelectorAll('[data-add-caliber]').forEach((b) => b.addEventListener('click', () => {
      const prod = crayfish.find((x) => x.id === Number(b.dataset.addCaliber));
      if (prod) addToCart(prod, { quantity: state.caliberQty[prod.id] || 1 });
    }));
  }

  
  function renderOccasionSets() {
    const mount = document.getElementById('occasions-grid');
    if (!mount || !state.catalog) return;

    const availableSets = (state.catalog.sets || []).filter((set) =>
      (set.items || []).every((entry) => {
        const product = state.catalog.products.find((p) => Number(p.id) === Number(entry.product_id));
        if (!isProductAvailable(product)) return false;
        if (entry.prep === 'boiled' && !state.catalog.recipes.some((r) => Number(r.id) === Number(entry.recipeId))) return false;
        return true;
      })
    );

    if (!availableSets.length) {
      mount.innerHTML = '<p class="empty-state" role="status">Готовые наборы временно недоступны. Вы можете собрать заказ из каталога.</p>';
      return;
    }

    mount.innerHTML = availableSets.map((set) => {
      const total = set.items.reduce((sum, entry) => {
        const product = state.catalog.products.find((p) => Number(p.id) === Number(entry.product_id));
        const recipe = entry.prep === 'boiled' ? state.catalog.recipes.find((r) => Number(r.id) === Number(entry.recipeId)) : null;
        return sum + Math.round((Number(product.price) + Number(recipe?.extra_price || 0)) * Number(entry.qty));
      }, 0);
      return `
        <article class="occasion-card ${set.is_dark ? 'is-dark' : ''}">
          <div class="occasion-media">
            <span class="occasion-tag">${escapeHtml(set.tag)}</span>
            <img src="${safeImageUrl(set.image_url)}" alt="${escapeHtml(set.title)}" loading="lazy" />
          </div>
          <div class="occasion-body">
            <div class="occasion-audience">${escapeHtml(set.audience)}</div>
            <h3 class="occasion-title">${escapeHtml(set.title)}</h3>
            <ul class="occasion-list">
              ${set.items.map((item) => `<li><span>${escapeHtml(item.label)}</span></li>`).join('')}
            </ul>
            <div class="occasion-foot">
              <div><span class="price-value">${formatRub(total)}</span><span class="price-unit">за набор</span></div>
              <button type="button" class="btn btn-red" data-add-set="${set.id}">В корзину →</button>
            </div>
          </div>
        </article>`;
    }).join('');

    mount.querySelectorAll('[data-add-set]').forEach((button) => {
      button.addEventListener('click', () => {
        const set = availableSets.find((item) => Number(item.id) === Number(button.dataset.addSet));
        if (!set) return;
        set.items.forEach((entry) => {
          const product = state.catalog.products.find((p) => Number(p.id) === Number(entry.product_id));
          if (product) addToCart(product, {
            quantity: Number(entry.qty),
            preparation_type: entry.prep,
            recipe_id: entry.recipeId,
          }, true);
        });
        showToast(`${set.title} добавлен в корзину.`);
        openCart();
      });
    });
  }

 
  function renderProductCardHtml(p) {
    const isCutout = p.category_slug === 'crayfish';
    const productDescription = p.short_desc;
    const productBadge = p.badge;
    return `
      <article class="product-card">
        <div class="product-media ${isCutout ? 'is-cutout' : ''}">
          ${productBadge ? `<span class="product-badge">${escapeHtml(productBadge)}</span>` : ''}
          <img src="${safeImageUrl(p.image_url)}" alt="${escapeHtml(p.name)}" loading="lazy" />
        </div>
        <div class="product-cat">${escapeHtml(p.category_name)}</div>
        <h3 class="product-title">${escapeHtml(p.name)}</h3>
        <div class="product-meta">${escapeHtml(p.caliber_info || '')}</div>
        <p class="product-desc">${escapeHtml(productDescription)}</p>
        <div class="product-footer">
          <div><span class="price-value">${formatRub(p.price)}</span> <span class="price-unit">/ ${p.unit}</span></div>
          <button type="button" class="btn btn-red" data-add-prod="${p.id}">В корзину</button>
        </div>
      </article>
    `;
  }

  function bindCardButtons(container) {
    container.querySelectorAll('[data-add-prod]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const prod = state.catalog.products.find((p) => p.id === Number(btn.dataset.addProd));
        if (prod) addToCart(prod, { quantity: 1 });
      });
    });
  }

  function renderCatalogMetrics() {
    if (!state.catalog) return;
    const crayfish = state.catalog.products
      .filter((product) => product.category_slug === 'crayfish' && isProductAvailable(product))
      .sort((a, b) => Number(a.size_rank || 99) - Number(b.size_rank || 99));
    const recipes = state.catalog.recipes || [];
    const heroPrices = document.getElementById('hero-price-pills');
    if (heroPrices) {
      heroPrices.innerHTML = crayfish.map((product) => `
        <a class="hero-price-pill" href="#atlas">${escapeHtml(product.name)} <span>${formatRub(product.price)} / ${escapeHtml(product.unit)}</span></a>
      `).join('');
      heroPrices.hidden = crayfish.length === 0;
    }

    const setMetric = (name, value) => {
      document.querySelectorAll(`[data-catalog-metric="${name}"]`).forEach((element) => {
        element.textContent = value;
      });
    };
    const crayfishCount = crayfish.length;
    const recipeCount = recipes.length;
    setMetric('crayfish-title', `${crayfishCount} ${russianPlural(crayfishCount, 'размер раков', 'размера раков', 'размеров раков')}`);
    setMetric('crayfish-description', crayfish.length
      ? `Размеры в ассортименте: ${crayfish[0].name.toLowerCase()} — ${crayfish[crayfish.length - 1].name.toLowerCase()}.`
      : 'Размеры раков уточняются.');
    setMetric('recipes-title', `${recipeCount} ${russianPlural(recipeCount, 'вариант варки', 'варианта варки', 'вариантов варки')}`);
    setMetric('recipes-description', recipes.length
      ? `Выберите один из ${recipeCount} доступных вариантов приготовления при заказе.`
      : 'Варианты приготовления уточняются.');
    setMetric('about-crayfish-count', `${crayfishCount} ${russianPlural(crayfishCount, 'размер', 'размера', 'размеров')}`);
    setMetric('about-crayfish-range', crayfish.length
      ? `от ${crayfish[0].name.toLowerCase()} до ${crayfish[crayfish.length - 1].name.toLowerCase()}`
      : 'ассортимент уточняется');
    setMetric('about-recipe-count', `${recipeCount} ${russianPlural(recipeCount, 'вариант', 'варианта', 'вариантов')}`);
    setMetric('about-recipe-names', recipes.length ? 'Способ приготовления выбирается при оформлении заказа.' : 'Варианты приготовления уточняются.');
    setMetric('about-recipe-pill', `${recipeCount} ${russianPlural(recipeCount, 'вариант на выбор', 'варианта на выбор', 'вариантов на выбор')}`);
  }

  function renderHomePage() {
    renderCatalogMetrics();
    renderAtlas('home-atlas-grid', 'home-prep-controls');
    renderOccasionSets();
    const trendsMount = document.getElementById('home-trends-grid');
    if (trendsMount && state.catalog) {
      const preview = state.catalog.products.filter((p) => p.category_slug === 'trends' && isProductAvailable(p)).slice(0, 5);
      trendsMount.innerHTML = preview.map((p) => renderProductCardHtml(p)).join('');
      bindCardButtons(trendsMount);
    }
  }

  let catalogFilter = 'all', catalogSearch = '', catalogSort = 'default';
  function renderCatalogPage() {
    renderAtlas('catalog-atlas-grid', 'catalog-prep-controls');
    const grid = document.getElementById('catalog-products-grid');
    const counter = document.getElementById('catalog-count');
    if (!grid || !state.catalog) return;

    let list = state.catalog.products.filter(isProductAvailable);
    if (catalogFilter === 'crayfish') list = list.filter((p) => p.category_slug === 'crayfish');
    if (catalogFilter === 'trends') list = list.filter((p) => p.category_slug === 'trends');
    if (catalogSearch.trim()) {
      const q = catalogSearch.trim().toLowerCase();
      list = list.filter((p) => p.name.toLowerCase().includes(q) || p.short_desc.toLowerCase().includes(q) || (p.caliber_info || '').toLowerCase().includes(q));
    }
    if (catalogSort === 'price_asc') list = [...list].sort((a, b) => a.price - b.price);
    if (catalogSort === 'price_desc') list = [...list].sort((a, b) => b.price - a.price);

    if (counter) counter.textContent = `Найдено товаров: ${list.length}`;
    document.querySelectorAll('[data-cat-filter]').forEach((button) => {
      const cat = button.dataset.catFilter;
      const count = state.catalog.products.filter((product) => isProductAvailable(product) && (cat === 'all' || (cat === 'crayfish' ? product.category_slug === 'crayfish' : product.category_slug === 'trends'))).length;
      const label = cat === 'all' ? 'Все товары' : cat === 'crayfish' ? 'Раки' : 'Рыба и морепродукты';
      button.textContent = `${label} (${count})`;
    });
    grid.innerHTML = list.length ? list.map((p) => renderProductCardHtml(p)).join('') : '<p class="js-inline-026">По вашему запросу ничего не найдено.</p>';
    bindCardButtons(grid);
  }

  function initCatalogListeners() {
    document.querySelectorAll('[data-cat-filter]').forEach((btn) => btn.addEventListener('click', () => {
      catalogFilter = btn.dataset.catFilter;
      document.querySelectorAll('[data-cat-filter]').forEach((x) => x.classList.toggle('active', x === btn));
      renderCatalogPage();
    }));
    document.getElementById('catalog-search')?.addEventListener('input', (e) => { catalogSearch = e.target.value; renderCatalogPage(); });
    document.getElementById('catalog-sort')?.addEventListener('change', (e) => { catalogSort = e.target.value; renderCatalogPage(); });
  }

 
  function renderDeliveryPage() {
    if (!state.catalog) return;
    const zones = state.catalog.zones;
    const current = getSelectedZone();

    const listEl = document.getElementById('zones-grid');
    if (listEl) {
      listEl.innerHTML = zones.map((z) => `
        <button type="button" class="zone-chip ${z.id === current.id ? 'active' : ''}" data-zone-id="${z.id}">
          <span class="zone-chip-title">${escapeHtml(z.district_name)}</span>
          <span class="zone-chip-price">${isPickupZone(z) ? `Самовывоз бесплатно • ${z.eta_minutes}` : `${formatRub(z.delivery_price)} • ${z.eta_minutes}`}</span>
        </button>
      `).join('');
      listEl.querySelectorAll('[data-zone-id]').forEach((btn) => btn.addEventListener('click', () => selectZone(Number(btn.dataset.zoneId))));
    }

    document.querySelectorAll('.zone-node').forEach((node) => node.classList.toggle('active', node.dataset.zoneCode === current.code));
    document.querySelectorAll('.zone-map-price[data-zone-price]').forEach((label) => {
      const zone = zones.find((item) => item.code === label.dataset.zonePrice);
      if (zone) label.textContent = Number(zone.delivery_price) === 0 ? '0 ₽' : formatRub(zone.delivery_price);
    });

    const summary = document.getElementById('zone-summary');
    if (summary) {
      const { subtotal, delivery, total, isFree } = calcTotals();
      summary.innerHTML = `
        <div class="js-inline-027">${isPickupZone(current) ? 'Самовывоз из раковарни' : 'Доставка в выбранный округ'}</div>
        <h3 class="js-inline-028">${escapeHtml(current.district_name)}</h3>
        <p class="js-inline-029">${isPickupZone(current) ? getPickupAddress() : `Районы: ${escapeHtml(current.districts_list)}`}</p>
        <div class="js-inline-030">
          <div><strong>${isPickupZone(current) ? 'Самовывоз:' : 'Стоимость доставки:'}</strong> ${isPickupZone(current) ? 'Бесплатно' : formatRub(current.delivery_price)}</div>
          ${current.free_from > 0 ? `<div><strong>Бесплатная доставка от:</strong> ${formatRub(current.free_from)}</div>` : ''}
          <div><strong>${isPickupZone(current) ? 'Подготовка заказа:' : 'Время доставки:'}</strong> ${current.eta_minutes}</div>
        </div>
        <div class="js-inline-031">
          Товары: <strong>${formatRub(subtotal)}</strong> + ${isPickupZone(current) ? 'самовывоз' : 'доставка'} <strong>${isFree ? '0 ₽' : formatRub(delivery)}</strong> = <strong class="js-inline-032">${formatRub(total)}</strong>
        </div>
      `;
    }

    const checkoutZone = document.getElementById('checkout-zone');
    if (checkoutZone) {
      checkoutZone.innerHTML = zones.map((z) => `<option value="${z.id}" ${z.id === current.id ? 'selected' : ''}>${isPickupZone(z) ? 'Самовывоз — бесплатно' : `${escapeHtml(z.district_name)} — ${formatRub(z.delivery_price)}`}</option>`).join('');
    }
    const user = RedRakiAPI.getUser();
    const addressGroup = document.getElementById('checkout-address-group');
    const addressInput = document.getElementById('co-address');
    const pickupNote = document.getElementById('checkout-pickup-note');
    const pickupSelected = isPickupZone(current);
    if (addressGroup && addressInput) {
      addressGroup.hidden = pickupSelected;
      addressInput.required = !pickupSelected;
      addressInput.setCustomValidity('');
    }
    if (pickupNote) pickupNote.hidden = !pickupSelected;
    const pickupAddressLabel = document.getElementById('pickup-address-text');
    if (pickupAddressLabel) pickupAddressLabel.textContent = getPickupAddress();
    const paymentGroup = document.getElementById('checkout-payment-group');
    const storePaymentOption = document.getElementById('payment-store-option');
    const onlinePayment = document.getElementById('payment-online');
    const storePayment = document.getElementById('payment-in-store');
    const paymentHint = document.getElementById('payment-delivery-hint');
    if (paymentGroup) paymentGroup.hidden = false;
    if (storePaymentOption) storePaymentOption.hidden = !pickupSelected;
    if (!pickupSelected && onlinePayment) onlinePayment.checked = true;
    if (paymentHint) paymentHint.textContent = pickupSelected
      ? 'При самовывозе можно оплатить заказ на сайте или при получении в лавке.'
      : 'При курьерской доставке доступна только оплата картой на сайте.';
    if (!pickupSelected && storePayment) storePayment.checked = false;
    const authHint = document.getElementById('checkout-auth-hint');
    if (authHint) {
      authHint.innerHTML = user
        ? `<span class="js-inline-033">Вы вошли в аккаунт. Заказ появится в истории покупок.</span>`
        : `<span class="js-inline-034">Чтобы оформить заказ, <a href="account.html" class="js-inline-035">войдите в аккаунт или зарегистрируйтесь</a>.</span>`;
    }
    if (user) {
      const n = document.getElementById('co-name'), p = document.getElementById('co-phone'), a = document.getElementById('co-address');
      if (n && !n.value) n.value = user.full_name || '';
      if (p && !p.value) p.value = user.phone || '';
      if (a && !a.value) a.value = user.default_address || '';
    }
  }

  function selectZone(id) {
    const zone = state.catalog?.zones.find((item) => Number(item.id) === Number(id));
    if (!zone) return;
    state.selectedZoneId = Number(zone.id);
    try { localStorage.setItem(ZONE_KEY, String(zone.id)); } catch {}
    renderDeliveryPage();
    renderCartDrawer();
  }

  function initDeliveryListeners() {
    document.querySelectorAll('.zone-node').forEach((node) => {
      const choose = () => {
        const z = state.catalog?.zones.find((x) => x.code === node.dataset.zoneCode);
        if (z) selectZone(z.id);
      };
      node.addEventListener('click', choose);
      node.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(); }
      });
    });
    document.getElementById('district-search')?.addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      if (q.length < 3 || !state.catalog) return;
      const match = state.catalog.zones.find((z) => z.district_name.toLowerCase().includes(q) || z.districts_list.toLowerCase().includes(q));
      if (match) selectZone(match.id);
    });
    document.getElementById('checkout-zone')?.addEventListener('change', (e) => selectZone(Number(e.target.value)));
    const checkoutForm = document.getElementById('checkout-form');
    const paymentModal = document.getElementById('card-payment-modal');
    const cardPaymentForm = document.getElementById('card-payment-form');
    const cardNumberField = document.getElementById('demo-card-number');
    const cardExpiryField = document.getElementById('demo-card-expiry');
    const cardCvcField = document.getElementById('demo-card-cvc');
    const cardHolderField = document.getElementById('demo-card-holder');

    function closeCardPaymentModal() {
      if (!paymentModal) return;
      paymentModal.classList.remove('open');
      paymentModal.setAttribute('aria-hidden', 'true');
      document.body.classList.remove('modal-open');
      cardPaymentForm?.reset();
      [cardNumberField, cardExpiryField, cardCvcField, cardHolderField].forEach((field) => {
        if (!field) return;
        field.setCustomValidity('');
        field.removeAttribute('aria-invalid');
      });
    }

    function openCardPaymentModal() {
      if (!paymentModal) {
        showToast('Не удалось открыть форму оплаты. Обновите страницу.');
        return;
      }
      paymentModal.classList.add('open');
      paymentModal.setAttribute('aria-hidden', 'false');
      document.body.classList.add('modal-open');
      window.setTimeout(() => cardHolderField?.focus(), 40);
    }

    function validateCheckoutForm() {
      const form = checkoutForm;
      const nameField = document.getElementById('co-name');
      const phoneField = document.getElementById('co-phone');
      const addressField = document.getElementById('co-address');
      const zone = getSelectedZone();
      const pickup = isPickupZone(zone);
      const paymentMethod = document.querySelector('input[name="payment_method"]:checked')?.value || 'online';

      setFieldError(nameField, isValidPersonName(nameField.value) ? '' : 'Введите имя (не менее 2 символов).');
      const normalizedPhone = normalizeRussianPhone(phoneField.value);
      setFieldError(phoneField, normalizedPhone ? '' : 'Введите корректный российский номер телефона: +7 (999) 123-45-67.');
      setFieldError(addressField, pickup || addressField.value.trim().length >= 5 ? '' : 'Укажите полный адрес доставки.');
      if (!form.reportValidity()) return null;

      if (state.cart.length === 0) { showToast('Добавьте товары в корзину, чтобы оформить заказ.'); return null; }
      if (!RedRakiAPI.getUser()) {
        showToast('Войдите в личный кабинет, чтобы оформить заказ.');
        window.location.href = 'account.html';
        return null;
      }
      if (!pickup && paymentMethod !== 'online') { showToast('Курьерская доставка оплачивается только картой на сайте.'); return null; }
      if (!pickup && !addressField.value.trim()) { showToast('Укажите адрес курьерской доставки.'); addressField.focus(); return null; }
      return { nameField, phoneField, addressField, zone, pickup, paymentMethod, normalizedPhone };
    }

    async function sendCheckoutOrder(details, paymentConfirmed) {
      const form = checkoutForm;
      const submitButton = form.querySelector('button[type="submit"]');
      const originalLabel = submitButton?.textContent;
      if (submitButton) { submitButton.disabled = true; submitButton.textContent = 'Оформляем…'; }

      try {
        const res = await RedRakiAPI.createOrder({
          delivery_zone_id: Number(document.getElementById('checkout-zone').value),
          customer_name: details.nameField.value.trim(),
          customer_phone: details.normalizedPhone,
          delivery_address: details.pickup ? getPickupAddress() : details.addressField.value.trim(),
          comment: document.getElementById('co-comment').value.trim(),
          payment_method: details.paymentMethod,
          payment_confirmed: details.paymentMethod === 'online' && paymentConfirmed,
          items: state.cart,
        });

        state.cart = [];
        saveCart();
        renderDeliveryPage();
        closeCardPaymentModal();

        const resultBox = document.getElementById('checkout-success');
        if (resultBox) {
          resultBox.style.display = 'block';
          resultBox.innerHTML = `
            <div class="js-inline-036">
              <img src="images/stamp-today.png" alt="Принято" class="js-inline-037" />
              <div>
                <h3 class="js-inline-038">Заказ №${res.id} оформлен!</h3>
                <p class="js-inline-039">Итого: <strong>${formatRub(res.total_amount)}</strong>. ${details.pickup ? `Самовывоз бесплатный. Адрес: ${escapeHtml(getPickupAddress())}.` : `Доставка: ${formatRub(res.delivery_cost)}.`} ${details.paymentMethod === 'online' ? 'Оплата картой подтверждена.' : 'Оплата ожидается в лавке при получении.'} Статус и оплату можно посмотреть в <a href="account.html" class="js-inline-040">личном кабинете</a>.</p>
              </div>
            </div>`;
          resultBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        showToast(`Заказ №${res.id} оформлен!`);
      } catch (err) {
        showToast(err.message || 'Не удалось оформить заказ. Попробуйте еще раз.');
      } finally {
        if (submitButton) { submitButton.disabled = false; submitButton.textContent = originalLabel || 'Оформить заказ'; }
      }
    }

    checkoutForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const details = validateCheckoutForm();
      if (!details) return;
      if (details.paymentMethod === 'online') {
        openCardPaymentModal();
        return;
      }
      await sendCheckoutOrder(details, false);
    });

    cardNumberField?.addEventListener('input', () => {
      const digits = cardNumberField.value.replace(/\D/g, '').slice(0, 16);
      cardNumberField.value = digits.replace(/(\d{4})(?=\d)/g, '$1 ');
      cardNumberField.setCustomValidity('');
    });
    cardExpiryField?.addEventListener('input', () => {
      let digits = cardExpiryField.value.replace(/\D/g, '').slice(0, 4);
      if (digits.length > 2) digits = `${digits.slice(0, 2)}/${digits.slice(2)}`;
      cardExpiryField.value = digits;
      cardExpiryField.setCustomValidity('');
    });
    cardCvcField?.addEventListener('input', () => {
      cardCvcField.value = cardCvcField.value.replace(/\D/g, '').slice(0, 3);
      cardCvcField.setCustomValidity('');
    });
    [cardHolderField, cardNumberField, cardExpiryField, cardCvcField].forEach((field) => {
      field?.addEventListener('input', () => field.setCustomValidity(''));
    });

    cardPaymentForm?.addEventListener('submit', async (e) => {
    e.preventDefault();

    const digits = cardNumberField.value.replace(/\D/g, '');

    const expiryMatch =
        /^(0[1-9]|1[0-2])\/(\d{2})$/.exec(
            cardExpiryField.value.trim()
        );

    let expiryIsFuture = false;

    if (expiryMatch) {
        const month = Number(expiryMatch[1]);
        const year = 2000 + Number(expiryMatch[2]);
        const now = new Date();

        expiryIsFuture =
            year > now.getFullYear() ||
            (year === now.getFullYear() &&
             month >= now.getMonth() + 1);
    }

   
    setFieldError(
        cardHolderField,
        cardHolderField.value.trim().length >= 2
            ? ''
            : 'Укажите имя держателя карты.'
    );

    
    setFieldError(
        cardNumberField,
        /^\d{16}$/.test(digits)
            ? ''
            : 'Введите номер карты из 16 цифр.'
    );

    
    setFieldError(
        cardExpiryField,
        expiryIsFuture
            ? ''
            : 'Укажите будущий срок действия карты в формате ММ/ГГ.'
    );

    setFieldError(
        cardCvcField,
        /^\d{3}$/.test(cardCvcField.value.trim())
            ? ''
            : 'Введите трехзначный код CVC.'
    );

    if (!cardPaymentForm.reportValidity()) return;

    const details = validateCheckoutForm();

    if (!details || details.paymentMethod !== 'online') {
        closeCardPaymentModal();
        return;
    }

    const payButton = cardPaymentForm.querySelector(
        'button[type="submit"]'
    );

    if (payButton) {
        payButton.disabled = true;
        payButton.textContent = 'Проверяем оплату…';
    }

    try {
       
        await sendCheckoutOrder(details, true);

    } finally {
        if (payButton) {
            payButton.disabled = false;
            payButton.textContent = 'Оплатить заказ';
        }
    }
});

    document.getElementById('card-payment-cancel')?.addEventListener('click', closeCardPaymentModal);
    document.getElementById('card-payment-close')?.addEventListener('click', closeCardPaymentModal);
    paymentModal?.addEventListener('click', (event) => {
      if (event.target === paymentModal) closeCardPaymentModal();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && paymentModal?.classList.contains('open')) closeCardPaymentModal();
    });
  }

  function renderAboutPage() {
    renderCatalogMetrics();
    const mount = document.getElementById('about-recipes-grid');
    if (!mount || !state.catalog) return;
    mount.innerHTML = state.catalog.recipes.map((r, i) => `
      <div class="surface-panel">
        <div class="js-inline-041">0${i + 1}</div>
        <h3 class="js-inline-042">${escapeHtml(r.name)}</h3>
        <p class="js-inline-043">${escapeHtml(r.description)}</p>
        <div class="js-inline-044">${r.extra_price === 0 ? 'Без доплаты' : `Доплата: +${formatRub(r.extra_price)}`}</div>
      </div>
    `).join('');
  }

 
  function renderContactsPage() {
    const phone = getSetting('store_phone');
    const email = getSetting('store_email');
    const telegram = getSetting('store_telegram');
    const hours = getSetting('store_hours');
    const address = getSetting('store_address');
    const pickupAddress = getPickupAddress();
    const pickupNote = getSetting('pickup_note');
    const phoneLink = document.getElementById('store-phone-link');
    const hoursText = document.getElementById('store-hours-text');
    const addressText = document.getElementById('store-address-text');
    const routeLink = document.getElementById('store-route-link');
    const telegramLink = document.getElementById('store-telegram-link');
    const emailLink = document.getElementById('store-email-link');
    const pickupContactText = document.getElementById('contacts-pickup-address');
    if (phoneLink) { phoneLink.href = getPhoneHref(phone); phoneLink.textContent = phone; }
    if (hoursText) hoursText.textContent = hours;
    if (addressText) addressText.textContent = address;
    if (routeLink) routeLink.href = `https://yandex.ru/maps/?text=${encodeURIComponent(address)}`;
    if (telegramLink) telegramLink.href = telegram;
    if (emailLink) { emailLink.href = `mailto:${email}`; emailLink.textContent = email; }
    if (pickupContactText) pickupContactText.textContent = pickupNote || pickupAddress;
  }

 
  async function renderAccountPage() {
    const user = RedRakiAPI.getUser();
    const authView = document.getElementById('auth-view');
    const profileView = document.getElementById('profile-view');
    if (!authView || !profileView) return;

    if (!user) {
      authView.style.display = 'grid';
      profileView.style.display = 'none';
      const regZone = document.getElementById('reg-zone');
      if (regZone && state.catalog) { const deliveryZones = getDeliveryZones(); regZone.innerHTML = deliveryZones.map((z, i) => `<option value="${z.id}" ${i === 0 ? 'selected' : ''}>${escapeHtml(z.district_name)}</option>`).join(''); }
      return;
    }

    authView.style.display = 'none';
    profileView.style.display = 'block';
    document.getElementById('prof-title').textContent = user.full_name;
    document.getElementById('prof-role').textContent = (user.role === 'admin' ? 'Администратор' : 'Покупатель');
    document.getElementById('prof-email').textContent = user.email;
    document.getElementById('prof-admin-link').style.display = user.role === 'admin' ? 'inline-flex' : 'none';
    document.getElementById('pf-name').value = user.full_name || '';
    document.getElementById('pf-phone').value = user.phone || '';
    document.getElementById('pf-address').value = user.default_address || '';
    const pfZone = document.getElementById('pf-zone');
    if (pfZone && state.catalog) { const deliveryZones = getDeliveryZones(); pfZone.innerHTML = deliveryZones.map((z, i) => `<option value="${z.id}" ${Number(z.id) === Number(user.default_zone_id) || (!deliveryZones.some((item) => Number(item.id) === Number(user.default_zone_id)) && i === 0) ? 'selected' : ''}>${escapeHtml(z.district_name)}</option>`).join(''); }

    const ordersMount = document.getElementById('my-orders-list');
    try {
      const orders = await RedRakiAPI.getMyOrders();
      const statusLabels = { awaiting_payment: 'Ожидает оплаты', new: 'Принят', cooking: 'Готовится', ready_for_pickup: 'Готов к выдаче', delivering: 'В пути', completed: 'Завершен', cancelled: 'Отменен' };
      const paymentLabels = { online: 'Картой на сайте', in_store: 'Оплата в лавке при самовывозе' };
      const paymentStatusLabels = { pending: 'Ожидает оплаты', paid: 'Оплачено', failed: 'Ошибка оплаты', refunded: 'Оплата отменена', cancelled: 'Заказ отменен до оплаты' };
      ordersMount.innerHTML = orders.length
        ? orders.map((o) => {
          const pickup = o.zone_code === PICKUP_CODE;
          const displayStatus = pickup && o.status === 'completed' ? 'Выдан' : statusLabels[o.status] || o.status;
          return `
          <div class="surface-panel js-inline-045">
            <div class="js-inline-046">
              <strong>Заказ №${o.id} • ${escapeHtml(o.created_at || '')}</strong>
              <span class="status-pill status-${o.status}">${displayStatus}</span>
            </div>
            <div class="js-inline-047">${o.zone_code === PICKUP_CODE ? `Самовывоз: ${getPickupAddress()}` : `Доставка: ${o.district_name} • Адрес: ${escapeHtml(o.delivery_address)}`}</div>
            <ul class="js-inline-048">
              ${(o.items || []).map((it) => `<li>${escapeHtml(it.product_name_snapshot)} — ${it.quantity} × ${formatRub(it.unit_price)} = <strong>${formatRub(it.line_total)}</strong></li>`).join('')}
            </ul>
            <div class="order-payment-info">Оплата: <strong>${paymentLabels[o.payment_method] || escapeHtml(o.payment_method)}</strong> · <strong>${paymentStatusLabels[o.payment_status] || escapeHtml(o.payment_status)}</strong></div>
            <div class="js-inline-049">Сумма заказа (${o.zone_code === PICKUP_CODE ? 'самовывоз бесплатно' : `доставка ${formatRub(o.delivery_cost)}`}): <span class="js-inline-050">${formatRub(o.total_amount)}</span></div>
            ${(o.status_history || []).length ? `
              <details class="order-history">
                <summary>История заказа</summary>
                <ol>
                  ${o.status_history.map((event) => `
                    <li>
                      <strong>${statusLabels[event.new_status] || escapeHtml(event.new_status)}</strong>
                      <span>${new Date(event.changed_at).toLocaleString('ru-RU')}</span>
                      <small>Изменил: ${escapeHtml(event.changed_by || 'Система')}</small>
                      ${event.comment ? `<small>${escapeHtml(event.comment)}</small>` : ''}
                    </li>
                  `).join('')}
                </ol>
              </details>
            ` : ''}
          </div>
        `;
        }).join('')
        : '<p class="js-inline-051">Вы ещё не оформляли заказы.</p>';
    } catch (err) { ordersMount.innerHTML = `<p class="js-inline-052">${err.message}</p>`; }
  }

  function initAccountListeners() {
    document.getElementById('login-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const email = document.getElementById('login-email');
      const password = document.getElementById('login-pass');
      setFieldError(email, /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim()) ? '' : 'Проверьте адрес электронной почты.');
      setFieldError(password, password.value.length > 0 ? '' : 'Введите пароль.');
      if (!form.reportValidity()) return;
      try {
        await RedRakiAPI.login(email.value.trim(), password.value);
        showToast('Добро пожаловать в РЕД РАКИ!');
        renderChrome();
        renderAccountPage();
      } catch (err) { showToast(err.message); }
    });

    document.getElementById('register-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const name = document.getElementById('reg-name');
      const email = document.getElementById('reg-email');
      const phone = document.getElementById('reg-phone');
      const password = document.getElementById('reg-pass');
      setFieldError(name, isValidPersonName(name.value) ? '' : 'Введите имя и фамилию (не менее 2 символов).');
      setFieldError(email, /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim()) ? '' : 'Проверьте адрес электронной почты.');
      const normalizedPhone = normalizeRussianPhone(phone.value);
      setFieldError(phone, normalizedPhone ? '' : 'Введите номер телефона: 10 цифр или номер с +7 / 8.');
      setFieldError(password, password.value.length >= 8 ? '' : 'Пароль должен содержать не менее 8 символов.');
      if (!form.reportValidity()) return;
      try {
        await RedRakiAPI.register({
          full_name: name.value.trim(), email: email.value.trim().toLowerCase(),
          phone: normalizedPhone, password: password.value,
          default_zone_id: Number(document.getElementById('reg-zone').value), default_address: document.getElementById('reg-address').value.trim(),
        });
        showToast('Аккаунт создан. Добро пожаловать!');
        renderChrome();
        renderAccountPage();
      } catch (err) { showToast(err.message); }
    });

    document.getElementById('profile-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const name = document.getElementById('pf-name');
      const phone = document.getElementById('pf-phone');
      setFieldError(name, isValidPersonName(name.value) ? '' : 'Введите имя (не менее 2 символов).');
      const normalizedPhone = normalizeRussianPhone(phone.value);
      setFieldError(phone, normalizedPhone ? '' : 'Введите номер телефона: 10 цифр или номер с +7 / 8.');
      if (!form.reportValidity()) return;
      try {
        await RedRakiAPI.updateProfile({
          full_name: name.value.trim(), phone: normalizedPhone,
          default_zone_id: Number(document.getElementById('pf-zone').value), default_address: document.getElementById('pf-address').value.trim(),
        });
        showToast('Изменения сохранены');
        renderChrome();
        renderAccountPage();
      } catch (err) { showToast(err.message); }
    });
    document.getElementById('logout-btn')?.addEventListener('click', () => { RedRakiAPI.logout(); showToast('Вы вышли из аккаунта'); renderChrome(); renderAccountPage(); });
  }


  let editingProductId = null;

  async function renderAdminPage() {
    const user = RedRakiAPI.getUser();
    const denied = document.getElementById('admin-denied');
    const panel = document.getElementById('admin-panel');
    if (!denied || !panel) return;
    if (!user || user.role !== 'admin') { denied.style.display = 'block'; panel.style.display = 'none'; return; }

    denied.style.display = 'none';
    panel.style.display = 'block';

    const prodTbody = document.getElementById('admin-products-tbody');
    if (prodTbody) {
      prodTbody.innerHTML = state.catalog.products.map((p) => `
        <tr>
          <td><strong>#${p.id}</strong></td>
          <td>
            <div class="js-inline-053">
              <img src="${safeImageUrl(p.image_url)}" alt="${escapeHtml(p.name)}" class="js-inline-054" />
              <div><strong>${escapeHtml(p.name)}</strong><br/><span class="js-inline-055">${escapeHtml(p.category_name || 'Товар')}</span></div>
            </div>
          </td>
          <td><strong>${formatRub(p.price)}</strong> / ${p.unit}</td>
          <td>${p.is_trending ? '<span class="status-pill status-new">Новинка</span>' : (p.category_name || 'Товар')}</td>
          <td>${!p.is_available ? '<span class="status-pill status-cancelled">Скрыт</span>' : Number(p.stock_qty) <= 0 ? '<span class="status-pill status-cancelled">Нет остатка</span>' : '<span class="status-pill status-completed">В наличии</span>'}</td>
          <td>
            <div class="js-inline-056">
              <button type="button" class="btn btn-ghost js-inline-057" data-edit-prod="${p.id}">Изменить</button>
              <button type="button" class="btn btn-red js-inline-058" data-del-prod="${p.id}">Скрыть</button>
            </div>
          </td>
        </tr>
      `).join('');
      prodTbody.querySelectorAll('[data-edit-prod]').forEach((b) => b.addEventListener('click', () => openProductModal(Number(b.dataset.editProd))));
      prodTbody.querySelectorAll('[data-del-prod]').forEach((b) => b.addEventListener('click', async () => {
        if (!confirm('Скрыть товар из каталога? Заказы и составы наборов сохранятся.')) return;
        await RedRakiAPI.adminDeleteProduct(Number(b.dataset.delProd));
        state.catalog = await RedRakiAPI.getCatalog();
        showToast('Товар скрыт из каталога');
        renderAdminPage();
      }));
    }

    const zoneTbody = document.getElementById('admin-zones-tbody');
    if (zoneTbody) {
      zoneTbody.innerHTML = state.catalog.zones.map((z) => `
        <tr>
          <td><strong>${escapeHtml(z.district_name)}</strong><br/><span class="js-inline-059">${escapeHtml(z.districts_list)}</span></td>
          <td><input type="number" class="input-field js-inline-060" value="${z.delivery_price}" data-zprice="${z.id}" ${z.code === PICKUP_CODE ? 'disabled title="Самовывоз всегда бесплатный"' : ''} /></td>
          <td><input type="number" class="input-field js-inline-061" value="${z.free_from}" data-zfree="${z.id}" ${z.code === PICKUP_CODE ? 'disabled title="Для самовывоза нет порога бесплатной доставки"' : ''} /></td>
          <td><input type="text" class="input-field js-inline-062" value="${z.eta_minutes}" data-zeta="${z.id}" /></td>
          <td><button type="button" class="btn btn-sea js-inline-063" data-save-zone="${z.id}">Сохранить</button></td>
        </tr>
      `).join('');
      zoneTbody.querySelectorAll('[data-save-zone]').forEach((b) => b.addEventListener('click', async () => {
        const id = Number(b.dataset.saveZone);
        const z = state.catalog.zones.find((x) => x.id === id);
        const deliveryPrice = Number(document.querySelector(`[data-zprice="${id}"]`).value);
        const freeFrom = Number(document.querySelector(`[data-zfree="${id}"]`).value);
        const eta = document.querySelector(`[data-zeta="${id}"]`).value.trim();
        if (!Number.isFinite(deliveryPrice) || deliveryPrice < 0 || !Number.isFinite(freeFrom) || freeFrom < 0 || !eta || eta.length > 32) {
          showToast('Проверьте тариф, сумму бесплатной доставки и время. Значения не могут быть отрицательными.');
          return;
        }
        try {
          await RedRakiAPI.adminUpdateZone(id, {
            district_name: z.district_name, districts_list: z.districts_list,
            delivery_price: deliveryPrice, free_from: freeFrom, eta_minutes: eta,
          });
        } catch (err) { showToast(err.message); return; }
        state.catalog = await RedRakiAPI.getCatalog();
        showToast(`Тариф зоны «${escapeHtml(z.district_name)}» обновлён`);
      }));
    }

    const ordTbody = document.getElementById('admin-orders-tbody');
    if (ordTbody) {
      const orders = await RedRakiAPI.adminGetOrders();
      ordTbody.innerHTML = orders.map((o) => `
        <tr>
          <td><strong>#${o.id}</strong><br/><span class="js-inline-064">${escapeHtml(o.created_at || '')}</span></td>
          <td><strong>${escapeHtml(o.customer_name)}</strong><br/><span class="js-inline-065">${escapeHtml(o.customer_phone)}</span></td>
          <td>${o.zone_code === PICKUP_CODE ? 'Самовывоз' : escapeHtml(o.district_name || '')}<br/><span class="js-inline-066">${o.zone_code === PICKUP_CODE ? escapeHtml(getPickupAddress()) : escapeHtml(o.delivery_address || '')}</span></td>
          <td><strong>${formatRub(o.total_amount)}</strong><br/><span class="js-inline-067">${o.zone_code === PICKUP_CODE ? 'самовывоз · бесплатно' : `доставка: ${formatRub(o.delivery_cost)}`}</span></td>
          <td>
            <strong>${o.payment_method === 'online' ? 'Картой на сайте' : 'В лавке'}</strong><br/>
            <span class="status-pill ${o.payment_status === 'paid' ? 'status-completed' : 'status-new'}">${o.payment_status === 'paid' ? 'Оплачено' : 'Ожидает оплаты'}</span>
            ${o.payment_method === 'in_store' && o.payment_status !== 'paid' ? `<button type="button" class="btn btn-sea" data-mark-paid="${o.id}">Отметить оплату</button>` : ''}
          </td>
          <td>
            <select class="select-field" data-order-status="${o.id}" data-order-pickup="${o.zone_code === PICKUP_CODE ? '1' : '0'}">
              ${(() => {
                const pickup = o.zone_code === PICKUP_CODE;
                const options = {
                  new: [['new','Принят'],['cooking','Готовится'],['cancelled','Отменен']],
                  cooking: [['cooking','Готовится'],[pickup ? 'ready_for_pickup' : 'delivering', pickup ? 'Готов к выдаче' : 'В пути'],['cancelled','Отменен']],
                  ready_for_pickup: [['ready_for_pickup','Готов к выдаче'],['completed','Выдан'],['cancelled','Отменен']],
                  delivering: [['delivering','В пути'],['completed','Доставлен'],['cancelled','Отменен']],
                  completed: [['completed', pickup ? 'Выдан' : 'Доставлен']],
                  cancelled: [['cancelled','Отменен']],
                };
                return (options[o.status] || [[o.status, o.status]]).map(([value,label]) => `<option value="${value}" ${o.status === value ? 'selected' : ''}>${label}</option>`).join('');
              })()}
            </select>
          </td>
        </tr>
      `).join('');
      ordTbody.querySelectorAll('[data-order-status]').forEach((sel) => sel.addEventListener('change', async () => {
        try {
          await RedRakiAPI.adminUpdateOrderStatus(Number(sel.dataset.orderStatus), sel.value);
          showToast(`Статус заказа #${sel.dataset.orderStatus} обновлен`);
        } catch (error) {
          showToast(error.message);
          renderAdminPage();
        }
      }));
      ordTbody.querySelectorAll('[data-mark-paid]').forEach((button) => button.addEventListener('click', async () => {
        if (!confirm('Подтвердить, что покупатель оплатил заказ в раковарне?')) return;
        try {
          await RedRakiAPI.adminMarkOrderPaid(Number(button.dataset.markPaid));
          showToast('Оплата отмечена');
          renderAdminPage();
        } catch (error) { showToast(error.message); }
      }));
    }

    const usrTbody = document.getElementById('admin-users-tbody');
    if (usrTbody) {
      const users = await RedRakiAPI.adminGetUsers();
      usrTbody.innerHTML = users.map((u) => `
        <tr>
          <td>#${u.id}</td><td><strong>${escapeHtml(u.full_name)}</strong></td><td>${escapeHtml(u.email)}</td><td>${escapeHtml(u.phone)}</td>
          <td>
            <select class="select-field" data-user-role="${u.id}">
              <option value="user" ${u.role==='user'?'selected':''}>Пользователь</option>
              <option value="admin" ${u.role==='admin'?'selected':''}>Администратор</option>
            </select>
          </td>
        </tr>
      `).join('');
      usrTbody.querySelectorAll('[data-user-role]').forEach((sel) => sel.addEventListener('change', async () => {
        await RedRakiAPI.adminUpdateUserRole(Number(sel.dataset.userRole), sel.value);
        showToast('Роль пользователя обновлена');
      }));
    }
  }

  function openProductModal(id = null) {
    editingProductId = id;
    const modal = document.getElementById('product-modal');
    const p = id ? state.catalog.products.find((x) => x.id === id) : null;
    document.getElementById('pm-heading').textContent = p ? `Редактировать: ${p.name}` : 'Добавить новую позицию';
    document.getElementById('pm-name').value = p ? p.name : '';
    const categorySelect = document.getElementById('pm-cat');
    if (categorySelect) {
      categorySelect.innerHTML = (state.catalog.categories || []).map((category) =>
        `<option value="${Number(category.id)}">${escapeHtml(category.name)}</option>`
      ).join('');
      categorySelect.value = p ? String(p.category_id) : String(state.catalog.categories?.[0]?.id || '');
    }
    document.getElementById('pm-price').value = p ? p.price : '';
    document.getElementById('pm-unit').value = p ? p.unit : 'кг';
    document.getElementById('pm-caliber').value = p ? (p.caliber_info || '') : '';
    document.getElementById('pm-badge').value = p ? (p.badge || '') : 'Новинка';
    document.getElementById('pm-image').value = p ? p.image_url : '';
    const imageFile = document.getElementById('pm-image-file');
    if (imageFile) imageFile.value = '';
    const stockField = document.getElementById('pm-stock');
    if (stockField) stockField.value = p ? p.stock_qty : '';
    const sizeRankField = document.getElementById('pm-size-rank');
    if (sizeRankField) sizeRankField.value = p?.size_rank || '';
    const servingField = document.getElementById('pm-serving');
    if (servingField) servingField.value = p?.serving_label || '';
    const weightField = document.getElementById('pm-is-weight');
    if (weightField) weightField.checked = p ? Boolean(p.is_weight) : false;
    document.getElementById('pm-desc').value = p ? p.short_desc : '';
    document.getElementById('pm-trending').checked = p ? Boolean(p.is_trending) : true;
    document.getElementById('pm-available').checked = p ? Boolean(p.is_available) : true;
    modal.classList.add('open');
  }

  function initAdminListeners() {
    document.querySelectorAll('[data-admin-tab]').forEach((btn) => btn.addEventListener('click', () => {
      const target = btn.dataset.adminTab;
      document.querySelectorAll('[data-admin-tab]').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.admin-tab-pane').forEach((pane) => { pane.style.display = pane.id === `tab-${target}` ? 'block' : 'none'; });
    }));
    document.getElementById('open-add-product')?.addEventListener('click', () => openProductModal(null));
    document.getElementById('close-pm-btn')?.addEventListener('click', () => document.getElementById('product-modal')?.classList.remove('open'));
    document.getElementById('product-modal-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const imageField = document.getElementById('pm-image');
      const imageFile = document.getElementById('pm-image-file');
      let imageUrl = imageField.value.trim();
      try {
        if (imageFile?.files?.[0]) {
          const uploadResult = await RedRakiAPI.adminUploadImage(imageFile.files[0]);
          imageUrl = uploadResult.image_url;
          imageField.value = imageUrl;
        }
        if (!imageUrl.startsWith('images/')) throw new Error('Загрузите изображение товара или укажите путь к существующему файлу в папке public.');
        const payload = {
          name: document.getElementById('pm-name').value,
          category_id: Number(document.getElementById('pm-cat').value),
          price: Number(document.getElementById('pm-price').value),
          unit: document.getElementById('pm-unit').value,
          caliber_info: document.getElementById('pm-caliber').value,
          badge: document.getElementById('pm-badge').value,
          image_url: imageUrl,
          short_desc: document.getElementById('pm-desc').value,
          is_trending: document.getElementById('pm-trending').checked,
          is_featured: false,
          is_available: document.getElementById('pm-available').checked,
          stock_qty: Number(document.getElementById('pm-stock')?.value || 0),
          size_rank: document.getElementById('pm-size-rank')?.value || null,
          serving_label: document.getElementById('pm-serving')?.value || '',
          is_weight: document.getElementById('pm-is-weight')?.checked || false,
        };
        if (editingProductId) await RedRakiAPI.adminUpdateProduct(editingProductId, payload);
        else await RedRakiAPI.adminCreateProduct(payload);
        state.catalog = await RedRakiAPI.getCatalog();
        document.getElementById('product-modal').classList.remove('open');
        showToast(editingProductId ? 'Позиция обновлена' : 'Новая позиция добавлена');
        renderAdminPage();
      } catch (err) { showToast(err.message); }
    });
  }

  async function boot() {
    loadCart();
    if (RedRakiAPI.getToken()) {
      try { await RedRakiAPI.refreshUser(); }
      catch (error) { console.warn('Не удалось обновить сессию:', error.message); }
    }
    renderChrome();
    preparePhoneInputs();

    initLivingInkAnimations();

    try {
      state.catalog = await RedRakiAPI.getCatalog();
      renderChrome();
      if (!state.recipeId && state.catalog.recipes.length) state.recipeId = Number(state.catalog.recipes[0].id);
      if (!state.catalog.zones.some((zone) => Number(zone.id) === Number(state.selectedZoneId))) {
        const defaultZone = state.catalog.zones.find((zone) => zone.code === 'cao') || state.catalog.zones.find((zone) => !isPickupZone(zone)) || state.catalog.zones[0];
        state.selectedZoneId = Number(defaultZone.id);
        try { localStorage.setItem(ZONE_KEY, String(state.selectedZoneId)); } catch {}
      }
      reconcileCartWithCatalog();
    } catch (error) {
      console.error('Не удалось загрузить каталог:', error);
      const main = document.querySelector('main');
      if (main && !document.querySelector('.load-error')) {
        const wrap = document.createElement('div');
        wrap.className = 'container';
        const alert = document.createElement('p');
        alert.className = 'load-error';
        alert.setAttribute('role', 'alert');
        alert.textContent = error?.message || 'Не удалось загрузить данные. Запустите сервер проекта и проверьте подключение к Microsoft SQL Server.';
        wrap.append(alert);
        main.prepend(wrap);
      }
      return;
    }

    const page = document.body.dataset.page;
    if (page === 'home') renderHomePage();
    if (page === 'catalog') { initCatalogListeners(); renderCatalogPage(); }
    if (page === 'delivery') { initDeliveryListeners(); renderDeliveryPage(); }
    if (page === 'about') renderAboutPage();
    if (page === 'account') { initAccountListeners(); renderAccountPage(); }
    if (page === 'admin') { initAdminListeners(); renderAdminPage(); }
    if (page === 'contacts') {
      renderContactsPage();
      document.getElementById('contact-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const name = document.getElementById('cf-name');
        const contact = document.getElementById('cf-phone');
        const message = document.getElementById('cf-msg');
        setFieldError(name, isValidPersonName(name.value) ? '' : 'Введите имя (не менее 2 символов).');
        const contactValue = contact.value.trim();
        const isTelegram = /^@[a-zA-Z0-9_]{5,32}$/.test(contactValue);
        const isPhone = Boolean(normalizeRussianPhone(contactValue));
        setFieldError(contact, (isTelegram || isPhone) ? '' : 'Укажите номер телефона или Telegram в формате @username.');
        setFieldError(message, message.value.trim().length >= 5 ? '' : 'Напишите вопрос (не менее 5 символов).');
        if (!form.reportValidity()) return;
        const body = [
          `Имя: ${name.value.trim()}`,
          `Для связи: ${contactValue}`,
          '',
          message.value.trim(),
        ].join('\n');
        const subject = encodeURIComponent('Вопрос с сайта РЕД РАКИ');
        const mailBody = encodeURIComponent(body);
        const contactEmail = getSetting('store_email');
        if (!contactEmail) {
          showToast('Почтовый адрес магазина пока не указан. Свяжитесь с раковарней по телефону.');
          return;
        }
        window.location.href = `mailto:${contactEmail}?subject=${subject}&body=${mailBody}`;
        showToast('Почтовая программа откроется с готовым письмом. Нажмите «Отправить».');
      });
    }
    renderCartDrawer();
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
