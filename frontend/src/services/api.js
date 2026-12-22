import axios from 'axios';
import { loadOrders } from '../utils/cafeOrderStorage';
import { getCustomerToken } from '../utils/customerAccount';
import { reportRequest } from '../utils/networkHealth';
import { withCookies, endSession, isPlaceholder, adoptOldLogins } from '../utils/session';

// Dev: Vite proxy sends /api → localhost:5000 (no env var needed)
// Production: set VITE_API_URL=https://your-api.example.com/api
const api = withCookies(axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
  timeout: 15000,
}));
// Logged in before logins moved to cookies? Move them over once.
adoptOldLogins();

// Attach JWT token from localStorage on every request
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('dineverse_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// ─── Session refresh ──────────────────────────────────────────
// Access tokens are short-lived; the refresh token renews them. Single-flight
// so parallel 401s (or a timer + a 401) share one /auth/refresh call — the
// refresh token is single-use, so a second concurrent call would fail.
let refreshPromise = null;

export function clearSession() {
  if (isPlaceholder(localStorage.getItem('dineverse_token'))) endSession('owner');
  ['dineverse_token', 'dineverse_refresh_token', 'dineverse_role', 'dineverse_staff_role', 'dv_cafe_cache']
    .forEach((k) => localStorage.removeItem(k));
  window.dispatchEvent(new Event('auth:logout'));
}

// Resolves with the new access token. Rejects with { authFailed: true } only
// when the server rejected the refresh token — network/5xx errors (e.g. a
// Render cold start) reject without it and must NOT log the user out.
export function refreshSession() {
  if (refreshPromise) return refreshPromise;
  const sent = localStorage.getItem('dineverse_refresh_token');
  if (!sent) return Promise.reject({ authFailed: true });
  const post = () => axios.post(`${api.defaults.baseURL}/auth/refresh`, { refreshToken: sent },
    { timeout: 20000, withCredentials: true, headers: { 'X-DV-Session': 'cookie' } });
  refreshPromise = post()
    // Cookie logins: another tab may have just renewed the shared cookie —
    // its new one is in the browser now, so one more try uses it
    .catch((err) => (isPlaceholder(sent) && err.response?.status === 401
      ? new Promise((r) => setTimeout(r, 1200)).then(post) : Promise.reject(err)))
    .then(({ data }) => {
      localStorage.setItem('dineverse_token', data.token);
      localStorage.setItem('dineverse_refresh_token', data.refreshToken);
      return data.token;
    })
    .catch((err) => {
      const status = err.response?.status;
      if (status === 401 || status === 400) {
        // Another tab may have rotated the token first — use theirs
        if (localStorage.getItem('dineverse_refresh_token') !== sent) {
          return localStorage.getItem('dineverse_token');
        }
        throw { authFailed: true };
      }
      throw err;
    })
    .finally(() => { refreshPromise = null; });
  return refreshPromise;
}

// /customer-auth: a customer's 401 must never touch a staff login on the same phone
const AUTH_ENDPOINTS = ['/auth/login', '/auth/refresh', '/auth/register', '/auth/create-account', '/customer-auth'];

// On 401 → try the refresh token once, then retry the request. Log out only
// if the refresh token itself is rejected.
// On network error (no response) → retry GET requests once (safe, idempotent).
api.interceptors.response.use(
  (res) => { reportRequest(true); return res; },
  async (err) => {
    // No response at all = the connection, not the server (screens show it)
    if (!axios.isCancel(err)) reportRequest(!!err.response);
    const cfg = err.config;
    if (err.response?.status === 401 && cfg && !cfg._authRetry &&
        localStorage.getItem('dineverse_token') &&
        !AUTH_ENDPOINTS.some((p) => cfg.url?.startsWith(p))) {
      cfg._authRetry = true;
      try {
        const token = await refreshSession();
        cfg.headers.Authorization = `Bearer ${token}`;
        return api(cfg);
      } catch (refreshErr) {
        if (refreshErr?.authFailed) clearSession();
        return Promise.reject(err);
      }
    }
    // Single retry for GET requests on network failure (no response received)
    if (!err.response && err.config && !err.config._retry && err.config.method === 'get') {
      err.config._retry = true;
      return api(err.config);
    }
    return Promise.reject(err);
  }
);

// ─── Auth ─────────────────────────────────────────────────────
export const sendVerificationOtp = (email) => api.post('/auth/send-otp', { email });
export const preVerifyEmail = (email, otp) => api.post('/auth/pre-verify-email', { email, otp });
export const createOwnerAccount = (data) => api.post('/auth/create-account', data);
export const completeCafeSetup = (data) => api.post('/auth/complete-setup', data);
export const registerCafe = (data) => api.post('/auth/register', data);
export const loginCafe = (data) => api.post('/auth/login', data); // data: { identifier, password }
export const checkSlugAvailability = (slug) => api.get('/auth/check-slug', { params: { slug } });
export const getMe = () => api.get('/auth/me');
export const updateProfile = (data) => api.patch('/auth/me', data);
export const updateSchedule = (data) => api.patch('/cafes/schedule', data);
export const deleteCafe = (data) => api.delete('/auth/me', { data });
export const changeEmailSend    = (email, current_password) => api.post('/auth/change-email/send', { email, current_password });
export const changeEmailConfirm = (email, otp) => api.post('/auth/change-email/confirm', { email, otp });
export const changePassword     = (current_password, new_password) => api.post('/auth/change-password', { current_password, new_password });
export const forgotPassword = (email) => api.post('/auth/forgot-password', { email });
export const resetPassword = (email, otp, password) => api.post('/auth/reset-password', { email, otp, password });

// ─── Outlets ──────────────────────────────────────────────────
export const getOutlets    = () => api.get('/auth/outlets');
export const createOutlet  = (data) => api.post('/auth/outlets', data);
export const switchOutlet  = (id) => api.post(`/auth/outlets/switch/${id}`);

// ─── Payments (Owner) ─────────────────────────────────────────
export const getPlans = () => api.get('/payments/plans');
export const createPaymentOrder = (plan_key) => api.post('/payments/create-order', { plan_key });
export const verifyPayment = (data) => api.post('/payments/verify', data);
export const getPaymentHistory = () => api.get('/payments/history');
export const getCommissionSummary         = ()     => api.get('/payments/commission');
export const createCommissionPaymentOrder = ()     => api.post('/payments/commission/pay');
export const verifyCommissionPaymentResult= (data) => api.post('/payments/commission/verify', data);
export const reportCommissionPayment     = (data) => api.post('/payments/commission/notify', data);
export const presignCommissionProof     = (file) => api.post('/payments/commission/proof-upload', { contentType: file.type, size: file.size });

// ─── Razorpay Route (Owner payout account) ────────────────────
export const getRouteStatus  = () => api.get('/payments/route/status');
export const connectRoute    = (data) => api.post('/payments/route/connect', data);
export const enableRoute     = () => api.post('/payments/route/enable');

// ─── Platform Testimonials ────────────────────────────────────
export const getPublicTestimonials = () => api.get('/testimonials/public');
export const submitTestimonial     = (data) => api.post('/testimonials', data);
export const getMyTestimonial      = () => api.get('/testimonials/mine');

// ─── Support Tickets (Owner) ──────────────────────────────────
export const getMyTickets = () => api.get('/support');
export const createTicket = (data) => api.post('/support', data);

// ─── Admin API ────────────────────────────────────────────────
const adminApi = withCookies(axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
  timeout: 15000,
}));
adminApi.interceptors.request.use((config) => {
  const token = localStorage.getItem('dineverse_admin_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});
adminApi.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err.response?.status === 401) {
      localStorage.removeItem('dineverse_admin_token');
      window.dispatchEvent(new Event('admin:logout'));
    }
    return Promise.reject(err);
  }
);

