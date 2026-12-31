'use strict';

const session = require('express-session');
const connectPgSimple = require('connect-pg-simple');
const env = require('./env');
const { pool: defaultPool } = require('./database');

const PgSessionStore = connectPgSimple(session);

function getSessionCookieOptions(envConfig = env) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: envConfig.isProduction,
    path: '/',
    maxAge: Math.round(envConfig.sessionTtlHours * 60 * 60 * 1000),
  };
}

function getClearCookieOptions(envConfig = env) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: envConfig.isProduction,
    path: '/',
  };
}

function createSessionMiddleware(options = {}) {
  const pgPool = options.pool || defaultPool;
  const envConfig = options.envConfig || env;

  const store = new PgSessionStore({
    pool: pgPool,
    tableName: 'sesiones',
    createTableIfMissing: false,
    // Desactivado en pruebas para no dejar temporizadores activos en node --test
    pruneSessionInterval: envConfig.isTest ? false : 60 * 15,
  });

  const middleware = session({
    store,
    name: envConfig.sessionCookieName,
    secret: envConfig.sessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: false,
    proxy: envConfig.isProduction && Boolean(envConfig.trustProxy),
    cookie: getSessionCookieOptions(envConfig),
  });

  return { middleware, store };
}

function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) {
        return reject(err);
      }
      return resolve();
    });
  });
}

function saveSession(req) {
  return new Promise((resolve, reject) => {
    req.session.save((err) => {
      if (err) {
        return reject(err);
      }
      return resolve();
    });
  });
}

function destroySession(req) {
  return new Promise((resolve, reject) => {
    if (!req.session) {
      return resolve();
    }
    req.session.destroy((err) => {
      if (err) {
        return reject(err);
      }
      return resolve();
    });
  });
}

function clearSessionCookie(res, envConfig = env) {
  res.clearCookie(envConfig.sessionCookieName, getClearCookieOptions(envConfig));
}

module.exports = {
  createSessionMiddleware,
  getSessionCookieOptions,
  getClearCookieOptions,
  regenerateSession,
  saveSession,
  destroySession,
  clearSessionCookie,
};
