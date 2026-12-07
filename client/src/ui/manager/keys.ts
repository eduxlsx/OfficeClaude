// Textos do Gestor que chegam a tr() por variável (setores, estados dos e-mails, móveis da sala do Gestor). Este tr()
// local não traduz nada: só deixa os textos à vista do `npm run i18n:check`. Traduções em shared/locales/manager.ts.
const tr = (s: string): string => s;

export const MANAGER_DYNAMIC_KEYS: readonly string[] = [
  tr("Geral"),
  tr("Pendente no setor"),
  tr("Não lido"),
  tr("Lido"),
  tr("Arquivado"),
  tr("Mesa executiva"),
  tr("Poltrona de couro"),
  tr("Aquário"),
  tr("Estante de troféus"),
  tr("Globo"),
  tr("Frigobar"),
  tr("Quadro de arte"),
  tr("sala do Gestor"),
  tr("Sala do Gestor"),
];
