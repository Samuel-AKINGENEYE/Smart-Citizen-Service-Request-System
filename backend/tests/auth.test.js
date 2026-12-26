const request = require('supertest');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const app = require('../server');
const { pool } = app;

describe('Authentication API', () => {
  let citizenId;
  let citizenEmail;
  let validToken;
  const otpUserIds = [];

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

    for (const userId of otpUserIds) {
      await pool.execute("DELETE FROM users WHERE id = ?", [userId]);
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
  test('should register an email account and verify its OTP', async () => {
    const unique = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    const email = `jest-otp-${unique}@example.test`;

    const registration = await request(app)
      .post('/api/auth/register')
      .send({
        method: 'email',
        email,
        full_name: 'Jest OTP Citizen',
        password: 'TestPassword123!',
        national_id: `JEST-OTP-${unique}`
      });

    expect(registration.status).toBe(201);
    expect(registration.body.success).toBe(true);

    const userId = registration.body.userId;
    otpUserIds.push(userId);

    const [users] = await pool.execute(
      'SELECT otp_code, is_verified FROM users WHERE id = ?',
      [userId]
    );

    expect(users[0].is_verified).toBe(0);
    expect(users[0].otp_code).toMatch(/^\d{6}$/);

    const wrongOtp = users[0].otp_code === '000000' ? '000001' : '000000';

    const incorrect = await request(app)
      .post('/api/auth/verify-otp')
      .send({ email, otp: wrongOtp });

    expect(incorrect.status).toBe(400);
    expect(incorrect.body.message).toBe('Incorrect verification code');

    const verified = await request(app)
      .post('/api/auth/verify-otp')
      .send({ email, otp: users[0].otp_code });

    expect(verified.status).toBe(200);
    expect(verified.body.success).toBe(true);

    const [updated] = await pool.execute(
      'SELECT is_verified, otp_code, otp_expires_at, otp_attempts, points FROM users WHERE id = ?',
      [userId]
    );

    expect(updated[0].is_verified).toBe(1);
    expect(updated[0].otp_code).toBeNull();
    expect(updated[0].otp_expires_at).toBeNull();
    expect(updated[0].otp_attempts).toBe(0);
    expect(updated[0].points).toBe(5);
  });

  test('should reject an expired email OTP', async () => {
    const unique = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    const email = `jest-otp-expired-${unique}@example.test`;

    const registration = await request(app)
      .post('/api/auth/register')
      .send({
        method: 'email',
        email,
        full_name: 'Jest Expired OTP Citizen',
        password: 'TestPassword123!',
        national_id: `JEST-OTP-EXP-${unique}`
      });

    expect(registration.status).toBe(201);

    const userId = registration.body.userId;
    otpUserIds.push(userId);

    const [users] = await pool.execute(
      'SELECT otp_code FROM users WHERE id = ?',
      [userId]
    );

    expect(users[0].otp_code).toMatch(/^\d{6}$/);

    await pool.execute(
      'UPDATE users SET otp_expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE id = ?',
      [userId]
    );

    const response = await request(app)
      .post('/api/auth/verify-otp')
      .send({ email, otp: users[0].otp_code });

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(response.body.message).toMatch(/expired/i);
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
