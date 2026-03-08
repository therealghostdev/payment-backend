import express, { type Request, type Response } from "express";
import { prisma } from "../../lib/prisma.js";

const router = express.Router();

router.get("/", async (req: Request, res: Response) => {
  const { status, start_date, end_date, page = "1", limit = "10" } = req.query;

  const pageNum = Number(page);
  const pageSize = Number(limit);
  const skip = (pageNum - 1) * pageSize;

  try {
    const where: any = {};

    if (status) where.status = status;
    if (start_date || end_date) where.createdAt = {};
    if (start_date) where.createdAt.gte = new Date(String(start_date));
    if (end_date) where.createdAt.lte = new Date(String(end_date));

    const transactions = await prisma.transaction.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip,
      take: pageSize,
    });

    const total = await prisma.transaction.count({ where });

    res.json({
      page: pageNum,
      limit: pageSize,
      total,
      data: transactions,
    });
  } catch (err) {
    if (err instanceof Error) {
      res.status(400).json({ error: err.message });
    } else {
      res.status(500).json({ error: "Unknown error" });
    }
  }
});

export default router;
