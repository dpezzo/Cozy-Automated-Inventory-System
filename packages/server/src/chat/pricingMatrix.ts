import type { EditableContent } from "./content";

/** One row of the price comparison table the widget shows under the bot's short introduction. */
export interface PricingMatrixRow {
  brandProduct: string;
  capacity: string;
  listedPrice: string;
  /** Present for Alpine's own products so the widget can link the row, written like the bot's other links. */
  productPath?: string;
}

export interface PricingMatrix {
  note: string;
  rows: PricingMatrixRow[];
}

/** True when the shopper asks for a table or comparison of prices. */
export function shouldIncludePricingMatrix(input: string): boolean {
  const normalized = input.toLowerCase();
  const asksForFormat = /\b(matrix|table|chart|grid)\b/.test(normalized);
  const mentionsPricing = /\b(price|prices|pricing|cost|costs)\b/.test(normalized);
  const asksForComparison =
    /\b(compare|comparison|overview)\b/.test(normalized) || /\bcompetitor(?:'s|s)?\s+(?:price|prices|pricing|cost|costs)\b/.test(normalized);
  // A table/chart request next to a comparison ("compare the lines in a table") also gets the approved table, even with no price word.
  return (asksForFormat && mentionsPricing) || (asksForComparison && mentionsPricing) || (asksForFormat && asksForComparison);
}

const dollars = (n: number | string) => (typeof n === "number" ? `$${n.toLocaleString("en-US")}` : String(n).startsWith("$") ? String(n) : `$${n}`);

/**
 * Builds the table from the bot's content. Alpine rows take their price from the product list so the table can
 * never disagree with the product facts; competitor rows carry the typed "most recently published" price.
 */
export function buildPricingMatrix(content: EditableContent): PricingMatrix | undefined {
  const source = content.pricingMatrix;
  if (!source) return undefined;
  const rows = source.rows.flatMap<PricingMatrixRow>((row) => {
    if (row.productCode) {
      const product = content.products.find((p) => p.code === row.productCode);
      if (!product) return [];
      return [{ brandProduct: row.brandProduct, capacity: row.capacity, listedPrice: dollars(product.price), productPath: `/product/${product.code}` }];
    }
    return row.listedPrice ? [{ brandProduct: row.brandProduct, capacity: row.capacity, listedPrice: row.listedPrice }] : [];
  });
  return rows.length ? { note: source.note ?? "", rows } : undefined;
}
