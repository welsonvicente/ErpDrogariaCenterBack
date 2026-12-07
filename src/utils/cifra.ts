import crypto from 'crypto';
import { env } from '../config/env';

/**
 * Cifra o que identifica uma pessoa (modelo do rosto, chave da digital) antes de ir para o banco: um
 * vazamento do banco sozinho não entrega a biometria de ninguém. AES-256-GCM (confidencialidade +
 * detecção de adulteração); o formato é `v1.<iv>.<tag>.<texto>`, tudo em base64url.
 *
 * A chave vem de BIOMETRIA_CHAVE. Sem ela, deriva do JWT_SECRET — serve em desenvolvimento, mas em
 * produção convém definir BIOMETRIA_CHAVE, senão trocar o JWT_SECRET deixaria as biometrias ilegíveis.
 */
function chave(segredo?: string): Buffer {
  return crypto.createHash('sha256').update(segredo ?? env.biometriaChave ?? `pharmamind-ponto:${env.jwt.secret}`).digest();
}

/** Chave própria do Monitor Fiscal (certificado A1 e senha). Em produção, defina FISCAL_CHAVE. */
export function segredoFiscal(): string {
  return env.fiscalChave ?? `pharmamind-fiscal:${env.jwt.secret}`;
}

export function cifrar(texto: string, segredo?: string): string {
  const iv = crypto.randomBytes(12);
  const cifra = crypto.createCipheriv('aes-256-gcm', chave(segredo), iv);
  const conteudo = Buffer.concat([cifra.update(texto, 'utf8'), cifra.final()]);
  return ['v1', iv.toString('base64url'), cifra.getAuthTag().toString('base64url'), conteudo.toString('base64url')].join('.');
}

export function decifrar(valor: string, segredo?: string): string {
  const [versao, iv, tag, conteudo] = valor.split('.');
  if (versao !== 'v1' || !iv || !tag || !conteudo) throw new Error('Dado biométrico em formato desconhecido.');
  const decifra = crypto.createDecipheriv('aes-256-gcm', chave(segredo), Buffer.from(iv, 'base64url'));
  decifra.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decifra.update(Buffer.from(conteudo, 'base64url')), decifra.final()]).toString('utf8');
}
