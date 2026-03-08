import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const acc1 = await prisma.account.create({
    data: {
      ownerName: "Alice",
      balances: {
        create: [
          { currency: "NGN", balance: 50000 },
          { currency: "USD", balance: 100 },
        ],
      },
    },
  });

  const acc2 = await prisma.account.create({
    data: {
      ownerName: "Bob",
      balances: {
        create: [{ currency: "USD", balance: 0 }],
      },
    },
  });

  console.log({ acc1, acc2 });
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
