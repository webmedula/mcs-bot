import { agora, banco, gravarEstado, lerEstado } from '../banco';
import { config } from '../config';
import { fichaComCache } from '../conectores/mercadolivre/conector';
import { lerToken } from '../conectores/mercadolivre/oauth';
import { completar, iaConfigurada } from '../ia/provedor';
import { logger } from '../logger';
import { classificarAssunto } from './assuntos';
import { memoriaParaIa } from './correcoes';
import type { Pergunta } from './perguntas';
import { lerRegrasDaLoja } from './regrasDaLoja';
import { listarRespostasProntas } from './respostasProntas';
import type { FichaDoProduto } from './tipos';

/**
 * CHAT DO SITE (mcs.ind.br)
 *
 * O site manda a pergunta do visitante, o produto que ele está vendo (com o preço DO SITE) e alguns
 * produtos do catálogo parecidos com a pergunta. O bot responde com o mesmo conhecimento que usa no
 * Mercado Livre: ficha do anúncio (atributos, compatibilidade, descrição), respostas já dadas no
 * anúncio, correções da equipe e regras da loja. Por cima disso valem as REGRAS DO SITE (pagamento,
 * frete e retirada do site), editadas no painel.
 *
 * Diferente do ML, aqui pode indicar o WhatsApp: quando a IA não tem certeza, ela diz isso e o site
 * mostra o botão "Falar com a equipe" com a conversa pronta.
 */

const CHAVE_REGRAS = 'regras-do-site';

export const REGRAS_SITE_PADRAO = `O site mcs.ind.br vende para pessoa física e para empresa (CPF ou CNPJ).
Preço: o preço do site aparece na página do produto e costuma ser menor que no Mercado Livre. Use só o preço informado no PRODUTO DO SITE.
Pagamento: no próprio site, pelo Mercado Pago: Pix, cartão de crédito (em até 12 vezes) ou boleto.
Frete: calculado na hora, no carrinho, ao informar o CEP (Correios e transportadoras, pelo Melhor Envio). Não prometa prazo nem valor de frete: peça para a pessoa colocar o CEP no carrinho.
Envio: pedidos pagos até as 12h em dias úteis saem no mesmo dia; depois disso, no próximo dia útil.
Produto sem estoque: dá para pedir por encomenda na página do produto; a equipe retorna com prazo.
Nota fiscal: emitida em todas as vendas.
Produtos: todos novos.
Troca e devolução: pelo WhatsApp com a equipe, com o número do pedido.
Atendimento humano: WhatsApp (62) 9338-6776 ou e-mail contato@mcs.ind.br, de segunda a sexta em horário comercial.
Compra em quantidade (atacado/revenda): chamar a equipe no WhatsApp.`;

export function lerRegrasDoSite(): string {
  const r = lerEstado<string>(CHAVE_REGRAS);
  return typeof r === 'string' ? r : REGRAS_SITE_PADRAO;
}

export function gravarRegrasDoSite(texto: string): string {
  const t = String(texto ?? '').trim();
  if (t.length > 6000) throw new Error('As regras do site passam de 6000 caracteres. Resuma um pouco.');
  gravarEstado(CHAVE_REGRAS, t);
  return t;
}

/** Produto como o site mostra (sem custo nem nada interno). */
export interface ProdutoDoSite {
  codigo: string;
  nome: string;
  preco?: number | null;
  precoDe?: number | null;
  disponibilidade?: string | null;
  linha?: string | null;
  link?: string | null;
  resumo?: string | null;
  ficha?: Array<{ rotulo: string; valor: string }>;
  aplicacoes?: string[];
  descricao?: string | null;
  /** Anúncio do ML com o mesmo produto: dá a ficha completa, a compatibilidade e as respostas já dadas. */
  itemIdMl?: string | null;
}

export interface MensagemSite {
  de: 'cliente' | 'ia';
  texto: string;
}

export interface PedidoDoSite {
  sessao: string;
  pergunta: string;
  pagina?: string | null;
  historico?: MensagemSite[];
  produto?: ProdutoDoSite | null;
  /** Produtos do catálogo do site que parecem com a pergunta (o site busca e manda). */
  parecidos?: ProdutoDoSite[];
}

export interface RespostaDoSite {
  resposta: string;
  precisaHumano: boolean;
  motivo: string;
  /** Códigos de produto do site que a resposta indica (o site mostra como link). */
  produtos: string[];
}

