
const request = require('supertest');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const app = require('../server');
const { pool } = app;

describe('Citizen Requests and Admin API', () => {
  let citizenId;
  let otherCitizenId;
  let adminId;
  let citizenToken;
  let otherCitizenToken;
  let adminToken;
  let fieldOfficerToken;

  const createdRequestIds = [];

  async function createRequest(title = 'Jest test request') {
    const response = await request(app)
      .post('/api/requests')
      .set('Authorization', `Bearer ${citizenToken}`)
      .send({
        category_id: 1,
        title,
        description: 'Integration test description',
        location_address: 'Test location',
        priority: 'medium'
      });

    if (response.status === 201) {
      createdRequestIds.push(response.body.request_id);
    }

    return response;
  }

  beforeAll(async () => {
    const [rows] = await pool.query('SELECT DATABASE() AS db');
    expect(rows[0].db).toBe('smart_city_test');

    const suffix = Date.now();
    const passwordHash = await bcrypt.hash('TestPassword123!', 10);

    const users = [
      [`jest-req-${suffix}@example.test`, 'Jest Citizen', 'citizen'],
      [`jest-other-${suffix}@example.test`, 'Other Citizen', 'citizen'],
      [`jest-admin-${suffix}@example.test`, 'Jest Admin', 'super_admin']
    ];

    const ids = [];

    for (let i = 0; i < users.length; i++) {
      const [result] = await pool.execute(
        `INSERT INTO users
         (email, password_hash, full_name, national_id, role,
          is_active, is_verified, points, level, badge)
         VALUES (?, ?, ?, ?, ?, 1, 1, 0, 1, 'Newcomer')`,
        [
          users[i][0],
          passwordHash,
          users[i][1],
          `JEST-REQ-${suffix}-${i}`,
          users[i][2]
        ]
      );

      ids.push(result.insertId);
    }

    [citizenId, otherCitizenId, adminId] = ids;

    const makeToken = (id, email, role) =>
      jwt.sign(
        { userId: id, email, role },
        process.env.JWT_SECRET,
        { expiresIn: '10m' }
      );

    citizenToken = makeToken(citizenId, users[0][0], 'citizen');
    otherCitizenToken = makeToken(otherCitizenId, users[1][0], 'citizen');
    adminToken = makeToken(adminId, users[2][0], 'super_admin');
    fieldOfficerToken = makeToken(999999, 'jest-officer@example.test', 'field_officer');
  });

  afterAll(async () => {
    for (const id of createdRequestIds) {
      await pool.execute('DELETE FROM request_attachments WHERE request_id = ?', [id]);
      await pool.execute('DELETE FROM request_timeline WHERE request_id = ?', [id]);
      await pool.execute('DELETE FROM request_responses WHERE request_id = ?', [id]);
      await pool.execute('DELETE FROM request_ratings WHERE request_id = ?', [id]);
      await pool.execute('DELETE FROM requests WHERE id = ?', [id]);
    }

    for (const id of [citizenId, otherCitizenId, adminId]) {
      if (id) {
        await pool.execute('DELETE FROM users WHERE id = ?', [id]);
      }
    }

    await pool.end();
  });

  test('should create a citizen request', async () => {
    const response = await createRequest();

    expect(response.status).toBe(201);
    expect(response.body.success).toBe(true);
    expect(response.body.request_id).toBeDefined();
    expect(response.body.request.status).toBe('open');
  });

  test('should reject request creation without title or description', async () => {
    const response = await request(app)
      .post('/api/requests')
      .set('Authorization', `Bearer ${citizenToken}`)
      .send({ title: '', description: '' });

    expect(response.status).toBe(400);
  });

  test('should list the citizen own requests', async () => {
    const response = await request(app)
      .get('/api/requests/my-requests')
      .set('Authorization', `Bearer ${citizenToken}`);

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(Array.isArray(response.body.requests)).toBe(true);
  });

  test('should retrieve an individual request', async () => {
    const created = await createRequest('Request to retrieve');

    const response = await request(app)
      .get(`/api/requests/${created.body.request_id}`)
      .set('Authorization', `Bearer ${citizenToken}`);

    expect(response.status).toBe(200);
    expect(response.body.request.title).toBe('Request to retrieve');
  });

    test('should prevent another citizen from viewing the request', async () => {
    const created = await createRequest('Private citizen request');

    const response = await request(app)
      .get(`/api/requests/${created.body.request_id}`)
      .set('Authorization', `Bearer ${otherCitizenToken}`);

    expect(response.status).toBe(404);
  });

  test('should prevent another citizen from confirming a request', async () => {
    const created = await createRequest('Unauthorized confirmation test');

    const response = await request(app)
      .post(`/api/requests/${created.body.request_id}/confirm`)
      .set('Authorization', `Bearer ${otherCitizenToken}`);

    expect(response.status).toBe(404);
    expect(response.body.success).toBe(false);
  });

  test('should prevent another citizen from rating a request', async () => {
    const created = await createRequest('Unauthorized rating test');

    const response = await request(app)
      .post(`/api/requests/${created.body.request_id}/rate`)
      .set('Authorization', `Bearer ${otherCitizenToken}`)
      .send({ rating: 5, feedback: 'Unauthorized rating' });

    expect(response.status).toBe(404);
    expect(response.body.success).toBe(false);
  });

  test('should update an owned request', async () => {
    const created = await createRequest('Original title');

    const response = await request(app)
      .put(`/api/requests/${created.body.request_id}`)
      .set('Authorization', `Bearer ${citizenToken}`)
      .send({
        category_id: 1,
        title: 'Updated title',
        description: 'Updated description',
        location_address: 'Updated location',
        priority: 'high'
      });

    expect(response.status).toBe(200);
    expect(response.body.request.title).toBe('Updated title');
  });

  test('should prevent another citizen from updating a request', async () => {
    const created = await createRequest('Ownership test');

    const response = await request(app)
      .put(`/api/requests/${created.body.request_id}`)
      .set('Authorization', `Bearer ${otherCitizenToken}`)
      .send({
        title: 'Unauthorized edit',
        description: 'Should not work'
      });

    expect(response.status).toBe(403);
  });

  test('should confirm an owned request', async () => {
    const created = await createRequest('Confirmation test');

    const response = await request(app)
      .post(`/api/requests/${created.body.request_id}/confirm`)
      .set('Authorization', `Bearer ${citizenToken}`);

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
  });

  test('should reject a duplicate confirmation', async () => {
    const created = await createRequest('Duplicate confirmation');

    await request(app)
      .post(`/api/requests/${created.body.request_id}/confirm`)
      .set('Authorization', `Bearer ${citizenToken}`);

    const response = await request(app)
      .post(`/api/requests/${created.body.request_id}/confirm`)
      .set('Authorization', `Bearer ${citizenToken}`);

    expect(response.status).toBe(400);
  });

  test('should accept a rating between 1 and 5', async () => {
    const created = await createRequest('Rating test');

    const response = await request(app)
      .post(`/api/requests/${created.body.request_id}/rate`)
      .set('Authorization', `Bearer ${citizenToken}`)
      .send({ rating: 5, feedback: 'Good service' });

    expect(response.status).toBe(200);
  });

  test('should reject an invalid rating', async () => {
    const created = await createRequest('Invalid rating test');

    const response = await request(app)
      .post(`/api/requests/${created.body.request_id}/rate`)
      .set('Authorization', `Bearer ${citizenToken}`)
      .send({ rating: 6 });

    expect(response.status).toBe(400);
  });

  test('should prevent citizens from accessing admin routes', async () => {
    const response = await request(app)
      .get('/api/admin/stats')
      .set('Authorization', `Bearer ${citizenToken}`);

    expect(response.status).toBe(403);
  });

   test('should prevent field officers from accessing admin routes', async () => {
    const response = await request(app)
      .get('/api/admin/stats')
      .set('Authorization', `Bearer ${fieldOfficerToken}`);

    expect(response.status).toBe(403);
  });
  test('should allow admins to update request status', async () => {
    const created = await createRequest('Admin status test');

    const response = await request(app)
      .put(`/api/admin/requests/${created.body.request_id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'in_progress' });

    expect(response.status).toBe(200);
  });

  test('should reject an invalid admin status', async () => {
    const created = await createRequest('Invalid status test');

    const response = await request(app)
      .put(`/api/admin/requests/${created.body.request_id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'pending' });

    expect(response.status).toBe(400);
  });

  test('should allow admins to update request priority', async () => {
    const created = await createRequest('Admin priority test');

    const response = await request(app)
      .put(`/api/admin/requests/${created.body.request_id}/priority`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ priority: 'urgent' });

    expect(response.status).toBe(200);
  });

  test('should prevent another citizen from deleting a request', async () => {
    const created = await createRequest('Unauthorized delete test');

    const response = await request(app)
      .delete(`/api/requests/${created.body.request_id}`)
      .set('Authorization', `Bearer ${otherCitizenToken}`);

    expect(response.status).toBe(403);
    expect(response.body.success).toBe(false);
  });


  test('should delete an owned request', async () => {
    const created = await createRequest('Delete test');

    const response = await request(app)
      .delete(`/api/requests/${created.body.request_id}`)
      .set('Authorization', `Bearer ${citizenToken}`);

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
  });
});
