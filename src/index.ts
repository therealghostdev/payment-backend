import express, { type Request, type Response } from "express";
import dotenv from "dotenv";
import paymentRouter from "../src/routes/payment.js";
import get_paymentRouter from "../src/routes/payment_req.js";
import get_payment_id from "../src/routes/getPayments.js";
import webhookRouter from "../src/webhooks/provider.js";
import cors from "cors";

dotenv.config();

const app = express();
const port = 3000;

app.use(
  cors({
    origin: "http://localhost:3001", // frontend url
    methods: ["GET", "POST", "PUT", "DELETE"],
    credentials: true,
  }),
);

app.use(express.json());

app.use("/payment", paymentRouter);
app.use("/payment/list", get_paymentRouter);
app.use("/payment", get_payment_id);
app.use("/webhook", webhookRouter);

app.get("/", (req: Request, res: Response) => {
  res.send("Hello, Node.js Server with TypeScript!");
});

app.listen(port, () => {
  console.log(`Server is running on http://localhost:${port}`);
});
