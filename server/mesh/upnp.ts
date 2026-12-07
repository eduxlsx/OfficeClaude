// UPnP-IGD: pede ao PRÓPRIO roteador para abrir a porta da rede online. Só fala com o roteador da LAN:
//   1. SSDP (UDP multicast 239.255.255.250:1900) procura um InternetGatewayDevice;
//   2. a resposta só vale se o LOCATION for http:// num IPv4 privado IGUAL ao IP de quem respondeu (nada de seguir
//      um endereço da internet nem de outro aparelho);
//   3. lê a descrição XML do roteador e acha o serviço WANIPConnection (2 ou 1) ou WANPPPConnection;
//   4. SOAP GetExternalIPAddress e AddPortMapping (TCP, porta externa = interna); DeletePortMapping ao sair.
// Os parsers são puros (testados com respostas gravadas de roteadores, upnp.test.ts). Nada aqui lança para fora:
// erros viram `{ ok: false, error }`.
import { createSocket } from 'node:dgram';
import { request } from 'node:http';
import { isIP } from 'node:net';
import { isPrivateIpv4 } from './invite';

export const SSDP_ADDRESS = '239.255.255.250';
export const SSDP_PORT = 1900;
const IGD_TYPES = ['urn:schemas-upnp-org:device:InternetGatewayDevice:2', 'urn:schemas-upnp-org:device:InternetGatewayDevice:1'];
/** Serviços que sabem mapear porta, na ordem de preferência. */
export const WAN_SERVICES = ['urn:schemas-upnp-org:service:WANIPConnection:2', 'urn:schemas-upnp-org:service:WANIPConnection:1', 'urn:schemas-upnp-org:service:WANPPPConnection:1'];
const MAX_XML = 64 * 1024;
export const MAPPING_DESCRIPTION = 'OfficeClaude';

export interface SsdpResponse {
  location: string;
  st: string;
}

export function ssdpSearch(st: string): string {
  return `M-SEARCH * HTTP/1.1\r\nHOST: ${SSDP_ADDRESS}:${SSDP_PORT}\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`;
}

/** Resposta de SSDP (texto do datagrama). null se não for um 200 com LOCATION. */
export function parseSsdpResponse(text: string): SsdpResponse | null {
  const lines = text.split(/\r?\n/);
  if (!/^HTTP\/1\.[01] 200\b/i.test(lines[0] ?? '')) return null;
  const headers = new Map<string, string>();
  for (const line of lines.slice(1)) {
    const i = line.indexOf(':');
    if (i > 0) headers.set(line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim());
  }
  const location = headers.get('location');
  if (!location) return null;
  return { location, st: headers.get('st') ?? '' };
}

/** O LOCATION aponta para o próprio aparelho que respondeu, num IPv4 privado, por http? */
export function isRouterLocation(location: string, fromIp: string): boolean {
  try {
    const u = new URL(location);
    return u.protocol === 'http:' && isIP(u.hostname) === 4 && isPrivateIpv4(u.hostname) && u.hostname === fromIp && !u.username && !u.password;
  } catch {
    return false;
  }
}

const decodeXml = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();

/** Conteúdo da primeira tag `name` (com ou sem prefixo de namespace), sem as entidades. */
export function xmlTag(xml: string, name: string): string | undefined {
  const m = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?${name}>`, 'i').exec(xml);
  return m ? decodeXml(m[1]) : undefined;
}

export interface IgdService {
  serviceType: string;
  controlUrl: string;
}

/**
 * Descrição XML do roteador -> o melhor serviço de mapeamento. O controlURL é resolvido contra URLBase (ou o
 * LOCATION) e precisa continuar no mesmo host e porta do LOCATION.
 */
export function parseIgdDescription(xml: string, location: string): IgdService | null {
  let base: URL;
  try {
    base = new URL(location);
  } catch {
    return null;
  }
  const urlBase = xmlTag(xml, 'URLBase');
  let resolveFrom = base;
  if (urlBase) {
    try {
      const u = new URL(urlBase);
      if (u.host === base.host) resolveFrom = u;
    } catch {
      // URLBase quebrado: fica o LOCATION.
    }
  }
  const found: IgdService[] = [];
  for (const m of xml.matchAll(/<service>([\s\S]*?)<\/service>/gi)) {
    const type = xmlTag(m[1], 'serviceType');
    const control = xmlTag(m[1], 'controlURL');
    if (!type || !control || !WAN_SERVICES.includes(type)) continue;
    try {
      const u = new URL(control, resolveFrom);
      if (u.protocol !== 'http:' || u.host !== base.host) continue;
      found.push({ serviceType: type, controlUrl: u.toString() });
    } catch {
      continue;
    }
  }
  found.sort((a, b) => WAN_SERVICES.indexOf(a.serviceType) - WAN_SERVICES.indexOf(b.serviceType));
  return found[0] ?? null;
}

const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function soapEnvelope(serviceType: string, action: string, args: ReadonlyArray<[string, string | number]>): string {
  const body = args.map(([k, v]) => `<${k}>${escapeXml(String(v))}</${k}>`).join('');
  return (
    '<?xml version="1.0"?>\r\n' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="${escapeXml(serviceType)}">${body}</u:${action}></s:Body></s:Envelope>\r\n`
  );
}

