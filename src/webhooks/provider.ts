import express, { type Request, type Response } from "express";
import { prisma } from "../../lib/prisma.js";
import crypto from "crypto";

const router = express.Router();

router.post("/provider", async (req: Request, res: Response) => {
  const rawBody = JSON.stringify(req.body);
  const signature = req.header("X-Webhook-Signature");

  // Verify signature
  const expected = crypto
    .createHmac("sha256", process.env.WEBHOOK_SECRET!)
    .update(rawBody)
    .digest("hex");

  if (!signature || signature !== expected) {
    return res.status(401).send("Invalid signature");
  }

  const { reference, status } = req.body;
  if (!reference || !status)
    return res.status(400).json({ error: "Missing fields" });

  try {
    await prisma.$transaction(async (tx) => {
      // Log webhook event
      await tx.webhookEvent.create({
        data: {
          providerReference: reference,
          payload: req.body,
          headers: req.headers,
          processed: false,
        },
      });

      // Find transaction by providerReference
      const transaction = await tx.transaction.findUnique({
        where: { providerReference: reference },
      });

      // If transaction doesn't exist
      if (!transaction) return;

      if (transaction.status === "completed" || transaction.status === "failed")
        return;

      // Update transaction status
      if (status === "completed") {
        await tx.transaction.update({
          where: { id: transaction.id },
          data: {
            status: "completed",
            completedAt: new Date(),
          },
        });

        // Credit recipient's account
        await tx.ledgerEntry.create({
          data: {
            transactionId: transaction.id,
            accountId: transaction.recipientAccountId,
            currency: transaction.destinationCurrency,
            amount: transaction.destinationAmount!,
            entryType: "credit",
          },
        });
      } else if (status === "failed") {
        await tx.transaction.update({
          where: { id: transaction.id },
          data: {
            status: "failed",
            failedAt: new Date(),
          },
        });

        // Reverse sender's debit
        await tx.ledgerEntry.create({
          data: {
            transactionId: transaction.id,
            accountId: transaction.senderAccountId,
            currency: transaction.sourceCurrency,
            amount: transaction.sourceAmount,
            entryType: "credit",
          },
        });
      }

      // mark webhook logged as processed
      await tx.webhookEvent.updateMany({
        where: { providerReference: reference, processed: false },
        data: { processed: true },
      });
    });

    res.sendStatus(200);
  } catch (err: any) {
    console.error("Webhook processing error:", err.message);
    // avoid retriess
    res.sendStatus(200);
  }
});

export default router;
