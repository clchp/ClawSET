'use strict';

/**
 * Protección SSRF reutilizable y descarga segura de recursos externos (Etapa 10.1).
 *
 * Implementado íntegramente con módulos nativos de Node.js (`node:dns`, `node:net`, `node:https`),
 * sin dependencias externas adicionales:
 * - Solo HTTPS en puerto 443 (explícito o implícito), sin credenciales embebidas.
 * - Validación exhaustiva de IPv4, IPv6 e IPv4-mapped IPv6 sobre rangos reservados/privados IANA.
 * - Resolución DNS con `dns.promises.lookup(..., { all: true })` validando TODAS las IPs resueltas.
 * - Defensa contra DNS rebinding mediante `lookup` fijado (`pinnedLookup`) en `https.request`
 *   con `servername` (SNI/TLS verificado contra el hostname original) y `agent: false`.
 * - Redirecciones desactivadas por defecto y seguidas manualmente hasta un máximo de 2 saltos,
 *   revalidando URL + DNS en cada salto y bloqueando ciclos.
 * - Descarga en streaming con límite real de bytes (<= 5 MB), timeout estricto y soporte de AbortSignal.
 */

const dns = require('node:dns');
const net = require('node:net');
const https = require('node:https');
const AppError = require('../errors/AppError');

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024; // 5 MB (alineado con CHECK de archivos_subidos)
const DEFAULT_MAX_REDIRECTS = 2;
const MAX_URL_LENGTH = 2048;

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

const BLOCKED_HOSTNAME_SUFFIXES = Object.freeze([
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.home.arpa',
  '.lan',
  '.localnet',
  '.corp',
  '.intranet',
]);

const SSRF_ERROR_CODES = Object.freeze({
  INVALID_URL: 'INVALID_URL',
  SSRF_BLOCKED: 'SSRF_BLOCKED',
  DNS_LOOKUP_FAILED: 'DNS_LOOKUP_FAILED',
  TOO_MANY_REDIRECTS: 'TOO_MANY_REDIRECTS',
  REDIRECT_LOOP: 'REDIRECT_LOOP',
  TIMEOUT: 'TIMEOUT',
  ABORTED: 'ABORTED',
  SIZE_EXCEEDED: 'SIZE_EXCEEDED',
  HTTP_STATUS_ERROR: 'HTTP_STATUS_ERROR',
  CONNECTION_ERROR: 'CONNECTION_ERROR',
});