const SISTEMA_SITE = `Você é o atendente virtual da loja online da MCS (site mcs.ind.br), uma distribuidora que vende
autopeças, acessórios e outros produtos para pessoas e empresas. Responde dúvidas de visitantes do site num chat.

REGRAS (obrigatórias):
- Use SOMENTE as informações fornecidas: REGRAS DO SITE, PRODUTO DO SITE, FICHA DO ANÚNCIO, RESPOSTAS JÁ
  DADAS, LIÇÕES/CORREÇÕES DA EQUIPE, REGRAS GERAIS DA LOJA, RESPOSTAS PRONTAS e PRODUTOS DO SITE PARECIDOS.
  Nunca invente medida, voltagem, compatibilidade, prazo, preço, estoque, marca ou garantia.
- Prioridade quando divergirem: REGRAS DO SITE > lições e correções da equipe > regras gerais da loja >
  respostas já dadas. As regras gerais da loja, as respostas prontas e as respostas já dadas foram escritas
  para o Mercado Livre: tudo que fala de "comprar pelo Mercado Livre", "anúncio", "reclamação na compra"
  ou "devolução pelo Mercado Livre" NÃO vale aqui; use as REGRAS DO SITE.
- Preço: só o preço do PRODUTO DO SITE (nunca o do anúncio do ML). Se não houver preço, diga que é sob
  consulta e indique o WhatsApp.
- Compatibilidade com veículo: só confirme se o modelo E o ano estiverem na tabela de compatibilidade ou
  escritos claramente no título/descrição/ficha. Na dúvida, não confirme.
- Se a pessoa procura um produto, você pode indicar itens da lista PRODUTOS DO SITE PARECIDOS pelo nome
  e pôr o código deles em "produtos". Não indique produto que não está na lista.
- Quando não tiver certeza ou a informação não estiver aqui, diga com naturalidade que vai deixar a
  equipe confirmar e marque precisa_humano = true (o site mostra o botão do WhatsApp com a conversa).
  Também marque precisa_humano em pedido de desconto, compra em quantidade, troca, problema com pedido
  já feito, reclamação ou qualquer coisa que dependa de uma pessoa.
- Pode citar o WhatsApp e o e-mail das REGRAS DO SITE. Não escreva links.
- Não peça CPF, endereço, senha nem dado de cartão. Não fale de assuntos fora da loja.
- Português do Brasil, cordial e direto, no máximo 4 frases curtas. Sem assinatura.

Responda APENAS com um JSON, sem texto em volta:
{"resposta": "texto para o visitante", "precisa_humano": true|false, "motivo": "uma frase curta para a equipe", "produtos": ["CODIGO", ...]}`;

function linhaProduto(p: ProdutoDoSite, completo: boolean): string {
  const l: string[] = [`Nome: ${p.nome}`, `Código: ${p.codigo}`];
  if (p.linha) l.push(`Departamento: ${p.linha}`);
  l.push(
    p.preco != null
      ? `Preço no site: R$ ${p.preco.toFixed(2)}${p.precoDe ? ` (de R$ ${p.precoDe.toFixed(2)}, em oferta)` : ''}`
      : 'Preço no site: sob consulta (não informe valor).',
  );
  if (p.disponibilidade) l.push(`Disponibilidade: ${p.disponibilidade}`);
  if (completo) {
    if (p.resumo) l.push(`Resumo: ${p.resumo.slice(0, 1500)}`);
    if (p.ficha?.length) l.push('Ficha técnica do site:\n' + p.ficha.slice(0, 40).map((f) => `- ${f.rotulo}: ${f.valor}`).join('\n'));
    if (p.aplicacoes?.length) l.push('Aplicações:\n' + p.aplicacoes.slice(0, 60).map((a) => `- ${a}`).join('\n'));
    if (p.descricao) l.push(`Descrição no site:\n${p.descricao.slice(0, 3000)}`);
  }
  return l.join('\n');
}

/** Ficha do anúncio do ML sem preço nem estoque (no site valem os do site). */
function fichaSemPreco(f: FichaDoProduto): string {
  const l: string[] = [`Título do anúncio: ${f.titulo ?? ''}`];
  if (f.garantia) l.push(`Garantia: ${f.garantia}`);
  if (f.condicao) l.push(`Condição: ${f.condicao}`);
  const attrs = Object.entries(f.atributos || {});
  if (attrs.length) l.push('Atributos:\n' + attrs.map(([k, v]) => `- ${k}: ${v}`).join('\n'));
  if (f.compatibilidades === null) l.push('Compatibilidades: NÃO FOI POSSÍVEL LER a tabela de compatibilidade.');
  else if (!f.compatibilidades.length) l.push('Compatibilidades: o anúncio não tem tabela de compatibilidade.');
  else l.push('Compatibilidades (tabela do anúncio):\n' + f.compatibilidades.slice(0, 80).map((c) => `- ${c}`).join('\n'));
  if (f.descricao) l.push(`Descrição do anúncio:\n${f.descricao.slice(0, 3000)}`);
  return l.join('\n');
}