export const adminSetup = (data) => adminApi.post('/admin/setup', data);
export const adminLogin = (data) => adminApi.post('/admin/login', data);
export const adminGetMe = () => adminApi.get('/admin/me');
export const adminForgotPassword = (email) => adminApi.post('/admin/forgot-password', { email });
export const adminResetPassword = (email, otp, password) => adminApi.post('/admin/reset-password', { email, otp, password });
export const adminGetDashboard = () => adminApi.get('/admin/dashboard');
export const adminGetCafes = (params) => adminApi.get('/admin/cafes', { params });
export const adminUpdateCafe = (id, data) => adminApi.patch(`/admin/cafes/${id}`, data);
export const adminGetRevenue = (params) => adminApi.get('/admin/revenue', { params });
export const adminGetTickets = (params) => adminApi.get('/admin/tickets', { params });
export const adminGetRiders = (params) => adminApi.get('/admin/riders', { params });
export const adminReviewRider = (id, data) => adminApi.patch(`/admin/riders/${id}/review`, data);
export const adminMarkRiderPaid = (id, data) => adminApi.post(`/admin/riders/${id}/paid`, data || {});
export const getDeliveryMode = () => api.get('/delivery/mode');
export const setDeliveryMode = (data) => api.put('/delivery/mode', data);
export const adminReplyTicket = (id, data) => adminApi.patch(`/admin/tickets/${id}`, data);
export const adminGetAnalytics    = () => adminApi.get('/admin/analytics');
export const adminGetCafeStats    = (id) => adminApi.get(`/admin/cafes/${id}/stats`);
export const adminGetSettings     = () => adminApi.get('/admin/settings');
export const adminUpdateSetting   = (key, value) => adminApi.put(`/admin/settings/${key}`, { value });
export const adminGrowthStats     = () => adminApi.get('/admin/growth/stats');
export const adminBroadcast           = (data) => adminApi.post('/admin/broadcast', data);
export const adminNotifyCafe          = (id, data) => adminApi.post(`/admin/cafes/${id}/notify`, data);
export const getPublicSetting         = (key) => api.get(`/admin/public-settings/${key}`);
export const adminGetCommissionReport = (params) => adminApi.get('/admin/commission', { params });
export const adminGetCancellations = (params) => adminApi.get('/admin/cancellations', { params });
export const adminGetSettlements      = (params) => adminApi.get('/admin/commission/settlements', { params });
export const adminCollectCommission   = (data)   => adminApi.post('/admin/commission/collect', data);
export const adminRemindBalance       = (cafe_id) => adminApi.post('/admin/commission/remind', { cafe_id });
export const adminPresignProof        = (cafe_id, file) => adminApi.post('/admin/commission/proof-upload', { cafe_id, contentType: file.type, size: file.size });
export const adminRejectBalanceClaim  = (id)      => adminApi.post(`/admin/commission/claims/${id}/reject`);

