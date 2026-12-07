// NAT-PMP (RFC 6886), a reserva quando o roteador não fala UPnP. Só fala com o gateway da LAN (UDP 5351). Node não
// informa o gateway padrão, então os candidatos são o roteador achado pelo SSDP (se houver) e o ".1" de cada rede
// IPv4 privada desta máquina. Parsers puros, testados com respostas gravadas.
import { createSocket } from 'node:dgram';
import { isPrivateIpv4 } from './invite';

export const NATPMP_PORT = 5351;

export function externalRequest(): Buffer {
  return Buffer.from([0, 0]);
}

/** Pedido de mapeamento TCP (op 2). lifetime 0 = remover. */
export function mapRequest(internalPort: number, externalPort: number, lifetimeSec: number): Buffer {
  const b = Buffer.alloc(12);
  b[0] = 0;
  b[1] = 2;
  b.writeUInt16BE(internalPort, 4);
  b.writeUInt16BE(externalPort, 6);
  b.writeUInt32BE(lifetimeSec, 8);
  return b;
}

export type NatPmpExternal = { ok: true; ip: string } | { ok: false; result: number };
export type NatPmpMap = { ok: true; internalPort: number; externalPort: number; lifetime: number } | { ok: false; result: number };

/** Resposta do op 0 (12 bytes). null se não for uma resposta NAT-PMP. */
export function parseExternalResponse(b: Buffer): NatPmpExternal | null {
  if (b.length < 8 || b[0] !== 0 || b[1] !== 128) return null;
  const result = b.readUInt16BE(2);
  if (result !== 0) return { ok: false, result };
  if (b.length < 12) return null;
  return { ok: true, ip: `${b[8]}.${b[9]}.${b[10]}.${b[11]}` };
}

/** Resposta do op 2 (16 bytes). null se não for uma resposta NAT-PMP de mapeamento TCP. */
export function parseMapResponse(b: Buffer): NatPmpMap | null {
  if (b.length < 8 || b[0] !== 0 || b[1] !== 130) return null;
  const result = b.readUInt16BE(2);
  if (result !== 0) return { ok: false, result };
  if (b.length < 16) return null;
  return { ok: true, internalPort: b.readUInt16BE(8), externalPort: b.readUInt16BE(10), lifetime: b.readUInt32BE(12) };
}

/** Os ".1" das redes IPv4 privadas desta máquina (sem repetir). */
export function gatewayGuesses(lan: readonly string[]): string[] {
  const out: string[] = [];
  for (const ip of lan) {
    const p = ip.split('.');
    if (p.length !== 4 || !isPrivateIpv4(ip) || p[0] === '127' || (p[0] === '100' && Number(p[1]) >= 64 && Number(p[1]) <= 127)) continue;
    const g = `${p[0]}.${p[1]}.${p[2]}.1`;
    if (g !== ip && !out.includes(g)) out.push(g);
  }
  return out;
}

/** Manda `req` ao gateway e espera uma resposta que `parse` aceite (3 tentativas, 250 ms dobrando). */
function ask<T>(gateway: string, req: Buffer, parse: (b: Buffer) => T | null): Promise<T | undefined> {
  return new Promise((resolve) => {
    const sock = createSocket('udp4');
    let done = false;
    let wait = 250;
    let tries = 0;
    let timer: NodeJS.Timeout | undefined;
    const finish = (v: T | undefined) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try {
        sock.close();
      } catch {
        // já fechado
      }
      resolve(v);
    };
    const send = () => {
      if (tries++ >= 3) return finish(undefined);
      sock.send(req, NATPMP_PORT, gateway, () => {});
      timer = setTimeout(send, wait);
      wait *= 2;
    };
    sock.on('error', () => finish(undefined));
    sock.on('message', (msg, rinfo) => {
      if (rinfo.address !== gateway) return;
      const r = parse(msg);
      if (r) finish(r);
    });
    sock.bind(0, send);
  });
}

export type NatPmpResult = { ok: true; gateway: string; externalIp?: string; lifetime: number } | { ok: false; error: string };

export async function natpmpMap(gateways: readonly string[], port: number, lifetimeSec: number): Promise<NatPmpResult> {
  for (const gw of gateways) {
    const m = await ask(gw, mapRequest(port, port, lifetimeSec), parseMapResponse);
    if (!m) continue;
    if (!m.ok) return { ok: false, error: `natpmp ${m.result}` };
    if (m.externalPort !== port) {
      // O roteador deu outra porta externa: os colegas não saberiam qual usar. Desfaz e desiste.
      await ask(gw, mapRequest(port, m.externalPort, 0), parseMapResponse);
      return { ok: false, error: 'natpmp_port' };
    }
    const ext = await ask(gw, externalRequest(), parseExternalResponse);
    return { ok: true, gateway: gw, externalIp: ext?.ok ? ext.ip : undefined, lifetime: m.lifetime };
  }
  return { ok: false, error: 'no_natpmp' };
}

export async function natpmpUnmap(gateway: string, port: number): Promise<void> {
  await ask(gateway, mapRequest(port, 0, 0), parseMapResponse);
}