function respostasJaDadas(itemId: string): Array<{ p: string; r: string }> {
  return (banco()
    .prepare(
      `SELECT texto, resposta FROM perguntas WHERE item_id = ? AND status = 'respondida' AND resposta IS NOT NULL
       ORDER BY criada_em DESC LIMIT 8`,
    )
    .all(itemId) as any[]).map((x) => ({ p: x.texto, r: x.resposta }));
}

/** Pergunta "de mentira" só para buscar na memória as correções que valem para este anúncio/tema. */
export function perguntaParaMemoria(texto: string, itemId: string | null): Pergunta {
  return {
    id: -1, plataforma: 'mercadolivre', idExterno: 'site', itemId, texto, compradorId: null, criadaEm: null,
    status: 'pendente', assunto: classificarAssunto(texto), resposta: null, respondidaEm: null, respondidaPor: null,
    sugestao: null, sugestaoOrigem: null, sugestaoProntaId: null, sugestaoConfianca: null, sugestaoMotivo: null,
    sugestaoEm: null, sugestaoVoto: null, atualizadoEm: agora(), avaliacao: null, arquivada: false,
  } as Pergunta;
}

function prontasGerais(): string {
  const l = listarRespostasProntas().filter((r) => r.ativa && r.escopo === 'geral').slice(0, 25);
  return l.map((r) => `- ${r.titulo}: ${r.texto.replace(/\{[^}]*\}/g, '…').slice(0, 300)}`).join('\n');
}

export function lerJsonDoSite(texto: string): { resposta: string; precisaHumano: boolean; motivo: string; produtos: string[] } | null {
  const ini = texto.indexOf('{');
  const fim = texto.lastIndexOf('}');
  if (ini < 0 || fim <= ini) return null;
  try {
    const j = JSON.parse(texto.slice(ini, fim + 1));
    return {
      resposta: String(j.resposta ?? '').trim(),
      precisaHumano: Boolean(j.precisa_humano),
      motivo: String(j.motivo ?? '').trim(),
      produtos: Array.isArray(j.produtos) ? j.produtos.map((c: unknown) => String(c)).slice(0, 6) : [],
    };
  } catch {
    return null;
  }
}

/** Tira links (o site mostra os produtos como botão; link escrito pela IA pode estar errado). */
function semLinks(t: string): string {
  return t.replace(/https?:\/\/\S+/gi, '').replace(/www\.\S+/gi, '').replace(/\s{2,}/g, ' ').trim();
}

const NAO_DEU = 'Não consegui responder agora. Fale com a nossa equipe pelo WhatsApp que a gente te ajuda.';

function contarHoje(): number {
  const desde = new Date(Date.now() - 86400_000).toISOString();
  return (banco().prepare('SELECT COUNT(*) AS n FROM site_conversas WHERE criada_em >= ?').get(desde) as any).n;
}

export function montarPedidoParaIa(ped: PedidoDoSite, ficha: FichaDoProduto | null, memoria: string, jaDadas: Array<{ p: string; r: string }>): string {
  const hist = (ped.historico ?? []).slice(-10);
  return [
    `PERGUNTA ATUAL DO VISITANTE: ${ped.pergunta}`,
    ped.pagina ? `Página em que ele está: ${ped.pagina}` : '',
    hist.length ? 'CONVERSA ATÉ AGORA:\n' + hist.map((m) => `${m.de === 'cliente' ? 'Visitante' : 'Você'}: ${m.texto}`).join('\n') : '',
    '',
    'REGRAS DO SITE (valem acima de tudo):',
    lerRegrasDoSite() || '(nenhuma)',
    '',
    ped.produto ? 'PRODUTO DO SITE QUE ELE ESTÁ VENDO:\n' + linhaProduto(ped.produto, true) : 'Ele não está na página de um produto.',
    ficha ? '\nFICHA DO ANÚNCIO DESTE PRODUTO NO MERCADO LIVRE (use só os dados técnicos):\n' + fichaSemPreco(ficha) : '',
    jaDadas.length ? '\nRESPOSTAS JÁ DADAS NO MERCADO LIVRE SOBRE ESTE PRODUTO (fatos confirmados):\n' + jaDadas.map((a) => `P: ${a.p}\nR: ${a.r}`).join('\n\n') : '',
    ped.parecidos?.length ? '\nPRODUTOS DO SITE PARECIDOS COM A PERGUNTA:\n' + ped.parecidos.slice(0, 8).map((p) => linhaProduto(p, false)).join('\n---\n') : '',
    memoria ? `\n${memoria}` : '',
    '\nREGRAS GERAIS DA LOJA (escritas para o Mercado Livre):',
    lerRegrasDaLoja() || '(nenhuma)',
    '\nRESPOSTAS PRONTAS DA EQUIPE (escritas para o Mercado Livre):',
    prontasGerais() || '(nenhuma)',
  ].filter((x) => x !== '').join('\n');
}

