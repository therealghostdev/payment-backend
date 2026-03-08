# Payment System Analysis

## Part 4A — Code Review

### 1. Signature is checked but never verified

The handler correctly checks for the presence of a signature header, but then completely ignores it. It never actually validates the signature against the payload:

```js
const signature = req.headers["x-webhook-signature"];
if (!signature) {
  return res.status(401).send("Missing signature");
}
```

In a payments context, this is a serious vulnerability. Any attacker could craft a fake webhook claiming a payment was completed, which could result in fraudulent balance credits — essentially minting money out of thin air.

**Fix:** In my code I verified the signature using the provider's webhook secret before trusting anything in the payload.

```js
const crypto = require("crypto");

const expectedSignature = crypto
  .createHmac("sha256", process.env.WEBHOOK_SECRET)
  .update(JSON.stringify(req.body))
  .digest("hex");

if (signature !== expectedSignature) {
  return res.status(401).send("Invalid signature");
}
```

---

### 2. No idempotency protection for webhooks

Payment providers commonly retry webhooks on timeouts or network errors. The current handler doesn't guard against this — each retry would credit the account again:

```js
await db.query("UPDATE accounts SET balance = balance + $1 WHERE id = $2", [
  payload.amount,
  transaction.rows[0].recipient_account_id,
]);
```

There's no check to confirm whether the transaction was already processed.

**Fix:** Make the state transition idempotent by only updating rows that haven't already been completed:

```sql
UPDATE transactions
SET status = 'completed', completed_at = NOW()
WHERE id = $1 AND status != 'completed'
RETURNING *
```

**How I did it:**

```js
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
```

If no rows are returned, skip further processing entirely.

---

### 3. Missing database transaction

The transaction update and balance update are executed as two separate queries:

```js
await db.query("UPDATE transactions...");
await db.query("UPDATE accounts...");
```

If the first succeeds and the second fails, the database is left in an inconsistent state — a transaction marked as completed with no corresponding balance change.

**Fix:** Wrap both operations in a single database transaction so they either both succeed or both roll back **How I did it** above handles this scenerio well:

```js
await db.query("BEGIN");

try {
  // update transaction status
  // update account balance
  await db.query("COMMIT");
} catch (err) {
  await db.query("ROLLBACK");
}
```

---

### 4. No validation of webhook payload

The handler blindly trusts fields like `payload.reference`, `payload.amount`, and `payload.status` without any validation. A malformed or malicious payload could credit the wrong amount, reference an unrelated transaction, or trigger an invalid state transition.

**Fix:** Validate the payload structure manually or using a schema library like `zod` or `joi`. At minimum, confirm that `reference` exists, `amount` is numeric, and `status` is a known expected value.

**How I did it:**

```js
const { reference, status } = req.body;
if (!reference || !status)
  return res.status(400).json({ error: "Missing fields" });
```

---

### 5. No amount verification

The webhook uses `payload.amount` directly when crediting accounts:

```js
balance = balance + payload.amount;
```

The amount in a webhook should never be trusted — it can be tampered with by a provider or attacker. The authoritative amount lives in the stored transaction record.

**Fix:** Pull the amount from the database instead:

```js
const amount = transaction.rows[0].amount;
```

---

### 6. Race conditions from concurrent processing

If two webhook deliveries arrive at the same time, both could read the transaction before either has updated its status, resulting in duplicate credits.

**Fix:** Lock the transaction row at the start of processing using `SELECT FOR UPDATE` inside a database transaction:

```sql
SELECT * FROM transactions
WHERE provider_reference = $1
FOR UPDATE
```

---

### 7. Incorrect HTTP semantics

Returning a `404` when a transaction isn't found:

```js
return res.status(404).send("Transaction not found");
```

Most payment providers treat any non-`2xx` response as a failure and will retry indefinitely. If a webhook arrives before its transaction is created, this causes a retry flood.

**Fix:** Return `200 OK` in all cases, log the event, and handle retry logic internally.

**How I did it:**

```js
if (!transaction) return;

if (transaction.status === "completed" || transaction.status === "failed")
  return;
```

---

### 8. No audit trail

Status changes are currently overwritten in place with no history preserved. Payment systems need full auditability for reconciliation, dispute resolution, and compliance.

**Fix:** Write every status change to a `transaction_status_history` table rather than only updating the current row.

---

## Part 4B — Failure Scenarios

### 1. Double-spend

If two concurrent `POST /payments` requests arrive and the sender only has enough balance for one, both could pass the balance check before either deducts funds.

To prevent this, the sender's account row must be locked at the start of the operation:

```sql
SELECT * FROM accounts
WHERE id = $1
FOR UPDATE
```

Inside a single database transaction: lock the account, verify the balance, deduct funds, and create ledger entries. This ensures only one request can spend the balance at a time.

---

### 2. Webhook arrives before the transaction is created

If the provider sends a webhook before the transaction has been written to the database, the current handler returns and does nothing for now.

A better approach is to store unmatched webhooks in a `pending_webhooks` table and attempt to match them to a transaction later. At minimum, the handler should return `200 OK` and rely on provider retries to eventually land after the transaction exists.

---

### 3. Stale FX rate

A user receives a quote, but confirms the payment 10 minutes later after market movement. The prototype currently uses a static rate:

```js
const getFxRate = async () => 0.0025;
```

I implemented a `getFxQuote()` function that stores quotes with a 5-minute expiry.

**In a production system, the payment confirmation step should validate that:**

1. The quote exists

2. The quote has not expired (expiresAt)

3. The quote currency pair matches the transaction

