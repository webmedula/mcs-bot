import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const chamadas: Array<{ sistema: string; usuario: string }> = [];
let respostaDaIa = '';

vi.mock('../ia/provedor', () => ({
  iaConfigurada: () => true,
  completar: async (sistema: string, usuario: string) => {
    chamadas.push({ sistema, usuario });
    return { texto: respostaDaIa, modelo: 'teste' };
  },
}));
vi.mock('../conectores/mercadolivre/oauth', () => ({ lerToken: () => null }));
vi.mock('../conectores/mercadolivre/conector', () => ({ fichaComCache: async () => { throw new Error('não usar'); } }));

let site: typeof import('./site');
let bancoEmMemoriaParaTeste: typeof import('../banco').bancoEmMemoriaParaTeste;

beforeAll(async () => {
  ({ bancoEmMemoriaParaTeste } = await import('../banco'));
  site = await import('./site');
});

beforeEach(() => {
  bancoEmMemoriaParaTeste();
  chamadas.length = 0;
});

describe('chat do site', () => {
  it('manda preço do site, regras do site e parecidos para a IA, e filtra os produtos indicados', async () => {
    respostaDaIa = '{"resposta":"Temos sim, veja https://x.com a Lanterna 24V.","precisa_humano":false,"motivo":"ok","produtos":["LT24","INVENTADO"]}';
    const r = await site.responderNoSite({
      sessao: 'abc',
      pergunta: 'tem lanterna 24v?',
      produto: { codigo: 'MCS-1', nome: 'Farol', preco: 90, itemIdMl: 'mlb123' },
      parecidos: [{ codigo: 'LT24', nome: 'Lanterna 24V', preco: 50 }],
    });
    expect(r.resposta).not.toContain('http');
    expect(r.produtos).toEqual(['LT24']);
    expect(chamadas[0].usuario).toContain('Preço no site: R$ 90.00');
    expect(chamadas[0].usuario).toContain('REGRAS DO SITE');
    expect(chamadas[0].usuario).toContain('Lanterna 24V');
    const painel = site.conversasDoSite();
    expect(painel.perguntas).toBe(1);
    expect(painel.lista[0].produto.itemId).toBe('MLB123');
  });

  it('resposta fora do formato vira "fale com a equipe"', async () => {
    respostaDaIa = 'não sei';
    const r = await site.responderNoSite({ sessao: 's', pergunta: 'oi' });
    expect(r.precisaHumano).toBe(true);
    expect(site.conversasDoSite().precisaramDeHumano).toBe(1);
  });

  it('regras do site editáveis', () => {
    expect(site.lerRegrasDoSite()).toBe(site.REGRAS_SITE_PADRAO);
    site.gravarRegrasDoSite('Só Pix.');
    expect(site.lerRegrasDoSite()).toBe('Só Pix.');
  });
});
