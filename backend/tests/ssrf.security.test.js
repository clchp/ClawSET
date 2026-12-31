'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const https = require('node:https');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

process.env.NODE_ENV = 'test';

const { loadEnv } = require('../src/config/env');
const {
  DEFAULT_MAX_BYTES,
  SSRF_ERROR_CODES,
  SsrfGuardError,
  toSafeExternalAppError,
  classifyIpAddress,
  isPublicIp,
  validateExternalUrl,
  resolveAndValidateHost,
  createPinnedLookup,
  safeFetchExternalResource,
} = require('../src/shared/security/ssrfGuard');

function buildBaseEnvSource(overrides = {}) {
  return {
    PORT: '3000',
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/clawset_dev',
    CORS_ORIGIN: 'http://localhost:5500',
    SESSION_SECRET: 'a_very_secure_random_secret_string_for_tests_12345',
    SESSION_TTL_HOURS: '24',
    STORAGE_DRIVER: 'local',
    STORAGE_LOCAL_PATH: './private_storage',
    MAX_IMAGE_SIZE_BYTES: '5242880',
    TEMP_UPLOAD_TTL_MINUTES: '60',
    ...overrides,
  };
}

/**
 * Crea un transporte mock compatible con `https.request` que ejecuta el `lookup`
 * fijado recibido para verificar DNS pinning sin tocar la red real.
 */
function createMockHttpsTransport(handler) {
  const calls = [];

  function mockRequestFn(options, onResponse) {
    const req = new EventEmitter();
    req.destroyed = false;
    req.destroy = () => {
      req.destroyed = true;
    };
    req.end = () => {
      const record = {
        options,
        resolvedBySocketSingle: null,
        resolvedBySocketAll: null,
      };
      calls.push(record);

      // Comprobar que `options.lookup` (pinnedLookup) devuelve la IP fijada tanto en modo simple como { all: true }
      options.lookup(options.hostname, {}, (errSingle, address, family) => {
        if (errSingle) {
          req.emit('error', errSingle);
          return;
        }
        record.resolvedBySocketSingle = { address, family };

        options.lookup(options.hostname, { all: true }, (errAll, list) => {
          if (errAll) {
            req.emit('error', errAll);
            return;
          }
          record.resolvedBySocketAll = list;

          const res = new EventEmitter();
          res.destroyed = false;
          res.destroy = () => {
            res.destroyed = true;
          };

          handler({ options, req, res, onResponse, record });
        });
      });
    };
    return req;
  }

  return { mockRequestFn, calls };
}

