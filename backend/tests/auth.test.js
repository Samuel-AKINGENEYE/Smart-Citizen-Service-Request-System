const request = require('supertest');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const app = require('../server');
const { pool } = app;

describe('Authentication API', () => {
  let citizenId;
  let citizenEmail;
  let validToken;

  const testPassword = 'TestPassword123!';

  beforeAll(async () => {
    // Ensure the test database is selected.
    const [rows] = await pool.query('SELECT DATABASE() AS db');
    expect(rows[0].db).toBe('smart_city_test');

    // Remove only records belonging to this test.
    await pool.execute(
      'DELETE FROM users WHERE email LIKE ?',
      ['jest-auth-%@example.test']
    );

    citizenEmail = `jest-auth-${Date.now()}@example.test`;

    const passwordHash = await bcrypt.hash(testPassword, 10);

    const [result] = await pool.execute(
      `INSERT INTO users
       (email, password_hash, full_name, national_id, role,
        is_active, is_verified, points, level, badge)
       VALUES (?, ?, ?, ?, 'citizen', 1, 1, 0, 1, 'Newcomer')`,
      [
        citizenEmail,
        passwordHash,
        'Jest Test Citizen',
        'JEST-TEST-001'
      ]
    );

    citizenId = result.insertId;

    validToken = jwt.sign(
      {
        userId: citizenId,
        email: citizenEmail,
        role: 'citizen'
      },
      process.env.JWT_SECRET,
      { expiresIn: '10m' }
    );
  });

  afterAll(async () => {
    if (citizenId) {
      await pool.execute('DELETE FROM users WHERE id = ?', [citizenId]);
    }

    await pool.end();
  });
  test('should reject registration with missing name and password', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({});

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
  });

  test('should reject registration with a short password', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({
        method: 'email',
        email: 'short-password@example.test',
        full_name: 'Test User',
        password: '123'
      });

    expect(response.status).toBe(400);
  });

  test('should reject an invalid registration method', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({
        method: 'invalid',
        full_name: 'Test User',
        password: 'TestPassword123!'
      });

    expect(response.status).toBe(400);
  });

  test('should reject an invalid email address', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({
        method: 'email',
        email: 'invalid-email',
        full_name: 'Test User',
        password: 'TestPassword123!'
      });

    expect(response.status).toBe(400);
  });

  test('should reject an invalid phone number', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({
        method: 'phone',
        phone: '12345',
        full_name: 'Test User',
        password: 'TestPassword123!'
      });

    expect(response.status).toBe(400);
  });

  test('should reject phone registration when SMS is unavailable', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({
        method: 'phone',
        phone: '+919876543210',
        full_name: 'Test User',
        password: 'TestPassword123!'
      });

    expect(response.status).toBe(501);
  });

  test('should reject registration with an existing email', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({
        method: 'email',
        email: citizenEmail,
        full_name: 'Duplicate User',
        password: 'TestPassword123!'
      });

    expect(response.status).toBe(409);
  });
  test('should reject login when credentials are missing', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({});

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
  });

  test('should reject login with an incorrect password', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({
        email: citizenEmail,
        password: 'WrongPassword123!'
      });

    expect(response.status).toBe(401);
  });

  test('should successfully log in a verified citizen', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({
        email: citizenEmail,
        password: testPassword
      });

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.token).toBeDefined();
    expect(response.body.user.role).toBe('citizen');
  });

  test('should reject access without a JWT', async () => {
    const response = await request(app)
      .get('/api/user/profile');

    expect(response.status).toBe(401);
  });

  test('should reject access with an invalid JWT', async () => {
    const response = await request(app)
      .get('/api/user/profile')
      .set('Authorization', 'Bearer invalid-token');

    expect(response.status).toBe(403);
  });

  test('should allow access with a valid JWT', async () => {
    const response = await request(app)
      .get('/api/user/profile')
      .set('Authorization', `Bearer ${validToken}`);

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.user.email).toBe(citizenEmail);
  });
});
