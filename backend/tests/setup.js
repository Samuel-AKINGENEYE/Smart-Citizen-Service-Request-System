require('dotenv').config({
  path: require('path').resolve(__dirname, '../.env.test'),
});

process.env.NODE_ENV = 'test';
process.env.PORT = process.env.PORT || '3001';

process.env.DB_HOST = process.env.DB_HOST || '127.0.0.1';
process.env.DB_PORT = process.env.DB_PORT || '3306';
process.env.DB_USER = process.env.DB_USER || 'scrs_app';
process.env.DB_NAME = process.env.DB_NAME || 'smart_city_test';

process.env.JWT_SECRET = 'scrs-test-only-secret-do-not-use-in-production';
process.env.EMAIL_USER = '';
process.env.EMAIL_PASS = '';