describe('Etapa 10.1 — Protección SSRF: validación de URLs, IPs y DNS', () => {
  it('acepta URLs HTTPS públicas válidas en puerto 443 implícito o explícito', () => {
    const implicit = validateExternalUrl('https://cdn.example.com/images/shoe.jpg?v=1');
    assert.equal(implicit.hostname, 'cdn.example.com');
    assert.equal(implicit.url.protocol, 'https:');
    assert.equal(implicit.isIpLiteral, false);

    const explicit443 = validateExternalUrl('https://shop.example.org:443/product/123');
    assert.equal(explicit443.hostname, 'shop.example.org');

    const publicIpv4 = validateExternalUrl('https://93.184.216.34/asset.png');
    assert.equal(publicIpv4.isIpLiteral, true);
    assert.deepEqual(publicIpv4.pinnedAddress, { address: '93.184.216.34', family: 4 });

    const publicIpv6 = validateExternalUrl('https://[2606:2800:220:1:248:1893:25c8:1946]/asset.png');
    assert.equal(publicIpv6.isIpLiteral, true);
    assert.equal(publicIpv6.pinnedAddress.family, 6);
  });

  it('rechaza HTTP, puertos distintos de 443, credenciales embebidas y URLs mal formadas', () => {
    assert.throws(
      () => validateExternalUrl('http://example.com/item.jpg'),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.SSRF_BLOCKED
    );
    assert.throws(
      () => validateExternalUrl('ftp://example.com/item.jpg'),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.SSRF_BLOCKED
    );
    assert.throws(
      () => validateExternalUrl('https://example.com:8443/item.jpg'),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.SSRF_BLOCKED
    );
    assert.throws(
      () => validateExternalUrl('https://example.com:80/item.jpg'),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.SSRF_BLOCKED
    );
    assert.throws(
      () => validateExternalUrl('https://user:secret@example.com/item.jpg'),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.SSRF_BLOCKED
    );
    assert.throws(
      () => validateExternalUrl('no-es-una-url'),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.INVALID_URL
    );
    assert.throws(
      () => validateExternalUrl(''),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.INVALID_URL
    );
  });

  it('rechaza localhost, nombres internos, IPv4 privadas/especiales y metadata cloud', () => {
    const blockedUrls = [
      'https://localhost/admin',
      'https://localhost./admin',
      'https://api.localhost/admin',
      'https://printer.local/status',
      'https://db.internal/secret',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://postgres/secret',
      'https://127.0.0.1/secret',
      'https://127.255.255.254/secret',
      'https://2130706433/secret', // 127.0.0.1 en decimal
      'https://0x7f000001/secret', // 127.0.0.1 en hex
      'https://10.0.0.1/secret',
      'https://172.16.0.1/secret',
      'https://172.31.255.254/secret',
      'https://192.168.1.10/secret',
      'https://169.254.169.254/latest/meta-data/', // AWS/GCP/Azure metadata
      'https://100.64.0.1/cgnat',
      'https://0.0.0.0/zero',
      'https://224.0.0.1/multicast',
      'https://240.0.0.1/reserved',
      'https://255.255.255.255/broadcast',
      'https://192.0.2.1/test-net',
    ];

    for (const url of blockedUrls) {
      assert.throws(
        () => validateExternalUrl(url),
        (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.SSRF_BLOCKED,
        `Se esperaba bloqueo SSRF para: ${url}`
      );
    }
  });

  it('bloquea IPv6 loopback, privadas, link-local, especiales y normaliza IPv4-mapped IPv6', () => {
    const blockedIps = [
      '::',
      '::1',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1',
      'fe80::1%eth0',
      'fec0::1',
      'ff02::1',
      '2001:db8::1',
      '2001:0::1', // Teredo
      '2001:1::1', // IETF Protocol Assignments (2001::/23, RFC 2928)
      '2001:30::1', // Drone Remote ID (dentro de 2001::/23, RFC 9374)
      '2001:1ff::1', // Limite superior de 2001::/23
      '2002:7f00:0001::1', // 6to4
      '3fff::1', // Documentacion IPv6 ampliada (3fff::/20, RFC 9637)
      '3fff:0fff:ffff::1', // Limite superior de 3fff::/20
      '5f00::1', // SRv6 SIDs (5f00::/16, RFC 9602)
      '::ffff:0:0:1', // IPv4-translated SIIT (::ffff:0:0:0/96, RFC 8215)
      '64:ff9b::10.0.0.1', // NAT64
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:10.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:192.168.1.1',
      '::ffff:172.16.0.1',
      '::ffff:100.64.0.1',
    ];

    for (const ip of blockedIps) {
      assert.equal(isPublicIp(ip), false, `Se esperaba que ${ip} fuese bloqueada`);
    }

    // IPv4-mapped IPv6 apuntando a IP pública se normaliza correctamente a IPv4 pública
    const mappedPublic = classifyIpAddress('::ffff:93.184.216.34');
    assert.equal(mappedPublic.isPublic, true);
    assert.equal(mappedPublic.family, 4);
    assert.equal(mappedPublic.normalizedIp, '93.184.216.34');
    assert.equal(mappedPublic.mappedFromIpv6, true);

    // Rangos IPv6 públicos fuera de las excepciones IANA continúan permitidos
    assert.equal(isPublicIp('2606:2800:220:1:248:1893:25c8:1946'), true);
    assert.equal(isPublicIp('2001:4860:4860::8888'), true);
    assert.equal(isPublicIp('3fff:1000::1'), true);
    assert.equal(classifyIpAddress('3fff::1').reason, 'ipv6_documentation_rfc9637');
    assert.equal(classifyIpAddress('2001:1::1').reason, 'ipv6_ietf_protocol_assignments');

    // URL literal con IPv4-mapped IPv6 privada debe bloquearse
    assert.throws(
      () => validateExternalUrl('https://[::ffff:169.254.169.254]/meta'),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.SSRF_BLOCKED
    );
    assert.throws(
      () => validateExternalUrl('https://[::1]/local'),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.SSRF_BLOCKED
    );
    assert.throws(
      () => validateExternalUrl('https://[fd00::1]/ula'),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.SSRF_BLOCKED
    );
  });

  it('valida TODAS las direcciones DNS devueltas (rechaza si hay 1 pública y 1 privada) y maneja fallo DNS', async () => {
    const validated = validateExternalUrl('https://multi.example.com/photo.jpg');

    await assert.rejects(
      () =>
        resolveAndValidateHost(validated, {
          async dnsLookup() {
            return [
              { address: '93.184.216.34', family: 4 },
              { address: '10.0.0.8', family: 4 },
            ];
          },
        }),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.SSRF_BLOCKED
    );

    await assert.rejects(
      () =>
        resolveAndValidateHost(validated, {
          async dnsLookup() {
            const e = new Error('getaddrinfo ENOTFOUND multi.example.com');
            e.code = 'ENOTFOUND';
            throw e;
          },
        }),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.DNS_LOOKUP_FAILED
    );

    await assert.rejects(
      () =>
        resolveAndValidateHost(validated, {
          async dnsLookup() {
            return [];
          },
        }),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.DNS_LOOKUP_FAILED
    );
  });
});

describe('Etapa 10.1 — Defensa anti-DNS-rebinding, redirecciones, timeout y límites de streaming', () => {
  it('previene DNS rebinding fijando la IP validada en el socket (una sola resolución DNS + SNI preservado)', async () => {
    let dnsCalls = 0;
    async function rebindingDnsLookup() {
      dnsCalls += 1;
      if (dnsCalls === 1) {
        return [{ address: '93.184.216.34', family: 4 }];
      }
      // Si se hiciera una segunda resolución, el atacante devolvería 127.0.0.1
      return [{ address: '127.0.0.1', family: 4 }];
    }

    const { mockRequestFn, calls } = createMockHttpsTransport(({ res, onResponse }) => {
      res.statusCode = 200;
      res.headers = { 'content-type': 'image/jpeg', 'content-length': '4' };
      onResponse(res);
      res.emit('data', Buffer.from('DATA'));
      res.emit('end');
    });

    const result = await safeFetchExternalResource('https://rebind.example.com/item.jpg', {
      dnsLookup: rebindingDnsLookup,
      requestFn: mockRequestFn,
    });

    assert.equal(dnsCalls, 1, 'Solo debe ejecutarse una resolución DNS por salto');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.servername, 'rebind.example.com');
    assert.equal(calls[0].options.agent, false);
    assert.deepEqual(calls[0].resolvedBySocketSingle, { address: '93.184.216.34', family: 4 });
    assert.deepEqual(calls[0].resolvedBySocketAll, [{ address: '93.184.216.34', family: 4 }]);
    assert.deepEqual(result.pinnedAddress, { address: '93.184.216.34', family: 4 });
    assert.equal(result.body.toString('utf8'), 'DATA');
  });

  it('sigue hasta 2 redirecciones HTTPS válidas, bloquea redirecciones a IP privada, ciclos y > 2 saltos', async () => {
    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];

    // 1. Dos redirecciones válidas -> éxito
    const validTransport = createMockHttpsTransport(({ options, res, onResponse }) => {
      if (options.path === '/step0') {
        res.statusCode = 302;
        res.headers = { location: 'https://cdn2.example.com/step1' };
        onResponse(res);
      } else if (options.path === '/step1') {
        res.statusCode = 301;
        res.headers = { location: '/final.webp' };
        onResponse(res);
      } else {
        res.statusCode = 200;
        res.headers = { 'content-type': 'image/webp' };
        onResponse(res);
        res.emit('data', Buffer.from('WEBP_OK'));
        res.emit('end');
      }
    });

    const okRes = await safeFetchExternalResource('https://cdn1.example.com/step0', {
      dnsLookup: publicDns,
      requestFn: validTransport.mockRequestFn,
    });
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.redirectsFollowed, 2);
    assert.equal(okRes.finalUrl, 'https://cdn2.example.com/final.webp');
    assert.equal(okRes.body.toString('utf8'), 'WEBP_OK');

    // 2. Redirección hacia IP privada / metadata -> SSRF_BLOCKED
    const evilRedirectTransport = createMockHttpsTransport(({ res, onResponse }) => {
      res.statusCode = 302;
      res.headers = { location: 'https://169.254.169.254/latest/meta-data/' };
      onResponse(res);
    });

    await assert.rejects(
      () =>
        safeFetchExternalResource('https://cdn1.example.com/evil', {
          dnsLookup: publicDns,
          requestFn: evilRedirectTransport.mockRequestFn,
        }),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.SSRF_BLOCKED
    );

    // 3. Más de 2 redirecciones (3 saltos) -> TOO_MANY_REDIRECTS
    const threeHopsTransport = createMockHttpsTransport(({ options, res, onResponse }) => {
      const nextMap = {
        '/h0': 'https://cdn.example.com/h1',
        '/h1': 'https://cdn.example.com/h2',
        '/h2': 'https://cdn.example.com/h3',
      };
      res.statusCode = 302;
      res.headers = { location: nextMap[options.path] };
      onResponse(res);
    });

    await assert.rejects(
      () =>
        safeFetchExternalResource('https://cdn.example.com/h0', {
          dnsLookup: publicDns,
          requestFn: threeHopsTransport.mockRequestFn,
        }),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.TOO_MANY_REDIRECTS
    );

    // 4. Ciclo de redirección (A -> B -> A) -> REDIRECT_LOOP
    const loopTransport = createMockHttpsTransport(({ options, res, onResponse }) => {
      res.statusCode = 302;
      res.headers = {
        location: options.path === '/a' ? 'https://cdn.example.com/b' : 'https://cdn.example.com/a',
      };
      onResponse(res);
    });

    await assert.rejects(
      () =>
        safeFetchExternalResource('https://cdn.example.com/a', {
          dnsLookup: publicDns,
          requestFn: loopTransport.mockRequestFn,
        }),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.REDIRECT_LOOP
    );
  });

  it('rechaza Content-Length superior al límite y corta el stream al superar 5 MB aunque Content-Length mienta', async () => {
    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];

    // 1. Content-Length mayor a 5 MB -> corta de inmediato antes de leer cuerpo
    let reqDestroyedHeader = false;
    const bigHeaderTransport = createMockHttpsTransport(({ req, res, onResponse }) => {
      const origDestroy = req.destroy;
      req.destroy = () => {
        reqDestroyedHeader = true;
        origDestroy();
      };
      res.statusCode = 200;
      res.headers = { 'content-length': String(DEFAULT_MAX_BYTES + 1) };
      onResponse(res);
    });

    await assert.rejects(
      () =>
        safeFetchExternalResource('https://cdn.example.com/huge.jpg', {
          dnsLookup: publicDns,
          requestFn: bigHeaderTransport.mockRequestFn,
        }),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.SIZE_EXCEEDED
    );
    assert.equal(reqDestroyedHeader, true);

    // 2. Content-Length falso ("100") pero el stream envía > 5 MB -> corta apenas cruza el límite real
    let chunksAcceptedBeforeDestroy = 0;
    let streamDestroyed = false;
    const lyingStreamTransport = createMockHttpsTransport(({ res, onResponse }) => {
      const origDestroy = res.destroy;
      res.destroy = () => {
        streamDestroyed = true;
        origDestroy();
      };
      res.statusCode = 200;
      res.headers = { 'content-length': '100' }; // Cabecera engañosa
      onResponse(res);

      const oneMb = Buffer.alloc(1024 * 1024, 0x41);
      for (let i = 0; i < 10; i += 1) {
        if (res.destroyed) break;
        chunksAcceptedBeforeDestroy += 1;
        res.emit('data', oneMb);
      }
      if (!res.destroyed) {
        res.emit('end');
      }
    });

    await assert.rejects(
      () =>
        safeFetchExternalResource('https://cdn.example.com/lying-stream.jpg', {
          dnsLookup: publicDns,
          requestFn: lyingStreamTransport.mockRequestFn,
          maxBytes: DEFAULT_MAX_BYTES,
        }),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.SIZE_EXCEEDED
    );
    assert.equal(streamDestroyed, true);
    assert.equal(
      chunksAcceptedBeforeDestroy,
      6,
      'Debe cortar inmediatamente al recibir el 6.º MB sin leer los 10 MB completos'
    );
  });

  it('aplica timeout estricto, soporta cancelación por AbortSignal, rechaza estados HTTP no 2xx y no filtra datos internos', async () => {
    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];

    // 1. Timeout
    let timedOutReqDestroyed = false;
    const hangingTransport = createMockHttpsTransport(({ req }) => {
      const origDestroy = req.destroy;
      req.destroy = () => {
        timedOutReqDestroyed = true;
        origDestroy();
      };
      // Nunca responde
    });

    await assert.rejects(
      () =>
        safeFetchExternalResource('https://slow.example.com/img.jpg', {
          dnsLookup: publicDns,
          requestFn: hangingTransport.mockRequestFn,
          timeoutMs: 40,
        }),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.TIMEOUT
    );
    assert.equal(timedOutReqDestroyed, true);

    // 2. Cancelación explícita mediante AbortController
    const externalController = new AbortController();
    let abortedReqDestroyed = false;
    const cancelableTransport = createMockHttpsTransport(({ req, res, onResponse }) => {
      const origDestroy = req.destroy;
      req.destroy = () => {
        abortedReqDestroyed = true;
        origDestroy();
      };
      res.statusCode = 200;
      res.headers = {};
      onResponse(res);
      res.emit('data', Buffer.from('parcial'));
      setTimeout(() => externalController.abort(), 15);
    });

    await assert.rejects(
      () =>
        safeFetchExternalResource('https://stream.example.com/img.jpg', {
          dnsLookup: publicDns,
          requestFn: cancelableTransport.mockRequestFn,
          signal: externalController.signal,
          timeoutMs: 2000,
        }),
      (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.ABORTED
    );
    assert.equal(abortedReqDestroyed, true);

    // 3. Respuesta HTTP fallida (404 / 502)
    const errorStatusTransport = createMockHttpsTransport(({ res, onResponse }) => {
      res.statusCode = 502;
      res.headers = {};
      onResponse(res);
    });

    await assert.rejects(
      () =>
        safeFetchExternalResource('https://cdn.example.com/missing.jpg', {
          dnsLookup: publicDns,
          requestFn: errorStatusTransport.mockRequestFn,
        }),
      (err) =>
        err instanceof SsrfGuardError &&
        err.code === SSRF_ERROR_CODES.HTTP_STATUS_ERROR &&
        err.httpStatus === 502
    );

    // 4. Mapeo seguro a AppError sin exponer IPs internas ni detalles DNS
    const ssrfAppErr = toSafeExternalAppError(
      new SsrfGuardError(SSRF_ERROR_CODES.SSRF_BLOCKED, 'Blocked 169.254.169.254 internal')
    );
    assert.equal(ssrfAppErr.statusCode, 422);
    assert.equal(ssrfAppErr.code, 'VALIDATION_ERROR');
    assert.equal(ssrfAppErr.message.includes('169.254'), false);

    const sizeAppErr = toSafeExternalAppError(
      new SsrfGuardError(SSRF_ERROR_CODES.SIZE_EXCEEDED, 'Too big')
    );
    assert.equal(sizeAppErr.statusCode, 413);
    assert.equal(sizeAppErr.code, 'FILE_TOO_LARGE');

    const timeoutAppErr = toSafeExternalAppError(
      new SsrfGuardError(SSRF_ERROR_CODES.TIMEOUT, 'Timeout on 10.0.0.1')
    );
    assert.equal(timeoutAppErr.statusCode, 503);
    assert.equal(timeoutAppErr.code, 'EXTERNAL_PROVIDER_UNAVAILABLE');
    assert.equal(timeoutAppErr.message.includes('10.0.0.1'), false);
  });
});