// Platform offers (admin)
export const adminGetPlatformOffers      = (params) => adminApi.get('/admin/offers', { params });
export const adminGetPlatformOffer       = (id)     => adminApi.get(`/admin/offers/${id}`);
export const adminCreatePlatformOffer    = (data)   => adminApi.post('/admin/offers', data);
export const adminUpdatePlatformOffer    = (id, data) => adminApi.patch(`/admin/offers/${id}`, data);
export const adminDeletePlatformOffer    = (id)     => adminApi.delete(`/admin/offers/${id}`);
export const adminGetPlatformOfferStats  = (id)     => adminApi.get(`/admin/offers/${id}/stats`);
// Owner offers — admin oversight (read + toggle active)
export const adminListOwnerOffers        = (params) => adminApi.get('/admin/owner-offers', { params });
export const adminToggleOwnerOffer       = (id, is_active) => adminApi.patch(`/admin/owner-offers/${id}/toggle`, { is_active });

// ─── Cafe open/close toggle (owner) ──────────────────────────
export const toggleCafeOpen     = () => api.post('/cafes/toggle-open');

// ─── Public (Customer) ────────────────────────────────────────
export const getCafeBySlug      = (slug) => api.get(`/cafes/${slug}`);
export const getCafeTables      = (slug, params) => api.get(`/cafes/${slug}/tables`, { params });
export const exploreCafes       = (city) => api.get('/cafes/explore', { params: city ? { city } : {} });
export const getNearbyCafes     = (lat, lng, params = {}) => api.get('/cafes/nearby', { params: { lat, lng, ...params } });
export const getAvailableTables = (slug) => api.get(`/cafes/${slug}/available-tables`);

// Owner: areas + tables management
export const getLiveTables    = ()             => api.get('/tables/live');
export const getAreas         = ()             => api.get('/tables/areas');
export const createArea       = (data)         => api.post('/tables/areas', data);
export const updateArea       = (id, data)     => api.patch(`/tables/areas/${id}`, data);
export const deleteArea       = (id)           => api.delete(`/tables/areas/${id}`);
export const createTable      = (data)         => api.post('/tables', data);
export const updateTable      = (id, data)     => api.patch(`/tables/${id}`, data);
export const rotateTableQr    = (id)           => api.post(`/tables/${id}/rotate-qr`);
// Counter / POS: staff enter orders, add rounds, take payment at any time
export const createStaffOrder  = (data)          => api.post('/orders/staff', data);
export const addItemsToOrder   = (orderId, data) => api.post(`/orders/${orderId}/add-items`, data);
export const recordPayment     = (orderId, data) => api.post(`/orders/${orderId}/payment`, data);
export const recordCashRefund  = (orderId)       => api.post(`/orders/${orderId}/cash-refund`);
// Staff: confirm or move an order's table (whole party by default)
export const setOrderTable    = (orderId, tableId) => api.patch(`/orders/${orderId}/table`, { table_id: tableId });
export const deleteTable      = (id)           => api.delete(`/tables/${id}`);
export const getCafeMenu = (slug) => api.get(`/cafes/${slug}/menu`);
export const getUpsellSuggestions = (slug, itemIds) =>
  api.get(`/cafes/${slug}/menu/suggestions`, { params: { items: itemIds.join(',') } });
