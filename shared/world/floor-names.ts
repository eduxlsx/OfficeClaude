// Nomes fictícios de projeto da rede do OfficeClaude: cada andar (sala com agentes) do resumo de rede ganha um id desta
// lista ("ipe", "jade", "aurora"...), sorteado a partir do id opaco do andar, e o navegador de quem visita traduz
// ("Projeto Ipê", "Project Ipê", "Proyecto Ipê", "Projet Ipê"). Assim o nome real da pasta/sala nunca sai pela rede.
//
// Só ids ASCII, neutros e sem marca: 20 árvores, 20 pedras e 20 constelações (e a aurora). A ordem entra no
// sorteio (índice = hash do id do andar): não reordene nem tire itens; acrescentar no fim só muda o sorteio.
//
// Arquivo autossuficiente (sem imports): o servidor (server/net/summary.ts) e a página (floor-labels.ts) usam o mesmo.

export const FLOOR_NAME_IDS = [
  // Árvores
  'ipe', 'jacaranda', 'jatoba', 'peroba', 'cedro', 'aroeira', 'araucaria', 'buriti', 'carnauba', 'figueira',
  'oliveira', 'carvalho', 'salgueiro', 'sequoia', 'baoba', 'acacia', 'magnolia', 'cerejeira', 'pinheiro', 'palmeira',
  // Pedras
  'jade', 'ambar', 'ametista', 'quartzo', 'topazio', 'turmalina', 'agata', 'onix', 'opala', 'safira',
  'rubi', 'esmeralda', 'granada', 'jaspe', 'malaquita', 'obsidiana', 'turquesa', 'citrino', 'peridoto', 'lapislazuli',
  // Constelações (e a aurora)
  'aurora', 'orion', 'lyra', 'cygnus', 'draco', 'andromeda', 'cassiopeia', 'perseus', 'phoenix', 'hydra',
  'aquila', 'carina', 'vela', 'centaurus', 'crux', 'pavo', 'columba', 'auriga', 'lupus', 'tucana',
] as const;

export type FloorNameId = (typeof FLOOR_NAME_IDS)[number];