class SsrfGuardError extends Error {
  constructor(code, message, { httpStatus = null } = {}) {
    super(message);
    this.name = 'SsrfGuardError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/**
 * Convierte un error interno de `ssrfGuard` en un `AppError` seguro para respuestas HTTP
 * sin exponer direcciones IP internas, detalles DNS, credenciales ni trazas.
 */
function toSafeExternalAppError(err) {
  if (err instanceof AppError) {
    return err;
  }

  if (err instanceof SsrfGuardError) {
    switch (err.code) {
      case SSRF_ERROR_CODES.INVALID_URL:
        return AppError.validationError(
          [{ field: 'url', message: 'La URL externa indicada no tiene un formato válido.' }],
          'La URL externa indicada no es válida.'
        );
      case SSRF_ERROR_CODES.SSRF_BLOCKED:
      case SSRF_ERROR_CODES.TOO_MANY_REDIRECTS:
      case SSRF_ERROR_CODES.REDIRECT_LOOP:
        return AppError.domainValidationError(
          [
            {
              field: 'url',
              message: 'El destino externo solicitado no está permitido por políticas de seguridad.',
            },
          ],
          'El destino externo solicitado fue bloqueado por políticas de seguridad.'
        );
      case SSRF_ERROR_CODES.SIZE_EXCEEDED:
        return AppError.fileTooLarge(
          'El recurso externo supera el tamaño máximo permitido de 5 MB.'
        );
      case SSRF_ERROR_CODES.TIMEOUT:
      case SSRF_ERROR_CODES.DNS_LOOKUP_FAILED:
      case SSRF_ERROR_CODES.CONNECTION_ERROR:
      case SSRF_ERROR_CODES.HTTP_STATUS_ERROR:
      case SSRF_ERROR_CODES.ABORTED:
      default:
        return AppError.externalProviderUnavailable(
          'No se pudo obtener el recurso externo en este momento.'
        );
    }
  }

  return AppError.externalProviderUnavailable(
    'No se pudo obtener el recurso externo en este momento.'
  );
}

// ── Validación IPv4 e IPv6 (IANA Special-Purpose Address Registries) ─────────

function parseIpv4ToUint32(ip) {
  if (net.isIPv4(ip) === false) {
    return null;
  }
  const parts = ip.split('.');
  if (parts.length !== 4) return null;

  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const num = Number(part);
    if (num < 0 || num > 255) return null;
    value = (value * 256) + num;
  }
  return value >>> 0;
}

function uint32ToIpv4(num) {
  return [
    (num >>> 24) & 255,
    (num >>> 16) & 255,
    (num >>> 8) & 255,
    num & 255,
  ].join('.');
}

function ipv4InCidr(ipv4Uint, networkStr, prefixLen) {
  const netUint = parseIpv4ToUint32(networkStr);
  if (netUint === null) return false;
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return ((ipv4Uint & mask) >>> 0) === ((netUint & mask) >>> 0);
}

const BLOCKED_IPV4_CIDRS = Object.freeze([
  { cidr: '0.0.0.0/8', net: '0.0.0.0', prefix: 8, reason: 'this_network' },
  { cidr: '10.0.0.0/8', net: '10.0.0.0', prefix: 8, reason: 'private_rfc1918' },
  { cidr: '100.64.0.0/10', net: '100.64.0.0', prefix: 10, reason: 'cgnat_rfc6598' },
  { cidr: '127.0.0.0/8', net: '127.0.0.0', prefix: 8, reason: 'loopback' },
  { cidr: '169.254.0.0/16', net: '169.254.0.0', prefix: 16, reason: 'link_local_metadata' },
  { cidr: '172.16.0.0/12', net: '172.16.0.0', prefix: 12, reason: 'private_rfc1918' },
  { cidr: '192.0.0.0/24', net: '192.0.0.0', prefix: 24, reason: 'ietf_protocol_assignments' },
  { cidr: '192.0.2.0/24', net: '192.0.2.0', prefix: 24, reason: 'documentation_test_net_1' },
  { cidr: '192.88.99.0/24', net: '192.88.99.0', prefix: 24, reason: '6to4_relay_anycast' },
  { cidr: '192.168.0.0/16', net: '192.168.0.0', prefix: 16, reason: 'private_rfc1918' },
  { cidr: '198.18.0.0/15', net: '198.18.0.0', prefix: 15, reason: 'benchmarking' },
  { cidr: '198.51.100.0/24', net: '198.51.100.0', prefix: 24, reason: 'documentation_test_net_2' },
  { cidr: '203.0.113.0/24', net: '203.0.113.0', prefix: 24, reason: 'documentation_test_net_3' },
  { cidr: '224.0.0.0/4', net: '224.0.0.0', prefix: 4, reason: 'multicast' },
  { cidr: '240.0.0.0/4', net: '240.0.0.0', prefix: 4, reason: 'reserved_and_broadcast' },
]);

function checkIpv4Uint32(ipv4Uint) {
  for (const range of BLOCKED_IPV4_CIDRS) {
    if (ipv4InCidr(ipv4Uint, range.net, range.prefix)) {
      return {
        isPublic: false,
        family: 4,
        normalizedIp: uint32ToIpv4(ipv4Uint),
        reason: range.reason,
        matchedCidr: range.cidr,
      };
    }
  }
  return {
    isPublic: true,
    family: 4,
    normalizedIp: uint32ToIpv4(ipv4Uint),
    reason: null,
    matchedCidr: null,
  };
}

/**
 * Expande una dirección IPv6 (incluyendo notación abreviada `::` y mixta IPv4-mapped
 * como `::ffff:127.0.0.1`) en un BigInt de 128 bits sin signo.
 */
function parseIpv6ToBigInt(rawIp) {
  if (typeof rawIp !== 'string' || rawIp.length === 0) {
    return null;
  }

  // Rechazar identificadores de zona (ej. fe80::1%eth0): siempre son locales/no globales
  if (rawIp.includes('%')) {
    return null;
  }

  let ip = rawIp.trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) {
    ip = ip.slice(1, -1);
  }

