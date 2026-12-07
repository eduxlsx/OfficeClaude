import { describe, expect, it } from 'vitest';
import { classifyDemand, demandSummary, formatEmail } from './demand';

describe('classifyDemand', () => {
  it('acha o setor pelas palavras, arquivos e ferramentas', () => {
    expect(classifyDemand('Edite o vídeo de apresentação e coloque legendas')).toBe('video');
    expect(classifyDemand('rode ffmpeg em intro.mov')).toBe('video');
    expect(classifyDemand('Crie um logo e a paleta de cores da marca')).toBe('design');
    expect(classifyDemand('ajuste o banner.png')).toBe('design');
    expect(classifyDemand('Escreva um artigo para o blog sobre produtividade')).toBe('writing');
    expect(classifyDemand('revise o README.md')).toBe('writing');
    expect(classifyDemand('Corrija o bug no endpoint de login da API')).toBe('code');
    expect(classifyDemand('refatore src/app.ts')).toBe('code');
  });

  it('sem sinal nenhum, geral', () => {
    expect(classifyDemand('')).toBe('general');
    expect(classifyDemand('bom dia, tudo certo?')).toBe('general');
  });
});

describe('formatEmail', () => {
  it('monta assunto, saudação, pedido e assinatura do Gestor', () => {
    const e = formatEmail({ sector: 'design', text: 'Criar o logo\ncom fundo azul', at: Date.UTC(2026, 11, 6, 12), toName: 'Ana', managerName: 'Eduardo', officeName: 'Estúdio' });
    expect(e.subject).toBe('[Design] Demanda: Criar o logo');
    expect(e.body[0]).toBe('Olá, Ana,');
    expect(e.body).toContain('Criar o logo');
    expect(e.body).toContain('com fundo azul');
    expect(e.body.at(-2)).toBe('Eduardo');
    expect(e.body.at(-1)).toBe('Gestor · Estúdio');
    expect(e.to).toBe('Ana (setor de Design)');
  });

  it('sem destinatário, vai para a equipe do setor', () => {
    const e = formatEmail({ sector: 'video', text: 'x', at: 1, managerName: '', officeName: '' });
    expect(e.body[0]).toBe('Olá, equipe de Vídeo,');
    expect(e.to).toBe('Equipe do setor de Vídeo');
    expect(e.from).toBe('Gestor');
  });

  it('resumo corta a primeira linha', () => {
    expect(demandSummary('a'.repeat(80), 10)).toBe(`${'a'.repeat(9)}…`);
    expect(demandSummary('\n\n  linha  \nmais')).toBe('linha');
  });
});
