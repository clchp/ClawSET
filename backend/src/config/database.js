const { Pool } = require("pg");
const env = require("./env");

const pool = new Pool({
  connectionString: env.databaseUrl,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000
});

pool.on("error", (err) => {
  console.error("[PostgreSQL] Error inesperado en un cliente inactivo del pool:", err.code || err.message);
});

async function checkDatabaseConnection() {
  await pool.query("SELECT 1");
  return true;
}

async function closeDatabasePool() {
  await pool.end();
}

module.exports = {
  pool,
  checkDatabaseConnection,
  closeDatabasePool
};
