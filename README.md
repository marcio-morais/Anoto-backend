# Anotô

App web de finanças para quem divide gastos em casa: anote na hora, importe ou sincronize o banco e veja para onde foi o dinheiro.

Este é o repositório da API. A interface está em [Anoto-frontend](https://github.com/marcio-morais/Anoto-frontend).

## Por que existe

Nasceu para substituir um caderninho de gastos. O caderninho é rápido de preencher, mas não conversa com o extrato do banco e não faz conta sozinho. O Anotô mantém a anotação rápida e resolve o resto.

![Resumo do mês](docs/img/resumo.png)

| Lançamentos no celular | Anotar |
|---|---|
| <img src="docs/img/lancamentos-celular.png" width="280" alt="Lançamentos no celular"> | <img src="docs/img/anotar.png" width="280" alt="Anotação rápida"> |

![Conciliação entre lançamento manual e banco](docs/img/conciliacao.png)

![Escolha das contas a importar](docs/img/pluggy-contas.png)

*Todas as telas usam os dados fictícios do demo.*

## O que faz

- Anotação rápida (valor e descrição) com categoria automática por regras.
- Lançamentos em lista ou calendário, com filtro por categoria; categorias com ícone e cor.
- Importação de CSV e OFX, sem duplicar quando o mesmo arquivo é reimportado.
- Sincronização bancária pelo [Pluggy](https://pluggy.ai), escolhendo quais contas importar.
- Conciliação entre o que foi anotado à mão e o que veio do banco.
- Gastos compartilhados, com o resumo de quem deve a quem.
- Exportação em planilha (CSV) e backup completo em JSON, em Ajustes.
- Restauração de backup e opção de zerar os dados, com confirmação por senha e cópia automática antes.
- Resumo com comparação ao mês anterior e parcelas já comprometidas nos próximos meses.
- Chat opcional ("Perguntar") para tirar dúvidas sobre os próprios gastos.
- Resumo mensal por categoria, pendências com vencimento, login com recuperação de senha por e-mail.

## Rodar em dois minutos

Precisa de Node 22.12 ou mais novo. O demo não usa banco de dados nem conta no Pluggy: o Postgres roda em memória e o Pluggy é simulado.

```bash
git clone https://github.com/marcio-morais/Anoto-backend.git
git clone https://github.com/marcio-morais/Anoto-frontend.git

# terminal 1
cd Anoto-backend && npm install && npm run demo

# terminal 2
cd Anoto-frontend && npm install && cp .env.example .env && npm run dev
```

Abra http://localhost:5173 e entre com `ana@demo.dev` ou `bruno@demo.dev`, senha `demo1234`. Nada é salvo.

Para testar a aba Pluggy no demo, use o itemId `11111111-2222-4333-8444-555555555555`.

## Como é montado

```mermaid
flowchart LR
  UI["React + Vite"] -->|"REST + JWT"| API["Node + Express"]
  API --> DB[("Postgres")]
  API -->|"sincronização (diária com ENABLE_CRON=true)"| Pluggy["Pluggy"]
  Files["CSV / OFX"] --> UI
```

## Decisões que valem contar

**Valores sempre com sinal.** Saída é negativa e entrada é positiva em todas as fontes. A tela só formata.

**Conciliação.** Quem anota "padaria" não digita o nome que aparece no extrato, então o casamento usa valor e data (até 4 dias de diferença), não a descrição. O automático só age quando há um único par possível. A linha do banco passa a valer e herda categoria, quem pagou e divisão.

**Deduplicação no banco de dados.** Um índice único em `external_ref` (id do Pluggy, FITID do OFX ou hash da linha do CSV) impede lançamento repetido.

**Transferências fora dos totais.** Pagamento de fatura não conta de novo o que já está no cartão.

**Escolher antes de importar.** Um mesmo acesso bancário pode trazer contas de outra pessoa. O app lista as contas e só sincroniza as marcadas.

## Colocar no ar

Qualquer Postgres e qualquer hospedagem Node servem. A configuração testada é Neon (banco), Railway (API) e Cloudflare (interface).

1. Configure as variáveis descritas em [.env.example](.env.example). Gere o `JWT_SECRET` com `openssl rand -hex 32` e defina `CORS_ORIGIN` com o endereço da interface.
2. API: build `npm ci && npm run build`, start `npm start`. As tabelas e categorias são criadas quando a API sobe.
3. Crie os usuários, com a `DATABASE_URL` no ambiente: `npm run create-user -- "Nome" email@exemplo.com 'senha-forte'`. Não existe cadastro público.
4. Interface: veja [como publicar no Cloudflare](https://github.com/marcio-morais/Anoto-frontend#publicar-no-cloudflare-workers-builds) (ou publique a pasta `dist` em qualquer hospedagem estática, com `VITE_API_URL` definida no build).

### Pluggy

Cada pessoa conecta os próprios bancos em meu.pluggy.ai e autoriza o conector MeuPluggy na aplicação criada em dashboard.pluggy.ai. Na aba **Pluggy** do app, informe o itemId, marque as contas e sincronize. Os dados do MeuPluggy se atualizam a cada 24 horas.

### Chat (opcional)

Com `CLOUDFLARE_ACCOUNT_ID` e `CLOUDFLARE_AI_TOKEN` definidos, aparece em **Mais** a tela **Perguntar**, que usa um modelo aberto no [Workers AI](https://developers.cloudflare.com/workers-ai/) (há uma cota diária gratuita). O modelo não acessa o banco de dados nem faz as contas: ele escolhe entre quatro consultas somente de leitura, com a mesma regra de cálculo do Resumo, e explica o resultado. A pergunta e o resultado das consultas (descrições, valores, datas e categorias) são enviados à Cloudflare. Respostas de IA podem errar; cada uma mostra o que foi consultado, para conferir.

Outro provedor é um arquivo novo em `src/ai/` que implemente a interface `AiProvider`.

## Backup e restauração

Em **Ajustes → Exportar dados** você baixa o backup (JSON). Em **Zona de risco** é possível restaurá-lo, o que substitui os dados atuais, ou zerar o app. O servidor guarda as três últimas cópias feitas antes dessas ações.

Para reconstruir uma instalação do zero, use um banco **vazio**:

```bash
DATABASE_URL='<banco vazio>' npm run restore -- backup.json
DATABASE_URL='<banco vazio>' npm run create-user -- "Nome" email@exemplo.com 'senha-forte'
```

O backup não guarda senhas: rode o `create-user` para cada pessoa, com o mesmo e-mail.

## Limites

- Uma casa por instalação: **todo usuário vê todos os dados**. Não use para separar pessoas que não confiam umas nas outras.
- A interpretação de sinais do Pluggy pode variar por banco. Use **Conferir sinais** na primeira sincronização.
- Não há orçamentos, metas nem importação de PDF.
- A proteção contra tentativas de login fica em memória e vale para uma única instância.

## Desenvolvimento

```bash
cp .env.example .env && npm run dev
npm test          # parsers e API, com Postgres embutido e Pluggy simulado
npm run typecheck
```

## Licença

[AGPL-3.0](LICENSE). Se você modificar o Anotô e oferecê-lo pela rede, precisa disponibilizar o código modificado a quem usa.

Feito por [Marcio Morais](https://github.com/marcio-morais).