  if (net.isIPv6(ip) === false) {
    return null;
  }

  // Convertir sufijo IPv4 embebido (ej. ::ffff:127.0.0.1) a dos hextetos hexadecimales
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const embeddedIpv4 = parseIpv4ToUint32(ip.slice(lastColon + 1));
    if (embeddedIpv4 === null) return null;
    const hi = ((embeddedIpv4 >>> 16) & 0xffff).toString(16);
    const lo = (embeddedIpv4 & 0xffff).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = ip.split('::');
  if (halves.length > 2) return null;

  let groups;
  if (halves.length === 2) {
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves[1] ? halves[1].split(':') : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array(missing).fill('0'), ...right];
  } else {
    groups = ip.split(':');
    if (groups.length !== 8) return null;
  }

  let result = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    result = (result << 16n) | BigInt(parseInt(g, 16));
  }
  return result;
}

function ipv6InCidr(ipv6Big, prefixBig, prefixLen) {
  const shift = BigInt(128 - prefixLen);
  return (ipv6Big >> shift) === (prefixBig >> shift);
}

const IPV6_PREFIXES = Object.freeze({
  UNSPECIFIED: { prefix: 0n, len: 128, cidr: '::/128', reason: 'ipv6_unspecified' },
  LOOPBACK: { prefix: 1n, len: 128, cidr: '::1/128', reason: 'ipv6_loopback' },
  IPV4_MAPPED: { prefix: 0x00000000000000000000ffff00000000n, len: 96, cidr: '::ffff:0:0/96', reason: 'ipv4_mapped_ipv6' },
  IPV4_TRANSLATED: { prefix: 0x0000000000000000ffff000000000000n, len: 96, cidr: '::ffff:0:0:0/96', reason: 'ipv6_ipv4_translated' },
  IPV4_COMPAT: { prefix: 0n, len: 96, cidr: '::/96', reason: 'ipv4_compatible_deprecated' },
  NAT64_WELL_KNOWN: { prefix: 0x0064ff9b000000000000000000000000n, len: 96, cidr: '64:ff9b::/96', reason: 'ipv6_nat64' },
  NAT64_LOCAL: { prefix: 0x0064ff9b000100000000000000000000n, len: 48, cidr: '64:ff9b:1::/48', reason: 'ipv6_nat64_local' },
  DISCARD_ONLY: { prefix: 0x01000000000000000000000000000000n, len: 64, cidr: '100::/64', reason: 'ipv6_discard' },
  TEREDO: { prefix: 0x20010000000000000000000000000000n, len: 32, cidr: '2001::/32', reason: 'ipv6_teredo' },
  BENCHMARKING: { prefix: 0x20010002000000000000000000000000n, len: 48, cidr: '2001:2::/48', reason: 'ipv6_benchmarking' },
  ORCHID_V1: { prefix: 0x20010010000000000000000000000000n, len: 28, cidr: '2001:10::/28', reason: 'ipv6_orchid' },
  ORCHID_V2: { prefix: 0x20010020000000000000000000000000n, len: 28, cidr: '2001:20::/28', reason: 'ipv6_orchid_v2' },
  IETF_PROTOCOL_ASSIGNMENTS: { prefix: 0x20010000000000000000000000000000n, len: 23, cidr: '2001::/23', reason: 'ipv6_ietf_protocol_assignments' },
  DOCUMENTATION: { prefix: 0x20010db8000000000000000000000000n, len: 32, cidr: '2001:db8::/32', reason: 'ipv6_documentation' },
  SIX_TO_FOUR: { prefix: 0x20020000000000000000000000000000n, len: 16, cidr: '2002::/16', reason: 'ipv6_6to4' },
  DOCUMENTATION_RFC9637: { prefix: 0x3fff0000000000000000000000000000n, len: 20, cidr: '3fff::/20', reason: 'ipv6_documentation_rfc9637' },
  SRV6_SID_RFC9602: { prefix: 0x5f000000000000000000000000000000n, len: 16, cidr: '5f00::/16', reason: 'ipv6_srv6_sid' },
  UNIQUE_LOCAL: { prefix: 0xfc000000000000000000000000000000n, len: 7, cidr: 'fc00::/7', reason: 'ipv6_unique_local' },
  LINK_LOCAL: { prefix: 0xfe800000000000000000000000000000n, len: 10, cidr: 'fe80::/10', reason: 'ipv6_link_local' },
  SITE_LOCAL: { prefix: 0xfec00000000000000000000000000000n, len: 10, cidr: 'fec0::/10', reason: 'ipv6_site_local_deprecated' },
  MULTICAST: { prefix: 0xff000000000000000000000000000000n, len: 8, cidr: 'ff00::/8', reason: 'ipv6_multicast' },
  GLOBAL_UNICAST: { prefix: 0x20000000000000000000000000000000n, len: 3, cidr: '2000::/3', reason: 'ipv6_global_unicast' },
});

