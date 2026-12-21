import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

let respostaDaIa = '';
vi.mock('../ia/provedor', () => ({
  iaConfigurada: () => true,
  completar: async () => ({ texto: respostaDaIa, modelo: 'teste' }),
}));
vi.mock('../conectores/mercadolivre/oauth', () => ({ lerToken: () => null }));
vi.mock('../conectores/mercadolivre/conector', () => ({ fichaComCache: async () => { throw new Error('não usar'); }, conectorMercadoLivre: {} }));

let simular: typeof import('./simular');
let banco: typeof import('../banco');
let prontas: typeof import('./respostasProntas');

beforeAll(async () => {
  banco = await import('../banco');
  prontas = await import('./respostasProntas');
  simular = await import('./simular');
});
beforeEach(() => banco.bancoEmMemoriaParaTeste());

describe('simulador do painel', () => {
  it('ML: resposta pronta vence a IA e nada é gravado', async () => {
    prontas.criarRespostaPronta({ titulo: 'NF', gatilhos: ['nota fiscal'], texto: 'Emitimos nota fiscal em todas as vendas.' } as any);
    const r = await simular.simularResposta({ canal: 'ml', texto: 'vocês emitem nota fiscal?' });
    expect(r.origem).toBe('pronta');
    expect(r.resposta).toContain('nota fiscal');
    const n = (banco.banco().prepare('SELECT COUNT(*) AS n FROM perguntas').get() as any).n;
    expect(n).toBe(0);
  });

  it('site: usa a IA do site e não entra nas conversas', async () => {
    respostaDaIa = '{"resposta":"Pix, cartão ou boleto.","precisa_humano":false,"motivo":"regras","produtos":[]}';
    const r = await simular.simularResposta({ canal: 'site', texto: 'formas de pagamento?' });
    expect(r.resposta).toBe('Pix, cartão ou boleto.');
    const n = (banco.banco().prepare('SELECT COUNT(*) AS n FROM site_conversas').get() as any).n;
    expect(n).toBe(0);
  });

  it('recusa anúncio em formato errado', async () => {
    await expect(simular.simularResposta({ canal: 'ml', texto: 'oi', itemId: 'abc' })).rejects.toThrow('MLB');
  });
});
