const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '../.env.test') });

if (process.env.NODE_ENV !== 'test') {
  throw new Error('Test setup requires NODE_ENV=test');
}

if (process.env.DB_NAME !== 'smart_city_test') {
  throw new Error('Refusing to prepare a database other than smart_city_test');
}

const app = require('../server');

async function loadBaseSchema(pool) {
  const schemaPath = path.join(__dirname, '../database/schema.sql');
  const schema = fs.readFileSync(schemaPath, 'utf8');

  const cleaned = schema
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .join('\n');

  const statements = cleaned
    .split(';')
    .map(statement => statement.trim())
    .filter(statement =>
      statement &&
      !/^USE\s+/i.test(statement) &&
      !/^CREATE\s+INDEX\s+/i.test(statement)
    );

  for (const statement of statements) {
    await pool.query(statement);
  }
}

async function setup() {
  const pool = app.pool;
  let connection;

  try {
    await loadBaseSchema(pool);
    await app.initDb();

    // Fail loudly if initialization missed required tables.
    const requiredTables = [
      'users',
      'departments',
      'categories',
      'requests',
      'request_attachments',
      'request_timeline',
      'notifications',
      'request_responses',
      'request_ratings',
    ];

    const [tableRows] = await pool.execute(
      `SELECT TABLE_NAME
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ?`,
      [process.env.DB_NAME]
    );

    const existingTables = new Set(tableRows.map(row => row.TABLE_NAME));
    const missingTables = requiredTables.filter(
      table => !existingTables.has(table)
    );

    if (missingTables.length) {
      throw new Error(`Missing required test tables: ${missingTables.join(', ')}`);
    }

    connection = await pool.getConnection();

    await connection.query('SET FOREIGN_KEY_CHECKS = 0');

    for (const table of [
      'request_ratings',
      'request_responses',
      'request_attachments',
      'request_timeline',
      'notifications',
      'requests',
      'users',
      'categories',
      'departments',
    ]) {
      await connection.query(`TRUNCATE TABLE \`${table}\``);
    }

    await connection.query('SET FOREIGN_KEY_CHECKS = 1');

    const [department] = await connection.execute(
      'INSERT INTO departments (name, description) VALUES (?, ?)',
      ['Public Works', 'Test department']
    );

    await connection.execute(
      `INSERT INTO categories (name, description, sla_hours, department_id)
       VALUES (?, ?, ?, ?)`,
      ['Roads - Pothole', 'Test category', 72, department.insertId]
    );

    console.log('Test database prepared successfully.');
  } finally {
    if (connection) {
      connection.release();
    }
    await pool.end();
  }
}

setup().catch(error => {
  console.error('Test database setup failed:', error);
  process.exit(1);
});