describe('Etapa 10.1 — Configuración segura de proveedores externos (env.js)', () => {
  it('mantiene disabled por defecto con límites conservadores y conserva intacta la configuración Gemini', () => {
    const cfg = loadEnv(buildBaseEnvSource());
    assert.equal(cfg.externalProducts.provider, 'disabled');
    assert.equal(cfg.externalProducts.enabled, false);
    assert.equal(cfg.externalProducts.timeoutMs, 5000);
    assert.equal(cfg.externalProducts.maxDownloadBytes, 5242880);
    assert.equal(cfg.externalProducts.maxRedirects, 2);
    assert.equal(cfg.externalProducts.apiBaseUrl, null);
    assert.equal(cfg.externalProducts.apiKey, null);
    // Gemini intacto
    assert.equal(cfg.vision.provider, 'disabled');
    assert.equal(cfg.vision.model, 'gemini-3.8-flash');
  });

  it('permite activar explícitamente local_catalog y valida parámetros de futuros proveedores HTTP', () => {
    const cfg = loadEnv(
      buildBaseEnvSource({
        EXTERNAL_PRODUCTS_PROVIDER: 'local_catalog',
        EXTERNAL_PRODUCTS_TIMEOUT_MS: '4000',
        EXTERNAL_PRODUCTS_MAX_DOWNLOAD_BYTES: '2097152',
        EXTERNAL_PRODUCTS_MAX_REDIRECTS: '1',
        EXTERNAL_PRODUCTS_API_BASE_URL: 'https://api.partner-retail.example.com/v1',
        EXTERNAL_PRODUCTS_API_KEY: 'partner_live_key_valid_999',
      })
    );
    assert.equal(cfg.externalProducts.provider, 'local_catalog');
    assert.equal(cfg.externalProducts.enabled, true);
    assert.equal(cfg.externalProducts.timeoutMs, 4000);
    assert.equal(cfg.externalProducts.maxDownloadBytes, 2097152);
    assert.equal(cfg.externalProducts.maxRedirects, 1);
    assert.equal(cfg.externalProducts.apiBaseUrl, 'https://api.partner-retail.example.com/v1');
    assert.equal(cfg.externalProducts.apiKey, 'partner_live_key_valid_999');
  });

  it('rechaza configuraciones inválidas al iniciar (proveedor desconocido, timeout, >5MB, >2 redirects, base URL insegura, placeholder en prod)', () => {
    assert.throws(
      () => loadEnv(buildBaseEnvSource({ EXTERNAL_PRODUCTS_PROVIDER: 'scraper_magico' })),
      /EXTERNAL_PRODUCTS_PROVIDER/
    );
    assert.throws(
      () => loadEnv(buildBaseEnvSource({ EXTERNAL_PRODUCTS_TIMEOUT_MS: '500' })),
      /EXTERNAL_PRODUCTS_TIMEOUT_MS/
    );
    assert.throws(
      () => loadEnv(buildBaseEnvSource({ EXTERNAL_PRODUCTS_MAX_DOWNLOAD_BYTES: '9999999' })),
      /EXTERNAL_PRODUCTS_MAX_DOWNLOAD_BYTES/
    );
    assert.throws(
      () => loadEnv(buildBaseEnvSource({ EXTERNAL_PRODUCTS_MAX_REDIRECTS: '5' })),
      /EXTERNAL_PRODUCTS_MAX_REDIRECTS/
    );
    assert.throws(
      () => loadEnv(buildBaseEnvSource({ EXTERNAL_PRODUCTS_API_BASE_URL: 'http://localhost:8080' })),
      /EXTERNAL_PRODUCTS_API_BASE_URL/
    );
    assert.throws(
      () => loadEnv(buildBaseEnvSource({ EXTERNAL_PRODUCTS_API_BASE_URL: 'https://127.0.0.1/api' })),
      /EXTERNAL_PRODUCTS_API_BASE_URL/
    );
    assert.throws(
      () =>
        loadEnv(
          buildBaseEnvSource({
            NODE_ENV: 'production',
            CORS_ORIGIN: 'https://clawset.app',
            EXTERNAL_PRODUCTS_API_KEY: 'REEMPLAZAR_POR_CLAVE',
          })
        ),
      /EXTERNAL_PRODUCTS_API_KEY/
    );
  });
});

function derLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), derLength(buf.length), buf]);
}

function derSequence(items) {
  return derTag(0x30, items);
}

function derSet(items) {
  return derTag(0x31, items);
}

function derInteger(buf) {
  const normalized = buf[0] & 0x80 ? Buffer.concat([Buffer.from([0x00]), buf]) : buf;
  return derTag(0x02, normalized);
}

function derOid(oidStr) {
  const parts = oidStr.split('.').map(Number);
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i += 1) {
    let val = parts[i];
    const enc = [val & 0x7f];
    val >>= 7;
    while (val > 0) {
      enc.unshift((val & 0x7f) | 0x80);
      val >>= 7;
    }
    out.push(...enc);
  }
  return derTag(0x06, Buffer.from(out));
}

function derBitString(buf) {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
}

function derUtcTime(date) {
  const pad = (n) => String(n).padStart(2, '0');
  const str =
    String(date.getUTCFullYear()).slice(-2) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z';
  return derTag(0x17, Buffer.from(str, 'ascii'));
}

/**
 * Genera un certificado X.509 v3 autofirmado en memoria usando únicamente `node:crypto`
 * (sin depender de binarios externos ni escribir llaves en disco), con SAN DNS exacto
 * y ventana de validez segura frente a desfases horarios.
 */
function generateEphemeralSelfSignedCert(hostname) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });

  const sha256WithRsaAlg = derSequence([derOid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00])]);
  const cnAttr = derSequence([derOid('2.5.4.3'), derTag(0x0c, Buffer.from(hostname, 'utf8'))]);
  const nameDer = derSequence([derSet([cnAttr])]);

  const now = Date.now();
  const notBefore = new Date(now - 24 * 60 * 60 * 1000);
  const notAfter = new Date(now + 48 * 60 * 60 * 1000);

  // Extensiones X.509 v3: BasicConstraints (CA:TRUE) y SubjectAltName (DNS:<hostname>)
  const basicConstraintsExt = derSequence([
    derOid('2.5.29.19'),
    Buffer.from([0x01, 0x01, 0xff]), // critical = TRUE
    derTag(0x04, derSequence([Buffer.from([0x01, 0x01, 0xff])])), // cA = TRUE
  ]);
  const sanExt = derSequence([
    derOid('2.5.29.17'),
    derTag(0x04, derSequence([derTag(0x82, Buffer.from(hostname, 'ascii'))])), // dNSName
  ]);
  const extensionsDer = derTag(0xa3, derSequence([basicConstraintsExt, sanExt]));

  const tbsCertificate = derSequence([
    derTag(0xa0, derInteger(Buffer.from([0x02]))), // version = v3
    derInteger(crypto.randomBytes(16)),
    sha256WithRsaAlg,
    nameDer, // issuer
    derSequence([derUtcTime(notBefore), derUtcTime(notAfter)]),
    nameDer, // subject
    spkiDer,
    extensionsDer,
  ]);

  const signature = crypto.sign('sha256', tbsCertificate, privateKey);
  const certDer = derSequence([tbsCertificate, sha256WithRsaAlg, derBitString(signature)]);
  const certPem =
    '-----BEGIN CERTIFICATE-----\n' +
    certDer.toString('base64').match(/.{1,64}/g).join('\n') +
    '\n-----END CERTIFICATE-----\n';

  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: certPem,
    cleanup() {},
  };
}

