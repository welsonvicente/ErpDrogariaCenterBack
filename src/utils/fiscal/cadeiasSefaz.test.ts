import { X509Certificate } from 'crypto';
import tls from 'tls';
import { AC_SERPRO_AR46_OV_TLS_2025, AUTORIDADES_SEFAZ, ROOT_YR_LETSENCRYPT } from './cadeiasSefaz';

describe('cadeias de certificados da SEFAZ', () => {
  const raizesDoNode = tls.rootCertificates.map((p) => new X509Certificate(p));

  it('são certificados válidos, dentro da validade, e assinados por uma raiz que o próprio Node já confia', () => {
    const agora = Date.now();
    for (const [pem, nome] of [
      [AC_SERPRO_AR46_OV_TLS_2025, 'AC SERPRO AR46 OV TLS CA 2025'],
      [ROOT_YR_LETSENCRYPT, 'Root YR'],
    ] as const) {
      const cert = new X509Certificate(pem);
      expect(cert.subject).toContain(nome);
      expect(new Date(cert.validFrom).getTime()).toBeLessThan(agora);
      // se esta linha falhar, a cadeia venceu: atualizar cadeiasSefaz.ts
      expect(new Date(cert.validTo).getTime()).toBeGreaterThan(agora + 30 * 86_400_000);
      expect(raizesDoNode.some((raiz) => cert.checkIssued(raiz) && cert.verify(raiz.publicKey))).toBe(true);
    }
  });

  it('o pacote usado no TLS mantém as autoridades do Node e acrescenta as duas cadeias', () => {
    expect(AUTORIDADES_SEFAZ).toHaveLength(tls.rootCertificates.length + 2);
    expect(AUTORIDADES_SEFAZ).toEqual(expect.arrayContaining([AC_SERPRO_AR46_OV_TLS_2025, ROOT_YR_LETSENCRYPT]));
  });
});