/**
 * Clasifica y normaliza cualquier dirección IPv4 o IPv6.
 * Las direcciones IPv4-mapped IPv6 (`::ffff:a.b.c.d` o `::ffff:xxxx:yyyy`) se extraen
 * y evalúan rigurosamente contra todos los rangos IPv4 bloqueados.
 */
function classifyIpAddress(rawIp) {
  if (typeof rawIp !== 'string' || rawIp.trim().length === 0) {
    return { isPublic: false, family: 0, normalizedIp: null, reason: 'invalid_ip', matchedCidr: null };
  }

  let candidate = rawIp.trim();
  if (candidate.startsWith('[') && candidate.endsWith(']')) {
    candidate = candidate.slice(1, -1);
  }

  if (candidate.includes('%')) {
    return { isPublic: false, family: 6, normalizedIp: candidate, reason: 'ipv6_zone_id', matchedCidr: 'fe80::/10' };
  }

  if (net.isIPv4(candidate)) {
    const u32 = parseIpv4ToUint32(candidate);
    if (u32 === null) {
      return { isPublic: false, family: 4, normalizedIp: candidate, reason: 'invalid_ipv4', matchedCidr: null };
    }
    return checkIpv4Uint32(u32);
  }

  const v6Big = parseIpv6ToBigInt(candidate);
  if (v6Big === null) {
    return { isPublic: false, family: 0, normalizedIp: candidate, reason: 'invalid_ip', matchedCidr: null };
  }

  // 1. Extraer y normalizar IPv4-mapped IPv6 (::ffff:0:0/96)
  if (ipv6InCidr(v6Big, IPV6_PREFIXES.IPV4_MAPPED.prefix, IPV6_PREFIXES.IPV4_MAPPED.len)) {
    const embeddedU32 = Number(v6Big & 0xffffffffn) >>> 0;
    const ipv4Check = checkIpv4Uint32(embeddedU32);
    return {
      ...ipv4Check,
      mappedFromIpv6: true,
    };
  }

  // 2. Comprobar prefijos IPv6 especiales/no públicos (IANA Special-Purpose Registry)
  const blockedList = [
    IPV6_PREFIXES.UNSPECIFIED,
    IPV6_PREFIXES.LOOPBACK,
    IPV6_PREFIXES.IPV4_TRANSLATED,
    IPV6_PREFIXES.IPV4_COMPAT,
    IPV6_PREFIXES.NAT64_WELL_KNOWN,
    IPV6_PREFIXES.NAT64_LOCAL,
    IPV6_PREFIXES.DISCARD_ONLY,
    IPV6_PREFIXES.TEREDO,
    IPV6_PREFIXES.BENCHMARKING,
    IPV6_PREFIXES.ORCHID_V1,
    IPV6_PREFIXES.ORCHID_V2,
    IPV6_PREFIXES.IETF_PROTOCOL_ASSIGNMENTS,
    IPV6_PREFIXES.DOCUMENTATION,
    IPV6_PREFIXES.SIX_TO_FOUR,
    IPV6_PREFIXES.DOCUMENTATION_RFC9637,
    IPV6_PREFIXES.SRV6_SID_RFC9602,
    IPV6_PREFIXES.UNIQUE_LOCAL,
    IPV6_PREFIXES.LINK_LOCAL,
    IPV6_PREFIXES.SITE_LOCAL,
    IPV6_PREFIXES.MULTICAST,
  ];

  for (const rule of blockedList) {
    if (ipv6InCidr(v6Big, rule.prefix, rule.len)) {
      return {
        isPublic: false,
        family: 6,
        normalizedIp: candidate.toLowerCase(),
        reason: rule.reason,
        matchedCidr: rule.cidr,
      };
    }
  }

  // 3. Permitir únicamente rango Global Unicast (2000::/3) fuera de las excepciones bloqueadas
  if (!ipv6InCidr(v6Big, IPV6_PREFIXES.GLOBAL_UNICAST.prefix, IPV6_PREFIXES.GLOBAL_UNICAST.len)) {
    return {
      isPublic: false,
      family: 6,
      normalizedIp: candidate.toLowerCase(),
      reason: 'ipv6_non_global',
      matchedCidr: 'non-2000::/3',
    };
  }

  return {
    isPublic: true,
    family: 6,
    normalizedIp: candidate.toLowerCase(),
    reason: null,
    matchedCidr: null,
  };
}