describe('Etapa 10.2 — Integración HTTPS local efímera de ssrfGuard (TLS real + SNI + pinnedLookup)', () => {
  it('verifica handshake TLS real, SNI, pinnedLookup en Node 24 y corte de stream sin debilitar validación productiva', async () => {
    const targetHostname = 'pinned.example.test';
    const ephemeralCert = generateEphemeralSelfSignedCert(targetHostname);

    const server = https.createServer(
      { key: ephemeralCert.key, cert: ephemeralCert.cert },
      (req, res) => {
        const observedSni = req.socket && req.socket.servername ? req.socket.servername : '';
        if (req.url === '/ok.bin') {
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'X-Observed-Sni': observedSni,
          });
          res.end(Buffer.from('REAL_TLS_SNI_OK'));
          return;
        }
        if (req.url === '/oversize.bin') {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          const chunk = Buffer.alloc(2048, 0x42);
          for (let i = 0; i < 16; i += 1) {
            if (res.destroyed) break;
            res.write(chunk);
          }
          res.end();
          return;
        }
        res.writeHead(404);
        res.end();
      }
    );

    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const { port: ephemeralPort } = server.address();

      // 1. La validación productiva sigue bloqueando 127.0.0.1 y puertos no-443 sin excepciones
      await assert.rejects(
        () => safeFetchExternalResource(`https://127.0.0.1:${ephemeralPort}/ok.bin`),
        (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.SSRF_BLOCKED
      );

      // Puente exclusivo de pruebas: verifica que ssrfGuard produjo las opciones exactas (puerto 443,
      // servername real, agent: false y lookup fijado a 93.184.216.34) y conecta el socket TLS real
      // contra el servidor HTTPS local efímero usando el mismo `createPinnedLookup`.
      const observedRequests = [];
      function createLocalTlsBridgeRequestFn() {
        return function localTlsBridge(options, cb) {
          assert.equal(options.port, 443);
          assert.equal(options.agent, false);
          assert.equal(typeof options.lookup, 'function');

          // Verificar que el lookup generado por ssrfGuard devuelve la IP pública fijada
          let pinnedCheck = null;
          options.lookup(options.hostname, {}, (_err, address, family) => {
            pinnedCheck = { address, family };
          });

          observedRequests.push({
            hostname: options.hostname,
            servername: options.servername,
            getPinned: () => pinnedCheck,
          });

          return https.request(
            {
              ...options,
              port: ephemeralPort,
              ca: ephemeralCert.cert,
              rejectUnauthorized: true,
              lookup: createPinnedLookup({ address: '127.0.0.1', family: 4 }),
            },
            cb
          );
        };
      }

      const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];

      // 2. Handshake TLS real + verificación de certificado SAN + SNI + createPinnedLookup real
      const okResult = await safeFetchExternalResource(`https://${targetHostname}/ok.bin`, {
        dnsLookup: publicDns,
        requestFn: createLocalTlsBridgeRequestFn(),
        timeoutMs: 3000,
      });

      assert.equal(okResult.statusCode, 200);
      assert.equal(okResult.body.toString('utf8'), 'REAL_TLS_SNI_OK');
      assert.equal(okResult.headers['x-observed-sni'], targetHostname);
      assert.deepEqual(okResult.pinnedAddress, { address: '93.184.216.34', family: 4 });
      assert.equal(observedRequests.length, 1);
      assert.equal(observedRequests[0].servername, targetHostname);
      assert.deepEqual(observedRequests[0].getPinned(), { address: '93.184.216.34', family: 4 });

      // 3. Mismatch de hostname / SNI falla la verificación TLS real (no desactiva verificación de certs)
      await assert.rejects(
        () =>
          safeFetchExternalResource('https://wrong-host.example.test/ok.bin', {
            dnsLookup: publicDns,
            requestFn: createLocalTlsBridgeRequestFn(),
            timeoutMs: 3000,
          }),
        (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.CONNECTION_ERROR
      );

      // 4. Límite de tamaño real sobre stream TLS corta la descarga y devuelve SIZE_EXCEEDED
      await assert.rejects(
        () =>
          safeFetchExternalResource(`https://${targetHostname}/oversize.bin`, {
            dnsLookup: publicDns,
            requestFn: createLocalTlsBridgeRequestFn(),
            maxBytes: 4096,
            timeoutMs: 3000,
          }),
        (err) => err instanceof SsrfGuardError && err.code === SSRF_ERROR_CODES.SIZE_EXCEEDED
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
      ephemeralCert.cleanup();
    }
  });

  it('Etapa 10.6 — ignora variables de proxy implícitas (HTTP_PROXY, HTTPS_PROXY y NODE_USE_ENV_PROXY=1) usando agent: false', async () => {
    // 1. Prueba aislada en proceso con HTTP_PROXY / HTTPS_PROXY configurados y restaurados en finally
    const prevHttpProxy = process.env.HTTP_PROXY;
    const prevHttpsProxy = process.env.HTTPS_PROXY;
    const prevLowerHttpProxy = process.env.http_proxy;
    const prevLowerHttpsProxy = process.env.https_proxy;

    try {
      process.env.HTTP_PROXY = 'http://127.0.0.1:19999';
      process.env.HTTPS_PROXY = 'http://127.0.0.1:19999';
      process.env.http_proxy = 'http://127.0.0.1:19999';
      process.env.https_proxy = 'http://127.0.0.1:19999';

      const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
      const { mockRequestFn, calls } = createMockHttpsTransport(({ res, onResponse }) => {
        res.statusCode = 200;
        res.headers = { 'content-type': 'image/png' };
        onResponse(res);
        res.emit('data', Buffer.from('NO_PROXY_OK'));
        res.emit('end');
      });

      const res = await safeFetchExternalResource('https://cdn.example.com/asset.png', {
        dnsLookup: publicDns,
        requestFn: mockRequestFn,
      });

      assert.equal(res.statusCode, 200);
      assert.equal(res.body.toString('utf8'), 'NO_PROXY_OK');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].options.agent, false, 'Debe deshabilitar el agente global (agent: false)');
      assert.equal(calls[0].options.hostname, 'cdn.example.com');
      assert.equal(calls[0].options.port, 443);
    } finally {
      if (prevHttpProxy === undefined) delete process.env.HTTP_PROXY;
      else process.env.HTTP_PROXY = prevHttpProxy;
      if (prevHttpsProxy === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = prevHttpsProxy;
      if (prevLowerHttpProxy === undefined) delete process.env.http_proxy;
      else process.env.http_proxy = prevLowerHttpProxy;
      if (prevLowerHttpsProxy === undefined) delete process.env.https_proxy;
      else process.env.https_proxy = prevLowerHttpsProxy;
    }

    // 2. Prueba en subproceso aislado con NODE_USE_ENV_PROXY=1 + HTTPS_PROXY apuntando a un puerto muerto:
    // verifica que el socket real con agent: false conecta directo al servidor TLS efímero sin pasar por el proxy.
    const targetHostname = 'noproxy.example.test';
    const cert = generateEphemeralSelfSignedCert(targetHostname);
    const tlsServer = https.createServer({ key: cert.key, cert: cert.cert }, (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('DIRECT_NO_PROXY_TLS_OK');
    });

    try {
      await new Promise((resolve, reject) => {
        tlsServer.once('error', reject);
        tlsServer.listen(0, '127.0.0.1', resolve);
      });
      const { port: tlsPort } = tlsServer.address();
      const ssrfModulePath = path.resolve(__dirname, '../src/shared/security/ssrfGuard.js');

      const childScript = `
        const https = require('node:https');
        const { safeFetchExternalResource } = require(${JSON.stringify(ssrfModulePath)});
        const ca = ${JSON.stringify(cert.cert)};
        const tlsPort = ${tlsPort};
        (async () => {
          const res = await safeFetchExternalResource('https://${targetHostname}/check', {
            dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
            requestFn: (opts, cb) => {
              if (opts.agent !== false) throw new Error('Expected agent: false');
              return https.request({
                ...opts,
                port: tlsPort,
                ca,
                lookup: (_h, o, done) => {
                  const isAll = typeof o === 'object' && o && o.all;
                  const fn = typeof o === 'function' ? o : done;
                  if (isAll) fn(null, [{ address: '127.0.0.1', family: 4 }]);
                  else fn(null, '127.0.0.1', 4);
                },
              }, cb);
            },
          });
          process.stdout.write(JSON.stringify({
            statusCode: res.statusCode,
            body: res.body.toString('utf8'),
            globalHasProxyEnv: Boolean(https.globalAgent.options && https.globalAgent.options.proxyEnv),
          }));
        })().catch((e) => {
          console.error(e);
          process.exit(1);
        });
      `;

      const { stdout: childOut } = await execFileAsync(process.execPath, ['-e', childScript], {
        encoding: 'utf8',
        env: {
          ...process.env,
          NODE_USE_ENV_PROXY: '1',
          HTTP_PROXY: 'http://127.0.0.1:19999',
          HTTPS_PROXY: 'http://127.0.0.1:19999',
        },
        timeout: 10000,
      });

      const parsed = JSON.parse(childOut);
      assert.equal(parsed.statusCode, 200);
      assert.equal(parsed.body, 'DIRECT_NO_PROXY_TLS_OK');
      assert.equal(parsed.globalHasProxyEnv, true, 'El subproceso debe tener NODE_USE_ENV_PROXY=1 activo');
    } finally {
      await new Promise((resolve) => tlsServer.close(resolve));
      cert.cleanup();
    }
  });
});
