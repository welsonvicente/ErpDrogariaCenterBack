/**
 * Leitura do certificado digital A1 (.pfx/.p12) com node-forge — em vez do `pfx` direto do Node porque muitos A1
 * antigos usam cifras (RC2/3DES) que o OpenSSL 3 recusa. Daqui saem os PEM usados no TLS de cliente.
 *
 * NADA aqui grava ou registra a senha nem o conteúdo do certificado.
 */
import forge from 'node-forge';

export class ErroCertificado extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = 'ErroCertificado';
  }
}

export interface CertificadoLido {
  /** Certificado da empresa seguido da cadeia, em PEM (é o que o TLS de cliente apresenta). */
  certPem: string;
  keyPem: string;
  titular: string;
  /** CNPJ (só dígitos) extraído do certificado, quando houver. */
  cnpj: string | null;
  validoDe: Date;
  validoAte: Date;
}

const valorDe = (cert: forge.pki.Certificate, campo: string) => cert.subject.getField(campo)?.value as string | undefined;

/** Certificados e-CNPJ ICP-Brasil trazem "RAZAO SOCIAL:00000000000000" no CN; o CNPJ também vem na SAN (OID 2.16.76.1.3.3). */
function cnpjDo(cert: forge.pki.Certificate): string | null {
  const candidatos: string[] = [];
  const cn = valorDe(cert, 'CN');
  if (cn) candidatos.push(cn);
  for (const atributo of cert.subject.attributes) if (typeof atributo.value === 'string') candidatos.push(atributo.value);
  for (const candidato of candidatos) {
    const achado = candidato.match(/(?:^|[^\d])(\d{14})(?:[^\d]|$)/);
    if (achado) return achado[1];
  }
  // otherName da SAN: o valor é um OCTET STRING com o CNPJ em ASCII
  const san = cert.getExtension('subjectAltName') as { altNames?: Array<{ type: number; value?: string }> } | null;
  for (const alt of san?.altNames ?? []) {
    const achado = String(alt.value ?? '').match(/\d{14}/);
    if (alt.type === 0 && achado) return achado[0];
  }
  return null;
}

export function lerPfx(pfx: Buffer, senha: string): CertificadoLido {
  let p12: forge.pkcs12.Pkcs12Pfx;
  try {
    const asn1 = forge.asn1.fromDer(forge.util.createBuffer(pfx.toString('binary')));
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, senha);
  } catch (erro) {
    const mensagem = erro instanceof Error ? erro.message : '';
    if (/mac|password|senha/i.test(mensagem)) throw new ErroCertificado('Senha do certificado incorreta.');
    throw new ErroCertificado('Não consegui abrir o arquivo. Envie o certificado A1 no formato .pfx ou .p12.');
  }

  const chaves = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? []),
  ];
  const certificados = (p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? []).map((bag) => bag.cert).filter((c): c is forge.pki.Certificate => !!c);
  const chave = chaves[0]?.key as forge.pki.rsa.PrivateKey | undefined;
  if (!chave || certificados.length === 0) throw new ErroCertificado('O arquivo não contém a chave privada e o certificado. Use um certificado A1 completo (com chave).');

  // O certificado da empresa é o que combina com a chave privada; os demais são a cadeia.
  const modulo = chave.n.toString(16);
  const folha = certificados.find((c) => (c.publicKey as forge.pki.rsa.PublicKey).n?.toString(16) === modulo);
  if (!folha) throw new ErroCertificado('A chave privada do arquivo não corresponde a nenhum certificado dele.');
  const cadeia = certificados.filter((c) => c !== folha);

  return {
    certPem: [folha, ...cadeia].map((c) => forge.pki.certificateToPem(c)).join(''),
    keyPem: forge.pki.privateKeyToPem(chave),
    titular: valorDe(folha, 'CN') ?? folha.subject.attributes.map((a) => String(a.value)).join(' '),
    cnpj: cnpjDo(folha),
    validoDe: folha.validity.notBefore,
    validoAte: folha.validity.notAfter,
  };
}

export type SituacaoCertificado = 'VALIDO' | 'VENCE_EM_BREVE' | 'VENCIDO' | 'AINDA_NAO_VALIDO';

export function situacaoDoCertificado(validoDe: Date, validoAte: Date, agora = new Date(), diasAlerta = 30): { situacao: SituacaoCertificado; diasParaVencer: number } {
  const diasParaVencer = Math.floor((validoAte.getTime() - agora.getTime()) / 86_400_000);
  if (agora < validoDe) return { situacao: 'AINDA_NAO_VALIDO', diasParaVencer };
  if (agora > validoAte) return { situacao: 'VENCIDO', diasParaVencer };
  return { situacao: diasParaVencer <= diasAlerta ? 'VENCE_EM_BREVE' : 'VALIDO', diasParaVencer };
}