// Customer order endpoints require the secret returned when the order was
// placed (stored with the order on this device by cafeOrderStorage).
const orderAuth = (slug, id) => {
  const token = loadOrders(slug).find((o) => o.id === id)?.customer_token;
  return token ? { headers: { 'X-Order-Token': token } } : undefined;
};
// A logged-in customer's order joins their account (X-Customer-Token)
export const placeOrder = (slug, data, config = {}) => {
  const ct = getCustomerToken();
  return api.post(`/orders/cafe/${slug}/orders`, data, ct ? { ...config, headers: { ...(config.headers || {}), 'X-Customer-Token': ct } } : config);
};
export const getDeliveryQuote = (slug, data) => api.post(`/orders/cafe/${slug}/delivery-quote`, data);
// Call waiter / request bill — customer (needs the order secret) and staff sides
export const requestService     = (slug, id, type) => api.post(`/orders/cafe/${slug}/orders/${id}/service-request`, { type }, orderAuth(slug, id));
export const getServiceRequests = () => api.get('/orders/service-requests');
export const ackServiceRequest  = (rid) => api.patch(`/orders/service-requests/${rid}/ack`);
// "I've paid by UPI" (customer, with the 12-digit UTR) → cashier confirms
export const sendPaidClaim      = (slug, id, utr) => api.post(`/orders/cafe/${slug}/orders/${id}/paid-claim`, { utr }, orderAuth(slug, id));
export const confirmPaidClaim   = (rid, received) => api.post(`/orders/service-requests/${rid}/confirm-payment`, { received });
// Table QR codes carry a secret token; only orders placed through it count as that table's
export const getTableByQr = (slug, token) => api.get(`/orders/cafe/${slug}/table-qr/${encodeURIComponent(token)}`);
export const moveToTable  = (slug, tableToken, orderTokens) =>
  api.post(`/orders/cafe/${slug}/move-table`, { table_token: tableToken }, { headers: { 'X-Order-Tokens': orderTokens.join(',') } });
export const getOrderStatus = (slug, id) => api.get(`/orders/cafe/${slug}/orders/${id}/status`, orderAuth(slug, id));
export const cancelOrder = (slug, id, customer_name, customer_phone) =>
  api.post(`/orders/cafe/${slug}/orders/${id}/cancel`, { customer_name, customer_phone }, orderAuth(slug, id));
export const updateDriverLocation = (orderId, token, lat, lng) => api.patch(`/orders/driver/${orderId}/${token}/location`, { lat, lng });
export const getDriverOrderInfo   = (orderId, token) => api.get(`/orders/driver/${orderId}/${token}/info`);
export const createOrderPayment = (slug, id) => api.post(`/orders/cafe/${slug}/orders/${id}/pay`, undefined, orderAuth(slug, id));
export const verifyOrderPayment = (slug, id, data) => api.post(`/orders/cafe/${slug}/orders/${id}/pay/verify`, data);

// ─── Order Chat ───────────────────────────────────────────────
// Customer-side (public, no auth)
export const getCustomerMessages  = (slug, id) => api.get(`/orders/cafe/${slug}/orders/${id}/messages`, orderAuth(slug, id));
export const postCustomerMessage  = (slug, id, message) => api.post(`/orders/cafe/${slug}/orders/${id}/messages`, { message }, orderAuth(slug, id));
// Owner-side (authenticated)
export const getConversations    = () => api.get('/orders/messages/conversations');
export const getOwnerMessages    = (id) => api.get(`/orders/${id}/messages`);
export const postOwnerMessage    = (id, message) => api.post(`/orders/${id}/messages`, { message });
export const deleteOwnerMessage  = (id, msgId) => api.delete(`/orders/${id}/messages/${msgId}`);

// ─── Categories (Owner) ───────────────────────────────────────
export const getCategories = () => api.get('/menu/categories');
export const createCategory = (data) => api.post('/menu/categories', data);
export const updateCategory = (id, data) => api.patch(`/menu/categories/${id}`, data);
export const deleteCategory = (id) => api.delete(`/menu/categories/${id}`);

