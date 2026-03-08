import { prisma } from "../../lib/prisma.js";

// can be used later
export async function getFxQuote(from: string, to: string) {
  const rate = 0.0012 + Math.random() * 0.0001;

  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

  const quote = await prisma.fXQuote.create({
    data: {
      fromCurrency: from,
      toCurrency: to,
      rate,
      expiresAt,
    },
  });

  return quote;
}
