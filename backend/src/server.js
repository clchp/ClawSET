const env = require("./config/env");
const { checkDatabaseConnection, closeDatabasePool } = require("./config/database");
const app = require("./app");

let server = null;
let isShuttingDown = false;

async function shutdown(signal) {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;

  console.log(`\nSeñal ${signal} recibida. Cerrando servidor y pool de PostgreSQL...`);

  const forceExitTimer = setTimeout(() => {
    console.error("Tiempo de espera agotado al cerrar el servidor. Finalizando proceso.");
    process.exit(1);
  }, 10000);
  forceExitTimer.unref();

  try {
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      console.log("Servidor HTTP cerrado correctamente.");
    }

    if (app.locals && app.locals.sessionStore && typeof app.locals.sessionStore.close === "function") {
      app.locals.sessionStore.close();
    }

    await closeDatabasePool();
    console.log("Pool de PostgreSQL cerrado correctamente.");
    clearTimeout(forceExitTimer);
    process.exit(0);
  } catch (err) {
    console.error("Error durante el cierre ordenado:", err.message);
    clearTimeout(forceExitTimer);
    process.exit(1);
  }
}

async function startServer() {
  try {
    await checkDatabaseConnection();
    console.log("Conexión a PostgreSQL verificada correctamente.");

    server = app.listen(env.port, () => {
      console.log(`Servidor ClawSET listo en http://localhost:${env.port} (${env.nodeEnv})`);
    });

    server.on("error", async (err) => {
      console.error("Error al iniciar el servidor HTTP:", err.code || err.message);
      try {
        if (app.locals && app.locals.sessionStore && typeof app.locals.sessionStore.close === "function") {
      app.locals.sessionStore.close();
    }

    await closeDatabasePool();
      } catch {
        // Ignorar error secundario al cerrar el pool tras fallo de inicio
      }
      process.exit(1);
    });
  } catch (err) {
    console.error("No se pudo iniciar el servidor debido a un error de conexión con PostgreSQL:", err.code || err.message);
    try {
      if (app.locals && app.locals.sessionStore && typeof app.locals.sessionStore.close === "function") {
      app.locals.sessionStore.close();
    }

    await closeDatabasePool();
    } catch {
      // Ignorar error secundario al cerrar el pool tras fallo de inicio
    }
    process.exit(1);
  }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

startServer();