// ─── Menu Items (Owner) ───────────────────────────────────────
export const getMenuItems = () => api.get('/menu/items');
export const importMenuCsv = (rows) => api.post('/menu/import', { rows });
export const saveMenuPhotos = (photos) => api.post('/menu/photos', { photos });
export const createMenuItem = (data) => api.post('/menu/items', data);
export const updateMenuItem = (id, data) => api.patch(`/menu/items/${id}`, data);
export const deleteMenuItem = (id) => api.delete(`/menu/items/${id}`);
export const toggleItemAvailability = (id) => api.patch(`/menu/items/${id}/toggle`);

// ─── Uploads (Owner) ──────────────────────────────────────────
export const getPresignedBatch = (files) => api.post('/uploads/presign-batch', { files });
export const getPresignedUrl = (contentType, size, uploadType) =>
  api.post('/uploads/presign', { contentType, size, uploadType });

// ─── Orders (Owner) ───────────────────────────────────────────
export const getOrders = (params) => api.get('/orders', { params });
export const getKitchenOrders = () => api.get('/orders/kitchen');
export const getOrderById = (id) => api.get(`/orders/${id}`);
export const getOrderEvents = (id) => api.get(`/orders/${id}/events`);
// bill_total: the whole bill the cash was handed over for (a table's bill
// spans several orders) — the server works out change from it
export const updateOrderStatus = (id, status, cash_received = null, cancellation_reason = null, payment_mode = null, payment_splits = null, bill_total = null, food_made = null) =>
  api.patch(`/orders/${id}/status`, {
    status,
    ...(cash_received != null && { cash_received }),
    ...(cancellation_reason && { cancellation_reason }),
    ...(payment_mode && { payment_mode }),
    ...(payment_splits && { payment_splits }),
    ...(bill_total != null && { bill_total }),
    ...(typeof food_made === 'boolean' && { food_made }),
  });
export const setKitchenMode   = (id, mode)             => api.patch(`/orders/${id}/kitchen-mode`, { mode });
export const updateItemStatus = (id, itemId, status)   => api.patch(`/orders/${id}/items/${itemId}/status`, { status });
export const setItemPrepTime  = (id, itemId, mins)     => api.patch(`/orders/${id}/items/${itemId}/prep-time`, { prep_duration_mins: mins });
export const acceptOrder = (id) => api.post(`/orders/${id}/accept`);
export const rejectOrder = (id, reason) => api.post(`/orders/${id}/reject`, { reason });
export const acceptItem    = (id, itemId)         => api.post(`/orders/${id}/items/${itemId}/accept`);
export const rejectItem    = (id, itemId, reason) => api.post(`/orders/${id}/items/${itemId}/reject`, { reason });
// foodMade: staff's answer to "Was the food already made?" (raw stock goes back if not)
export const cancelOrderItem = (id, itemId, reason, foodMade, quantity) => api.patch(`/orders/${id}/items/${itemId}/cancel`, { reason, ...(typeof foodMade === 'boolean' && { food_made: foodMade }), ...(quantity && { quantity }) });
export const reorderOrderItems = (id, items)      => api.patch(`/orders/${id}/items/reorder`, { items });
export const generateOrderKot  = (id)             => api.post(`/orders/${id}/kot`);
export const getKotHistory     = (id)             => api.get(`/orders/${id}/kot/history`);
export const remindBill        = (tableNumber)    => api.post(`/orders/table/${encodeURIComponent(tableNumber)}/remind`);
export const getDashboardStats = () => api.get('/orders/stats');

// ─── Staff (Owner) ────────────────────────────────────────────
export const getStaff           = ()             => api.get('/staff');
export const createStaff        = (data)         => api.post('/staff', data);
export const updateStaff        = (id, data)     => api.patch(`/staff/${id}`, data);
export const resetStaffPassword = (id, password) => api.patch(`/staff/${id}/reset-password`, { new_password: password });
export const deleteStaff        = (id)           => api.delete(`/staff/${id}`);

// ─── Expenses (Owner) ─────────────────────────────────────────
export const getExpenses = (params) => api.get('/expenses', { params });
export const createExpense = (data) => api.post('/expenses', data);
export const deleteExpense = (id) => api.delete(`/expenses/${id}`);

