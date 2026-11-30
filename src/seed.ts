import { normalizeText } from "./text.js";

export type CategoryType = "expense" | "income" | "transfer";

export const DEFAULT_CATEGORIES: { name: string; type: CategoryType }[] = [
  { name: "Supermercado", type: "expense" },
  { name: "Restaurante", type: "expense" },
  { name: "Transporte", type: "expense" },
  { name: "Educação", type: "expense" },
  { name: "Serviços", type: "expense" },
  { name: "Streaming e serviços digitais", type: "expense" },
  { name: "Seguros", type: "expense" },
  { name: "Internacional + IOF", type: "expense" },
  { name: "Moradia", type: "expense" },
  { name: "Saúde", type: "expense" },
  { name: "Lazer", type: "expense" },
  { name: "Compras", type: "expense" },
  { name: "Outros", type: "expense" },
  { name: "Salário", type: "income" },
  { name: "Outras receitas", type: "income" },
  { name: "Transferências e pagamento de fatura", type: "transfer" },
];

/** [pattern, category name]. Patterns are normalized when seeded. */
export const DEFAULT_RULES: [string, string][] = [
  ["Supermercado", "Supermercado"],
  ["Atacadista", "Supermercado"],
  ["Restaurante", "Restaurante"],
  ["Padaria", "Restaurante"],
  ["Uber One", "Transporte"],
  ["Uber", "Transporte"],
  ["99", "Transporte"],
  ["Udemy", "Educação"],
  ["Microsoft", "Serviços"],
  ["Canva", "Serviços"],
  ["Netflix", "Streaming e serviços digitais"],
  ["Spotify", "Streaming e serviços digitais"],
  ["Amazon Prime", "Streaming e serviços digitais"],
  ["Disney Plus", "Streaming e serviços digitais"],
  ["Google One", "Streaming e serviços digitais"],
  ["iFood Clube", "Streaming e serviços digitais"],
  ["Drogaria", "Saúde"],
  ["IOF", "Internacional + IOF"],
  ["Seguro", "Seguros"],
  ["Pagamento de fatura", "Transferências e pagamento de fatura"],
  ["Pagamento fatura", "Transferências e pagamento de fatura"],
  ["Pgto fatura", "Transferências e pagamento de fatura"],
  ["Pagto fatura", "Transferências e pagamento de fatura"],
  ["Pagamento efetuado", "Transferências e pagamento de fatura"],
  ["Pagamento recebido", "Transferências e pagamento de fatura"],
].map(([pattern, category]) => [normalizeText(pattern), category] as [string, string]);
