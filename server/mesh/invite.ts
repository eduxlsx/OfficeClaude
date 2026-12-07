// Código de convite da rede online (OC1-...) e endpoints "ip:porta". O código leva a versão do formato, o segredo da
// rede (32 bytes) e até MESH_LIMITS.codeEndpoints endpoints de membros, mais 2 bytes de conferência (sha256) para
// pegar erro de digitação. Base32 (RFC 4648, sem "="), maiúsculas; espaços, quebras de linha e hífens colados no meio
// são ignorados na leitura. O código é um segredo: quem o tem entra na rede. Nunca vai para log.
//
// Só IPs literais (IPv4 ou IPv6) entram como endpoint: nada de nomes (sem DNS, sem servidor de terceiros).
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { MESH_CODE_PREFIX, MESH_LIMITS } from '../../shared/network/mesh';

export const SECRET_BYTES = 32;
const FORMAT_VERSION = 1;
const CHECK_BYTES = 2;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export interface Endpoint {
  host: string;
  port: number;
}

export interface Invite {
  secret: Buffer;
  endpoints: Endpoint[];
}

export function base32Encode(buf: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer | null {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of text.toUpperCase()) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) return null;
    value = ((value << 5) | i) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** IPv6 em 16 bytes (aceita "::" e IPv4 embutido no fim). null se não for IPv6 válido. */
export function ipv6Bytes(ip: string): Buffer | null {
  if (isIP(ip) !== 6) return null;
  let s = ip.toLowerCase();
  const pct = s.indexOf('%');
  if (pct >= 0) return null;
  const tail: number[] = [];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    for (const p of v4[1].split('.')) tail.push(Number(p));
    s = s.slice(0, -v4[1].length) + '0:0';
  }
  const [head, rest] = s.split('::') as [string, string | undefined];
  const hs = head ? head.split(':') : [];
  const rs = rest !== undefined && rest ? rest.split(':') : [];
  const missing = 8 - hs.length - rs.length;
  if (rest === undefined && missing !== 0) return null;
  const groups = [...hs, ...Array(rest === undefined ? 0 : missing).fill('0'), ...rs];
  if (groups.length !== 8) return null;
  const out = Buffer.alloc(16);
  groups.forEach((g, i) => out.writeUInt16BE(parseInt(g || '0', 16), i * 2));
  if (tail.length) Buffer.from(tail).copy(out, 12);
  return out;
}