// ─── Analytics (Owner) ────────────────────────────────────────
export const getAnalytics    = (params) => api.get('/analytics', { params });
export const exportOrdersCSV = (params) => api.get('/analytics/export', { params, responseType: 'blob' });
export const getGstReport    = (params) => api.get('/reports/gst', { params });
export const exportGstCsv    = (params) => api.get('/reports/gst/invoices.csv', { params, responseType: 'blob' });
export const exportTallyXml  = (body) => api.post('/reports/gst/tally', body, { responseType: 'blob' });
// ─── Raw-material stock ─────────────────────────────────────────
export const getStock          = () => api.get('/stock');
export const createIngredient  = (body) => api.post('/stock/ingredients', body);
export const updateIngredient  = (id, body) => api.patch(`/stock/ingredients/${id}`, body);
export const deleteIngredient  = (id) => api.delete(`/stock/ingredients/${id}`);
export const addStockMove      = (id, body) => api.post(`/stock/ingredients/${id}/moves`, body);
export const getStockMoves     = (id) => api.get(`/stock/ingredients/${id}/moves`);
export const getRecipes        = () => api.get('/stock/recipes');
export const saveRecipe        = (body) => api.put('/stock/recipes', body);
export const getStockReport    = (params) => api.get('/stock/report', { params });

// ─── Stock / Inventory (Owner) ────────────────────────────────
export const updateStock   = (id, data) => api.patch(`/menu/items/${id}/stock`, data);
export const getInventory  = ()         => api.get('/menu/inventory');

// ─── Customers CRM (Owner) ────────────────────────────────────
export const getCustomers      = (params) => api.get('/customers', { params });
export const getCustomerOrders = (params) => api.get('/customers/orders', { params });

// ─── Waitlist ─────────────────────────────────────────────────
export const joinWaitlist          = (slug, data)     => api.post(`/waitlist/cafe/${slug}/waitlist`, data);
export const getWaitlistPosition   = (slug, entryId)  => api.get(`/waitlist/cafe/${slug}/waitlist/${entryId}/position`);
export const getWaitlist           = ()               => api.get('/waitlist');
export const updateWaitlistEntry = (id, data) => api.patch(`/waitlist/${id}`, data);
export const deleteWaitlistEntry = (id)      => api.delete(`/waitlist/${id}`);

// ─── Ratings ──────────────────────────────────────────────────
// Only the person who placed the order may rate it (order secret, or their account)
export const submitRating = (slug, orderId, data) => {
  const cfg = orderAuth(slug, orderId) || {};
  const ct = getCustomerToken();
  if (ct) cfg.headers = { ...(cfg.headers || {}), 'X-Customer-Token': ct };
  return api.post(`/ratings/cafe/${slug}/orders/${orderId}/rate`, data, cfg);
};
export const getCafeReviews = (slug, params) => api.get(`/cafes/${slug}/reviews`, { params });
export const replyToReview  = (id, reply) => api.post(`/ratings/${id}/reply`, { reply });
export const getRatings = (params) => api.get('/ratings', { params });

// ─── Offers ───────────────────────────────────────────────────
export const getPublicOffers = (slug)       => api.get(`/offers/cafe/${slug}/offers`);
export const previewOffer    = (slug, data) => api.post(`/offers/cafe/${slug}/preview`, data);
export const validateCoupon  = (slug, data) => api.post(`/offers/cafe/${slug}/validate-coupon`, data);
export const getOffers       = ()           => api.get('/offers');
export const createOffer     = (data)       => api.post('/offers', data);
export const updateOffer     = (id, data)   => api.patch(`/offers/${id}`, data);
export const deleteOffer     = (id)         => api.delete(`/offers/${id}`);

// ─── Table combined bill (customer-facing) ────────────────────
export const getTableBill = (slug, tableNumber, customerName) =>
  api.get(`/orders/cafe/${slug}/table-bill/${encodeURIComponent(tableNumber)}`, {
    params: customerName ? { customer_name: customerName } : undefined,
    headers: { 'X-Order-Tokens': loadOrders(slug).map((o) => o.customer_token).filter(Boolean).join(',') },
  });

// ─── Reservations ─────────────────────────────────────────────
export const createReservation = (slug, data) => api.post(`/reservations/cafe/${slug}/reserve`, data);
export const getPublicReservationStatus = (slug, id) => api.get(`/reservations/cafe/${slug}/status/${id}`);
export const checkReservationByPhone = (slug, phone) => api.get(`/reservations/cafe/${slug}/check`, { params: { phone } });
export const getReservations = (params) => api.get('/reservations', { params });
export const updateReservation = (id, data) => api.patch(`/reservations/${id}`, data);
export const deleteReservation = (id) => api.delete(`/reservations/${id}`);