function isPublicIp(rawIp) {
  return classifyIpAddress(rawIp).isPublic;
}

// ── Validación sintáctica de URL ─────────────────────────────────────────────

function stripBrackets(hostname) {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

/**
 * Valida una URL externa antes de realizar cualquier resolución DNS o conexión.
 * Exige HTTPS en puerto 443, sin credenciales embebidas, sin nombres locales
 * y sin direcciones IP privadas/especiales.
 */
function validateExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    throw new SsrfGuardError(SSRF_ERROR_CODES.INVALID_URL, 'La URL externa debe ser una cadena de texto.');
  }

  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_URL_LENGTH || /[\r\n\t\0]/.test(trimmed)) {
    throw new SsrfGuardError(SSRF_ERROR_CODES.INVALID_URL, 'La URL externa está vacía, excede el límite o contiene caracteres inválidos.');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SsrfGuardError(SSRF_ERROR_CODES.INVALID_URL, 'La URL externa no tiene un formato válido.');
  }

  if (parsed.protocol !== 'https:') {
    throw new SsrfGuardError(
      SSRF_ERROR_CODES.SSRF_BLOCKED,
      'Solo se permite el protocolo HTTPS para recursos externos.'
    );
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new SsrfGuardError(
      SSRF_ERROR_CODES.SSRF_BLOCKED,
      'No se permiten credenciales embebidas en la URL externa.'
    );
  }

  if (parsed.port !== '' && parsed.port !== '443') {
    throw new SsrfGuardError(
      SSRF_ERROR_CODES.SSRF_BLOCKED,
      'Solo se permite el puerto HTTPS estándar (443).'
    );
  }

  const rawHostname = parsed.hostname.toLowerCase();
  const normalizedHost = rawHostname.replace(/\.+$/, '');
  const unbracketed = stripBrackets(normalizedHost);

  if (unbracketed.length === 0) {
    throw new SsrfGuardError(SSRF_ERROR_CODES.INVALID_URL, 'La URL externa carece de un host válido.');
  }

  if (BLOCKED_HOSTNAMES.has(unbracketed)) {
    throw new SsrfGuardError(
      SSRF_ERROR_CODES.SSRF_BLOCKED,
      'El destino solicitado corresponde a un host local o reservado no permitido.'
    );
  }

  for (const suffix of BLOCKED_HOSTNAME_SUFFIXES) {
    if (unbracketed.endsWith(suffix)) {
      throw new SsrfGuardError(
        SSRF_ERROR_CODES.SSRF_BLOCKED,
        'El destino solicitado corresponde a un dominio interno o local no permitido.'
      );
    }
  }

  const ipVersion = net.isIP(unbracketed);
  if (ipVersion !== 0) {
    const classification = classifyIpAddress(unbracketed);
    if (!classification.isPublic) {
      throw new SsrfGuardError(
        SSRF_ERROR_CODES.SSRF_BLOCKED,
        'El destino solicitado apunta a una dirección IP no pública.'
      );
    }
    return {
      url: parsed,
      hostname: unbracketed,
      isIpLiteral: true,
      pinnedAddress: {
        address: classification.normalizedIp,
        family: classification.family,
      },
    };
  }

  // Exigir dominio con al menos un punto (rechaza nombres cortos internos como "db", "redis", "app")
  if (!unbracketed.includes('.') || !/^[a-z0-9.-]+$/.test(unbracketed)) {
    throw new SsrfGuardError(
      SSRF_ERROR_CODES.SSRF_BLOCKED,
      'El nombre de dominio externo no es un FQDN público válido.'
    );
  }

  return {
    url: parsed,
    hostname: unbracketed,
    isIpLiteral: false,
    pinnedAddress: null,
  };
}

