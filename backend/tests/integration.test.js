const path = require('node:path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '../.env.test') });

const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const app = require('../server');
const pool = app.pool;

const api = request(app);
const JWT_SECRET = process.env.JWT_SECRET;

let citizen;
let secondCitizen;
let admin;
let citizenToken;
let secondCitizenToken;
let adminToken;
let requestId;
let categoryId;

async function registerAndVerify(email, fullName) {
  const password = 'TestPassword123';

  const registration = await api
    .post('/api/auth/register')
    .send({
      method: 'email',
      email,
      password,
      full_name: fullName,
      national_id: 'TEST-ID',
    });

  assert.equal(registration.status, 201);

  const [rows] = await pool.execute(
    'SELECT id, otp_code FROM users WHERE email = ?',
    [email]
  );

  assert.equal(rows.length, 1);
  assert.match(rows[0].otp_code, /^\d{6}$/);

  const verification = await api
    .post('/api/auth/verify-otp')
    .send({ email, otp: rows[0].otp_code });

  assert.equal(
  verification.status,
  200,
  `OTP verification failed: ${JSON.stringify(verification.body)}`
);
  assert.equal(verification.body.success, true);

  const login = await api
    .post('/api/auth/login')
    .send({ email, password });

  assert.equal(login.status, 200);
  assert.ok(login.body.token);

  return {
    id: rows[0].id,
    token: login.body.token,
  };
}

test('SCRS API integration tests', { concurrency: false }, async (t) => {
  try {
    assert.equal(process.env.NODE_ENV, 'test');
    assert.equal(process.env.DB_NAME, 'smart_city_test');

    await t.test('authentication and fixtures', async () => {
      const [categories] = await pool.execute(
        'SELECT id FROM categories WHERE name = ?',
        ['Roads - Pothole']
      );

      assert.equal(categories.length, 1);
      categoryId = categories[0].id;

      citizen = await registerAndVerify(
        'citizen-test@example.com',
        'Test Citizen'
      );

      secondCitizen = await registerAndVerify(
        'second-citizen-test@example.com',
        'Second Citizen'
      );

      const passwordHash = await bcrypt.hash('AdminPassword123', 10);

      const [adminResult] = await pool.execute(
        `INSERT INTO users
         (email, password_hash, full_name, role, is_verified, is_active)
         VALUES (?, ?, ?, ?, 1, 1)`,
        [
          'admin-test@example.com',
          passwordHash,
          'Test Admin',
          'super_admin',
        ]
      );

      admin = { id: adminResult.insertId };

      const adminLogin = await api
        .post('/api/auth/login')
        .send({
          email: 'admin-test@example.com',
          password: 'AdminPassword123',
        });

      assert.equal(adminLogin.status, 200);
      adminToken = adminLogin.body.token;

      citizenToken = citizen.token;
      secondCitizenToken = secondCitizen.token;

      assert.ok(citizenToken);
      assert.ok(secondCitizenToken);
      assert.ok(adminToken);
    });

    await t.test('rejects missing and invalid JWTs', async () => {
      const missing = await api.get('/api/requests/my-requests');
      assert.equal(missing.status, 401);

      const invalid = await api
        .get('/api/requests/my-requests')
        .set('Authorization', 'Bearer invalid-token');

      assert.equal(invalid.status, 403);

      const expiredToken = jwt.sign(
        { userId: citizen.id, role: 'citizen' },
        JWT_SECRET,
        { expiresIn: -1 }
      );

      const expired = await api
        .get('/api/requests/my-requests')
        .set('Authorization', `Bearer ${expiredToken}`);

      assert.equal(expired.status, 403);
    });

    await t.test('citizen cannot access admin routes', async () => {
      const response = await api
        .get('/api/admin/stats')
        .set('Authorization', `Bearer ${citizenToken}`);

      assert.equal(response.status, 403);
    });

    await t.test('creates a citizen request', async () => {
      const response = await api
        .post('/api/requests')
        .set('Authorization', `Bearer ${citizenToken}`)
        .send({
          category_id: categoryId,
          title: 'Test pothole report',
          description: 'A large pothole near the test road.',
          location_address: 'Test Street',
          priority: 'high',
        });

      assert.equal(response.status, 201);
      assert.equal(response.body.success, true);

      requestId = response.body.request_id;
      assert.ok(requestId);
      assert.equal(response.body.request.status, 'open');
    });

    await t.test('reads own requests and enforces ownership', async () => {
      const list = await api
        .get('/api/requests/my-requests')
        .set('Authorization', `Bearer ${citizenToken}`);

      assert.equal(list.status, 200);
      assert.ok(
        list.body.requests.some((item) => item.id === requestId)
      );

      const ownRequest = await api
        .get(`/api/requests/${requestId}`)
        .set('Authorization', `Bearer ${citizenToken}`);

      assert.equal(ownRequest.status, 200);

      const otherCitizen = await api
        .get(`/api/requests/${requestId}`)
        .set('Authorization', `Bearer ${secondCitizenToken}`);

      assert.equal(otherCitizen.status, 404);
    });

    await t.test('updates a request and enforces ownership', async () => {
      const updated = await api
        .put(`/api/requests/${requestId}`)
        .set('Authorization', `Bearer ${citizenToken}`)
        .send({
          category_id: categoryId,
          title: 'Updated pothole report',
          description: 'Updated test description.',
          location_address: 'Updated Test Street',
          priority: 'medium',
        });

      assert.equal(updated.status, 200);
      assert.equal(updated.body.request.title, 'Updated pothole report');

      const forbidden = await api
        .put(`/api/requests/${requestId}`)
        .set('Authorization', `Bearer ${secondCitizenToken}`)
        .send({
          title: 'Unauthorized update',
          description: 'Should not be saved.',
        });

      assert.equal(forbidden.status, 403);
    });

    await t.test('admin changes request priority and status', async () => {
      const priority = await api
        .put(`/api/admin/requests/${requestId}/priority`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ priority: 'urgent' });

      assert.equal(priority.status, 200);

      const status = await api
        .put(`/api/admin/requests/${requestId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'in_progress' });

      assert.equal(status.status, 200);

      const [rows] = await pool.execute(
        'SELECT status, priority FROM requests WHERE id = ?',
        [requestId]
      );

      assert.equal(rows[0].status, 'in_progress');
      assert.equal(rows[0].priority, 'urgent');
    });

    await t.test('citizen confirms and rates the request', async () => {
      const confirmation = await api
        .post(`/api/requests/${requestId}/confirm`)
        .set('Authorization', `Bearer ${citizenToken}`)
        .send({});

      assert.equal(confirmation.status, 200);

      const duplicateConfirmation = await api
        .post(`/api/requests/${requestId}/confirm`)
        .set('Authorization', `Bearer ${citizenToken}`)
        .send({});

      assert.equal(duplicateConfirmation.status, 400);

      const rating = await api
        .post(`/api/requests/${requestId}/rate`)
        .set('Authorization', `Bearer ${citizenToken}`)
        .send({
          rating: 5,
          feedback: 'Excellent test response.',
        });

      assert.equal(rating.status, 200);

      const invalidRating = await api
        .post(`/api/requests/${requestId}/rate`)
        .set('Authorization', `Bearer ${citizenToken}`)
        .send({ rating: 6 });

      assert.equal(invalidRating.status, 400);
    });

    await t.test('admin can resolve the request', async () => {
      const response = await api
        .put(`/api/admin/requests/${requestId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'resolved' });

      assert.equal(response.status, 200);

      const editClosed = await api
        .put(`/api/requests/${requestId}`)
        .set('Authorization', `Bearer ${citizenToken}`)
        .send({
          title: 'Cannot edit closed request',
          description: 'This should fail.',
        });

      assert.equal(editClosed.status, 400);

      const deleteClosed = await api
        .delete(`/api/requests/${requestId}`)
        .set('Authorization', `Bearer ${citizenToken}`);

      assert.equal(deleteClosed.status, 400);
    });

    await t.test('citizen can delete an open request', async () => {
      const created = await api
        .post('/api/requests')
        .set('Authorization', `Bearer ${secondCitizenToken}`)
        .send({
          category_id: categoryId,
          title: 'Request to delete',
          description: 'Temporary request for delete testing.',
        });

      assert.equal(created.status, 201);

      const id = created.body.request_id;

      const forbidden = await api
        .delete(`/api/requests/${id}`)
        .set('Authorization', `Bearer ${citizenToken}`);

      assert.equal(forbidden.status, 403);

      const deleted = await api
        .delete(`/api/requests/${id}`)
        .set('Authorization', `Bearer ${secondCitizenToken}`);

      assert.equal(deleted.status, 200);

      const [rows] = await pool.execute(
        'SELECT id FROM requests WHERE id = ?',
        [id]
      );

      assert.equal(rows.length, 0);
    });

    await t.test('admin rejects invalid status and priority values', async () => {
      const invalidStatus = await api
        .put(`/api/admin/requests/${requestId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'not-a-status' });

      assert.equal(invalidStatus.status, 400);

      const invalidPriority = await api
        .put(`/api/admin/requests/${requestId}/priority`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ priority: 'not-a-priority' });

      assert.equal(invalidPriority.status, 400);
    });

  } finally {
    await pool.end();
  }
});
