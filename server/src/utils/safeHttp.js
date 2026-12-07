const http = require('http');
const https = require('https');
const dns = require('dns').promises;
const net = require('net');
const axios = require('axios');

function sanitizeHttpUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function unwrapIpv4Mapped(ip) {
  const lower = String(ip || '').toLowerCase();
  if (lower.startsWith('::ffff:')) {
    const tail = lower.slice(7);
    if (net.isIPv4(tail)) return tail;
    // Handle hex-encoded ::ffff:7f00:0001
    const match = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (match) {
      const hi = parseInt(match[1], 16);
      const lo = parseInt(match[2], 16);
      return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
    }
  }
  return lower;
}

function isPrivateIp(rawIp) {
  if (!rawIp) return true;
  const ip = unwrapIpv4Mapped(rawIp);

  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some(n => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0) return true;                          // 0.0.0.0/8
    if (a === 10) return true;                         // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
    if (a === 127) return true;                        // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true;           // 169.254.0.0/16 link-local / metadata
    if (a === 172 && b >= 16 && b <= 31) return true;  // 172.16.0.0/12
    if (a === 192 && b === 168) return true;           // 192.168.0.0/16
    if (a >= 224) return true;                         // multicast & reserved
    return false;
  }

  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    // fc00::/7 unique local (fc.. or fd..)
    if (/^f[cd][0-9a-f]{2}:/i.test(ip) || /^f[cd][0-9a-f]{2}$/i.test(ip)) return true;
    // fe80::/10 link-local (fe80..febf)
    if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true;
    // ff00::/8 multicast
    if (/^ff[0-9a-f]{2}:/i.test(ip)) return true;
    return false;
  }

  return true;
}

async function validateSafeUrl(rawUrl) {
  const safeHref = sanitizeHttpUrl(rawUrl);
  if (!safeHref) {
    throw new Error('Only valid http/https URLs without credentials are allowed');
  }
  const parsed = new URL(safeHref);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');

  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw new Error('URL resolves to a private/internal IP address');
    }
    return { url: safeHref, address: host, family: net.isIPv6(host) ? 6 : 4 };
  }

  let records;
  try {
    records = await dns.lookup(host, { all: true });
  } catch {
    throw new Error('Could not resolve hostname');
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('Could not resolve hostname');
  }

  for (const rec of records) {
    if (isPrivateIp(rec.address)) {
      throw new Error('URL resolves to a private/internal IP address');
    }
  }

  // Prefer IPv4 record when available to avoid Windows/Node IPv6 ENETUNREACH
  const chosen = records.find(r => r.family === 4) || records[0];
  return { url: safeHref, address: chosen.address, family: chosen.family };
}

function createPinnedAgents(pinnedAddress, pinnedFamily) {
  const lookup = (_hostname, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb;
    if (typeof opts === 'object' && opts?.all) {
      return callback(null, [{ address: pinnedAddress, family: pinnedFamily }]);
    }
    return callback(null, pinnedAddress, pinnedFamily);
  };
  return {
    httpAgent: new http.Agent({ lookup }),
    httpsAgent: new https.Agent({ lookup }),
  };
}

/**
 * SSRF-safe HTTP GET that validates DNS/IP on the initial URL and every redirect hop.
 */
async function safeGet(rawUrl, {
  timeout = 10000,
  maxRedirects = 5,
  maxContentLength = 1000000,
  maxBodyLength = 1000000,
  headers = {},
  validateStatus = (s) => s >= 200 && s < 300,
} = {}) {
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const { url, address, family } = await validateSafeUrl(currentUrl);
    const { httpAgent, httpsAgent } = createPinnedAgents(address, family);

    const res = await axios.get(url, {
      timeout,
      maxRedirects: 0,
      maxContentLength,
      maxBodyLength,
      headers,
      httpAgent,
      httpsAgent,
      validateStatus: () => true,
    });

    if (res.status >= 300 && res.status < 400 && res.headers?.location) {
      if (hop === maxRedirects) {
        throw new Error('Too many redirects');
      }
      currentUrl = new URL(res.headers.location, url).href;
      continue;
    }

    if (!validateStatus(res.status)) {
      const err = new Error(`Request failed with status code ${res.status}`);
      err.response = res;
      throw err;
    }

    return res;
  }

  throw new Error('Too many redirects');
}

module.exports = {
  sanitizeHttpUrl,
  isPrivateIp,
  validateSafeUrl,
  safeGet,
};