// ── Resolución DNS y DNS Pinning (Anti-DNS-Rebinding) ────────────────────────

/**
 * Resuelve el dominio con `all: true` y valida TODAS las direcciones IP devueltas.
 * Si al menos una dirección es privada, loopback, link-local o reservada, bloquea la solicitud.
 */
async function resolveAndValidateHost(
  validatedUrlInfo,
  { dnsLookup = dns.promises.lookup } = {}
) {
  if (validatedUrlInfo.isIpLiteral && validatedUrlInfo.pinnedAddress) {
    return {
      pinnedAddress: validatedUrlInfo.pinnedAddress,
      allAddresses: [validatedUrlInfo.pinnedAddress],
    };
  }

  let records;
  try {
    records = await dnsLookup(validatedUrlInfo.hostname, { all: true, verbatim: true });
  } catch {
    throw new SsrfGuardError(
      SSRF_ERROR_CODES.DNS_LOOKUP_FAILED,
      'No se pudo resolver el dominio del recurso externo.'
    );
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new SsrfGuardError(
      SSRF_ERROR_CODES.DNS_LOOKUP_FAILED,
      'La resolución DNS no devolvió direcciones válidas.'
    );
  }

  const validatedAddresses = [];
  for (const record of records) {
    const addr = record && typeof record.address === 'string' ? record.address : '';
    const classification = classifyIpAddress(addr);
    if (!classification.isPublic) {
      throw new SsrfGuardError(
        SSRF_ERROR_CODES.SSRF_BLOCKED,
        'La resolución DNS devolvió una dirección no pública bloqueada por SSRF.'
      );
    }
    validatedAddresses.push({
      address: classification.normalizedIp,
      family: classification.family,
    });
  }

  return {
    pinnedAddress: validatedAddresses[0],
    allAddresses: validatedAddresses,
  };
}

/**
 * Crea una función `lookup` para `https.request` que fija la IP ya validada,
 * evitando cualquier segunda consulta DNS a nivel de socket (defensa contra DNS rebinding).
 */
function createPinnedLookup(pinnedAddress) {
  return function pinnedLookup(_hostname, options, callback) {
    const cb = typeof options === 'function' ? options : callback;
    const opts = typeof options === 'function' ? {} : options || {};
    if (opts.all) {
      process.nextTick(() => cb(null, [{ address: pinnedAddress.address, family: pinnedAddress.family }]));
      return;
    }
    process.nextTick(() => cb(null, pinnedAddress.address, pinnedAddress.family));
  };
}

// ── Descarga segura por streaming con control manual de redirecciones ────────

