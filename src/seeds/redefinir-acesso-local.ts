import 'reflect-metadata';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { AppDataSource } from '../config/data-source';
import { env } from '../config/env';
import { Usuario } from '../models/Usuario';

/**
 * Redefine a senha e/ou o PIN de um usuário no banco LOCAL (desenvolvimento),
 * pra quando o login do localhost se perde. Quem roda digita a senha nova no
 * próprio terminal — ela não fica escrita em lugar nenhum.
 * Uso (na pasta backend): npx ts-node -r tsconfig-paths/register src/seeds/redefinir-acesso-local.ts
 */
/**
 * `--gerar <e-mail>`: cria uma senha temporária aleatória pra esse e-mail e grava
 * em `.senha-temporaria-local.txt` (ignorado pelo git) — não aparece no terminal.
 */
async function gerarTemporaria(email: string) {
  const usuario = await AppDataSource.getRepository(Usuario).createQueryBuilder('u').where('LOWER(u.email) = LOWER(:email)', { email }).getOne();
  if (!usuario) throw new Error('Nenhum usuário com esse e-mail no banco local.');
  const senha = `Temp-${randomBytes(6).toString('base64url')}`;
  await AppDataSource.getRepository(Usuario).update(usuario.id, { senhaHash: await bcrypt.hash(senha, 10) });
  const arquivo = path.resolve(__dirname, '../../.senha-temporaria-local.txt');
  writeFileSync(arquivo, `Senha temporária do localhost para ${usuario.nome}: ${senha}\nTroque depois de entrar. Apague este arquivo quando não precisar mais.\n`);
  console.log(`Senha temporária de ${usuario.nome} gravada em ${arquivo}`);
}

async function main() {
  const host = String(env.db.host);
  if (process.env.NODE_ENV === 'production' || !['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new Error(`Só roda no banco local (host atual: ${host}).`);
  }
  await AppDataSource.initialize();
  const gerar = process.argv.indexOf('--gerar');
  if (gerar >= 0) {
    try {
      return await gerarTemporaria(process.argv[gerar + 1] ?? '');
    } finally {
      await AppDataSource.destroy();
    }
  }
  const rl = readline.createInterface({ input, output });
  try {
    const busca = (await rl.question('E-mail ou parte do nome do usuário: ')).trim();
    const usuarios = await AppDataSource.getRepository(Usuario)
      .createQueryBuilder('u')
      .where('LOWER(u.email) = LOWER(:busca)', { busca })
      .orWhere('u.nome ILIKE :nome', { nome: `%${busca}%` })
      .getMany();
    if (usuarios.length === 0) throw new Error('Nenhum usuário encontrado.');
    usuarios.forEach((u, i) => console.log(`${i + 1}) ${u.nome} — ${u.perfil} — e-mail: ${u.email ?? '(sem)'} — código: ${u.codigo ?? '(sem)'}`));
    const escolha = usuarios.length === 1 ? 1 : Number(await rl.question('Número do usuário: '));
    const usuario = usuarios[escolha - 1];
    if (!usuario) throw new Error('Escolha inválida.');

    const senha = await rl.question('Nova SENHA (login por e-mail; Enter = não mudar): ');
    const pin = await rl.question('Novo PIN (login por código; Enter = não mudar): ');
    const mudancas: Partial<Usuario> = {};
    if (senha) mudancas.senhaHash = await bcrypt.hash(senha, 10);
    if (pin) Object.assign(mudancas, { pinHash: await bcrypt.hash(pin, 10), pinForte: pin.length >= 6 });
    if (Object.keys(mudancas).length === 0) return console.log('Nada alterado.');
    await AppDataSource.getRepository(Usuario).update(usuario.id, mudancas);
    console.log(`Pronto: ${senha ? 'senha' : ''}${senha && pin ? ' e ' : ''}${pin ? 'PIN' : ''} de ${usuario.nome} redefinido(s) no banco local.`);
  } finally {
    rl.close();
    await AppDataSource.destroy();
  }
}

main().catch((erro) => {
  console.error(erro instanceof Error ? erro.message : erro);
  process.exit(1);
});
