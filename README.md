# Payments API Backend

A prototype payment processing backend built with production payment system concepts in mind. It supports payment initiation, idempotent request handling, webhook processing, ledger-based accounting, FX conversion, and transaction history with filtering.

The system is designed around patterns you'd find in real payment infrastructure — idempotency keys, immutable ledger entries, webhook signature verification, and transactional consistency.

## Tech Stack

- **Runtime:** Node.js + TypeScript
- **Framework:** Express
- **ORM:** Prisma
- **Database:** PostgreSQL
- **Containerisation:** Docker + Docker Compose

---

## Running Locally

The easiest way to run the project is with Docker Compose. It handles everything — the API server, the database, and migrations.

### Prerequisites

Make sure you have Docker and Docker Compose installed:

```bash
docker --version
docker compose version
```

### 1. Clone the repository

```bash
git clone <repo-url>
cd payments-backend
```

### 2. Set up environment variables

To test the setup, create a `.env` file in the project root and paste the following:

```env
DATABASE_URL=postgresql://payroute:supersecret@db:5432/payroute_dev?schema=public
PORT=3000
WEBHOOK_SECRET=supersecretkey
```

| Variable         | Description                                       |
| ---------------- | ------------------------------------------------- |
| `DATABASE_URL`   | PostgreSQL connection string used by Prisma       |
| `PORT`           | Port the API server listens on                    |
| `WEBHOOK_SECRET` | Secret used to verify incoming webhook signatures |

### 3. Start the system

```bash
docker compose up --build
```

This will build the Node backend container, start PostgreSQL, run Prisma migrations, and start the Express server.

### 4. Run database migrations

Once the containers are running:

```bash
docker compose exec node npx prisma migrate dev --name init
```

Optionally, regenerate the Prisma client:

```bash
docker compose exec node npx prisma generate
```

### 5. Verify it's running

The API will be available at `http://localhost:3000`. You can test it with:

```bash
curl http://localhost:3000/
```

---

## Useful Commands

**View logs:**

```bash
docker compose logs -f
```

**Access the backend container:**

```bash
docker compose exec node sh
```

**Stop the containers:**

```bash
docker compose down
```

**Reset the database** (removes the volume and recreates payments-systemit):

```bash
docker compose down -v
docker compose up --build
```

---

## API Endpoints

### Create a payment

```
POST /payments
```

Requires an `Idempotency-Key` header to prevent duplicate execution.

```bash
# Headers
Idempotency-Key: <unique-key>

# Body
{
  "senderAccountId": "acc_1",
  "recipientAccountId": "acc_2",
  "sourceCurrency": "NGN",
  "destinationCurrency": "USD",
  "amount": 100000
}
```

### Get a payment

```
GET /payments/:id
```

Returns transaction details including ledger entries and status history.

### List payments

```
GET /payments/list
```

Supports the following query parameters:

| Parameter    | Example                  |
| ------------ | ------------------------ |
| `status`     | `?status=completed`      |
| `start_date` | `?start_date=2024-01-01` |
| `end_date`   | `?end_date=2024-01-10`   |
| `page`       | `?page=1`                |
| `limit`      | `&limit=10`              |

### Webhook handler

```
POST /webhooks/provider
```

Expects an `X-Webhook-Signature` header. The handler verifies the signature, then processes the payment result inside a database transaction.

---

## Architecture Notes

A few design decisions worth calling out:

- **Idempotency keys** — every payment request requires a client-generated key, preventing duplicate execution on retries.
- **Immutable ledger entries** — financial movements are recorded as append-only ledger rows rather than direct balance mutations.
- **Webhook persistence** — incoming webhook events are stored before any processing begins, so nothing is lost if processing fails.
- **Atomic database transactions** — transaction state and ledger updates always happen together or not at all.
- **FX quote expiry** — exchange rate locks are generated with an expiration timestamp and validated at confirmation time.

---

## Development Notes

This is a prototype built to demonstrate payment lifecycle handling, concurrency safety, webhook processing, and ledger modelling. It's not production-ready as-is.

Before handling real money, the following would be needed:

- Asynchronous webhook processing via a queue
- Automated reconciliation jobs
- Monitoring, alerting, and structured logging
- Provider retry queues with exponential backoff
- Stricter FX quote enforcement and rate source integration