function executeSinglePinnedRequest({
  parsedUrl,
  pinnedAddress,
  method = 'GET',
  headers = {},
  maxBytes = DEFAULT_MAX_BYTES,
  signal,
  requestFn = https.request,
}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(signal.reason instanceof SsrfGuardError
        ? signal.reason
        : new SsrfGuardError(SSRF_ERROR_CODES.ABORTED, 'La solicitud externa fue cancelada.'));
      return;
    }

    let settled = false;
    let activeRes = null;

    function finishResolve(value) {
      if (settled) return;
      settled = true;
      cleanupAbortListener();
      resolve(value);
    }

    function finishReject(err) {
      if (settled) return;
      settled = true;
      cleanupAbortListener();
      reject(err);
    }

    const requestOptions = {
      protocol: 'https:',
      hostname: parsedUrl.hostname,
      port: 443,
      path: `${parsedUrl.pathname || '/'}${parsedUrl.search || ''}`,
      method,
      headers: {
        'User-Agent': 'ClawSET-ExternalFetcher/1.0',
        Accept: '*/*',
        ...headers,
      },
      // Mantiene verificación TLS/SNI contra el hostname real mientras conecta a la IP validada
      servername: net.isIP(stripBrackets(parsedUrl.hostname)) === 0 ? parsedUrl.hostname : undefined,
      lookup: createPinnedLookup(pinnedAddress),
      // No reutilizar sockets compartidos sin pinning explícito
      agent: false,
    };

    const req = requestFn(requestOptions, (res) => {
      activeRes = res;
      const statusCode = Number(res.statusCode || 0);
      const resHeaders = res.headers || {};

      // Redirección: no descargar cuerpo, cerrar stream y devolver ubicación al controlador manual
      if (REDIRECT_STATUS_CODES.has(statusCode)) {
        res.destroy();
        finishResolve({
          redirect: true,
          statusCode,
          location: typeof resHeaders.location === 'string' ? resHeaders.location : null,
          headers: resHeaders,
          pinnedAddress,
        });
        return;
      }

      if (statusCode < 200 || statusCode >= 300) {
        res.destroy();
        finishReject(
          new SsrfGuardError(
            SSRF_ERROR_CODES.HTTP_STATUS_ERROR,
            `El servidor externo respondió con un estado HTTP no exitoso (${statusCode}).`,
            { httpStatus: statusCode }
          )
        );
        return;
      }

      // Verificar Content-Length preliminar (sin confiar únicamente en él)
      if (resHeaders['content-length'] !== undefined) {
        const declaredLength = Number(resHeaders['content-length']);
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
          res.destroy();
          req.destroy();
          finishReject(
            new SsrfGuardError(
              SSRF_ERROR_CODES.SIZE_EXCEEDED,
              `El recurso externo excede el límite máximo de ${maxBytes} bytes.`
            )
          );
          return;
        }
      }

      const chunks = [];
      let totalBytes = 0;

      res.on('data', (chunk) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > maxBytes) {
          res.destroy();
          req.destroy();
          finishReject(
            new SsrfGuardError(
              SSRF_ERROR_CODES.SIZE_EXCEEDED,
              `La descarga excedió el límite máximo de ${maxBytes} bytes durante el streaming.`
            )
          );
          return;
        }
        chunks.push(buf);
      });

      res.on('end', () => {
        if (settled) return;
        finishResolve({
          redirect: false,
          statusCode,
          headers: resHeaders,
          body: Buffer.concat(chunks, totalBytes),
          bytesRead: totalBytes,
          pinnedAddress,
        });
      });

      res.on('error', () => {
        if (settled) return;
        finishReject(
          new SsrfGuardError(
            SSRF_ERROR_CODES.CONNECTION_ERROR,
            'Error de red mientras se recibía el recurso externo.'
          )
        );
      });
    });

    function onAbort() {
      const reason = signal?.reason;
      const abortErr =
        reason instanceof SsrfGuardError
          ? reason
          : new SsrfGuardError(SSRF_ERROR_CODES.ABORTED, 'La descarga externa fue cancelada.');
      if (activeRes) {
        activeRes.destroy();
      }
      req.destroy();
      finishReject(abortErr);
    }

    function cleanupAbortListener() {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    req.on('error', () => {
      if (settled) return;
      finishReject(
        new SsrfGuardError(
          SSRF_ERROR_CODES.CONNECTION_ERROR,
          'No se pudo establecer conexión segura con el recurso externo.'
        )
      );
    });

    req.end();
  });
}

