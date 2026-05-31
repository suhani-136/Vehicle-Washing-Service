require('dotenv').config();
const mysql = require("mysql2");

const DB_HOST = process.env.DB_HOST || '127.0.0.1';
const DB_USER = process.env.DB_USER || 'root';
const DB_PASS = process.env.DB_PASS || '';
const DB_NAME = process.env.DB_NAME || 'vehicle_db';

// create connection
const db = mysql.createConnection({
  host: DB_HOST,
  user: DB_USER,
  password: DB_PASS,
  database: DB_NAME,
  multipleStatements: false
});

// connect
db.connect(err => {
  if (err) {
    console.log("❌ DB Error:", err);
  } else {
    console.log(`✅ MySQL Connected to ${DB_USER}@${DB_HOST}/${DB_NAME}`);
  }
});

module.exports = db;