import crypto from 'crypto';

/**
 * Um "celular" de mentira para testar o WebAuthn sem hardware: guarda um par de chaves ES256 de verdade e
 * monta respostas de cadastro e de autenticação no formato que o navegador entrega — então a verificação
 * do servidor (assinatura, desafio, origem, contador, verificação do usuário) é a de verdade.
 */

const sha256 = (dados: Buffer | string) => crypto.createHash('sha256').update(dados).digest();
const b64 = (buf: Buffer) => buf.toString('base64url');

// ---- um CBOR mínimo (só o que o cadastro usa)
function cabeca(tipo: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(tipo << 5) | n]);
  if (n < 256) return Buffer.from([(tipo << 5) | 24, n]);
  return Buffer.from([(tipo << 5) | 25, n >> 8, n & 255]);
}
const texto = (s: string) => Buffer.concat([cabeca(3, Buffer.byteLength(s)), Buffer.from(s)]);
const bytes = (b: Buffer) => Buffer.concat([cabeca(2, b.length), b]);
const inteiro = (n: number) => (n >= 0 ? cabeca(0, n) : cabeca(1, -1 - n));

export class CelularFalso {
  private readonly chaves = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  readonly idCredencial = crypto.randomBytes(32);
  contador = 0;

  constructor(private readonly origem: string = 'http://localhost:5173') {}

  private get rpIdHash() {
    return sha256(new URL(this.origem).hostname);
  }

  private chaveCose(): Buffer {
    const jwk = this.chaves.publicKey.export({ format: 'jwk' });
    return Buffer.concat([
      cabeca(5, 5),
      inteiro(1), inteiro(2), // tipo: EC2
      inteiro(3), inteiro(-7), // algoritmo: ES256
      inteiro(-1), inteiro(1), // curva: P-256
      inteiro(-2), bytes(Buffer.from(jwk.x!, 'base64url')),
      inteiro(-3), bytes(Buffer.from(jwk.y!, 'base64url')),
    ]);
  }

  private clientData(tipo: 'webauthn.create' | 'webauthn.get', desafio: string, origem = this.origem) {
    return Buffer.from(JSON.stringify({ type: tipo, challenge: desafio, origin: origem, crossOrigin: false }));
  }

  /** Resposta ao `navigator.credentials.create(...)`. */
  cadastrar(opcoes: { challenge: string }, { semVerificacaoDoUsuario = false } = {}) {
    const flags = semVerificacaoDoUsuario ? 0x41 : 0x45; // presença (+ verificação do usuário) + dados de credencial
    const contador = Buffer.alloc(4);
    contador.writeUInt32BE(this.contador);
    const tamanhoId = Buffer.alloc(2);
    tamanhoId.writeUInt16BE(this.idCredencial.length);
    const authData = Buffer.concat([this.rpIdHash, Buffer.from([flags]), contador, Buffer.alloc(16), tamanhoId, this.idCredencial, this.chaveCose()]);
    const attestationObject = Buffer.concat([cabeca(5, 3), texto('fmt'), texto('none'), texto('attStmt'), cabeca(5, 0), texto('authData'), bytes(authData)]);
    return {
      id: b64(this.idCredencial),
      rawId: b64(this.idCredencial),
      type: 'public-key' as const,
      response: { clientDataJSON: b64(this.clientData('webauthn.create', opcoes.challenge)), attestationObject: b64(attestationObject), transports: ['hybrid'] },
      clientExtensionResults: {},
      authenticatorAttachment: 'cross-platform',
    };
  }

  /** Resposta ao `navigator.credentials.get(...)`. `contador` sobe a cada uso, como num aparelho de verdade. */
  autenticar(opcoes: { challenge: string }, { origem, semVerificacaoDoUsuario = false, repetirContador = false } = {} as { origem?: string; semVerificacaoDoUsuario?: boolean; repetirContador?: boolean }) {
    if (!repetirContador) this.contador += 1;
    const contador = Buffer.alloc(4);
    contador.writeUInt32BE(this.contador);
    const authData = Buffer.concat([this.rpIdHash, Buffer.from([semVerificacaoDoUsuario ? 0x01 : 0x05]), contador]);
    const clientDataJSON = this.clientData('webauthn.get', opcoes.challenge, origem);
    const assinatura = crypto.sign('sha256', Buffer.concat([authData, sha256(clientDataJSON)]), this.chaves.privateKey);
    return {
      id: b64(this.idCredencial),
      rawId: b64(this.idCredencial),
      type: 'public-key' as const,
      response: { clientDataJSON: b64(clientDataJSON), authenticatorData: b64(authData), signature: b64(assinatura) },
      clientExtensionResults: {},
      authenticatorAttachment: 'cross-platform',
    };
  }
}
