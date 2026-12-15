/* ============================================================
   API SERVICE — All backend calls centralized here
   ============================================================ */

const API_URL = window.__API_URL__ || ((window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
  ? 'http://localhost:3000/api'
  : 'https://scrs-api.onrender.com/api');

/* ---- Internal helper ---- */
async function _request(method, path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const opts = { method, headers };
  if (body && !(body instanceof FormData)) {
    opts.body = JSON.stringify(body);
  } else if (body instanceof FormData) {
    delete headers['Content-Type'];
    opts.body = body;
  }

  const res  = await fetch(API_URL + path, opts);
  if (res.status === 401) {
    console.warn('[API] 401 Unauthorized for', path);
  }
  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    const msg = data.message || `Request failed (${res.status})`;
    throw new ApiError(msg, res.status, data);
  }
  return data;
}

class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.name   = 'ApiError';
    this.status = status;
    this.data   = data;
  }
}

/* ============================================================
   AUTH
   ============================================================ */

const auth = {
  async login(email, password) {
    return _request('POST', '/auth/login', { email, password });
  },

  async register(method, full_name, email, phone, password) {
    const national_id = 'N/A';

    return _request('POST', '/auth/register', {
      method,
      full_name,
      email: email || null,
      phone: phone || null,
      password,
      national_id
    });
  },

  async verifyOtp(email, otp) {
    return _request('POST', '/auth/verify-otp', { email, otp });
  },

  async resendOtp(email) {
    return _request('POST', '/auth/resend-otp', { email });
  },

  async forgotPassword(email) {
    return _request('POST', '/auth/forgot-password', { email });
  },

  async verifyResetOtp(email, otp) {
    return _request('POST', '/auth/verify-reset-otp', { email, otp });
  },

  async resetPassword(resetToken, newPassword) {
    return _request('POST', '/auth/reset-password', {
      resetToken,
      newPassword
    });
  }
};


/* ============================================================
   USER / GAMIFICATION
   ============================================================ */
const user = {
  async getProfile(token) {
    return _request('GET', '/user/profile', null, token);
  },
};

/* ============================================================
   CATEGORIES
   ============================================================ */
const categories = {
  async getAll() {
    return _request('GET', '/categories');
  },
};

/* ============================================================
   REQUESTS (citizen)
   ============================================================ */
const requests = {
  async getMy(token) {
    return _request('GET', '/requests/my-requests', null, token);
  },

  async submit(formData, token) {
    const res  = await fetch(API_URL + '/requests', {
      method:  'POST',
      headers: { 'Authorization': `Bearer ${token}` },
      body:    formData,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(data.message || 'Submission failed', res.status, data);
    return data;
  },

  async update(id, body, token) {
    return _request('PUT', `/requests/${id}`, body, token);
  },

  async remove(id, token) {
    return _request('DELETE', `/requests/${id}`, null, token);
  },

  async confirm(id, token) {
    return _request('POST', `/requests/${id}/confirm`, null, token);
  },

  async rate(id, rating, feedback, token) {
    return _request('POST', `/requests/${id}/rate`, { rating, feedback }, token);
  },
};

/* ============================================================
   ADMIN
   ============================================================ */
const admin = {
  async getStats(token) {
    return _request('GET', '/admin/stats', null, token);
  },

  async getAll(token) {
    return _request('GET', '/admin/requests', null, token);
  },

  async getRequestDetail(id, token) {
    return _request('GET', `/admin/requests/${id}`, null, token);
  },

  async updateStatus(id, status, token) {
    return _request('PUT', `/admin/requests/${id}/status`, { status }, token);
  },

  async updatePriority(id, priority, token) {
    return _request('PUT', `/admin/requests/${id}/priority`, { priority }, token);
  },

  async addNote(id, note, token) {
    return _request('POST', `/admin/requests/${id}/notes`, { note }, token);
  },

  async addResponse(id, message, token) {
    return _request('POST', `/admin/requests/${id}/response`, { message }, token);
  },

  async deleteRequest(id, token) {
    return _request('DELETE', `/admin/requests/${id}`, null, token);
  },
};

/* ============================================================
   HEALTH CHECK
   ============================================================ */
async function healthCheck() {
  try {
    const res  = await fetch(API_URL.replace('/api', '/health'));
    const data = await res.json();
    console.log('[API] Health:', data.status);
    return true;
  } catch {
    console.warn('[API] Backend unreachable');
    return false;
  }
}

/* Export to global scope */
window.API = { auth, user, categories, requests, admin, healthCheck, ApiError };