// ─── Notifications ────────────────────────────────────────────
export const getNotifications  = ()   => api.get('/notifications');
export const markAllRead       = ()   => api.patch('/notifications/read-all');
export const markOneRead       = (id) => api.patch(`/notifications/${id}/read`);
export const clearNotifications= ()   => api.delete('/notifications');

// ─── Delivery — riders ────────────────────────────────────────
export const getRiders    = ()           => api.get('/delivery/riders');
export const createRider  = (data)       => api.post('/delivery/riders', data);
export const updateRider  = (id, data)   => api.patch(`/delivery/riders/${id}`, data);
export const deleteRider  = (id)         => api.delete(`/delivery/riders/${id}`);
export const assignRider  = (orderId, data) => api.post(`/delivery/orders/${orderId}/assign`, data);
export const updateSelfDeliveryStatus = (orderId, status, extra = {}) =>
  api.patch(`/delivery/orders/${orderId}/status`, { status, ...extra });

// ─── Delivery — third-party platforms ────────────────────────
export const getDeliveryPlatforms  = ()           => api.get('/delivery/platforms');
export const saveDeliveryPlatform  = (data)       => api.post('/delivery/platforms', data);
export const deleteDeliveryPlatform= (id)         => api.delete(`/delivery/platforms/${id}`);
export const dispatchToPartner     = (orderId, platform) =>
  api.post(`/delivery/orders/${orderId}/dispatch`, { platform });

// ─── Modifiers (Owner) ────────────────────────────────────────
export const getModifierGroups   = ()           => api.get('/modifiers/groups');
export const createModifierGroup = (data)       => api.post('/modifiers/groups', data);
export const updateModifierGroup = (id, data)   => api.patch(`/modifiers/groups/${id}`, data);
export const deleteModifierGroup = (id)         => api.delete(`/modifiers/groups/${id}`);
export const createModifierOption = (groupId, data) => api.post(`/modifiers/groups/${groupId}/options`, data);
export const updateModifierOption = (groupId, optId, data) => api.patch(`/modifiers/groups/${groupId}/options/${optId}`, data);
export const deleteModifierOption = (groupId, optId) => api.delete(`/modifiers/groups/${groupId}/options/${optId}`);
export const getItemModifierGroups = (itemId)   => api.get(`/modifiers/items/${itemId}/groups`);
export const setItemModifierGroups = (itemId, groupIds) => api.put(`/modifiers/items/${itemId}/groups`, { group_ids: groupIds });
export const getCategoryModifierGroups = (categoryId) => api.get(`/modifiers/categories/${categoryId}/groups`);
export const setCategoryModifierGroups = (categoryId, groupIds) => api.put(`/modifiers/categories/${categoryId}/groups`, { group_ids: groupIds });
export const getItemVariants     = (itemId)     => api.get(`/modifiers/items/${itemId}/variants`);
export const saveItemVariants    = (itemId, variants) => api.put(`/modifiers/items/${itemId}/variants`, { variants });
// Public: customer ordering
export const getPublicItemModifiers = (slug, itemId) => api.get(`/modifiers/cafe/${slug}/items/${itemId}/modifiers`);

// ─── Shifts (Owner) ───────────────────────────────────────────
export const openShift        = (data)  => api.post('/shifts/open', data);
export const closeShift       = (data)  => api.post('/shifts/close', data);
export const getCurrentShift  = ()      => api.get('/shifts/current');
export const getShifts        = (params) => api.get('/shifts', { params });
export const getShiftSummary  = (id)    => api.get(`/shifts/${id}/summary`);

// ─── Rider PWA (Delivery riders) ─────────────────────────────
// Separate axios instance — different token (rider JWT, not owner JWT)
const riderApi = withCookies(axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
  timeout: 15000,
}));
riderApi.interceptors.request.use((config) => {
  const t = localStorage.getItem('dineverse_rider_token');
  if (t) config.headers.Authorization = `Bearer ${t}`;
  return config;
});
riderApi.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err.response?.status === 401) {
      localStorage.removeItem('dineverse_rider_token');
      window.dispatchEvent(new Event('rider:logout'));
    }
    return Promise.reject(err);
  }
);

