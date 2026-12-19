window.RedRakiAPI = (() => {
  const TOKEN_KEY = 'red_raki_token_v3';
  const USER_KEY = 'red_raki_user_v3';

  function getToken() {
    try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
  }

  function getUser() {
    try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); }
    catch { return null; }
  }

  function setSession(token, user) {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
      if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
      else localStorage.removeItem(USER_KEY);
    } catch (error) {
      console.warn('Не удалось сохранить сессию в браузере:', error);
    }
  }

  async function apiFetch(url, options = {}) {
    const headers = { Accept: 'application/json', ...(options.headers || {}) };
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
    if (!isFormData && options.body != null && !headers['Content-Type']) headers['Content-Type'] = 'application/json';

    let response;
    try {
      response = await fetch(url, { ...options, headers, cache: 'no-store' });
    } catch (_error) {
      throw new Error('Не удалось связаться с сервером магазина. Запустите Node.js-сервер и проверьте подключение.');
    }

    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && url !== '/api/auth/login' && url !== '/api/auth/register') {
      setSession('', null);
    }
    if (!response.ok) {
      throw new Error(data.error || `Ошибка сервера (${response.status}).`);
    }
    return data;
  }

  return {
    getUser,
    getToken,
    logout() { setSession('', null); },
    async getCatalog() {
      const catalog = await apiFetch('/api/catalog');
      if (!Array.isArray(catalog.products) || !Array.isArray(catalog.zones) || !Array.isArray(catalog.recipes)) {
        throw new Error('Сервер вернул неполные данные каталога. Проверьте структуру базы данных.');
      }
      return catalog;
    },
    async login(email, password) {
      const result = await apiFetch('/api/auth/login', {
        method: 'POST', body: JSON.stringify({ email, password }),
      });
      setSession(result.token, result.user);
      return result.user;
    },
    async register(payload) {
      const result = await apiFetch('/api/auth/register', {
        method: 'POST', body: JSON.stringify(payload),
      });
      setSession(result.token, result.user);
      return result.user;
    },
    async refreshUser() {
      const result = await apiFetch('/api/auth/me');
      if (result.user) setSession(getToken(), result.user);
      return result.user;
    },
    async updateProfile(payload) {
      const result = await apiFetch('/api/auth/profile', {
        method: 'PUT', body: JSON.stringify(payload),
      });
      if (result.user) setSession(getToken(), result.user);
      return result.user;
    },
    async createOrder(payload) {
      return apiFetch('/api/orders', { method: 'POST', body: JSON.stringify(payload) });
    },
    async getMyOrders() {
      const result = await apiFetch('/api/orders/my');
      return result.orders || [];
    },
    async adminCreateProduct(payload) {
      return apiFetch('/api/admin/products', { method: 'POST', body: JSON.stringify(payload) });
    },
    async adminUpdateProduct(id, payload) {
      return apiFetch(`/api/admin/products/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
    },
    async adminDeleteProduct(id) {
      return apiFetch(`/api/admin/products/${id}`, { method: 'DELETE' });
    },
    async adminUploadImage(file) {
      const formData = new FormData();
      formData.append('image', file);
      return apiFetch('/api/admin/upload-image', { method: 'POST', body: formData });
    },
    async adminUpdateZone(id, payload) {
      return apiFetch(`/api/admin/zones/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
    },
    async adminGetOrders() {
      const result = await apiFetch('/api/admin/orders');
      return result.orders || [];
    },
    async adminUpdateOrderStatus(id, status) {
      return apiFetch(`/api/admin/orders/${id}/status`, { method: 'PUT', body: JSON.stringify({ status }) });
    },
    async adminMarkOrderPaid(id) {
      return apiFetch(`/api/admin/orders/${id}/mark-paid`, { method: 'PUT', body: '{}' });
    },
    async adminGetUsers() {
      const result = await apiFetch('/api/admin/users');
      return result.users || [];
    },
    async adminUpdateUserRole(id, role) {
      return apiFetch(`/api/admin/users/${id}/role`, { method: 'PUT', body: JSON.stringify({ role }) });
    },
  };
})();
