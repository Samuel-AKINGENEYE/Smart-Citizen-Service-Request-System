const request = require('supertest');
const { app, pool } = require('../server');

describe('SCRS API integration setup', () => {
  test('uses the isolated test database', async () => {
    const [rows] = await pool.query('SELECT DATABASE() AS db');

    expect(rows[0].db).toBe('smart_city_test');
  });

  test('health endpoint responds successfully', async () => {
    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.body.status).toBe('OK');
  });
});
afterAll(async () => {
  await pool.end();
});