/** Código de erro UPnP de uma falha SOAP (ex.: 718 = conflito, 725 = só lease permanente). */
export function parseSoapFault(xml: string): number | undefined {
  const code = xmlTag(xml, 'errorCode');
  const n = code === undefined ? NaN : Number(code);
  return Number.isInteger(n) ? n : undefined;
}

/** IP externo da resposta de GetExternalIPAddress (só IPv4 válido). */
export function parseExternalIp(xml: string): string | undefined {
  const ip = xmlTag(xml, 'NewExternalIPAddress');
  return ip && isIP(ip) === 4 ? ip : undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Rede (só com o roteador)
// ---------------------------------------------------------------------------------------------------------------

export interface HttpResult {
  status: number;
  body: string;
}

/** HTTP simples com timeout e limite de bytes (node:http). */
export function httpText(url: string, opts: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number } = {}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: opts.method ?? 'GET', headers: { Connection: 'close', ...(opts.headers ?? {}) }, timeout: opts.timeoutMs ?? 3_000 }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_XML) {
          req.destroy(new Error('too_large'));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

/** Procura o roteador por SSDP. Devolve o LOCATION e o IP do roteador, ou undefined depois de `timeoutMs`. */
export function discoverGateway(timeoutMs = 2_500): Promise<{ location: string; ip: string } | undefined> {
  return new Promise((resolve) => {
    const sock = createSocket({ type: 'udp4', reuseAddr: true });
    let done = false;
    const finish = (v: { location: string; ip: string } | undefined) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        sock.close();
      } catch {
        // já fechado
      }
      resolve(v);
    };
    const timer = setTimeout(() => finish(undefined), timeoutMs);
    sock.on('error', () => finish(undefined));
    sock.on('message', (msg, rinfo) => {
      const r = parseSsdpResponse(msg.toString('utf8', 0, Math.min(msg.length, 4096)));
      if (r && isRouterLocation(r.location, rinfo.address)) finish({ location: r.location, ip: rinfo.address });
    });
    sock.bind(0, () => {
      for (const st of IGD_TYPES) {
        const m = Buffer.from(ssdpSearch(st));
        sock.send(m, SSDP_PORT, SSDP_ADDRESS, () => {});
      }
    });
  });
}

/** O IP local usado para falar com `routerIp` (o "cliente interno" do mapeamento). Não manda pacote nenhum. */
export function localIpToward(routerIp: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const sock = createSocket('udp4');
    sock.on('error', () => {
      sock.close();
      resolve(undefined);
    });
    sock.connect(SSDP_PORT, routerIp, () => {
      const a = sock.address().address;
      sock.close();
      resolve(a);
    });
  });
}

async function soap(svc: IgdService, action: string, args: ReadonlyArray<[string, string | number]>): Promise<HttpResult> {
  return httpText(svc.controlUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${svc.serviceType}#${action}"` },
    body: soapEnvelope(svc.serviceType, action, args),
  });
}

export type UpnpResult = { ok: true; externalIp?: string; service: IgdService; routerIp: string } | { ok: false; error: string; routerIp?: string };

/** Mapeia `port` (TCP) no roteador para este computador. `leaseSec` 0 = permanente (alguns roteadores só aceitam esse). */
export async function upnpMap(port: number, leaseSec: number, timeoutMs = 2_500): Promise<UpnpResult> {
  const gw = await discoverGateway(timeoutMs);
  if (!gw) return { ok: false, error: 'no_igd' };
  try {
    const desc = await httpText(gw.location);
    if (desc.status !== 200) return { ok: false, error: `HTTP ${desc.status}`, routerIp: gw.ip };
    const svc = parseIgdDescription(desc.body, gw.location);
    if (!svc) return { ok: false, error: 'no_wan_service', routerIp: gw.ip };
    const internal = await localIpToward(gw.ip);
    if (!internal) return { ok: false, error: 'no_local_ip', routerIp: gw.ip };
    const ext = await soap(svc, 'GetExternalIPAddress', []);
    const externalIp = ext.status === 200 ? parseExternalIp(ext.body) : undefined;
    const add = (lease: number) =>
      soap(svc, 'AddPortMapping', [
        ['NewRemoteHost', ''],
        ['NewExternalPort', port],
        ['NewProtocol', 'TCP'],
        ['NewInternalPort', port],
        ['NewInternalClient', internal],
        ['NewEnabled', 1],
        ['NewPortMappingDescription', MAPPING_DESCRIPTION],
        ['NewLeaseDuration', lease],
      ]);
    let r = await add(leaseSec);
    if (r.status !== 200 && parseSoapFault(r.body) === 725 && leaseSec !== 0) r = await add(0);
    if (r.status !== 200) {
      const fault = parseSoapFault(r.body);
      return { ok: false, error: fault ? `fault ${fault}` : `HTTP ${r.status}`, routerIp: gw.ip };
    }
    return { ok: true, externalIp, service: svc, routerIp: gw.ip };
  } catch (err) {
    return { ok: false, error: (err as Error).message?.slice(0, 40) || 'error', routerIp: gw.ip };
  }
}

export async function upnpUnmap(svc: IgdService, port: number): Promise<void> {
  try {
    await soap(svc, 'DeletePortMapping', [
      ['NewRemoteHost', ''],
      ['NewExternalPort', port],
      ['NewProtocol', 'TCP'],
    ]);
  } catch {
    // O lease expira sozinho.
  }
}
