import dotenv from 'dotenv';

// Jest já define NODE_ENV=test sozinho — isso deixa os testes usarem um
// banco de dados totalmente separado (.env.test) do banco de desenvolvimento,
// pra nunca truncar/sujar dados reais ao rodar a suíte de testes.
dotenv.config({ path: process.env.NODE_ENV === 'test' ? '.env.test' : '.env' });

/**
 * Lê uma variável de ambiente obrigatória.
 * Lança erro na inicialização (fail-fast) em vez de deixar o app subir "quebrado".
 */
function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Variável de ambiente obrigatória ausente: ${name}. Verifique o arquivo .env (veja .env.example).`);
  }
  return value;
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 3333),

  db: {
    host: process.env.DB_HOST ?? 'localhost',
    port: Number(process.env.DB_PORT ?? 5432),
    username: process.env.DB_USERNAME ?? 'postgres',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_DATABASE ?? 'pharmamind',
  },

  jwt: {
    secret: requireEnv('JWT_SECRET'),
    expiresIn: process.env.JWT_EXPIRES_IN ?? '8h',
  },

  logLevel: process.env.LOG_LEVEL ?? 'info',

  /**
   * Chave que cifra as biometrias do controle de ponto (modelo do rosto, chave da digital). Opcional: sem
   * ela, deriva do JWT_SECRET (ver utils/cifra.ts). Em produção, defina uma própria e guarde-a com cuidado —
   * perdê-la torna as biometrias ilegíveis (as pessoas teriam que se cadastrar de novo).
   */
  biometriaChave: process.env.BIOMETRIA_CHAVE || null,

  /** Chave que cifra o certificado digital A1 do Monitor Fiscal. Sem ela, deriva do JWT_SECRET. Em produção, defina uma própria e guarde-a. */
  fiscalChave: process.env.FISCAL_CHAVE || null,

  /** Endereço público do sistema (para links nos e-mails do Monitor Fiscal). */
  appUrl: (process.env.APP_URL || 'https://erp.drogariacenter.com.br').replace(/\/+$/, ''),

  /** SMTP do e-mail da empresa, usado pelo Monitor Fiscal. Sem SMTP_HOST os envios ficam na fila (e avisam na tela). */
  smtp: {
    host: process.env.SMTP_HOST || null,
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: (process.env.SMTP_SECURE ?? 'false') === 'true',
    user: process.env.SMTP_USER || null,
    pass: process.env.SMTP_PASS || null,
    from: process.env.SMTP_FROM || process.env.SMTP_USER || null,
  },

  /**
   * Opcional — só é preciso pra "buscar imagem automaticamente" na
   * ferramenta de Cartazes. Sem essa chave, a busca automática simplesmente
   * fica indisponível (usuário cai no fluxo manual de enviar foto), o resto
   * do sistema funciona normalmente.
   */
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || null,

  /**
   * Cloudflare R2 (S3-compatible) — storage das imagens dos projetos de
   * Cartazes (Story/Panfleto/Importar planilha). Opcional aqui (não usa
   * `requireEnv`) pra não travar `npm run dev`/testes em quem ainda não
   * configurou um bucket; `R2Client` (config/r2Client.ts) é quem recusa a
   * operação com um erro claro se essas variáveis não estiverem definidas
   * quando de fato precisar subir/baixar um arquivo.
   */
  r2: {
    accountId: process.env.R2_ACCOUNT_ID || null,
    accessKeyId: process.env.R2_ACCESS_KEY_ID || null,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || null,
    bucket: process.env.R2_BUCKET || null,
  },

  /**
   * Origens do front autorizadas a chamar a API (CORS). Lista separada por
   * vírgula em CORS_ORIGINS; sem essa variável, cai nos endereços de
   * desenvolvimento local (localhost e rede local na porta padrão do Vite).
   */
  corsOrigins: (
    process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173'
  )
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
};

export const isProduction = env.nodeEnv === 'production';
export const isTest = env.nodeEnv === 'test';