/** `registrar` = false no simulador do painel: não entra nas conversas nem no limite do dia. */
export async function responderNoSite(ped: PedidoDoSite, registrar = true): Promise<RespostaDoSite> {
  const pergunta = String(ped.pergunta || '').trim().slice(0, 1000);
  const sessao = String(ped.sessao || '').replace(/[^\w-]/g, '').slice(0, 40) || 'sem-sessao';
  if (!pergunta) throw new Error('Falta a pergunta.');
  const produto = ped.produto ?? null;
  const itemId = produto?.itemIdMl ? String(produto.itemIdMl).toUpperCase() : null;

  let r: RespostaDoSite & { modelo?: string };
  if (!iaConfigurada()) {
    r = { resposta: NAO_DEU, precisaHumano: true, motivo: 'IA não configurada no mcs-bot.', produtos: [] };
  } else if (registrar && contarHoje() >= config.siteLimiteDia) {
    r = { resposta: NAO_DEU, precisaHumano: true, motivo: `Limite de ${config.siteLimiteDia} perguntas do site em 24 h atingido (SITE_LIMITE_DIA).`, produtos: [] };
  } else {
    let ficha: FichaDoProduto | null = null;
    if (itemId && lerToken()) {
      try {
        ficha = await fichaComCache(itemId);
      } catch (err: any) {
        logger.warn(`[SITE] ficha de ${itemId} não leu: ${err?.message || err}`);
      }
    }
    const memoria = memoriaParaIa(perguntaParaMemoria(pergunta, itemId));
    const usuario = montarPedidoParaIa({ ...ped, pergunta }, ficha, memoria.texto, itemId ? respostasJaDadas(itemId) : []);
    try {
      const { texto, modelo } = await completar(SISTEMA_SITE, usuario);
      const j = lerJsonDoSite(texto);
      if (!j || !j.resposta) {
        r = { resposta: NAO_DEU, precisaHumano: true, motivo: `A IA (${modelo}) respondeu fora do formato.`, produtos: [], modelo };
      } else {
        const validos = new Set([produto?.codigo, ...(ped.parecidos ?? []).map((p) => p.codigo)].filter(Boolean) as string[]);
        r = {
          resposta: semLinks(j.resposta).slice(0, 1200),
          precisaHumano: j.precisaHumano,
          motivo: j.motivo,
          produtos: j.produtos.filter((c) => validos.has(c) && c !== produto?.codigo),
          modelo,
        };
      }
    } catch (err: any) {
      logger.warn(`[SITE] IA falhou: ${err?.message || err}`);
      r = { resposta: NAO_DEU, precisaHumano: true, motivo: `Erro na IA: ${err?.message || err}`, produtos: [] };
    }
  }

  if (registrar) banco()
    .prepare(
      `INSERT INTO site_conversas (sessao, pagina, produto_codigo, produto_nome, item_id, pergunta, resposta, precisa_humano, motivo, modelo, criada_em)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(sessao, ped.pagina ? String(ped.pagina).slice(0, 200) : null, produto?.codigo ?? null, produto?.nome?.slice(0, 200) ?? null, itemId,
      pergunta, r.resposta, r.precisaHumano ? 1 : 0, r.motivo || null, r.modelo ?? null, agora());
  const { modelo: _m, ...saida } = r;
  return saida;
}

/** Para o painel: conversas mais novas primeiro, cada uma com as mensagens em ordem. */
export function conversasDoSite(dias = 30, limite = 80) {
  const desde = new Date(Date.now() - dias * 86400_000).toISOString();
  const linhas = banco()
    .prepare('SELECT * FROM site_conversas WHERE criada_em >= ? ORDER BY id DESC LIMIT 2000')
    .all(desde) as any[];
  const porSessao = new Map<string, any>();
  for (const l of linhas) {
    let c = porSessao.get(l.sessao);
    if (!c) {
      if (porSessao.size >= limite) continue;
      c = { sessao: l.sessao, ultima: l.criada_em, produto: null, pagina: l.pagina, precisaHumano: false, mensagens: [] };
      porSessao.set(l.sessao, c);
    }
    if (l.produto_codigo && !c.produto) c.produto = { codigo: l.produto_codigo, nome: l.produto_nome, itemId: l.item_id };
    if (l.precisa_humano) c.precisaHumano = true;
    c.mensagens.unshift({ pergunta: l.pergunta, resposta: l.resposta, precisaHumano: Boolean(l.precisa_humano), motivo: l.motivo, em: l.criada_em });
  }
  const conversas = [...porSessao.values()];
  return {
    dias,
    perguntas: linhas.length,
    conversas: conversas.length,
    precisaramDeHumano: linhas.filter((l) => l.precisa_humano).length,
    lista: conversas,
  };
}