/** 16 bytes -> IPv6 na forma curta (maior sequência de zeros vira "::"). */
export function ipv6String(b: Uint8Array): string {
  const g: number[] = [];
  for (let i = 0; i < 16; i += 2) g.push((b[i] << 8) | b[i + 1]);
  let bestAt = -1;
  let bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (g[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen && j - i > 1) {
      bestAt = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = g.map((x) => x.toString(16));
  if (bestAt < 0) return hex.join(':');
  return `${hex.slice(0, bestAt).join(':')}::${hex.slice(bestAt + bestLen).join(':')}`;
}

/** Host normalizado (IPv4 como está; IPv6 na forma curta, minúsculo; IPv4 mapeado em IPv6 vira IPv4). */
export function normalizeHost(host: string): string | null {
  const h = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  const fam = isIP(h);
  if (fam === 4) return h;
  if (fam !== 6) return null;
  const b = ipv6Bytes(h);
  if (!b) return null;
  if (b.subarray(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff) return `${b[12]}.${b[13]}.${b[14]}.${b[15]}`;
  return ipv6String(b);
}

/** "ip:porta" ou "[ipv6]:porta". */
export function formatEndpoint(e: Endpoint): string {
  return e.host.includes(':') ? `[${e.host}]:${e.port}` : `${e.host}:${e.port}`;
}

/** "ip:porta" / "[ipv6]:porta" -> Endpoint normalizado; null se não for IP literal com porta 1..65535. */
export function parseEndpoint(raw: unknown): Endpoint | null {
  if (typeof raw !== 'string' || raw.length > 64) return null;
  const m = /^\[([0-9a-fA-F:.]+)\]:(\d{1,5})$/.exec(raw) ?? /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(raw);
  if (!m) return null;
  const host = normalizeHost(m[1]);
  const port = Number(m[2]);
  if (!host || !Number.isInteger(port) || port <= 0 || port >= 65536) return null;
  return { host, port };
}

function check(body: Buffer): Buffer {
  return createHash('sha256').update('oc-mesh-code').update(body).digest().subarray(0, CHECK_BYTES);
}

/** Monta o código. Endpoints sem IP literal válido são pulados; no máximo MESH_LIMITS.codeEndpoints. */
export function encodeInvite(inv: Invite): string {
  if (inv.secret.length !== SECRET_BYTES) throw new Error('secret');
  const parts: Buffer[] = [Buffer.from([FORMAT_VERSION]), inv.secret];
  const eps: Buffer[] = [];
  for (const e of inv.endpoints) {
    if (eps.length >= MESH_LIMITS.codeEndpoints) break;
    const host = normalizeHost(e.host);
    if (!host || !Number.isInteger(e.port) || e.port <= 0 || e.port >= 65536) continue;
    const port = Buffer.alloc(2);
    port.writeUInt16BE(e.port);
    if (isIP(host) === 4) eps.push(Buffer.concat([Buffer.from([4]), Buffer.from(host.split('.').map(Number)), port]));
    else eps.push(Buffer.concat([Buffer.from([6]), ipv6Bytes(host)!, port]));
  }
  parts.push(Buffer.from([eps.length]), ...eps);
  const body = Buffer.concat(parts);
  return MESH_CODE_PREFIX + base32Encode(Buffer.concat([body, check(body)]));
}

/** Lê o código colado pela pessoa. null = formato, versão ou conferência errados. */
export function decodeInvite(raw: unknown): Invite | null {
  if (typeof raw !== 'string' || raw.length > 400) return null;
  const compact = raw.replace(/[\s-]/g, '').toUpperCase();
  const prefix = MESH_CODE_PREFIX.replace('-', '');
  if (!compact.startsWith(prefix)) return null;
  const bytes = base32Decode(compact.slice(prefix.length));
  if (!bytes || bytes.length < 1 + SECRET_BYTES + 1 + CHECK_BYTES) return null;
  const body = bytes.subarray(0, bytes.length - CHECK_BYTES);
  if (!check(body).equals(bytes.subarray(bytes.length - CHECK_BYTES))) return null;
  if (body[0] !== FORMAT_VERSION) return null;
  const secret = Buffer.from(body.subarray(1, 1 + SECRET_BYTES));
  let at = 1 + SECRET_BYTES;
  const n = body[at++];
  if (n > MESH_LIMITS.codeEndpoints) return null;
  const endpoints: Endpoint[] = [];
  for (let i = 0; i < n; i++) {
    const fam = body[at++];
    const len = fam === 4 ? 4 : fam === 6 ? 16 : -1;
    if (len < 0 || at + len + 2 > body.length) return null;
    const addr = body.subarray(at, at + len);
    at += len;
    const port = body.readUInt16BE(at);
    at += 2;
    if (port === 0) return null;
    endpoints.push({ host: fam === 4 ? [...addr].join('.') : ipv6String(addr), port });
  }
  if (at !== body.length) return null;
  return { secret, endpoints };
}

/** IPv4 privado, loopback, link-local ou CGNAT (100.64/10): não serve como "IP público". */
export function isPrivateIpv4(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return true;
  const [a, b] = p;
  return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

/** IPv6 global unicast (2000::/3), fora de documentação (2001:db8::/32). */
export function isGlobalIpv6(ip: string): boolean {
  const b = ipv6Bytes(ip);
  if (!b) return false;
  if ((b[0] & 0xe0) !== 0x20) return false;
  return !(b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8);
}

/** O endereço veio de fora da rede local (IPv4 público ou IPv6 global)? */
export function isPublicAddress(ip: string): boolean {
  const h = normalizeHost(ip);
  if (!h) return false;
  return isIP(h) === 4 ? !isPrivateIpv4(h) : isGlobalIpv6(h);
}