If the quote has expired, the system should not execute the payment using the stale rate, because this exposes the platform to FX loss if the market has moved significantly.

**Two possible approaches are:**

### Option 1 — Reject and require a new quote

Return an error to the client indicating the quote has expired and require the user to initiate the payment again with a fresh quote.

### Option 2 — Auto-refresh the quote (preferred)

The system automatically fetches a new FX quote in the background and returns the updated converted amount to the user for confirmation before executing the payment.

I would prefer Option 2, as it creates a smoother user experience while still protecting the system from stale FX pricing.

---

### 4. Partial settlement or reversal

If a provider reports completion but the receiving bank rejects the credit, the original ledger entry should never be deleted or modified. Instead, a reversal transaction should be created that debits the recipient and credits the sender, with the original transaction marked as reversed.

This keeps the ledger immutable and fully auditable.

---

### 5. Provider timeout

If the API call to the provider times out after 30 seconds, it's impossible to know whether the provider actually processed the request. Retrying naively risks double-charging.

The safest approach is to store the transaction in a `pending` state and retry using the same idempotency key. If the provider supports a status query API, that should be used to confirm whether the original request went through before re-submitting.

---

## Part 4C — Production Readiness

The following are the five most critical improvements required before this system handles real money.

### 1. Strong idempotency guarantees

Payment APIs are hit with retries from clients, providers, and infrastructure failures. Without idempotency, those retries become duplicate charges. Every mutating endpoint should require an `Idempotency-Key` header. The request hash and response should be stored so that duplicate requests return the original response without re-processing.

---

### 2. Proper double-entry ledger system

Account balances should never be updated directly. Instead, balances should be derived from a ledger of immutable entries. Every transaction should create a debit on the sender's account and a credit on the recipient's, both stored in a `ledger_entries` table. This makes reconciliation straightforward and prevents accounting drift over time.

My implementation records ledger entries for every financial movement. For example, when a payment is initiated in the `/payments` route, a debit entry is created for the sender's account:

```js
await tx.ledgerEntry.create({
  data: {
    transactionId: transaction.id,
    accountId: senderAccountId,
    currency: sourceCurrency,
    amount: amount,
    entryType: "debit",
  },
});
```

When the payment provider confirms completion via the webhook, a credit entry is recorded for the recipient:

```js
await tx.ledgerEntry.create({
  data: {
    transactionId: transaction.id,
    accountId: transaction.recipientAccountId,
    currency: transaction.destinationCurrency,
    amount: transaction.destinationAmount!,
    entryType: "credit",
});
```

If the payment fails, a compensating credit entry is written to restore the sender’s balance.

This provides an immutable ledger of financial movements and enables auditing and reconciliation.

However, the prototype still maintains an accountBalance table and updates balances directly for performance reasons. In a production system, balances would ideally be derived from the sum of ledger entries or continuously reconciled against the ledger to ensure accounting correctness.

---

### Robust webhook processing pipeline

Webhooks are inherently unreliable and providers frequently retry delivery. My implementation includes several safeguards:

- Signature verification using HMAC (`X-Webhook-Signature`) to ensure the request originates from the payment provider.
- All webhook events are persisted in a `webhookEvent` table before processing, including headers and payload. This creates an audit trail and allows events to be replayed if necessary.
- Processing occurs inside a database transaction to ensure that transaction status updates and ledger entries are applied atomically.
- Idempotent state transitions are enforced by checking the transaction status before applying updates, preventing duplicate credits if the provider retries the webhook.

However, in a production system I would extend this design by introducing an asynchronous processing pipeline. The webhook handler would persist the event and immediately acknowledge the provider, while a background worker (via a queue such as BullMQ or SQS) would process the event. This prevents webhook delivery retries from overwhelming the API and allows for retry policies and dead-letter queues in case processing fails.

---

### 4. Observability and reconciliation tooling

Payment systems must detect mismatches between the internal ledger, provider records, and external settlements as early as possible.

The prototype already introduces some foundational observability features. For example, all incoming webhook events are persisted in a `webhookEvent` table before processing, which captures the provider reference, headers, and payload. This creates an audit trail that can be used to debug issues or replay events if necessary.

Additionally, transactions and their corresponding ledger entries can be retrieved through the `/payments/:id` endpoint, which exposes both `ledgerEntries` and `statusHistory`. This provides visibility into how funds moved through the system.

Before production deployment, I would extend this with:

- **Structured logging** for all critical payment lifecycle events (payment initiation, provider submission, webhook processing).
- **End-to-end transaction tracing** by correlating internal transaction IDs with provider references and idempotency keys.
- **Automated reconciliation jobs** that periodically compare internal transaction states and ledger balances with provider settlement reports.

These mechanisms ensure discrepancies between the internal system and external payment providers are detected quickly, reducing financial risk.

---

### 5. Secure FX quote lifecycle

FX rate movements can expose the platform to financial risk if users confirm transactions using stale exchange rates.

In the prototype, the `/payments` route currently uses a simulated FX provider that returns a static rate via `getFxRate()`. However, I also implemented a `getFxQuote()` helper that generates FX quotes with an expiration timestamp and stores them in the database.

In a production system, the payment confirmation flow should enforce the FX quote lifecycle:

1. The client first requests an FX quote using `getFxQuote()`.
2. The quote is stored with a fixed expiration window (e.g., 5 minutes).
3. When the user confirms the payment, the system verifies that:
   - the quote exists,
   - the currency pair matches the transaction,
   - and the quote has not expired.

If the quote has expired, the request should be rejected or a new quote generated before proceeding.

This prevents the system from executing transactions using stale FX rates and protects the platform from losses due to market movement during delayed confirmations.
