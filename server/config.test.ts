// Configuração da fonte do OpenCode (parseOpenCodeConfig): ligada só com a URL, senha por arquivo ou variável.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, parseNetworkConfig, parseOpenCodeConfig, parsePeerAddress } from './config';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function passwordFile(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'officeclaude-oc-'));
  dirs.push(dir);
  const file = join(dir, 'server-password');
  writeFileSync(file, content);
  return file;
}

describe('parseOpenCodeConfig', () => {
  it('fica desligada sem OFFICECLAUDE_OPENCODE_URL (e sem aviso)', () => {
    expect(parseOpenCodeConfig({})).toEqual({});
    expect(parseOpenCodeConfig({ OFFICECLAUDE_OPENCODE_URL: '   ' })).toEqual({});
  });

  it('liga com a origem da URL, sem barra no fim', () => {
    expect(parseOpenCodeConfig({ OFFICECLAUDE_OPENCODE_URL: 'http://127.0.0.1:4096/' })).toEqual({ config: { url: 'http://127.0.0.1:4096' } });
  });

  it('lê a senha do arquivo (sem espaços nas pontas)', () => {
    const file = passwordFile('segredo-de-teste\n');
    const r = parseOpenCodeConfig({ OFFICECLAUDE_OPENCODE_URL: 'http://127.0.0.1:4096', OFFICECLAUDE_OPENCODE_PASSWORD_FILE: file });
    expect(r).toEqual({ config: { url: 'http://127.0.0.1:4096', password: 'segredo-de-teste' } });
  });

  it('usa a variável quando não há arquivo, e o arquivo tem prioridade sobre ela', () => {
    const base = { OFFICECLAUDE_OPENCODE_URL: 'http://127.0.0.1:4096' };
    expect(parseOpenCodeConfig({ ...base, OFFICECLAUDE_OPENCODE_PASSWORD: ' pela-variavel ' })).toEqual({ config: { url: 'http://127.0.0.1:4096', password: 'pela-variavel' } });
    const file = passwordFile('pelo-arquivo');
    expect(parseOpenCodeConfig({ ...base, OFFICECLAUDE_OPENCODE_PASSWORD: 'pela-variavel', OFFICECLAUDE_OPENCODE_PASSWORD_FILE: file }).config?.password).toBe('pelo-arquivo');
  });

  it('sem senha (servidor sem basic auth) a configuração não tem password', () => {
    expect(parseOpenCodeConfig({ OFFICECLAUDE_OPENCODE_URL: 'http://127.0.0.1:4096', OFFICECLAUDE_OPENCODE_PASSWORD: '  ' })).toEqual({ config: { url: 'http://127.0.0.1:4096' } });
  });

  it('arquivo de senha ilegível desliga a fonte, com aviso que não mostra a senha', () => {
    const r = parseOpenCodeConfig({ OFFICECLAUDE_OPENCODE_URL: 'http://127.0.0.1:4096', OFFICECLAUDE_OPENCODE_PASSWORD_FILE: join(tmpdir(), 'officeclaude-nao-existe', 'senha') });
    expect(r.config).toBeUndefined();
    expect(r.warning).toContain('OFFICECLAUDE_OPENCODE_PASSWORD_FILE');
  });

  it('recusa URL que não é só a origem (ou não é http)', () => {
    for (const url of ['não é url', 'ftp://127.0.0.1:4096', 'http://127.0.0.1:4096/api', 'http://127.0.0.1:4096?x=1', 'http://user:pw@127.0.0.1:4096']) {
      const r = parseOpenCodeConfig({ OFFICECLAUDE_OPENCODE_URL: url });
      expect(r.config, url).toBeUndefined();
      expect(r.warning, url).toContain('OFFICECLAUDE_OPENCODE_URL recusada');
    }
  });
});

describe('parseNetworkConfig (rede local do OfficeClaude)', () => {
  it('padrão: ligada, porta 4849, UDP 4850, sem pares manuais', () => {
    expect(parseNetworkConfig({})).toEqual({ enabled: true, port: 4849, discoveryPort: 4850, peers: [], allowedHosts: [], rateLimit: 600, warnings: [] });
    expect(loadConfig({ HOME: '/tmp/x' }, []).network.port).toBe(4849);
  });

  it('OFFICECLAUDE_NETWORK=0 desliga; portas próprias; UDP 0 desliga só a descoberta', () => {
    expect(parseNetworkConfig({ OFFICECLAUDE_NETWORK: '0' }).enabled).toBe(false);
    expect(parseNetworkConfig({ OFFICECLAUDE_NETWORK: 'off' }).enabled).toBe(false);
    expect(parseNetworkConfig({ OFFICECLAUDE_NETWORK: '1' }).enabled).toBe(true);
    expect(parseNetworkConfig({ OFFICECLAUDE_NETWORK_PORT: '5000', OFFICECLAUDE_DISCOVERY_PORT: '0' })).toMatchObject({ port: 5000, discoveryPort: 0, warnings: [] });
    const bad = parseNetworkConfig({ OFFICECLAUDE_NETWORK_PORT: '0', OFFICECLAUDE_DISCOVERY_PORT: 'x' });
    expect(bad).toMatchObject({ port: 4849, discoveryPort: 4850 });
    expect(bad.warnings).toHaveLength(2);
  });

  it('OFFICECLAUDE_PEERS: host:porta, porta omitida = 4849, IPv6 entre colchetes, sem repetir; inválidos viram aviso', () => {
    const c = parseNetworkConfig({ OFFICECLAUDE_PEERS: ' 10.0.0.5:4859 , maquina-da-ana.local, [::1]:5000, 10.0.0.5:4859, http://x, 1.2.3.4:99999, ,' });
    expect(c.peers).toEqual([
      { host: '10.0.0.5', port: 4859 },
      { host: 'maquina-da-ana.local', port: 4849 },
      { host: '::1', port: 5000 },
    ]);
    expect(c.warnings).toHaveLength(2);
    expect(parsePeerAddress('fe80::1')).toEqual({ host: 'fe80::1', port: 4849 });
    expect(parsePeerAddress('a b')).toBeUndefined();
    expect(parsePeerAddress('[zz]:1')).toBeUndefined();
  });

  it('OFFICECLAUDE_NETWORK_ALLOWED_HOSTS e OFFICECLAUDE_NETWORK_RATE_LIMIT', () => {
    const c = parseNetworkConfig({ OFFICECLAUDE_NETWORK_ALLOWED_HOSTS: ' Maquina-Ana , maquina-ana., x:4849, ,', OFFICECLAUDE_NETWORK_RATE_LIMIT: '1200' });
    expect(c.allowedHosts).toEqual(['maquina-ana']);
    expect(c.rateLimit).toBe(1200);
    expect(c.warnings).toHaveLength(1);
    for (const bad of ['5', 'x', '12.5']) {
      const d = parseNetworkConfig({ OFFICECLAUDE_NETWORK_RATE_LIMIT: bad });
      expect(d.rateLimit, bad).toBe(600);
      expect(d.warnings, bad).toHaveLength(1);
    }
  });
});