export const riderSendOtp     = (email)        => riderApi.post('/rider/auth/send-otp', { email });
export const riderVerifyOtp   = (email, otp)   => riderApi.post('/rider/auth/verify-otp', { email, otp });
export const riderGetMe       = ()             => riderApi.get('/rider/auth/me');
export const riderGetJobs     = ()             => riderApi.get('/rider/jobs');
export const riderGetJob      = (id)           => riderApi.get(`/rider/jobs/${id}`);
export const riderUpdateJob   = (id, status, failure_reason, extra = {}) =>
  riderApi.patch(`/rider/jobs/${id}/status`, { status, ...(failure_reason && { failure_reason }), ...extra });
export const riderPingLocation = (lat, lng)    => riderApi.patch('/rider/location', { lat, lng });

// Self-registration
export const riderRegisterSendOtp = (email)  => riderApi.post('/rider/register/send-otp', { email });
export const riderRegisterVerify  = (data)   => riderApi.post('/rider/register/verify', data);

// Profile management
export const riderGetProfile        = ()       => riderApi.get('/rider/profile');
export const riderUpdateProfile     = (data)   => riderApi.patch('/rider/profile', data);
export const riderUpdateBaseLocation= (data)   => riderApi.patch('/rider/profile/location', data);
export const riderToggleAvailability= (is_online) => riderApi.patch('/rider/availability', { is_online });

// Nearby orders (self-registered rider)
export const riderGetNearbyOrders   = ()       => riderApi.get('/rider/nearby-orders');
export const riderAcceptNearbyOrder = (id)     => riderApi.post(`/rider/nearby-orders/${id}/accept`);

// Earnings + history
export const riderGetEarnings = ()             => riderApi.get('/rider/earnings');
export const riderGetHistory  = (params)       => riderApi.get('/rider/history', { params });

// ─── Loyalty (Owner) ──────────────────────────────────────────
export const getLoyaltyProgram    = ()           => api.get('/loyalty/program');
export const saveLoyaltyProgram   = (data)       => api.post('/loyalty/program', data);
export const getLoyaltyCustomers  = (params)     => api.get('/loyalty/customers', { params });
export const adjustLoyaltyPoints  = (data)       => api.post('/loyalty/customers/adjust', data);
export const getLoyaltyTransactions = (phone)    => api.get(`/loyalty/customers/${phone}/transactions`);
// Public
export const getLoyaltyBalance    = (slug)       => api.get(`/loyalty/cafe/${slug}/balance`);

// ── Floor tools: sold out, RUSH, reprints, demo, day summary, review link ──
export const setItemAvailability = (id, is_available) => api.patch(`/menu/items/${id}/availability`, { is_available });
export const setOrderRush = (id, rush) => api.patch(`/orders/${id}/rush`, { rush });
export const recordReceiptPrint = (id) => api.post(`/orders/${id}/receipt-print`);
export const demoTick = () => api.post('/orders/demo/tick');
export const clearDemoOrders = () => api.delete('/orders/demo');
export const getDaySummary = (date) => api.get('/orders/day-summary', { params: date ? { date } : {} });
export const updateReviewLink = (google_review_url) => api.patch('/cafes/review-link', { google_review_url });
export const updateMenuStyle = (style) => api.patch('/cafes/menu-style', style);

export default api;

// ─── Customer accounts ────────────────────────────────────────
const custHdr = () => ({ headers: { 'X-Customer-Token': getCustomerToken() || '' } });
export const customerSignupCode = (email) => api.post('/customer-auth/signup-code', { email });
export const customerRegister = (data)  => api.post('/customer-auth/register', data);
export const customerVerifySend = ()     => api.post('/customer-auth/verify-email/send', {}, custHdr());
export const customerVerify   = (code)  => api.post('/customer-auth/verify-email', { code }, custHdr());
export const customerLogin    = (data)  => api.post('/customer-auth/login', data);
export const customerForgot   = (email) => api.post('/customer-auth/forgot-password', { email });
export const customerReset    = (data)  => api.post('/customer-auth/reset-password', data);
export const customerMe       = ()      => api.get('/customer-auth/me', custHdr());
export const customerUpdate   = (data)  => api.patch('/customer-auth/me', data, custHdr());
export const customerOrders   = ()      => api.get('/customer-auth/orders', custHdr());
export const customerClaim    = (orders) => api.post('/customer-auth/claim-orders', { orders }, custHdr());
export const customerPerks    = (slug, phone) => api.get(`/customer-auth/perks/${slug}`, { ...custHdr(), params: phone ? { phone } : {} });
export const customerCredits  = ()      => api.get('/customer-auth/credits', custHdr());
