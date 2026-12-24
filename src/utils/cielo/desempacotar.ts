/**
 * O manual não diz em que formato o link entrega o arquivo EDI; aceitamos texto puro, GZIP e ZIP.
 * Só com o que o Node já traz (zlib), com teto de tamanho para um arquivo compactado não estourar a memória.
 */
import zlib from 'zlib';
import { ErroCielo, LIMITE_ARQUIVO_CIELO_BYTES } from './extc';

export interface ParteArquivo {
  /** Nome dentro do ZIP (vazio quando o arquivo não é um ZIP). */
  nome: string;
  conteudo: Buffer;
}

const falha = () => new ErroCielo('O arquivo da Cielo veio compactado de um jeito que não consegui abrir. Avise o suporte.', false, undefined, 'link');

function abrirZip(dados: Buffer): ParteArquivo[] {
  // O índice do ZIP fica no fim: procura o registro "fim do diretório central".
  let fim = -1;
  for (let i = dados.length - 22; i >= Math.max(0, dados.length - 22 - 65_535); i -= 1) {
    if (dados.readUInt32LE(i) === 0x06054b50) {
      fim = i;
      break;
    }
  }
  if (fim < 0) throw falha();
  const quantidade = dados.readUInt16LE(fim + 10);
  let posicao = dados.readUInt32LE(fim + 16);
  const partes: ParteArquivo[] = [];
  let total = 0;
  for (let i = 0; i < quantidade; i += 1) {
    if (dados.readUInt32LE(posicao) !== 0x02014b50) throw falha();
    const protegido = (dados.readUInt16LE(posicao + 8) & 1) === 1;
    const metodo = dados.readUInt16LE(posicao + 10);
    const tamanho = dados.readUInt32LE(posicao + 20);
    const tamanhoNome = dados.readUInt16LE(posicao + 28);
    const local = dados.readUInt32LE(posicao + 42);
    const nome = dados.toString('latin1', posicao + 46, posicao + 46 + tamanhoNome);
    posicao += 46 + tamanhoNome + dados.readUInt16LE(posicao + 30) + dados.readUInt16LE(posicao + 32);
    if (nome.endsWith('/')) continue;
    if (protegido || (metodo !== 0 && metodo !== 8)) throw falha();
    const inicio = local + 30 + dados.readUInt16LE(local + 26) + dados.readUInt16LE(local + 28);
    const bruto = dados.subarray(inicio, inicio + tamanho);
    const conteudo = metodo === 0 ? bruto : zlib.inflateRawSync(bruto, { maxOutputLength: LIMITE_ARQUIVO_CIELO_BYTES });
    total += conteudo.length;
    if (total > LIMITE_ARQUIVO_CIELO_BYTES) throw falha();
    partes.push({ nome, conteudo });
  }
  return partes;
}

export function desempacotarArquivoCielo(dados: Buffer): ParteArquivo[] {
  try {
    if (dados.length > 2 && dados[0] === 0x1f && dados[1] === 0x8b) return [{ nome: '', conteudo: zlib.gunzipSync(dados, { maxOutputLength: LIMITE_ARQUIVO_CIELO_BYTES }) }];
    if (dados.length > 22 && dados.readUInt32LE(0) === 0x04034b50) return abrirZip(dados);
  } catch {
    throw falha();
  }
  return [{ nome: '', conteudo: dados }];
}
