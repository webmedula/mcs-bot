import { fichaComCache } from '../conectores/mercadolivre/conector';
import { lerToken } from '../conectores/mercadolivre/oauth';
import { nomeDoAssunto } from './assuntos';
import { perguntaParaMemoria, responderNoSite } from './site';
import { sugerirComIa, sugerirComPronta } from './sugestao';
import type { FichaDoProduto } from './tipos';

/**
 * SIMULADOR (aba "Testar resposta" do painel): mostra o que o bot responderia a uma pergunta,
 * no Mercado Livre ou no chat do site, sem enviar nada, sem gravar pergunta nem conversa e sem
 * contar uso das correções. Usa exatamente o mesmo caminho das respostas de verdade.
 */

export interface PedidoSimulacao {
  canal: 'ml' | 'site';
  texto: string;
  itemId?: string | null;
  /** Só no site: preço do produto no site (o bot não conhece o catálogo do site). */
  precoSite?: number | null;
}

export interface ResultadoSimulacao {
  canal: 'ml' | 'site';
  resposta: string | null;
  /** pronta | ia | nenhuma (ML) ou site */
  origem: string;
  precisaHumano: boolean;
  confianca: number | null;
  motivo: string;
  assunto: string;
  anuncio: { itemId: string; titulo: string | null; sku: string | null } | null;
  avisos: string[];
}

export async function simularResposta(ped: PedidoSimulacao): Promise<ResultadoSimulacao> {
  const texto = String(ped.texto || '').trim().slice(0, 2000);
  if (!texto) throw new Error('Escreva a pergunta para testar.');
  const canal = ped.canal === 'site' ? 'site' : 'ml';
  const itemId = ped.itemId ? String(ped.itemId).trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || null : null;
  if (itemId && !/^MLB\d+$/.test(itemId)) throw new Error('Anúncio deve ser no formato MLB123456789.');
  const avisos: string[] = [];
  let ficha: FichaDoProduto | null = null;
  if (itemId) {
    if (!lerToken()) avisos.push('O Mercado Livre não está conectado: o teste foi sem a ficha do anúncio.');
    else {
      try {
        ficha = await fichaComCache(itemId);
      } catch (err: any) {
        avisos.push(`Não consegui ler o anúncio ${itemId}: ${err?.message || err}. O teste foi sem a ficha.`);
      }
    }
  } else {
    avisos.push('Sem anúncio: o bot responde só com as regras, as respostas prontas e a memória.');
  }
  const p = perguntaParaMemoria(texto, itemId);
  const assunto = nomeDoAssunto(p.assunto);
  const anuncio = itemId ? { itemId, titulo: ficha?.titulo ?? null, sku: ficha?.sku ?? null } : null;

  if (canal === 'ml') {
    const s = sugerirComPronta(p, ficha) ?? (await sugerirComIa(p, ficha, false));
    return {
      canal, resposta: s.texto, origem: s.origem, precisaHumano: !s.texto, confianca: s.confianca, motivo: s.motivo,
      assunto, anuncio, avisos,
    };
  }

  const preco = ped.precoSite != null && Number(ped.precoSite) > 0 ? Number(ped.precoSite) : null;
  if (itemId && preco == null) avisos.push('Sem preço do site: a IA trata o produto como "sob consulta".');
  avisos.push('No site de verdade a IA também recebe produtos do catálogo parecidos com a pergunta; o teste daqui não tem essa lista.');
  const r = await responderNoSite(
    {
      sessao: 'teste-painel',
      pergunta: texto,
      pagina: 'Teste no painel do bot',
      produto: itemId ? { codigo: ficha?.sku || itemId, nome: ficha?.titulo || itemId, preco, itemIdMl: itemId } : null,
    },
    false,
  );
  return {
    canal, resposta: r.resposta, origem: 'site', precisaHumano: r.precisaHumano, confianca: null, motivo: r.motivo,
    assunto, anuncio, avisos,
  };
}