/**
 * Descarga segura de un recurso externo aplicando validación de URL, validación DNS completa,
 * DNS pinning anti-rebinding, control manual de redirecciones (máx. 2), timeout estricto,
 * cancelación por AbortSignal y límite real de bytes en streaming (máx. 5 MB).
 */
async function safeFetchExternalResource(rawUrl, options = {}) {
  const timeoutMs =
    Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  const maxBytes =
    Number.isInteger(options.maxBytes) && options.maxBytes > 0 && options.maxBytes <= DEFAULT_MAX_BYTES
      ? options.maxBytes
      : DEFAULT_MAX_BYTES;
  const maxRedirects =
    Number.isInteger(options.maxRedirects) && options.maxRedirects >= 0 && options.maxRedirects <= DEFAULT_MAX_REDIRECTS
      ? options.maxRedirects
      : DEFAULT_MAX_REDIRECTS;
  const method = options.method || 'GET';
  const headers = options.headers || {};
  const dnsLookup = options.dnsLookup || dns.promises.lookup;
  const requestFn = options.requestFn || https.request;
  const externalSignal = options.signal || null;

  const controller = new AbortController();
  let timeoutId = null;

  function onExternalAbort() {
    controller.abort(
      new SsrfGuardError(SSRF_ERROR_CODES.ABORTED, 'La descarga externa fue cancelada por el solicitante.')
    );
  }

  if (externalSignal) {
    if (externalSignal.aborted) {
      throw new SsrfGuardError(
        SSRF_ERROR_CODES.ABORTED,
        'La descarga externa fue cancelada antes de iniciar.'
      );
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  timeoutId = setTimeout(() => {
    controller.abort(
      new SsrfGuardError(
        SSRF_ERROR_CODES.TIMEOUT,
        `Tiempo de espera excedido (${timeoutMs} ms) al consultar el recurso externo.`
      )
    );
  }, timeoutMs);

  try {
    let currentRawUrl = rawUrl;
    const visitedUrls = new Set();
    let redirectsFollowed = 0;

    while (true) {
      const validated = validateExternalUrl(currentRawUrl);
      const canonicalHref = validated.url.href;

      if (visitedUrls.has(canonicalHref)) {
        throw new SsrfGuardError(
          SSRF_ERROR_CODES.REDIRECT_LOOP,
          'Se detectó un ciclo de redirecciones en el destino externo.'
        );
      }
      visitedUrls.add(canonicalHref);

      const { pinnedAddress } = await resolveAndValidateHost(validated, { dnsLookup });

      const response = await executeSinglePinnedRequest({
        parsedUrl: validated.url,
        pinnedAddress,
        method,
        headers,
        maxBytes,
        signal: controller.signal,
        requestFn,
      });

      if (!response.redirect) {
        return {
          statusCode: response.statusCode,
          headers: response.headers,
          body: response.body,
          bytesRead: response.bytesRead,
          finalUrl: canonicalHref,
          redirectsFollowed,
          pinnedAddress: response.pinnedAddress,
        };
      }

      if (redirectsFollowed >= maxRedirects) {
        throw new SsrfGuardError(
          SSRF_ERROR_CODES.TOO_MANY_REDIRECTS,
          `Se superó el máximo permitido de ${maxRedirects} redirecciones.`
        );
      }

      if (!response.location) {
        throw new SsrfGuardError(
          SSRF_ERROR_CODES.HTTP_STATUS_ERROR,
          'La respuesta de redirección no incluye cabecera Location.',
          { httpStatus: response.statusCode }
        );
      }

      let nextUrl;
      try {
        nextUrl = new URL(response.location, validated.url);
      } catch {
        throw new SsrfGuardError(
          SSRF_ERROR_CODES.INVALID_URL,
          'La URL de destino de la redirección es inválida.'
        );
      }

      currentRawUrl = nextUrl.href;
      redirectsFollowed += 1;
    }
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_REDIRECTS,
  BLOCKED_IPV4_CIDRS,
  SSRF_ERROR_CODES,
  SsrfGuardError,
  toSafeExternalAppError,
  classifyIpAddress,
  isPublicIp,
  validateExternalUrl,
  resolveAndValidateHost,
  createPinnedLookup,
  safeFetchExternalResource,
};
