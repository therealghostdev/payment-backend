import express from "express";
import { prisma } from "../../lib/prisma.js";
import { randomUUID } from "crypto";

const router = express.Router();

// Simulated FX rate provider
const getFxRate = async (from: string, to: string) => {
  return 0.0025;
};

// Simulated downstream provider
const submitToProvider = async () => {
  // return a provider reference
  return randomUUID();
};

router.post("/", async (req, res) => {
  const idempotencyKey = req.header("Idempotency-Key");
  if (!idempotencyKey)
    return res.status(400).json({ error: "Missing Idempotency-Key" });

  const {
    senderAccountId,
    recipientAccountId,
    sourceCurrency,
    destinationCurrency,
    amount,
  } = req.body;

  if (
    !senderAccountId ||
    !recipientAccountId ||
    !sourceCurrency ||
    !destinationCurrency ||
    !amount
  ) {
    return res.status(400).json({ error: "Missing required fields" });
  }

  const client = prisma.$transaction;

  try {
    const result = await prisma.$transaction(async (tx) => {
      // Check if this idempotency key exists
      const existingKey = await tx.idempotencyKey.findUnique({
        where: { key: idempotencyKey },
      });

      if (existingKey) {
        // already processed, return saved response
        return existingKey.response;
      }

      // Lock sender balance row for update
      const senderBalance = await tx.accountBalance.findFirst({
        where: {
          accountId: senderAccountId,
          currency: sourceCurrency,
        },
      });

      if (!senderBalance || senderBalance.balance < amount) {
        throw new Error("Insufficient balance");
      }

      // Get FX quote
      const fxRate = await getFxRate(sourceCurrency, destinationCurrency);
      const destinationAmount = Number(amount) * fxRate;

      // Create transaction
      const transaction = await tx.transaction.create({
        data: {
          senderAccountId,
          recipientAccountId,
          sourceCurrency,
          destinationCurrency,
          sourceAmount: amount,
          destinationAmount,
          fxRate,
          status: "processing",
        },
      });

      // Debit sender balance
      await tx.ledgerEntry.create({
        data: {
          transactionId: transaction.id,
          accountId: senderAccountId,
          currency: sourceCurrency,
          amount: amount,
          entryType: "debit",
        },
      });

      await tx.accountBalance.update({
        where: { id: senderBalance.id },
        data: {
          balance: { decrement: amount },
        },
      });

      // Simulate provider submission
      const providerReference = await submitToProvider();

      await tx.transaction.update({
        where: { id: transaction.id },
        data: { providerReference },
      });

      // Save idempotency key
      const response = {
        transactionId: transaction.id,
        providerReference,
        status: transaction.status,
        fxRate,
        destinationAmount,
      };

      await tx.idempotencyKey.create({
        data: {
          key: idempotencyKey,
          response,
        },
      });

      return response;
    });

    res.json(result);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

export default router;
