/** Icons and colours a category can use. The web app draws each key; keep both lists in step. */
export const ICON_KEYS = [
  "cart", "bag", "apple", "fish", "utensils", "coffee", "beer", "pizza", "cake", "car", "fuel", "bus", "bike", "plane", "luggage", "bed", "home", "bulb", "water", "fire", "wifi", "tv", "sofa", "services", "phone", "play", "game", "music", "book", "education", "health", "pill", "dumbbell", "heart", "scissors", "shirt", "pet", "baby", "gift", "shield", "globe", "money", "card", "bank", "receipt", "piggy", "chart", "transfer", "star", "tag",
] as const;

export const COLOR_KEYS = ["amber", "orange", "red", "pink", "purple", "violet", "blue", "teal", "green", "slate"] as const;

type Look = [(typeof ICON_KEYS)[number], (typeof COLOR_KEYS)[number]];

export const DEFAULT_LOOKS: Record<string, Look> = {
  Supermercado: ["cart", "amber"],
  Restaurante: ["utensils", "orange"],
  Transporte: ["car", "teal"],
  Educação: ["education", "violet"],
  Serviços: ["services", "blue"],
  "Streaming e serviços digitais": ["play", "purple"],
  Seguros: ["shield", "slate"],
  "Internacional + IOF": ["globe", "blue"],
  Moradia: ["home", "pink"],
  Saúde: ["health", "red"],
  Lazer: ["game", "green"],
  Compras: ["bag", "orange"],
  Outros: ["tag", "slate"],
  Salário: ["money", "green"],
  "Outras receitas": ["money", "teal"],
  "Transferências e pagamento de fatura": ["transfer", "slate"],
};

/** Fills the icon and colour of known category names. Never replaces a value that is already set. */
export async function applyDefaultLooks(run: (text: string, params?: unknown[]) => Promise<unknown>) {
  for (const [name, [icon, color]] of Object.entries(DEFAULT_LOOKS)) {
    await run(
      `update categories set icon = coalesce(icon, $2), color = coalesce(color, $3)
       where name = $1 and (icon is null or color is null)`,
      [name, icon, color],
    );
  }
}
