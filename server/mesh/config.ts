// Configuração da rede online (server/mesh/): OFFICECLAUDE_MESH_PORT, padrão 4852; 0 desliga a rede online (a rede
// local continua). Com OFFICECLAUDE_NETWORK=0 a rede online também fica desligada (NetworkService não a cria).
// OFFICECLAUDE_MESH_UPNP=0 não pede a porta ao roteador (UPnP e NAT-PMP); o resto da malha funciona igual.
import { NET_DEFAULTS } from '../../shared/network/types';
import { tr } from '../../shared/i18n';

export interface MeshConfig {
  /** Porta TCP da malha; 0 = desligada. */
  port: number;
  /** Pedir a porta ao roteador (UPnP-IGD / NAT-PMP). */
  portMap: boolean;
  warnings: string[];
}

const OFF = new Set(['0', 'false', 'off', 'no', 'nao', 'não']);

export function parseMeshConfig(env: NodeJS.ProcessEnv): MeshConfig {
  const warnings: string[] = [];
  let port: number = NET_DEFAULTS.meshPort;
  const raw = env.OFFICECLAUDE_MESH_PORT?.trim();
  if (raw) {
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 0 && n < 65536) port = n;
    else warnings.push(tr('{0} inválida ("{1}"); usando {2}', ['OFFICECLAUDE_MESH_PORT', raw, NET_DEFAULTS.meshPort]));
  }
  const upnp = env.OFFICECLAUDE_MESH_UPNP?.trim().toLowerCase();
  return { port, portMap: !upnp || !OFF.has(upnp), warnings };
}
